"""A listing's shared address, /property/SE-<code>: one for the seller and every buyer;
signed out it opens a preview of a published listing for sale (no address, seller,
contact or ids; photos without their metadata); signed in it opens the full listing
under the detail endpoint's rules; anything else is 404."""

import io
from typing import Any

import pytest
from conftest import ClientFactory
from fastapi.testclient import TestClient
from files.test_files import FakeStorage
from identity.helpers import FakeEmailSender
from PIL import Image
from projects.helpers import Person, builder, owner, person
from projects.test_projects import detail
from sqlalchemy.orm import Session
from support.test_support import build

from app.core.config import get_settings
from app.modules.identity.models import ROLE_SUPPLIER
from property.test_property import HOUSE, listed

GPS_TAG = 0x8825
PRIVATE = ("id", "seller_id", "address", "pincode", "seller_name", "seller_phone", "seller_email", "video_url",
           "source_project_id", "reference_code", "images", "cover_image_url")  # fmt: skip


@pytest.fixture
def client(make_client: ClientFactory) -> TestClient:
    return build(make_client, FakeEmailSender(), FakeStorage())


def camera_photo() -> bytes:
    """A JPEG as a phone takes it: with a GPS position and a camera name in its EXIF."""
    picture = Image.new("RGB", (8, 6), (200, 120, 40))
    exif = Image.Exif()
    exif[0x010F] = "PhoneMaker"  # Make
    exif[GPS_TAG] = {1: "N", 2: (12.0, 58.0, 10.0)}
    output = io.BytesIO()
    picture.save(output, format="JPEG", exif=exif.tobytes())
    return output.getvalue()


def upload(seller: Person, content: bytes, name: str = "house.jpg", kind: str = "image/jpeg") -> str:
    answer = seller.post("/files/upload", files={"file": (name, content, kind)})
    assert answer.status_code == 200, answer.text
    address: str = answer.json()["url"]
    return address


def public(client: TestClient, reference: str) -> Any:
    return client.get(f"/api/v1/property-listings/public/{reference}")


