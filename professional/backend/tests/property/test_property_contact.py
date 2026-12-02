"""Get Owner Details (contact_service.py): the seller's phone leaves the server only from
POST /property-listings/{id}/owner-contact, after the buyer confirms the mobile number on
their own account; never on a list, a card or the detail without it. Limited per account
and per address, recorded once per listing and buyer, and the seller is notified."""

import uuid
from typing import Any

import pytest
from conftest import ClientFactory
from fastapi.testclient import TestClient
from files.test_files import FakeStorage
from identity.helpers import FakeEmailSender
from projects.helpers import Person, builder, engineer, owner, person
from projects.test_projects import detail
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from support.test_support import build

from app.modules.identity.models import ROLE_SUPPLIER
from app.modules.messaging.models import Notification
from app.modules.property import contact_service
from app.modules.property.models import PropertyContactReveal

SELLER_PHONE = "9876500001"
BUYER_PHONE = "9876500009"
HOUSE = {"title": "2 BHK flat", "description": "Near the metro.", "property_type": "APARTMENT",
         "listing_type": "SALE", "address": "Flat 12B, Madhapur, Hyderabad", "pincode": "500081",
         "price": 7500000, "bedrooms": 2, "city": "Hyderabad"}  # fmt: skip


@pytest.fixture
def client(make_client: ClientFactory) -> TestClient:
    return build(make_client, FakeEmailSender(), FakeStorage())


def listed(seller: Person, **changes: Any) -> dict[str, Any]:
    created = seller.post("/property-listings", json={**HOUSE, **changes})
    assert created.status_code == 200, created.text
    published = seller.patch(f"/property-listings/{created.json()['id']}/status", json={"status": "LISTED"})
    assert published.status_code == 200, published.text
    return published.json()


def reveal(who: Person, listing_id: Any, phone: str = BUYER_PHONE) -> Any:
    return who.post(f"/property-listings/{listing_id}/owner-contact", json={"phone": phone})


def reveals(database: Session) -> list[PropertyContactReveal]:
    database.expire_all()
    return list(database.scalars(select(PropertyContactReveal)))


def seller_notices(database: Session, seller: Person) -> int:
    return int(
        database.scalar(
            select(func.count(Notification.id)).where(
                Notification.user_id == seller.user.id, Notification.title == "Owner details viewed"
            )
        )
        or 0
    )


def test_only_owners_and_builders_with_a_session_may_ask(client: TestClient, database: Session) -> None:
    listing = listed(owner(client, database))
    path = f"/api/v1/property-listings/{listing['id']}/owner-contact"
    assert client.post(path, json={"phone": BUYER_PHONE}).status_code == 401
    for other in (
        engineer(client, database),
        person(client, database, "supplier@example.in", "9876500004", ROLE_SUPPLIER),
    ):
        refused = reveal(other, listing["id"], other.user.phone)
        assert (refused.status_code, detail(refused)) == (403, "ROLE_NOT_ALLOWED")
    assert reveals(database) == []


