"""The Buy search: published listings for sale in any locality, never the caller's own.

    search(...)        a page of listing cards in one city and up to three localities
    localities(...)    suggestions while the buyer types, taken from those same listings

A card carries what the Buy tab shows and nothing more: no street address, no seller
phone or e-mail. A suggestion is locality-level only: the address parts that hold a
digit (house, flat or plot numbers) are never suggested, so typing cannot reveal a
seller's street address.
"""

import re
from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException

from app.modules.identity.models import User
from app.modules.property.models import BUY_REFERENCE_PREFIX, PropertyListing
from app.modules.property.search_repository import PropertySearchRepository

MAX_LOCALITIES = 3
PAGE_SIZE = 24
MAX_SUGGESTIONS = 8
SUGGESTION_SCAN = 200
MIN_QUERY_LENGTH = 2
LOCALITY_MAX_LENGTH = 80
TOO_MANY_LOCALITIES = f"Choose at most {MAX_LOCALITIES} localities"
# The BHK choices: an exact count, or "4+" for more than four.
BHK_CHOICES = {"1": 1, "2": 2, "3": 3, "4": 4}
BHK_MORE = "4+"
BAD_BHK = "Unknown BHK choice"
BAD_PRICE_RANGE = "The minimum price is above the maximum price"

ADDRESS_SPLIT = re.compile(r"[,\n;]+")
HAS_DIGIT = re.compile(r"\d")
WHITESPACE = re.compile(r"\s+")


def clean_text(value: str | None) -> str:
    return WHITESPACE.sub(" ", (value or "").strip())


def locality_parts(address: str | None, city: str | None, state: str | None) -> list[str]:
    """The parts of an address that name a place, not a door: no digits, not the city,
    state or country on their own."""
    skip = {clean_text(city).casefold(), clean_text(state).casefold(), "india", ""}
    parts: list[str] = []
    for raw in ADDRESS_SPLIT.split(address or ""):
        part = clean_text(raw)
        if len(part) < 3 or len(part) > LOCALITY_MAX_LENGTH or HAS_DIGIT.search(part):
            continue
        if part.casefold() in skip or part.casefold() in (existing.casefold() for existing in parts):
            continue
        parts.append(part)
    return parts


def place_label(*parts: str | None) -> str:
    return ", ".join(clean_text(part) for part in parts if clean_text(part))


def clean_localities(localities: list[str] | None) -> list[str]:
    cleaned: list[str] = []
    for raw in localities or []:
        locality = clean_text(raw)[:LOCALITY_MAX_LENGTH]
        if locality and locality.casefold() not in (existing.casefold() for existing in cleaned):
            cleaned.append(locality)
    if len(cleaned) > MAX_LOCALITIES:
        raise HTTPException(status_code=422, detail=TOO_MANY_LOCALITIES)
    return cleaned


def matched_locality(listing: PropertyListing, localities: list[str]) -> str | None:
    """The chip the listing matched, else the first place its address names."""
    address = (listing.address or "").casefold()
    for locality in localities:
        if locality.casefold() in address or locality == (listing.pincode or "").strip():
            return locality
    parts = locality_parts(listing.address, listing.city, listing.state)
    return parts[0] if parts else None


def search_card(listing: PropertyListing, localities: list[str]) -> dict[str, Any]:
    """One listing as a Buy card: no address, no seller contact, no seller id."""
    images = sorted(listing.images, key=lambda item: (item.sort_order, item.created_at, item.id))
    return {
        "id": listing.id,
        "property_reference": f"{BUY_REFERENCE_PREFIX}{listing.reference_code}",
        "title": listing.title,
        "property_type": listing.property_type,
        "listing_type": listing.listing_type,
        "status": listing.status,
        "locality": matched_locality(listing, localities),
        "city": listing.city,
        "state": listing.state,
        "pincode": listing.pincode,
        "country": listing.country,
        "price": float(listing.price or 0),
        "is_negotiable": listing.is_negotiable,
        "carpet_area": listing.carpet_area,
        "built_up_area": listing.built_up_area,
        "land_area": listing.land_area,
        "bedrooms": listing.bedrooms,
        "bathrooms": listing.bathrooms,
        "furnishing": listing.furnishing,
        "facing": listing.facing,
        "cover_image_url": listing.cover_image_url,
        "images": [{"id": image.id, "image_url": image.image_url} for image in images],
    }


