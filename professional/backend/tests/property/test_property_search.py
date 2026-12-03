"""The Buy search (search_service.py): listings for sale in every locality, never the
caller's own, never a draft, a rental or an archived one; cards without the street
address or seller contact; locality suggestions without house numbers, from listings
and then India Post (always faked here, never called); a city under its other spellings;
a chip's pincode; who may call it (House Owner and Builder; 401 without a session, 403
for any other role)."""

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

from app.integrations.india_post import post_office_search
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


class FakeIndiaPost:
    """Stands in for find_post_offices: offices by typed text, or None while `down`."""

    def __init__(self) -> None:
        self.offices: dict[str, list[dict[str, str]]] = {}
        self.down = False
        self.asked: list[str] = []

    def __call__(self, text: str | None) -> list[dict[str, str]] | None:
        self.asked.append(text or "")
        if self.down:
            return None
        return self.offices.get((text or "").strip().casefold(), [])


@pytest.fixture(autouse=True)
def india_post(monkeypatch: pytest.MonkeyPatch) -> FakeIndiaPost:
    fake = FakeIndiaPost()
    monkeypatch.setattr(post_office_search, "find_post_offices", fake)
    return fake


def office(name: str, district: str, state: str, pincode: str, division: str = "") -> dict[str, str]:
    return {"name": name, "district": district, "division": division, "state": state, "pincode": pincode}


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
    # No pincode on a card until a request between buyer and seller is accepted.
    assert "pincode" not in card
    assert (card["city"], card["state"], card["price"], card["bedrooms"], card["bathrooms"]) == (
        "Hyderabad", "Telangana", 7500000.0, 2, 2,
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
        return answer.json()["suggestions"]

    assert suggest(q="m") == []  # too short
    madh = suggest(q="madh")
    assert [row["locality"] for row in madh] == ["Madhapur"]  # the rental's Madhavaram is not offered
    assert madh[0] == {"locality": "Madhapur", "city": "Hyderabad", "state": "Telangana", "pincode": "500081",
                       "label": "Madhapur, Hyderabad, Telangana 500081", "source": "listing"}  # fmt: skip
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
    assert seller.get("/property-listings/localities", params={"q": "madh"}).json()["suggestions"] == []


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


def test_a_city_is_matched_under_its_other_spellings(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    listed(seller, INDIRANAGAR, city="Bangalore")
    listed(seller, MADHAPUR, title="Vizag flat", address="MVP Colony, Visakhapatnam", city="Visakhapatnam",
           state="Andhra Pradesh", pincode="530017")  # fmt: skip
    buyer = owner(client, database, "buyer@example.in", "9876500009")
    for spelling in ("Bengaluru", "bangalore", "BENGALURU", " Bengalooru "):
        assert titles(search(buyer, city=spelling)) == ["Indiranagar house"], spelling
    assert titles(search(buyer, city="Vizag")) == ["Vizag flat"]
    assert titles(search(buyer, city="Hyderabad")) == []
    mvp = buyer.get("/property-listings/localities", params={"q": "mvp", "city": "Vizag"}).json()["suggestions"]
    assert [(row["locality"], row["city"]) for row in mvp] == [("MVP Colony", "Visakhapatnam")]


def test_a_chip_with_a_pincode_finds_the_listings_in_that_pincode(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    listed(seller, KONDAPUR)  # pincode 500084; its address never says Kothaguda
    listed(seller, MADHAPUR)
    buyer = owner(client, database, "buyer@example.in", "9876500009")
    assert titles(search(buyer, localities=["Kothaguda"])) == []
    found = search(buyer, city="Hyderabad", localities=["Kothaguda|500084"])
    # The card shows the listing's own place, found by the shared pincode.
    assert titles(found) == ["3 BHK villa"] and found.json()["listings"][0]["locality"] == "Kondapur"
    # By name or by pincode, each chip on its own.
    assert titles(search(buyer, localities=["Kothaguda|500084", "Madhapur"])) == ["2 BHK flat", "3 BHK villa"]
    # Something that is not a pincode after the bar is part of the name.
    assert titles(search(buyer, localities=["Kondapur|abc"])) == []
    assert search(buyer, localities=["a|500001", "b|500002", "c|500003", "d|500004"]).status_code == 422


def test_india_post_adds_places_with_no_listing_yet(
    client: TestClient, database: Session, india_post: FakeIndiaPost
) -> None:
    seller = owner(client, database)
    listed(seller, MADHAPUR)
    buyer = owner(client, database, "buyer@example.in", "9876500009")
    india_post.offices["madh"] = [
        office("Madhapur", "K.V.Rangareddy", "Telangana", "500081"),  # already offered by a listing
        office("Madhura Nagar", "Hyderabad", "Telangana", "500038", "Hyderabad City"),
        office("Madhavaram", "Tiruvallur", "Tamil Nadu", "600060"),  # another state
        office("Madhapur 2", "Hyderabad", "Telangana", "500081"),  # a number in the name
    ]

    def suggest(**params: Any) -> dict[str, Any]:
        answer = buyer.get("/property-listings/localities", params=params)
        assert answer.status_code == 200, answer.text
        return answer.json()

    found = suggest(q="madh", city="Hyderabad")
    assert found["india_post"] == "ok"
    assert [(row["locality"], row["source"]) for row in found["suggestions"]] == [
        ("Madhapur", "listing"), ("Madhura Nagar", "india_post"),
    ]  # fmt: skip
    assert found["suggestions"][1] == {
        "locality": "Madhura Nagar", "city": "Hyderabad", "state": "Telangana", "pincode": "500038",
        "label": "Madhura Nagar, Hyderabad, Telangana 500038", "source": "india_post",
    }  # fmt: skip
    # No city chosen: every state, still once each and never with a number.
    assert [row["locality"] for row in suggest(q="madh")["suggestions"]] == ["Madhapur", "Madhavaram", "Madhura Nagar"]

    # A city with no listings at all still gets places, in its own districts when any match.
    india_post.offices["hanam"] = [
        office("Hanamkonda", "Hanumakonda", "Telangana", "506001"),
        office("Hanamsagar", "Koppal", "Karnataka", "583281"),
        office("Hanamapur", "Nirmal", "Telangana", "504106"),
    ]
    assert [row["locality"] for row in suggest(q="hanam", city="Warangal")["suggestions"]] == ["Hanamkonda"]
    # A city the table does not know takes its state from its listings.
    listed(seller, MADHAPUR, title="Tirupati house", address="Tiruchanur Road, Tirupati", city="Tirupati",
           state="Andhra Pradesh", pincode="517501")  # fmt: skip
    india_post.offices["tiru"] = [
        office("Tirumala", "Tirupati", "Andhra Pradesh", "517504"),
        office("Tiruvottiyur", "Tiruvallur", "Tamil Nadu", "600019"),
    ]
    assert [row["locality"] for row in suggest(q="tiru", city="Tirupati")["suggestions"]] == [
        "Tiruchanur Road", "Tirupati", "Tirumala",  # the listing places, then India Post
    ]  # fmt: skip


def test_suggestions_still_come_when_india_post_is_down(
    client: TestClient, database: Session, india_post: FakeIndiaPost
) -> None:
    seller = owner(client, database)
    listed(seller, MADHAPUR)
    buyer = owner(client, database, "buyer@example.in", "9876500009")
    india_post.down = True
    answer = buyer.get("/property-listings/localities", params={"q": "madh", "city": "Hyderabad"})
    assert answer.status_code == 200
    assert answer.json()["india_post"] == "unavailable"
    assert [row["locality"] for row in answer.json()["suggestions"]] == ["Madhapur"]
    # Too short to ask anyone.
    assert buyer.get("/property-listings/localities", params={"q": "m"}).json() == {
        "suggestions": [], "india_post": "skipped",
    }  # fmt: skip


GACHIBOWLI = {**MADHAPUR, "title": "Gachibowli flat", "pincode": "500032", "city": "Hyderabad City",
              "address": "Gachibowli, K.V.Rangareddy, Telangana, Hyderabad City, Telangana"}  # fmt: skip


def test_a_pincode_chip_finds_its_listings_whatever_their_city_field_says(
    client: TestClient, database: Session
) -> None:
    seller = owner(client, database)
    listed(seller, GACHIBOWLI)  # the City field holds India Post's division
    listed(seller, GACHIBOWLI, title="Rangareddy flat", city="K.V. Rangareddy")
    listed(seller, GACHIBOWLI, title="Serilingampally flat", city="Serilingampally",
           address="Plot 9, Serilingampally, Telangana")  # fmt: skip
    # The same pincode typed into a listing in another city.
    listed(seller, GACHIBOWLI, title="Chennai flat", city="Chennai", state="Tamil Nadu",
           address="Gachibowli Street, Chennai")  # fmt: skip
    listed(seller, GACHIBOWLI, title="Warangal flat", city="Warangal", address="Hanamkonda, Warangal")
    buyer = owner(client, database, "buyer@example.in", "9876500009")

    # The reported case: city Hyderabad, chip Gachibowli|500032.
    assert titles(search(buyer, city="Hyderabad", localities=["Gachibowli|500032"])) == [
        "Gachibowli flat", "Rangareddy flat", "Serilingampally flat",
    ]  # fmt: skip
    # India Post district and division names are read as Hyderabad, chips or not.
    assert titles(search(buyer, city="Hyderabad")) == ["Gachibowli flat", "Rangareddy flat"]
    # A name-only chip still keeps to the city.
    assert titles(search(buyer, city="Hyderabad", localities=["Gachibowli"])) == ["Gachibowli flat", "Rangareddy flat"]
    assert titles(search(buyer, city="Chennai", localities=["Gachibowli"])) == ["Chennai flat"]
    assert titles(search(buyer, city="Chennai", localities=["Gachibowli|500032"])) == ["Chennai flat"]
    # No city chosen: the pincode alone.
    assert len(titles(search(buyer, localities=["Gachibowli|500032"]))) == 5


def test_india_post_district_names_are_found_under_their_city(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    listed(seller, INDIRANAGAR, title="Whitefield flat", city="Bengaluru Urban", address="Whitefield, Bengaluru")
    listed(seller, MADHAPUR, title="Dwarka flat", city="South West Delhi", state="Delhi",
           address="Sector 10, Dwarka, New Delhi", pincode="110075")  # fmt: skip
    listed(seller, MADHAPUR, title="Thane flat", city="Thane", state="Maharashtra",
           address="Ghodbunder Road, Thane", pincode="400607")  # fmt: skip
    buyer = owner(client, database, "buyer@example.in", "9876500009")
    assert titles(search(buyer, city="Bengaluru")) == ["Whitefield flat"]
    assert titles(search(buyer, city="Delhi", localities=["Dwarka"])) == ["Dwarka flat"]
    assert titles(search(buyer, city="Mumbai")) == []  # Thane is its own city


# The pincode is the key: the seller picks a postal branch, the buyer a city and a place
# (branch name with its pincode); city names only help.
KARIMNAGAR = {**MADHAPUR, "title": "Karimnagar house", "city": "Karimnagar", "pincode": "505405",
              "address": "Mukarampura, Karimnagar, Telangana"}  # fmt: skip


def cards(answer: Any) -> list[tuple[str, str | None, str | None]]:
    assert answer.status_code == 200, answer.text
    return [(card["title"], card["locality"], card.get("pincode")) for card in answer.json()["listings"]]


@pytest.fixture
def branches(client: TestClient, database: Session) -> Person:
    """Listings saved the way the sell form saves them; returns another user, the buyer."""
    seller = owner(client, database)
    listed(seller, GACHIBOWLI)  # branch Gachibowli, City "Hyderabad City"
    listed(seller, GACHIBOWLI, title="Manuu flat", address="Manuu, K.V.Rangareddy, Telangana")  # newer
    # The seller's own address, City changed by hand (or left as Hyderabad).
    listed(seller, GACHIBOWLI, title="Own address flat", city="Narsingi", address="Flat 7, Lake View Towers")
    listed(seller, GACHIBOWLI, title="Hyderabad typed flat", city="Hyderabad", address="Villa 3, Green Meadows")
    listed(seller, KARIMNAGAR)
    listed(seller, MADHAPUR)
    return owner(client, database, "buyer@example.in", "9876500009")


def test_case_a_the_branch_and_its_pincode_find_the_listing(branches: Person) -> None:
    found = cards(search(branches, city="Hyderabad", localities=["Gachibowli|500032"]))
    assert ("Gachibowli flat", "Gachibowli", None) in found


def test_case_b_the_same_pincode_finds_other_branches_with_the_named_one_first(branches: Person) -> None:
    found = cards(search(branches, city="Hyderabad", localities=["Gachibowli|500032"]))
    assert found[0] == ("Gachibowli flat", "Gachibowli", None)
    # Each card shows its own place, not the chip's name.
    assert ("Manuu flat", "Manuu", None) in found
    # Without the pincode, a name keeps to the place and the city.
    assert titles(search(branches, city="Hyderabad", localities=["Gachibowli"])) == ["Gachibowli flat"]


def test_case_c_an_own_address_or_a_changed_city_is_still_found_by_pincode(branches: Person) -> None:
    found = cards(search(branches, city="Hyderabad", localities=["Gachibowli|500032"]))
    assert ("Own address flat", "Lake View Towers", None) in found
    assert ("Hyderabad typed flat", "Green Meadows", None) in found
    assert len(found) == 4


def test_case_d_karimnagar_by_its_place_and_by_the_city_alone(branches: Person, india_post: FakeIndiaPost) -> None:
    assert titles(search(branches, city="Karimnagar", localities=["Mukarampura|505405"])) == ["Karimnagar house"]
    assert titles(search(branches, city="Karimnagar")) == ["Karimnagar house"]
    india_post.offices["muka"] = [office("Mukarampura", "Karimnagar", "Telangana", "505001", "Karimnagar")]
    offered = branches.get("/property-listings/localities", params={"q": "muka", "city": "Karimnagar"})
    assert [(row["locality"], row["pincode"]) for row in offered.json()["suggestions"]] == [
        ("Mukarampura", "505405"), ("Mukarampura", "505001"),
    ]  # fmt: skip


def test_case_e_a_hyderabad_pincode_with_another_city_or_state_finds_nothing_there(branches: Person) -> None:
    for city in ("Chennai", "Bengaluru"):
        assert titles(search(branches, city=city, localities=["Gachibowli|500032"])) == [], city


def test_case_f_up_to_three_places_match_any(branches: Person) -> None:
    three = ["Gachibowli|500032", "Mukarampura|505405", "Madhapur|500081"]
    assert len(titles(search(branches, localities=three))) == 6
    in_hyderabad = titles(search(branches, city="Hyderabad", localities=three))
    assert len(in_hyderabad) == 5 and "Karimnagar house" not in in_hyderabad
