"""The Buy search (search_service.py): listings for sale in every locality, never the
caller's own, never a draft, a rental or an archived one; cards without the street
address or seller contact; locality suggestions without house numbers; who may call
it (House Owner and Builder; 401 without a session, 403 for any other role)."""

from typing import Any

import pytest
from conftest import ClientFactory
from fastapi.testclient import TestClient
from files.test_files import FakeStorage
from identity.helpers import FakeEmailSender
from projects.helpers import Person, builder, engineer, owner, person
from projects.test_projects import detail
from sqlalchemy.orm import Session
from support.test_support import build

from app.modules.identity.models import ROLE_SUPPLIER
from app.modules.property.search_service import locality_parts

MADHAPUR = {"title": "2 BHK flat", "description": "Near the metro.", "property_type": "APARTMENT",
            "listing_type": "SALE", "address": "Flat 12B, Sunrise Towers, Madhapur, Hyderabad, Telangana",
            "pincode": "500081", "price": 7500000, "bedrooms": 2, "bathrooms": 2, "built_up_area": 1150,
            "city": "Hyderabad", "state": "Telangana"}  # fmt: skip
KONDAPUR = {**MADHAPUR, "title": "3 BHK villa", "address": "Plot 7, Kondapur, Hyderabad", "pincode": "500084"}
INDIRANAGAR = {**MADHAPUR, "title": "Indiranagar house", "address": "4 Lake Road, Indiranagar, Bengaluru",
               "pincode": "560038", "city": "Bengaluru", "state": "Karnataka"}  # fmt: skip
CONTACT_KEYS = {"seller_phone", "seller_email", "address", "seller_id", "seller_name", "description"}


@pytest.fixture
def client(make_client: ClientFactory) -> TestClient:
    return build(make_client, FakeEmailSender(), FakeStorage())


def listed(seller: Person, details: dict[str, Any], **changes: Any) -> dict[str, Any]:
    created = seller.post("/property-listings", json={**details, **changes})
    assert created.status_code == 200, created.text
    published = seller.patch(f"/property-listings/{created.json()['id']}/status", json={"status": "LISTED"})
    assert published.status_code == 200, published.text
    return published.json()


def search(who: Person, **params: Any) -> Any:
    return who.get("/property-listings/search", params=params)


def titles(answer: Any) -> list[str]:
    assert answer.status_code == 200, answer.text
    return sorted(card["title"] for card in answer.json()["listings"])


def test_only_owners_and_builders_reach_the_search(client: TestClient, database: Session) -> None:
    others = (engineer(client, database), person(client, database, "supplier@example.in", "9876500004", ROLE_SUPPLIER))
    for path in ("/property-listings/search", "/property-listings/localities"):
        assert client.get(f"/api/v1{path}").status_code == 401
        for other in others:
            refused = other.get(path, params={"q": "mad"})
            assert (refused.status_code, detail(refused)) == (403, "ROLE_NOT_ALLOWED"), path
    assert search(owner(client, database)).status_code == 200
    assert search(builder(client, database)).status_code == 200


def test_search_spans_every_locality_and_shows_only_others_listings_for_sale(
    client: TestClient, database: Session
) -> None:
    seller = owner(client, database)
    flat = listed(seller, MADHAPUR)
    listed(seller, KONDAPUR)
    listed(seller, INDIRANAGAR)
    listed(seller, MADHAPUR, title="Flat to let", listing_type="RENT")
    seller.post("/property-listings", json={**MADHAPUR, "title": "Draft flat"})
    gone = listed(seller, MADHAPUR, title="Archived flat")
    assert seller.delete(f"/property-listings/{gone['id']}").json() == {"deleted": True}
    sold = listed(seller, MADHAPUR, title="Sold flat")
    assert seller.patch(f"/property-listings/{sold['id']}/status", json={"status": "SOLD"}).status_code == 200
    offer = listed(seller, MADHAPUR, title="Under offer flat")
    assert seller.patch(f"/property-listings/{offer['id']}/status", json={"status": "UNDER_OFFER"}).status_code == 200

    # A buyer in Delhi (pincode 110001) sees Hyderabad and Bengaluru alike.
    buyer = builder(client, database)
    buyer.user.pincode = "110001"
    database.commit()
    everything = search(buyer)
    assert titles(everything) == ["2 BHK flat", "3 BHK villa", "Indiranagar house", "Under offer flat"]
    assert everything.json()["cities"] == ["Bengaluru", "Hyderabad"]
    assert (everything.json()["total"], everything.json()["page"], everything.json()["page_size"]) == (4, 1, 24)
    assert search(seller).json()["listings"] == []  # never one's own

    assert titles(search(buyer, city="hyderabad")) == ["2 BHK flat", "3 BHK villa", "Under offer flat"]
    assert titles(search(buyer, city="Hyderabad", localities=["madhapur"])) == ["2 BHK flat", "Under offer flat"]
    assert titles(search(buyer, city="Hyderabad", localities=["Kondapur", "Madhapur"])) == [
        "2 BHK flat", "3 BHK villa", "Under offer flat",
    ]  # fmt: skip
    assert titles(search(buyer, localities=["500084"])) == ["3 BHK villa"]
    assert titles(search(buyer, city="Bengaluru", localities=["Madhapur"])) == []
    assert titles(search(buyer, localities=["100%_"])) == []  # % and _ are literal
    too_many = search(buyer, localities=["a", "b", "c", "d"])
    assert (too_many.status_code, detail(too_many)) == (422, "Choose at most 3 localities")
    assert search(buyer, page=0).status_code == 422
    assert search(buyer, page=2).json()["listings"] == []

    card = next(row for row in search(buyer, localities=["Madhapur"]).json()["listings"] if row["id"] == flat["id"])
    assert not CONTACT_KEYS & set(card)
    assert card["locality"] == "Madhapur" and card["property_reference"].startswith("BY-")
    assert (card["city"], card["pincode"], card["price"], card["bedrooms"], card["bathrooms"]) == (
        "Hyderabad", "500081", 7500000.0, 2, 2,
    )  # fmt: skip
    assert "9876500001" not in everything.text and "Sunrise Towers, Madhapur" not in everything.text


