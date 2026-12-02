"""Queries behind the Buy search (search_service.py holds the rules): published listings
for sale that are not the caller's own, in any locality."""

import uuid
from collections.abc import Sequence
from typing import Any

from sqlalchemy import ColumnElement, Select, and_, asc, case, desc, func, or_, select
from sqlalchemy.orm import Session, selectinload

from app.modules.property.city_names import city_keys, city_state, other_city_keys
from app.modules.property.models import LISTING_TYPE_SALE, PROPERTY_PUBLIC_STATUSES, PropertyListing

# A query over listings (its row type is left open: the count and column reads reshape it).
ListingQuery = Select[Any]


def like_pattern(text: str) -> str:
    """`%text%` with % and _ taken literally."""
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def normalised(column: Any) -> ColumnElement[str]:
    return func.lower(func.trim(column))


def loose_key(column: Any) -> ColumnElement[str]:
    """The column as city_names.city_key reads a name: dots as spaces, single spaces, lower case."""
    return func.lower(func.trim(func.regexp_replace(func.replace(column, ".", " "), r"\s+", " ", "g")))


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
    def city_clause(city: str | None) -> ColumnElement[bool] | None:
        """The listing's city is this city under any name it goes by: its other
        spellings (Bangalore is Bengaluru) and its India Post area names (K.V.Rangareddy
        and "Hyderabad City" are Hyderabad). None when no city is chosen."""
        keys = city_keys(city)
        return loose_key(PropertyListing.city).in_(keys) if keys else None

    @classmethod
    def in_city(cls, statement: ListingQuery, city: str | None) -> ListingQuery:
        clause = cls.city_clause(city)
        return statement if clause is None else statement.where(clause)

    @staticmethod
    def named(localities: Sequence[tuple[str, str | None]]) -> ColumnElement[bool]:
        """A chip's name appears in the listing's address or city, or is its pincode."""
        names: list[ColumnElement[bool]] = []
        for name, _pincode in localities:
            pattern = like_pattern(name)
            names.append(PropertyListing.address.ilike(pattern, escape="\\"))
            names.append(PropertyListing.city.ilike(pattern, escape="\\"))
            names.append(func.trim(PropertyListing.pincode) == name)
        return or_(*names)

    @classmethod
    def located(
        cls, statement: ListingQuery, city: str | None, localities: Sequence[tuple[str, str | None]]
    ) -> ListingQuery:
        """In the city and matching at least one locality chip, where a chip matches:

        - by name (any chip): the name appears in the address or city, or is the
          pincode; the listing must be in the chosen city;
        - by pincode (a chip that carries one): the listing's pincode is the chip's,
          whatever its city field says, so long as it is not another known city and,
          when the chosen city's state is known, the listing is in that state.

        No chips: the city alone."""
        in_place = cls.city_clause(city)
        if not localities:
            return statement if in_place is None else statement.where(in_place)
        named = cls.named(localities)
        by_name = named if in_place is None else and_(in_place, named)
        pincodes = sorted({pincode for _name, pincode in localities if pincode})
        if not pincodes:
            return statement.where(by_name)
        by_pincode: ColumnElement[bool] = func.trim(PropertyListing.pincode).in_(pincodes)
        if in_place is not None:
            not_elsewhere: ColumnElement[bool] = loose_key(PropertyListing.city).not_in(other_city_keys(city))
            state = city_state(city)
            if state:
                not_elsewhere = and_(
                    not_elsewhere, normalised(func.coalesce(PropertyListing.state, "")) == state.lower()
                )
            by_pincode = and_(by_pincode, or_(in_place, not_elsewhere))
        return statement.where(or_(by_name, by_pincode))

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

    def page(
        self,
        statement: ListingQuery,
        offset: int,
        limit: int,
        sort: str = "newest",
        first: ColumnElement[bool] | None = None,
    ) -> Sequence[PropertyListing]:
        """A page in the chosen order. With `first` (the newest order only), listings
        it holds for come before the rest: a chip's place named before a pincode-only match."""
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
        elif first is not None:
            order = (case((first, 0), else_=1), *newest)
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
