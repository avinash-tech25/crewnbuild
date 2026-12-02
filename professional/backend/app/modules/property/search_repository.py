"""Queries behind the Buy search (search_service.py holds the rules): published listings
for sale that are not the caller's own, in any locality."""

import uuid
from collections.abc import Sequence
from typing import Any

from sqlalchemy import ColumnElement, Select, and_, asc, desc, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.modules.property.city_names import city_spellings
from app.modules.property.models import LISTING_TYPE_SALE, PROPERTY_PUBLIC_STATUSES, PropertyListing

# A query over listings (its row type is left open: the count and column reads reshape it).
ListingQuery = Select[Any]


def like_pattern(text: str) -> str:
    """`%text%` with % and _ taken literally."""
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def normalised(column: Any) -> ColumnElement[str]:
    return func.lower(func.trim(column))


class PropertySearchRepository:
    def __init__(self, database: Session) -> None:
        self.database = database

    def for_sale_to(self, viewer_id: uuid.UUID) -> ListingQuery:
        """Published, for sale, not archived and not the viewer's own."""
        return select(PropertyListing).where(
            PropertyListing.status.in_(PROPERTY_PUBLIC_STATUSES),
            func.upper(func.trim(PropertyListing.listing_type)) == LISTING_TYPE_SALE,
            PropertyListing.deleted_at.is_(None),
            PropertyListing.seller_id != viewer_id,
        )

    @staticmethod
    def in_city(statement: ListingQuery, city: str | None) -> ListingQuery:
        """The city under any of its usual spellings (Bangalore is Bengaluru)."""
        spellings = city_spellings(city)
        if spellings:
            statement = statement.where(normalised(PropertyListing.city).in_(spellings))
        return statement

    @staticmethod
    def matching_any(statement: ListingQuery, localities: Sequence[tuple[str, str | None]]) -> ListingQuery:
        """At least one locality (name, pincode) matches: its name appears in the address
        or city, or is the pincode, or its own pincode is the listing's."""
        if not localities:
            return statement
        clauses: list[ColumnElement[bool]] = []
        for name, pincode in localities:
            pattern = like_pattern(name)
            clauses.append(PropertyListing.address.ilike(pattern, escape="\\"))
            clauses.append(PropertyListing.city.ilike(pattern, escape="\\"))
            clauses.append(func.trim(PropertyListing.pincode) == name)
            if pincode:
                clauses.append(func.trim(PropertyListing.pincode) == pincode)
        return statement.where(or_(*clauses))

    @staticmethod
    def filtered(
        statement: ListingQuery,
        *,
        bedrooms: Sequence[int] = (),
        bedrooms_above: int | None = None,
        min_price: float | None = None,
        max_price: float | None = None,
        property_type: str | None = None,
        furnishing: str | None = None,
        facing: str | None = None,
    ) -> ListingQuery:
        """The Buy filters. Bedrooms match exactly, or above `bedrooms_above` (the "4+"
        choice); a plot has no BHK, so any bedroom choice leaves plots out."""
        if bedrooms or bedrooms_above is not None:
            counts: list[ColumnElement[bool]] = []
            if bedrooms:
                counts.append(PropertyListing.bedrooms.in_(list(bedrooms)))
            if bedrooms_above is not None:
                counts.append(PropertyListing.bedrooms > bedrooms_above)
            statement = statement.where(and_(or_(*counts), PropertyListing.property_type != "PLOT"))
        if min_price is not None:
            statement = statement.where(PropertyListing.price >= min_price)
        if max_price is not None:
            statement = statement.where(PropertyListing.price <= max_price)
        if property_type:
            statement = statement.where(PropertyListing.property_type == property_type)
        if furnishing:
            statement = statement.where(PropertyListing.furnishing == furnishing)
        if facing:
            statement = statement.where(PropertyListing.facing == facing)
        return statement

    def state_of_city(self, viewer_id: uuid.UUID, city: str) -> str:
        """The state most listings for sale in this city name, for a city the city
        table does not know ("" when none)."""
        statement = (
            self.in_city(self.for_sale_to(viewer_id), city)
            .where(PropertyListing.state.is_not(None))
            .with_only_columns(PropertyListing.state)
            .group_by(PropertyListing.state)
            .order_by(desc(func.count()), PropertyListing.state)
            .limit(1)
        )
        return (self.database.scalar(statement) or "").strip()

    def cities(self, viewer_id: uuid.UUID) -> list[str]:
        statement = self.for_sale_to(viewer_id).with_only_columns(PropertyListing.city).distinct()
        return [value for value in self.database.scalars(statement) if value]

    def count(self, statement: ListingQuery) -> int:
        counted = statement.with_only_columns(func.count(PropertyListing.id)).order_by(None)
        return int(self.database.scalar(counted) or 0)

    def page(self, statement: ListingQuery, offset: int, limit: int, sort: str = "newest") -> Sequence[PropertyListing]:
        newest: tuple[Any, ...] = (
            desc(PropertyListing.listed_at),
            desc(PropertyListing.created_at),
            desc(PropertyListing.id),
        )
        order: tuple[Any, ...]
        if sort == "price_asc":
            order = (asc(PropertyListing.price), *newest)
        elif sort == "price_desc":
            order = (desc(PropertyListing.price), *newest)
        else:
            order = newest
        return self.database.scalars(
            statement.options(selectinload(PropertyListing.images)).order_by(*order).offset(offset).limit(limit)
        ).all()

    def places_matching(
        self, viewer_id: uuid.UUID, city: str | None, text: str, limit: int
    ) -> Sequence[tuple[str, str | None, str | None, str]]:
        """(address, city, state, pincode) of listings whose address, city or pincode
        contains the text; the service turns them into locality suggestions."""
        pattern = like_pattern(text)
        statement = self.in_city(self.for_sale_to(viewer_id), city).where(
            or_(
                PropertyListing.address.ilike(pattern, escape="\\"),
                PropertyListing.city.ilike(pattern, escape="\\"),
                PropertyListing.pincode.ilike(pattern, escape="\\"),
            )
        )
        rows = self.database.execute(
            statement.with_only_columns(
                PropertyListing.address, PropertyListing.city, PropertyListing.state, PropertyListing.pincode
            )
            .order_by(desc(PropertyListing.listed_at), desc(PropertyListing.id))
            .limit(limit)
        ).all()
        return [(row[0], row[1], row[2], row[3]) for row in rows]