@dataclass(frozen=True)
class SearchFilters:
    bhk: tuple[str, ...] = ()
    min_price: float | None = None
    max_price: float | None = None
    property_type: str | None = None
    furnishing: str | None = None
    facing: str | None = None
    sort: str = "newest"


def bedroom_choices(bhk: tuple[str, ...]) -> tuple[list[int], int | None]:
    """The exact counts chosen, and 4 when "4+" (more than four) is chosen."""
    exact: set[int] = set()
    above: int | None = None
    for raw in bhk:
        choice = raw.strip()
        if choice == BHK_MORE:
            above = 4
        elif choice in BHK_CHOICES:
            exact.add(BHK_CHOICES[choice])
        else:
            raise HTTPException(status_code=422, detail=BAD_BHK)
    return sorted(exact), above


class PropertySearchService:
    def __init__(self, repository: PropertySearchRepository) -> None:
        self.repository = repository

    def search(
        self,
        city: str | None,
        localities: list[str] | None,
        page: int,
        user: User,
        filters: SearchFilters | None = None,
    ) -> dict[str, Any]:
        chosen = filters or SearchFilters()
        wanted_city = clean_text(city)
        wanted = clean_localities(localities)
        exact, above = bedroom_choices(chosen.bhk)
        if chosen.min_price is not None and chosen.max_price is not None and chosen.min_price > chosen.max_price:
            raise HTTPException(status_code=422, detail=BAD_PRICE_RANGE)
        located = self.repository.matching_any(
            self.repository.in_city(self.repository.for_sale_to(user.id), wanted_city), wanted
        )
        statement = self.repository.filtered(
            located,
            bedrooms=exact,
            bedrooms_above=above,
            min_price=chosen.min_price,
            max_price=chosen.max_price,
            property_type=clean_text(chosen.property_type) or None,
            furnishing=clean_text(chosen.furnishing) or None,
            facing=clean_text(chosen.facing) or None,
        )
        total = self.repository.count(statement)
        listings = self.repository.page(statement, offset=(page - 1) * PAGE_SIZE, limit=PAGE_SIZE, sort=chosen.sort)
        cities: dict[str, str] = {}
        for value in self.repository.cities(user.id):
            cities.setdefault(clean_text(value).casefold(), clean_text(value))
        return {
            "listings": [search_card(listing, wanted) for listing in listings],
            "total": total,
            "page": page,
            "page_size": PAGE_SIZE,
            "cities": sorted(cities.values(), key=str.casefold),
        }

    def localities(self, city: str | None, text: str | None, user: User) -> list[dict[str, Any]]:
        typed = clean_text(text)
        if len(typed) < MIN_QUERY_LENGTH:
            return []
        wanted = typed.casefold()
        found: dict[tuple[str, str], tuple[bool, dict[str, Any]]] = {}

        def offer(locality: str, listing_city: str | None, label: str, pincode: str | None) -> None:
            key = (locality.casefold(), clean_text(listing_city).casefold())
            if key not in found:
                suggestion = {
                    "locality": locality,
                    "city": clean_text(listing_city) or None,
                    "pincode": pincode,
                    "label": label,
                }
                found[key] = (locality.casefold().startswith(wanted), suggestion)

        rows = self.repository.places_matching(user.id, clean_text(city), typed, SUGGESTION_SCAN)
        for address, listing_city, state, pincode in rows:
            code = clean_text(pincode)
            for part in locality_parts(address, listing_city, state):
                if wanted in part.casefold():
                    offer(part, listing_city, f"{place_label(part, listing_city, state)} {code}".strip(), code or None)
            if code and wanted in code.casefold():
                offer(code, listing_city, place_label(code, listing_city, state), code)
            if listing_city and wanted in clean_text(listing_city).casefold():
                offer(clean_text(listing_city), listing_city, place_label(listing_city, state), None)
        ranked = sorted(found.values(), key=lambda item: (not item[0], item[1]["label"].casefold()))
        return [suggestion for _starts, suggestion in ranked[:MAX_SUGGESTIONS]]