def test_suggestions_name_places_never_a_door(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    listed(seller, MADHAPUR)
    listed(seller, KONDAPUR)
    listed(seller, INDIRANAGAR)
    listed(seller, MADHAPUR, title="Secret rental", listing_type="RENT", address="Hidden Lane, Madhavaram, Hyderabad")
    buyer = owner(client, database, "buyer@example.in", "9876500009")

    def suggest(**params: Any) -> list[dict[str, Any]]:
        answer = buyer.get("/property-listings/localities", params=params)
        assert answer.status_code == 200, answer.text
        return answer.json()

    assert suggest(q="m") == []  # too short
    madh = suggest(q="madh")
    assert [row["locality"] for row in madh] == ["Madhapur"]  # the rental's Madhavaram is not offered
    assert madh[0] == {"locality": "Madhapur", "city": "Hyderabad", "pincode": "500081",
                       "label": "Madhapur, Hyderabad, Telangana 500081"}  # fmt: skip
    assert suggest(q="madh", city="Bengaluru") == []
    assert [row["locality"] for row in suggest(q="5000")] == ["500081", "500084"]
    assert [row["locality"] for row in suggest(q="hyder")] == ["Hyderabad"]
    assert [row["locality"] for row in suggest(q="sunrise")] == ["Sunrise Towers"]
    # House, flat and plot numbers are never offered, whatever is typed.
    assert suggest(q="12B") == [] and suggest(q="Plot 7") == [] and suggest(q="Lake Road") == []
    assert (
        owner(client, database, "x@example.in", "9876500012")
        .get("/property-listings/localities", params={"q": "x" * 61})
        .status_code
        == 422
    )
    # One's own listings are never suggested either.
    assert seller.get("/property-listings/localities", params={"q": "madh"}).json() == []


def test_locality_parts_drop_numbers_and_the_city() -> None:
    assert locality_parts("Flat 12B, Sunrise Towers, Madhapur, Hyderabad, Telangana", "Hyderabad", "Telangana") == [
        "Sunrise Towers",
        "Madhapur",
    ]
    assert locality_parts("H.No 4-56\nGachibowli; India", "Hyderabad", None) == ["Gachibowli"]
    assert locality_parts("", None, None) == []


def test_filters_and_sort(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    listed(seller, MADHAPUR, title="One", bedrooms=1, price=3000000, furnishing="UNFURNISHED", facing="EAST")
    listed(seller, MADHAPUR, title="Two", bedrooms=2, price=5000000, furnishing="FULLY_FURNISHED")
    four = listed(seller, MADHAPUR, title="Four", bedrooms=4, price=9000000, property_type="VILLA", facing="NORTH")
    listed(seller, MADHAPUR, title="Six", bedrooms=6, price=20000000, property_type="VILLA")
    listed(seller, MADHAPUR, title="Plot", bedrooms=0, price=4000000, property_type="PLOT")
    buyer = owner(client, database, "buyer@example.in", "9876500009")

    def found(**params: Any) -> list[str]:
        answer = search(buyer, **params)
        assert answer.status_code == 200, answer.text
        return [card["title"] for card in answer.json()["listings"]]

    assert sorted(found(bhk=["2"])) == ["Two"]
    assert sorted(found(bhk=["1", "4"])) == ["Four", "One"]
    assert sorted(found(bhk=["4+"])) == ["Six"]  # more than four
    assert sorted(found(bhk=["4", "4+"])) == ["Four", "Six"]
    assert "Plot" not in found(bhk=["1", "2", "3", "4", "4+"])
    assert sorted(found(min_price=4000000, max_price=9000000)) == ["Four", "Plot", "Two"]
    assert sorted(found(property_type="VILLA")) == ["Four", "Six"]
    assert found(furnishing="FULLY_FURNISHED") == ["Two"]
    assert found(facing="EAST") == ["One"]
    assert sorted(found(property_type="VILLA", bhk=["4"], max_price=10000000)) == ["Four"]

    assert found(sort="price_asc") == ["One", "Plot", "Two", "Four", "Six"]
    assert found(sort="price_desc") == ["Six", "Four", "Two", "Plot", "One"]
    newest = found()
    assert newest[0] == "Plot" and set(newest) == {"One", "Two", "Four", "Six", "Plot"}
    counted = search(buyer, bhk=["4", "4+"]).json()
    assert counted["total"] == 2
    card = next(row for row in counted["listings"] if row["title"] == "Four")
    assert (card["facing"], card["property_type"], card["id"]) == ("NORTH", "VILLA", four["id"])

    for bad in ({"bhk": ["5"]}, {"bhk": ["x"]}, {"sort": "cheapest"}, {"min_price": -1}, {"max_price": "NaN"}):
        assert search(buyer, **bad).status_code == 422, bad
    reversed_range = search(buyer, min_price=9, max_price=1)
    assert (reversed_range.status_code, detail(reversed_range)) == (
        422, "The minimum price is above the maximum price",
    )  # fmt: skip
