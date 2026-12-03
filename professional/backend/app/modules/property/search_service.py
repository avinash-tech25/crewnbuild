"""The Buy search: published listings for sale in any locality, never the caller's own.

    search(...)        a page of listing cards in one city and up to three localities
    localities(...)    suggestions while the buyer types: places named by those listings
                       first, then India Post post offices in the chosen city's state

A city is matched under its usual spellings (city_names.py: Bangalore is Bengaluru). A
chosen locality may carry its pincode ("Madhapur|500081"); a listing matches it when its
pincode is that pincode or the name appears in its address or city.

A card carries what the Buy tab shows and nothing more: no street address, no seller
phone or e-mail, and the pincode only once a request between buyer and seller is
accepted (city and state always). A suggestion is locality-level only: the address parts that hold a
digit (house, flat or plot numbers) are never suggested, so typing cannot reveal a
seller's street address; India Post names with a digit are left out too. When India Post
is slow or down the listing suggestions are still returned (`india_post: "unavailable"`).
"""

import re
from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException

from app.integrations.india_post import post_office_search
from app.modules.identity.models import User
from app.modules.projects.people import accepted_request_between
from app.modules.property.city_names import canonical_city, city_districts, city_key, city_state
from app.modules.property.models import BUY_REFERENCE_PREFIX, PropertyListing
from app.modules.property.search_repository import PropertySearchRepository

MAX_LOCALITIES = 3
PAGE_SIZE = 24
MAX_SUGGESTIONS = 8
# Listing places first (up to MAX_SUGGESTIONS), then India Post up to this many in all.
MAX_ALL_SUGGESTIONS = 10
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
PINCODE = re.compile(r"\d{6}")

# A chosen locality: its name, and its pincode when the suggestion had one.
Locality = tuple[str, str | None]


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


def parse_locality(raw: str | None) -> Locality | None:
    """ "Madhapur|500081" -> ("Madhapur", "500081"); "Madhapur" -> ("Madhapur", None)."""
    text = raw or ""
    name, separator, code = text.rpartition("|")
    if not separator or not PINCODE.fullmatch(code.strip()):
        name, code = text, ""
    cleaned = clean_text(name)[:LOCALITY_MAX_LENGTH]
    return (cleaned, code.strip() or None) if cleaned else None


def clean_localities(localities: list[str] | None) -> list[Locality]:
    cleaned: list[Locality] = []
    for raw in localities or []:
        locality = parse_locality(raw)
        if locality and (locality[0].casefold(), locality[1]) not in {(n.casefold(), p) for n, p in cleaned}:
            cleaned.append(locality)
    if len(cleaned) > MAX_LOCALITIES:
        raise HTTPException(status_code=422, detail=TOO_MANY_LOCALITIES)
    return cleaned


def matched_locality(listing: PropertyListing, localities: list[Locality]) -> str | None:
    """The chip whose place the listing's address names; else the first place its own
    address names (a listing found by pincode alone shows its own branch: Manuu, not
    the chosen Gachibowli); else the chip whose pincode it shares."""
    address = (listing.address or "").casefold()
    listing_pincode = (listing.pincode or "").strip()
    for name, _pincode in localities:
        if name.casefold() in address or name == listing_pincode:
            return name
    parts = locality_parts(listing.address, listing.city, listing.state)
    if parts:
        return parts[0]
    return next((name for name, pincode in localities if pincode and pincode == listing_pincode), None)