def test_the_phone_is_shown_only_after_the_buyer_confirms_their_own_number(
    client: TestClient, database: Session
) -> None:
    seller = owner(client, database)
    listing = listed(seller)
    buyer = owner(client, database, "buyer@example.in", BUYER_PHONE)

    # Nowhere else: not the search card, not the detail, not the older browse list.
    assert SELLER_PHONE not in buyer.get("/property-listings/search").text
    assert SELLER_PHONE not in buyer.get(f"/property-listings/{listing['id']}").text
    assert SELLER_PHONE not in buyer.get("/property-listings").text

    wrong = reveal(buyer, listing["id"], "9876500099")
    assert (wrong.status_code, detail(wrong)) == (400, "Enter the mobile number on your account")
    assert SELLER_PHONE not in wrong.text
    assert reveal(buyer, listing["id"], "12345").status_code == 422
    assert reveal(buyer, listing["id"], "+919876500009").status_code == 422  # national form only
    assert buyer.post(f"/property-listings/{listing['id']}/owner-contact", json={}).status_code == 422
    assert reveals(database) == [] and seller_notices(database, seller) == 0

    shown = reveal(buyer, listing["id"], "98765 00009")
    assert shown.status_code == 200, shown.text
    assert shown.json() == {
        "listing_id": listing["id"],
        "property_reference": listing["property_reference"].replace("SE-", "BY-"),
        "owner_name": "owner",
        "owner_phone": SELLER_PHONE,
    }
    assert "seller_email" not in shown.text and "Flat 12B" not in shown.text
    [row] = reveals(database)
    assert (row.buyer_id, row.seller_id, row.contact_phone, row.reveal_count) == (
        buyer.user.id, seller.user.id, BUYER_PHONE, 1,
    )  # fmt: skip
    assert seller_notices(database, seller) == 1

    # Asking again: still one row, counted, and no second notification.
    assert reveal(buyer, listing["id"]).json()["owner_phone"] == SELLER_PHONE
    [row] = reveals(database)
    assert row.reveal_count == 2 and seller_notices(database, seller) == 1

    # A Builder may ask too.
    built = builder(client, database)
    assert reveal(built, listing["id"], built.user.phone).json()["owner_phone"] == SELLER_PHONE


def test_only_others_published_listings_for_sale(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    buyer = owner(client, database, "buyer@example.in", BUYER_PHONE)
    own = reveal(seller, listed(seller)["id"], SELLER_PHONE)
    assert (own.status_code, detail(own)) == (400, "This is your own property")

    draft = seller.post("/property-listings", json=HOUSE).json()
    rental = listed(seller, listing_type="RENT")
    archived = listed(seller)
    assert seller.delete(f"/property-listings/{archived['id']}").json() == {"deleted": True}
    sold = listed(seller)
    assert seller.patch(f"/property-listings/{sold['id']}/status", json={"status": "SOLD"}).status_code == 200
    for listing_id in (draft["id"], rental["id"], archived["id"], sold["id"], uuid.uuid4()):
        refused = reveal(buyer, listing_id)
        assert (refused.status_code, detail(refused)) == (404, "Property listing not found"), listing_id
        assert SELLER_PHONE not in refused.text
    assert reveals(database) == []

    # An account with no number of its own is told to add one first.
    buyer.user.phone = ""
    database.commit()
    missing = reveal(buyer, listed(seller)["id"])
    assert (missing.status_code, detail(missing)) == (400, "Add your mobile number in Profile Settings first")


def test_reveals_are_limited_per_account_and_per_address(
    client: TestClient, database: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(contact_service, "REVEALS_PER_USER", 2)
    seller = owner(client, database)
    first, second, third = (listed(seller, title=f"Flat {number}") for number in (1, 2, 3))
    buyer = owner(client, database, "buyer@example.in", BUYER_PHONE)
    assert reveal(buyer, first["id"]).status_code == 200
    assert reveal(buyer, second["id"]).status_code == 200
    refused = reveal(buyer, third["id"])
    assert (refused.status_code, detail(refused)) == (
        429, "You have asked for many owner details. Please try again later.",
    )  # fmt: skip
    assert int(refused.headers["Retry-After"]) > 0 and SELLER_PHONE not in refused.text
    # A listing already revealed to them is not a new reveal and is not refused.
    assert reveal(buyer, first["id"]).status_code == 200
    assert len(reveals(database)) == 2

    # The per-address limit: every test client shares one address.
    monkeypatch.setattr(contact_service, "REVEALS_PER_USER", 10)
    monkeypatch.setattr(contact_service, "REVEALS_PER_ADDRESS", 2)
    other = owner(client, database, "other@example.in", "9876500010")
    blocked = reveal(other, third["id"], "9876500010")
    assert blocked.status_code == 429 and "Retry-After" in blocked.headers
