"""Property endpoints under /api/v1 (ported from the old property_routes.py; paths and
answers unchanged, ids are UUIDs).

    /property-listings...                 a seller's listings, the buyer's browse and
                                          detail, the gallery and the status
    /property-listings/search, /localities  the Buy search across every locality
                                          (House Owner and Builder only)
    /property-listings/{id}/owner-contact the seller's phone after the buyer confirms
                                          their own number (rate limited, recorded)
    /property-listings/{id}/request(s)    a buyer's enquiry (House Owner and Builder only),
                                          and the seller's list of them
    /property-listings/public/{reference}[/photos/{n}]
                                          the shared address's preview, signed out
                                          (public_routes.py): published, for sale only
    /property-listings/reference/{reference}
                                          the same listing in full, for a signed-in
                                          House Owner or Builder (the detail
                                          endpoint's rules)

Enquiries are answered through the existing /project-requests accept and reject.
"""

import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Path, Query, Request
from fastapi.responses import Response
from sqlalchemy.orm import Session

from app.auth.dependencies import Principal, app_settings, current_user, require_roles
from app.core.client_address import visitor_address
from app.core.config import Settings
from app.database.session import get_db
from app.modules.files.router import get_upload_service
from app.modules.files.upload_service import UploadService
from app.modules.identity.models import ROLE_BUILDER, ROLE_OWNER, User
from app.modules.property.contact_service import PropertyContactService
from app.modules.property.schemas import (
    OwnerContactRequest,
    PropertyListingCreate,
    PropertyListingImagesUpdate,
    PropertyListingStatusUpdate,
    PropertyListingUpdate,
    PropertyRequestCreate,
)
from app.modules.property.search_repository import PropertySearchRepository
from app.modules.property.search_service import PropertySearchService, SearchFilters
from app.modules.property.service import PropertyListingService

router = APIRouter(tags=["Properties"])

# Who reaches the Buy & Sell screens: the House Owner and the Builder.
buy_search_roles = require_roles(ROLE_OWNER, ROLE_BUILDER)


def get_property_listing_service(database: Session = Depends(get_db)) -> PropertyListingService:
    return PropertyListingService(database)


def get_property_contact_service(database: Session = Depends(get_db)) -> PropertyContactService:
    return PropertyContactService(database)


def get_property_search_service(database: Session = Depends(get_db)) -> PropertySearchService:
    return PropertySearchService(PropertySearchRepository(database))


# ---- the seller ----


@router.post("/property-listings")
def create_property_listing(
    payload: PropertyListingCreate,
    user: User = Depends(current_user),
    service: PropertyListingService = Depends(get_property_listing_service),
):
    """Create a listing. It starts as a DRAFT and is not yet on the market."""
    return service.create_property_listing(payload=payload, user=user)


@router.get("/property-listings/mine")
def fetch_my_property_listings(
    status_filter: str | None = Query(default=None, alias="status"),
    user: User = Depends(current_user),
    service: PropertyListingService = Depends(get_property_listing_service),
):
    """The caller's own listings, every status included."""
    return service.fetch_my_property_listings(status_filter=status_filter, user=user)


# ---- the buyer ----


@router.get("/property-listings")
def browse_property_listings(
    search: str | None = Query(default=None),
    property_type: str | None = Query(default=None),
    listing_type: str | None = Query(default=None),
    pincode: str | None = Query(default=None),
    city: str | None = Query(default=None),
    min_price: float | None = Query(default=None, allow_inf_nan=False),
    max_price: float | None = Query(default=None, allow_inf_nan=False),
    bedrooms: int | None = Query(default=None, ge=-2_147_483_648, le=2_147_483_647),
    user: User = Depends(current_user),
    service: PropertyListingService = Depends(get_property_listing_service),
):
    """Published properties in the buyer's own locality, never the buyer's own."""
    return service.browse_property_listings(
        search=search,
        property_type=property_type,
        listing_type=listing_type,
        pincode=pincode,
        city=city,
        min_price=min_price,
        max_price=max_price,
        bedrooms=bedrooms,
        user=user,
    )


@router.get("/property-listings/search")
def search_property_listings(
    city: str | None = Query(default=None, max_length=120),
    localities: list[str] | None = Query(default=None),
    page: int = Query(default=1, ge=1, le=10_000),
    bhk: list[str] | None = Query(default=None, max_length=5),
    min_price: float | None = Query(default=None, ge=0, le=999_999_999_999, allow_inf_nan=False),
    max_price: float | None = Query(default=None, ge=0, le=999_999_999_999, allow_inf_nan=False),
    property_type: str | None = Query(default=None, max_length=60),
    furnishing: str | None = Query(default=None, max_length=60),
    facing: str | None = Query(default=None, max_length=40),
    sort: Literal["newest", "price_asc", "price_desc"] = Query(default="newest"),
    principal: Principal = Depends(buy_search_roles),
    service: PropertySearchService = Depends(get_property_search_service),
) -> dict[str, Any]:
    """The Buy search: listings for sale in any locality (one city, up to three
    localities), never the caller's own; no address or seller contact on a card.
    Optional filters: BHK (1, 2, 3, 4, 4+), price range, type, furnishing and facing;
    newest first, or by price."""
    filters = SearchFilters(
        bhk=tuple(bhk or ()),
        min_price=min_price,
        max_price=max_price,
        property_type=property_type,
        furnishing=furnishing,
        facing=facing,
        sort=sort,
    )
    return service.search(city=city, localities=localities, page=page, user=principal.user, filters=filters)