def search_card(listing: PropertyListing, localities: list[Locality], show_pincode: bool = False) -> dict[str, Any]:
    """One listing as a Buy card: no address, no seller contact, no seller id; the
    pincode only with `show_pincode` (an accepted request between buyer and seller, the
    rule of the detail endpoint). City and state always."""
    images = sorted(listing.images, key=lambda item: (item.sort_order, item.created_at, item.id))
    card = {
        "id": listing.id,
        "property_reference": f"{BUY_REFERENCE_PREFIX}{listing.reference_code}",
        "title": listing.title,
        "property_type": listing.property_type,
        "listing_type": listing.listing_type,
        "status": listing.status,
        "locality": matched_locality(listing, localities),
        "city": listing.city,
        "state": listing.state,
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
    # Absent, not blank, until the buyer may see it (as on the detail endpoint).
    if show_pincode:
        card["pincode"] = listing.pincode
    return card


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


def post_office_suggestions(
    offices: list[dict[str, str]], city: str, state: str, taken: set[tuple[str, str]]
) -> list[tuple[bool, dict[str, Any]]]:
    """India Post offices as suggestions: in the city's state (when known), and in the
    city's own districts when any of them are; never a name with a digit, never a
    (name, pincode) already offered: the same name under another pincode is another place."""
    if state:
        offices = [office for office in offices if city_key(office["state"]) == city_key(state)]
    districts = city_districts(city)
    if districts:
        own = canonical_city(city).casefold()
        in_city = [
            office
            for office in offices
            if city_key(office["district"]) in districts or own in city_key(office["division"])
        ]
        if in_city:
            offices = in_city
    suggestions: list[tuple[bool, dict[str, Any]]] = []
    for office in offices:
        name = clean_text(office["name"])
        key = (name.casefold(), office["pincode"])
        if not name or HAS_DIGIT.search(name) or key in taken:
            continue
        taken.add(key)
        place_city = canonical_city(city) or office["district"]
        suggestions.append(
            (
                False,
                {
                    "locality": name,
                    "city": place_city or None,
                    "state": office["state"],
                    "pincode": office["pincode"],
                    "label": f"{place_label(name, office['district'], office['state'])} {office['pincode']}".strip(),
                    "source": "india_post",
                },
            )
        )
    return suggestions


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
        located = self.repository.located(self.repository.for_sale_to(user.id), wanted_city, wanted)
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
        # With places chosen, the newest order puts listings in the named place first.
        listings = self.repository.page(
            statement,
            offset=(page - 1) * PAGE_SIZE,
            limit=PAGE_SIZE,
            sort=chosen.sort,
            first=self.repository.named(wanted) if wanted else None,
        )
        cities: dict[str, str] = {}
        for value in self.repository.cities(user.id):
            cities.setdefault(clean_text(value).casefold(), clean_text(value))
        # The sellers on this page an accepted request links the buyer to (never the
        # buyer's own listings: the search leaves those out).
        sellers = {listing.seller_id for listing in listings}
        linked = {
            seller_id for seller_id in sellers if accepted_request_between(self.repository.database, user.id, seller_id)
        }
        return {
            "listings": [search_card(listing, wanted, listing.seller_id in linked) for listing in listings],
            "total": total,
            "page": page,
            "page_size": PAGE_SIZE,
            "cities": sorted(cities.values(), key=str.casefold),
        }

    def localities(self, city: str | None, text: str | None, user: User) -> dict[str, Any]:
        """{"suggestions": [...], "india_post": "ok" | "unavailable" | "skipped"}: places
        named by listings for sale first, then India Post post offices."""
        typed = clean_text(text)
        if len(typed) < MIN_QUERY_LENGTH:
            return {"suggestions": [], "india_post": "skipped"}
        wanted = typed.casefold()
        chosen_city = clean_text(city)
        found: dict[tuple[str, str], tuple[bool, dict[str, Any]]] = {}

        def offer(locality: str, listing_city: str | None, state: str | None, label: str, pincode: str | None) -> None:
            key = (locality.casefold(), canonical_city(listing_city).casefold())
            if key not in found:
                suggestion = {
                    "locality": locality,
                    "city": canonical_city(listing_city) or None,
                    "state": clean_text(state) or None,
                    "pincode": pincode,
                    "label": label,
                    "source": "listing",
                }
                found[key] = (locality.casefold().startswith(wanted), suggestion)

        rows = self.repository.places_matching(user.id, chosen_city, typed, SUGGESTION_SCAN)
        for address, listing_city, state, pincode in rows:
            code = clean_text(pincode)
            for part in locality_parts(address, listing_city, state):
                if wanted in part.casefold():
                    label = f"{place_label(part, listing_city, state)} {code}".strip()
                    offer(part, listing_city, state, label, code or None)
            if code and wanted in code.casefold():
                offer(code, listing_city, state, place_label(code, listing_city, state), code)
            if listing_city and wanted in clean_text(listing_city).casefold():
                offer(clean_text(listing_city), listing_city, state, place_label(listing_city, state), None)
        ranked = sorted(found.values(), key=lambda item: (not item[0], item[1]["label"].casefold()))
        suggestions = [suggestion for _starts, suggestion in ranked[:MAX_SUGGESTIONS]]

        offices = post_office_search.find_post_offices(typed)
        if offices is None:
            return {"suggestions": suggestions, "india_post": "unavailable"}
        state = city_state(chosen_city) or (self.repository.state_of_city(user.id, chosen_city) if chosen_city else "")
        taken = {(suggestion["locality"].casefold(), suggestion["pincode"] or "") for suggestion in suggestions}
        extra = post_office_suggestions(offices, chosen_city, state, taken)
        extra.sort(
            key=lambda item: (not item[1]["locality"].casefold().startswith(wanted), item[1]["label"].casefold())
        )
        room = max(0, MAX_ALL_SUGGESTIONS - len(suggestions))
        suggestions.extend(suggestion for _starts, suggestion in extra[:room])
        return {"suggestions": suggestions, "india_post": "ok"}
