"""Get Owner Details: a buyer confirms their own mobile number and is shown the seller's.

The seller's phone is never on a list or a card (search_service.py); it leaves the
server only here, and only when:

* the caller is a House Owner or Builder (the router) on a published listing for sale
  that is not their own (anything else is 404, or 400 on their own listing);
* the number entered is a valid Indian mobile equal to the number on the caller's own
  account (the account's number, so a reveal is always tied to who asked);
* the caller is under the limits: REVEALS_PER_USER new listings per account per day and
  REVEALS_PER_ADDRESS per client address per hour. Asking again about a listing already
  revealed to them does not count against either.

Every reveal is recorded (property_contact_reveals: one row per listing and buyer, with a
count) and the seller is notified on the first one. Only the phone is returned, never the
e-mail or street address. Nothing here logs a phone number.
"""

import uuid
from typing import Any

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.display_names import public_name
from app.database.types import naive_utc_now
from app.modules.identity.models import User
from app.modules.identity.phone_verification_service import india_mobile
from app.modules.projects.notices import create_request_notification
from app.modules.property.contact_repository import PropertyContactRepository
from app.modules.property.models import (
    BUY_REFERENCE_PREFIX,
    PROPERTY_PUBLIC_STATUSES,
    SELL_REFERENCE_PREFIX,
    PropertyContactReveal,
)
from app.modules.property.service import LISTING_NOT_FOUND, is_for_sale
from app.modules.rate_limits import service as limits

USER_BUCKET = "property-contact:account"
ADDRESS_BUCKET = "property-contact:address"
REVEALS_PER_USER = 10
USER_WINDOW_SECONDS = 24 * 60 * 60
REVEALS_PER_ADDRESS = 30
ADDRESS_WINDOW_SECONDS = 60 * 60

OWN_LISTING = "This is your own property"
NO_ACCOUNT_PHONE = "Add your mobile number in Profile Settings first"
NOT_YOUR_NUMBER = "Enter the mobile number on your account"
TOO_MANY = "You have asked for many owner details. Please try again later."


class PropertyContactService:
    def __init__(self, database: Session, repository: PropertyContactRepository | None = None) -> None:
        self.database = database
        self.repository = repository or PropertyContactRepository(database)

    def reveal_owner_contact(
        self, listing_id: uuid.UUID, entered_phone: str, user: User, client_address: str | None
    ) -> dict[str, Any]:
        listing = self.repository.listing(listing_id)
        if not listing or listing.status not in PROPERTY_PUBLIC_STATUSES or not is_for_sale(listing):
            raise HTTPException(status_code=404, detail=LISTING_NOT_FOUND)
        if listing.seller_id == user.id:
            raise HTTPException(status_code=400, detail=OWN_LISTING)
        seller = self.repository.account(listing.seller_id)
        if seller is None or seller.deleted_at is not None:
            raise HTTPException(status_code=404, detail=LISTING_NOT_FOUND)

        if not (user.phone or "").strip():
            raise HTTPException(status_code=400, detail=NO_ACCOUNT_PHONE)
        confirmed = india_mobile(entered_phone)  # 422 when it is not an Indian mobile
        if confirmed != (user.phone or "").strip():
            raise HTTPException(status_code=400, detail=NOT_YOUR_NUMBER)

        existing = self.repository.reveal(listing.id, user.id)
        if existing is None:
            self.ensure_under_limits(user, client_address)

        now = naive_utc_now()
        if existing is None:
            self.repository.add(
                PropertyContactReveal(
                    listing_id=listing.id,
                    buyer_id=user.id,
                    seller_id=seller.id,
                    contact_phone=confirmed,
                    reveal_count=1,
                    last_revealed_at=now,
                )
            )
            buyer_name = public_name(user.name) or "A buyer"
            create_request_notification(
                self.database,
                seller.id,
                "Owner details viewed",
                f"{buyer_name} viewed your contact number for {listing.title} "
                f"({SELL_REFERENCE_PREFIX}{listing.reference_code}).",
                category="PROPERTY",
            )
        else:
            self.count_again(existing, confirmed)
        try:
            self.repository.commit()
        except IntegrityError:
            # The same buyer's first reveal committed in between: count this one on it.
            self.database.rollback()
            again = self.repository.reveal(listing.id, user.id)
            if again is None:
                raise
            self.count_again(again, confirmed)
            self.repository.commit()
        return {
            "listing_id": listing.id,
            "property_reference": f"{BUY_REFERENCE_PREFIX}{listing.reference_code}",
            "owner_name": public_name(seller.name) or None,
            "owner_phone": (seller.phone or "").strip() or None,
        }

    @staticmethod
    def count_again(reveal: PropertyContactReveal, confirmed: str) -> None:
        reveal.reveal_count += 1
        reveal.contact_phone = confirmed
        reveal.last_revealed_at = naive_utc_now()

    def ensure_under_limits(self, user: User, client_address: str | None) -> None:
        """Both limits are checked before either is counted, so a refusal costs nothing."""
        address = client_address or "unknown"
        over_user = limits.blocked(self.database, USER_BUCKET, str(user.id), REVEALS_PER_USER, USER_WINDOW_SECONDS)
        over_address = limits.blocked(
            self.database, ADDRESS_BUCKET, address, REVEALS_PER_ADDRESS, ADDRESS_WINDOW_SECONDS
        )
        if over_user or over_address:
            wait = max(
                limits.retry_after_seconds(self.database, USER_BUCKET, str(user.id), USER_WINDOW_SECONDS)
                if over_user
                else 0,
                limits.retry_after_seconds(self.database, ADDRESS_BUCKET, address, ADDRESS_WINDOW_SECONDS)
                if over_address
                else 0,
            )
            raise HTTPException(status_code=429, detail=TOO_MANY, headers={"Retry-After": str(wait)})
        limits.record(self.database, USER_BUCKET, str(user.id))
        limits.record(self.database, ADDRESS_BUCKET, address)