@router.get("/property-listings/localities")
def suggest_property_localities(
    q: str | None = Query(default=None, max_length=60),
    city: str | None = Query(default=None, max_length=120),
    principal: Principal = Depends(buy_search_roles),
    service: PropertySearchService = Depends(get_property_search_service),
) -> dict[str, Any]:
    """Places matching what the buyer is typing: those named by listings for sale
    first, then India Post post offices in the chosen city's state (never a house, flat
    or plot number). India Post being slow or down leaves the listing places."""
    return service.localities(city=city, text=q, user=principal.user)


# ---- the shared address (/property/SE-<code>) ----

Reference = Annotated[str, Path(max_length=20)]


@router.get("/property-listings/public/{reference}")
def fetch_public_property(
    reference: Reference,
    service: PropertyListingService = Depends(get_property_listing_service),
) -> dict[str, Any]:
    """The preview anyone may open: a published listing for sale, with no address, seller,
    contact or ids (404 for anything else)."""
    return service.fetch_public_property(reference=reference)


@router.get("/property-listings/public/{reference}/photos/{position}")
def fetch_public_property_photo(
    reference: Reference,
    position: Annotated[int, Path(ge=0, le=100)],
    service: PropertyListingService = Depends(get_property_listing_service),
    uploads: UploadService = Depends(get_upload_service),
) -> Response:
    """One of the preview's photos, re-encoded without its metadata (no GPS position)."""
    content, media_type = service.public_property_photo(
        reference=reference, position=position, read_content=uploads.read_content
    )
    # Short-lived, so a listing taken off the market stops showing soon after.
    return Response(
        content=content,
        media_type=media_type,
        headers={"Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff"},
    )


@router.get("/property-listings/reference/{reference}")
def fetch_property_listing_by_reference(
    reference: Reference,
    principal: Principal = Depends(buy_search_roles),
    service: PropertyListingService = Depends(get_property_listing_service),
) -> dict[str, Any]:
    """The listing a shared address names, in full, for the Buy & Sell roles (House Owner
    and Builder): the same answer and the same rules as GET /property-listings/{id}."""
    return service.fetch_property_listing_by_reference(reference=reference, user=principal.user)


@router.get("/property-listings/{listing_id}")
def fetch_property_listing(
    listing_id: uuid.UUID,
    user: User = Depends(current_user),
    service: PropertyListingService = Depends(get_property_listing_service),
):
    """One listing: the seller in any status; anyone else only while it is on the
    market and in their locality (else 404)."""
    return service.fetch_property_listing(listing_id=listing_id, user=user)


# ---- the seller, on one listing (404 for anyone else) ----


@router.patch("/property-listings/{listing_id}")
def update_property_listing(
    listing_id: uuid.UUID,
    payload: PropertyListingUpdate,
    user: User = Depends(current_user),
    service: PropertyListingService = Depends(get_property_listing_service),
):
    """Edit a listing; the status moves only through the status endpoint."""
    return service.update_property_listing(listing_id=listing_id, payload=payload, user=user)


@router.put("/property-listings/{listing_id}/images")
def update_property_listing_images(
    listing_id: uuid.UUID,
    payload: PropertyListingImagesUpdate,
    user: User = Depends(current_user),
    service: PropertyListingService = Depends(get_property_listing_service),
):
    """Replace the gallery, in the order given."""
    return service.update_property_listing_images(listing_id=listing_id, payload=payload, user=user)


@router.patch("/property-listings/{listing_id}/status")
def update_property_listing_status(
    listing_id: uuid.UUID,
    payload: PropertyListingStatusUpdate,
    user: User = Depends(current_user),
    service: PropertyListingService = Depends(get_property_listing_service),
):
    """Publish, withdraw, mark under offer or mark sold (the transition table decides)."""
    return service.update_property_listing_status(listing_id=listing_id, payload=payload, user=user)


@router.delete("/property-listings/{listing_id}")
def delete_property_listing(
    listing_id: uuid.UUID,
    user: User = Depends(current_user),
    service: PropertyListingService = Depends(get_property_listing_service),
):
    """Delete a listing the caller owns: it is archived, hidden from then on exactly as a
    removed one was (its UUID, Property ID, photos and enquiries are kept)."""
    return service.delete_property_listing(listing_id=listing_id, user=user)


# ---- enquiries ----


@router.post("/property-listings/{listing_id}/request")
def send_property_request(
    listing_id: uuid.UUID,
    payload: PropertyRequestCreate | None = None,
    principal: Principal = Depends(buy_search_roles),
    service: PropertyListingService = Depends(get_property_listing_service),
):
    """Send the seller an enquiry about one property (the seller is read off the listing).
    Buy & Sell is the House Owner's and the Builder's: any other role is 403."""
    return service.send_property_request(listing_id=listing_id, payload=payload, user=principal.user)


@router.get("/property-listings/{listing_id}/requests")
def fetch_property_listing_requests(
    listing_id: uuid.UUID,
    user: User = Depends(current_user),
    service: PropertyListingService = Depends(get_property_listing_service),
):
    """The enquiries on one of the caller's own listings (404 for anyone else's)."""
    return service.fetch_property_listing_requests(listing_id=listing_id, user=user)


# ---- Get Owner Details ----


@router.post("/property-listings/{listing_id}/owner-contact")
def reveal_property_owner_contact(
    listing_id: uuid.UUID,
    payload: OwnerContactRequest,
    request: Request,
    principal: Principal = Depends(buy_search_roles),
    settings: Settings = Depends(app_settings),
    service: PropertyContactService = Depends(get_property_contact_service),
) -> dict[str, Any]:
    """The seller's phone, once the buyer confirms the mobile number on their own account;
    limited per account and per address, and recorded for the seller."""
    return service.reveal_owner_contact(
        listing_id=listing_id,
        entered_phone=payload.phone,
        user=principal.user,
        client_address=visitor_address(request, settings.trusted_proxy_ips),
    )
