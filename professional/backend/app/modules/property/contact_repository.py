"""Queries behind Get Owner Details (contact_service.py holds the rules)."""

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.identity.models import User
from app.modules.property.models import PropertyContactReveal, PropertyListing


class PropertyContactRepository:
    def __init__(self, database: Session) -> None:
        self.database = database

    def listing(self, listing_id: uuid.UUID) -> PropertyListing | None:
        listing = self.database.get(PropertyListing, listing_id)
        return listing if listing and listing.deleted_at is None else None

    def account(self, user_id: uuid.UUID) -> User | None:
        return self.database.get(User, user_id)

    def reveal(self, listing_id: uuid.UUID, buyer_id: uuid.UUID) -> PropertyContactReveal | None:
        return self.database.scalars(
            select(PropertyContactReveal).where(
                PropertyContactReveal.listing_id == listing_id, PropertyContactReveal.buyer_id == buyer_id
            )
        ).first()

    def add(self, reveal: PropertyContactReveal) -> None:
        self.database.add(reveal)

    def commit(self) -> None:
        self.database.commit()