def test_one_address_for_seller_and_buyer_and_a_safe_preview(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    created = seller.post("/property-listings", json={**HOUSE, "description": "Quiet road. " * 60})
    assert created.status_code == 200, created.text
    draft = created.json()
    code = draft["reference_code"]
    address = f"{get_settings().frontend_origin.rstrip('/')}/property/SE-{code}"
    # Returned on create, before it is published, and never changes.
    assert draft["share_url"] == address
    listing = listed(seller)  # a second listing, published
    assert listing["share_url"].endswith(f"/property/SE-{listing['reference_code']}")
    # The draft is not public yet.
    assert detail(public(client, f"SE-{code}")) == "Property listing not found"
    seller.patch(f"/property-listings/{draft['id']}/status", json={"status": "LISTED"})

    # The buyer reads BY- as the ID, but the address is the same one.
    buyer = owner(client, database, "buyer@example.in", "9876500009")
    assert buyer.get(f"/property-listings/{draft['id']}").json()["share_url"] == address

    # Signed out: the preview, by any spelling of the reference.
    for reference in (f"SE-{code}", f"BY-{code}", code, f"se-{code.lower()}"):
        answer = public(client, reference)
        assert answer.status_code == 200, (reference, answer.text)
    preview = public(client, f"SE-{code}").json()
    assert preview["property_reference"] == f"SE-{code}" and preview["share_url"] == address
    assert (preview["title"], preview["city"], preview["price"], preview["bedrooms"]) == (
        "3 BHK villa",
        "Bengaluru",
        9500000,
        3,
    )
    assert not set(PRIVATE) & set(preview), set(PRIVATE) & set(preview)
    assert len(preview["description"]) <= 281 and preview["description"].endswith("…")
    text = public(client, f"SE-{code}").text
    for secret in ("4 Lake Road", "560001", "9876500001", "owner@example.in", draft["id"], str(seller.user.id)):
        assert secret not in text, secret


def test_signed_in_opens_the_full_listing_under_the_detail_rules(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    listing = listed(seller)
    reference = f"SE-{listing['reference_code']}"
    by_reference = "/property-listings/reference/" + reference
    # Signed out: the full listing needs a session.
    assert client.get(f"/api/v1{by_reference}").status_code == 401
    buyer = owner(client, database, "buyer@example.in", "9876500009")
    full = buyer.get(by_reference).json()
    assert full == buyer.get(f"/property-listings/{listing['id']}").json()
    # Contact and the exact place stay hidden until an enquiry is accepted, as on the
    # detail endpoint; the city and state show.
    assert full["can_view_contact"] is False and not {"seller_phone", "seller_email", "address", "pincode"} & set(full)
    assert (full["city"], full["title"]) == ("Bengaluru", "3 BHK villa")
    mine = seller.get(by_reference).json()
    assert (mine["can_view_contact"], mine["address"], mine["pincode"]) == (True, "4 Lake Road, Bengaluru", "560001")
    # Buy & Sell is the House Owner's and the Builder's only.
    assert builder(client, database).get(by_reference).json()["id"] == listing["id"]
    stores = person(client, database, "supplier@example.in", "9876500004", ROLE_SUPPLIER)
    assert stores.get(by_reference).status_code == 403

    # Taken off the market: gone from the preview and from buyers, still the seller's.
    seller.patch(f"/property-listings/{listing['id']}/status", json={"status": "WITHDRAWN"})
    assert public(client, reference).status_code == 404
    assert detail(buyer.get(by_reference)) == "Property listing not found"
    assert seller.get(by_reference).status_code == 200
    # Back on the market: the same address works again.
    seller.patch(f"/property-listings/{listing['id']}/status", json={"status": "LISTED"})
    assert public(client, reference).status_code == 200
    # Deleted (archived): 404 for everyone, the seller included.
    seller.delete(f"/property-listings/{listing['id']}")
    assert public(client, reference).status_code == 404
    assert seller.get(by_reference).status_code == 404


def test_an_enquiry_from_a_shared_link_opens_the_address_and_contact_once_accepted(
    client: TestClient, database: Session
) -> None:
    seller = owner(client, database)
    listing = listed(seller)
    by_reference = f"/property-listings/reference/SE-{listing['reference_code']}"
    buyer = builder(client, database)
    hidden = {"address", "pincode", "seller_phone", "seller_email"}
    # Opening the link sends nothing.
    shown = buyer.get(by_reference).json()
    assert not hidden & set(shown)
    # Before any enquiry the Buy card has no pincode either.
    before = buyer.get("/property-listings/search", params={"city": "Bengaluru"}).json()["listings"]
    assert [("pincode" in row, row["city"]) for row in before] == [(False, "Bengaluru")]
    assert seller.get(f"/property-listings/{listing['id']}/requests").json() == []
    # The shared page sends the enquiry through the existing endpoint, by the id the
    # full listing carries; a second one is refused, as from the Buy list.
    sent = buyer.post(f"/property-listings/{shown['id']}/request", json={"offer_amount": 9000000})
    assert sent.status_code == 200, sent.text
    again = buyer.post(f"/property-listings/{shown['id']}/request")
    assert (again.status_code, detail(again)) == (409, "Request already sent")
    # Pending: still hidden, on the shared link and on the detail endpoint alike.
    assert not hidden & set(buyer.get(by_reference).json())
    assert not hidden & set(buyer.get(f"/property-listings/{listing['id']}").json())
    # Rejected: still hidden.
    other = owner(client, database, "second@example.in", "9876500011")
    rejected = other.post(f"/property-listings/{listing['id']}/request").json()["id"]
    assert seller.post("/project-requests/reject", json={"request_id": rejected}).json() == {"status": "rejected"}
    assert not hidden & set(other.get(by_reference).json())
    # Accepted: the address, pincode, phone and e-mail open for that buyer only.
    accepted = seller.post("/project-requests/accept", json={"request_id": sent.json()["id"]})
    assert accepted.json() == {"status": "accepted"}, accepted.text
    opened = buyer.get(by_reference).json()
    assert (opened["address"], opened["pincode"], opened["seller_phone"]) == (
        "4 Lake Road, Bengaluru",
        "560001",
        "9876500001",
    )
    assert opened["can_view_contact"] is True
    assert not hidden & set(other.get(by_reference).json())
    # The signed-out preview never shows them, accepted enquiry or not.
    assert not hidden & set(public(client, f"SE-{listing['reference_code']}").json())

    # The Buy cards follow the same rule: the pincode for the accepted buyer only; city
    # and state for everyone; never the street address or contact.
    def card(who: Person) -> dict[str, Any]:
        found = who.get("/property-listings/search", params={"city": "Bengaluru"})
        assert found.status_code == 200, found.text
        return next(row for row in found.json()["listings"] if row["id"] == listing["id"])

    assert card(buyer)["pincode"] == "560001"
    assert "pincode" not in card(other) and card(other)["city"] == "Bengaluru"
    for row in (card(buyer), card(other)):
        assert not {"address", "seller_phone", "seller_email"} & set(row)


def test_only_a_published_listing_for_sale_is_public(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    rental = listed(seller, listing_type="RENT")
    sold = listed(seller)
    seller.patch(f"/property-listings/{sold['id']}/status", json={"status": "SOLD"})
    under_offer = listed(seller)
    seller.patch(f"/property-listings/{under_offer['id']}/status", json={"status": "UNDER_OFFER"})
    assert public(client, f"SE-{rental['reference_code']}").status_code == 404
    assert public(client, f"SE-{sold['reference_code']}").status_code == 404
    assert public(client, f"SE-{under_offer['reference_code']}").status_code == 200
    # References that name nothing, or are not references at all.
    for reference in ("SE-000000000", "SE-ABC", "XX-" + sold["reference_code"], "SE-%27%20OR%201=1"):
        assert public(client, reference).status_code == 404, reference
    # A listing's UUID is not a reference (and is longer than one may be).
    assert public(client, sold["id"]).status_code == 422
    assert public(client, "S" * 21).status_code == 422
    assert client.get("/api/v1/property-listings/public/SE-ABC/photos/0").status_code == 404


def test_preview_photos_are_served_without_metadata(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    original = camera_photo()
    assert GPS_TAG in Image.open(io.BytesIO(original)).getexif()
    cover = upload(seller, original)
    gallery = upload(seller, original, "room.jpg")
    video = upload(seller, b"\x00\x00\x00\x18ftypmp42" + bytes(range(200)), "walk.mp4", "video/mp4")
    listing = listed(
        seller, cover_image_url=cover, video_url=video, image_urls=[gallery, cover, "https://elsewhere.example/x.jpg"]
    )
    reference = f"SE-{listing['reference_code']}"
    preview = public(client, reference).json()
    # The cover, then the gallery; no repeat, no video, no external address.
    assert preview["photos"] == [f"/property-listings/public/{reference}/photos/{n}" for n in (0, 1)]
    for path in preview["photos"]:
        answer = client.get(f"/api/v1{path}")
        assert answer.status_code == 200, answer.text
        assert answer.headers["content-type"] == "image/jpeg"
        assert answer.headers["cache-control"] == "public, max-age=300"
        served = Image.open(io.BytesIO(answer.content))
        assert served.size == (8, 6)
        assert not served.getexif() and b"PhoneMaker" not in answer.content
    assert client.get(f"/api/v1/property-listings/public/{reference}/photos/2").status_code == 404
    # The stored files themselves stay private.
    assert client.get(f"/api/v1{cover}").status_code == 401
    # Off the market: no photos either.
    seller.patch(f"/property-listings/{listing['id']}/status", json={"status": "WITHDRAWN"})
    assert client.get(f"/api/v1/property-listings/public/{reference}/photos/0").status_code == 404
