"""Property ID: the database issues one code per listing (any kind of insert), keeps every
code it ever issued, and never changes or reuses one; the seller reads SE-<code>, a buyer
BY-<code>. Collisions, exhaustion, concurrency and rollback are forced through a fixed
list of draws in place of the random generator."""

import re
import threading
import time
import uuid
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from conftest import ClientFactory
from fastapi.testclient import TestClient
from files.test_files import FakeStorage
from identity.helpers import FakeEmailSender, create_user
from projects.helpers import owner
from projects.test_projects import detail
from sqlalchemy import func, insert, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from support.test_support import build

from app.database.session import engine
from app.modules.property.models import NEW_CODE_SQL, PropertyListing, PropertyReferenceCode
from property.test_property import HOUSE, listed, put

DRAWS = "professional.test_property_reference_draws"
RAW_LISTING = text(
    "INSERT INTO professional.property_listings (seller_user_id, title, description, property_type, listing_type, "
    "address, pincode, price_amount, is_negotiable, carpet_area, built_up_area, land_area, bedrooms, bathrooms, "
    "floors, age_years, status) VALUES (:seller, 'Raw plot', '', 'PLOT', 'SALE', '1 Raw Road', '560001', 0, false, "
    "0, 0, 0, 0, 0, 1, 0, 'DRAFT') RETURNING id, reference_code"
)


@pytest.fixture
def client(make_client: ClientFactory) -> TestClient:
    return build(make_client, FakeEmailSender(), FakeStorage())


@pytest.fixture
def draws() -> Iterator[Callable[..., None]]:
    """The generator returns these codes in turn (a sequence, so concurrent sessions take
    turns too); the random generator is put back afterwards, whatever happens."""

    def use(*codes: str) -> None:
        listed_codes = ", ".join(f"'{code}'" for code in codes)
        with engine.begin() as connection:
            connection.exec_driver_sql(f"DROP SEQUENCE IF EXISTS {DRAWS}; CREATE SEQUENCE {DRAWS}")
            connection.exec_driver_sql(
                "CREATE OR REPLACE FUNCTION professional.property_reference_new_code() RETURNS varchar "
                f"LANGUAGE sql AS $$ SELECT (ARRAY[{listed_codes}]::varchar[])[nextval('{DRAWS}')] $$"
            )

    yield use
    with engine.begin() as connection:
        connection.exec_driver_sql(NEW_CODE_SQL)
        connection.exec_driver_sql(f"DROP SEQUENCE IF EXISTS {DRAWS}")


def registry(database: Session) -> dict[uuid.UUID, str]:
    database.expire_all()
    return {row.listing_id: row.code for row in database.scalars(select(PropertyReferenceCode))}


def listing_count(database: Session) -> int:
    return database.scalar(select(func.count(PropertyListing.id))) or 0


def test_every_listing_gets_a_permanent_property_id_seen_by_both_sides(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    # A code in the body is ignored on create too.
    listing = listed(seller, reference_code="AAAAAAAAA", property_reference="SE-AAAAAAAAA")
    code = listing["reference_code"]
    assert re.fullmatch(r"[0-9A-Z]{9}", code) and code != "AAAAAAAAA", code
    assert registry(database) == {uuid.UUID(listing["id"]): code}
    # The seller reads SE-<code> everywhere they manage it, a buyer BY-<code>.
    assert listing["property_reference"] == f"SE-{code}"
    assert [row["property_reference"] for row in seller.get("/property-listings/mine").json()] == [f"SE-{code}"]
    assert seller.get(f"/property-listings/{listing['id']}").json()["property_reference"] == f"SE-{code}"
    buyer = owner(client, database, "buyer@example.in", "9876500009")
    browsed = buyer.get("/property-listings").json()["listings"]
    assert [(row["reference_code"], row["property_reference"]) for row in browsed] == [(code, f"BY-{code}")]
    assert buyer.get(f"/property-listings/{listing['id']}").json()["property_reference"] == f"BY-{code}"
    # No request parameter turns a buyer into the seller.
    assert (
        buyer.get(f"/property-listings/{listing['id']}", params={"as_seller": "true"}).json()["property_reference"]
        == f"BY-{code}"
    )

    # Never changed: not by an edit (a code in the body is ignored), the gallery or a status move.
    base = f"/property-listings/{listing['id']}"
    edited = seller.patch(base, json={"title": "Renamed", "reference_code": "AAAAAAAAA"}).json()
    assert (edited["id"], edited["reference_code"]) == (listing["id"], code)
    assert put(seller, f"{base}/images", {"image_urls": ["/files/c"]}).json()["reference_code"] == code
    assert seller.patch(f"{base}/status", json={"status": "UNDER_OFFER"}).json()["reference_code"] == code
    assert seller.patch(f"{base}/status", json={"status": "SOLD"}).json()["reference_code"] == code
    assert seller.get(base).json()["property_reference"] == f"SE-{code}"
    assert registry(database) == {uuid.UUID(listing["id"]): code}


def test_a_taken_code_is_drawn_again(client: TestClient, database: Session, draws: Callable[..., None]) -> None:
    draws("TAKEN0001", "TAKEN0001", "TAKEN0001", "FRESH0002")
    seller = owner(client, database)
    first = seller.post("/property-listings", json=HOUSE).json()
    second = seller.post("/property-listings", json=HOUSE)
    assert second.status_code == 200, second.text
    assert (first["reference_code"], second.json()["reference_code"]) == ("TAKEN0001", "FRESH0002")
    assert sorted(registry(database).values()) == ["FRESH0002", "TAKEN0001"]


def test_when_every_draw_is_taken_the_create_answers_503_and_leaves_nothing(
    client: TestClient, database: Session, draws: Callable[..., None]
) -> None:
    draws(*["TAKEN0001"] * 11)
    seller = owner(client, database)
    assert seller.post("/property-listings", json={**HOUSE, "image_urls": ["/files/a"]}).status_code == 200
    refused = seller.post("/property-listings", json={**HOUSE, "image_urls": ["/files/b"]})
    assert (refused.status_code, detail(refused)) == (503, "Could not create the property listing, please try again")
    assert listing_count(database) == 1 and list(registry(database).values()) == ["TAKEN0001"]
    assert len(seller.get("/property-listings/mine").json()) == 1


def test_direct_orm_raw_sql_and_bulk_inserts_all_get_a_code(database: Session) -> None:
    seller = create_user(database)
    fields = {"seller_id": seller.id, "title": "Plot", "description": "", "property_type": "PLOT",
              "listing_type": "SALE", "address": "1 Plot Road", "pincode": "560001"}  # fmt: skip
    orm = PropertyListing(**fields)
    database.add(orm)
    database.commit()
    raw_id, raw_code = database.execute(RAW_LISTING, {"seller": seller.id}).one()
    bulk_ids = database.scalars(insert(PropertyListing).returning(PropertyListing.id), [fields, fields]).all()
    database.commit()

    codes = dict(database.execute(select(PropertyListing.id, PropertyListing.reference_code)).all())
    assert set(codes) == {orm.id, raw_id, *bulk_ids} and codes[raw_id] == raw_code
    assert all(re.fullmatch(r"[0-9A-Z]{9}", code) for code in codes.values()) and len(set(codes.values())) == 4
    assert registry(database) == codes


def test_the_registry_is_append_only(database: Session) -> None:
    seller = create_user(database)
    database.execute(RAW_LISTING, {"seller": seller.id})
    database.commit()
    for statement in (
        "UPDATE professional.property_reference_codes SET code = 'ZZZZZZZZZ'",
        "DELETE FROM professional.property_reference_codes",
        "TRUNCATE professional.property_reference_codes CASCADE",
    ):
        with pytest.raises(IntegrityError, match="append-only"), engine.begin() as connection:
            connection.exec_driver_sql(statement)
    assert len(registry(database)) == 1
    # A malformed code never gets in.
    with pytest.raises(IntegrityError, match="ck_property_reference_codes__code"), engine.begin() as connection:
        connection.execute(
            text("INSERT INTO professional.property_reference_codes (code, listing_id) VALUES ('abc', :id)"),
            {"id": uuid.uuid4()},
        )


def test_a_listing_holds_only_the_code_issued_to_its_own_uuid(database: Session) -> None:
    seller = create_user(database)
    first_id, first_code = database.execute(RAW_LISTING, {"seller": seller.id}).one()
    second_id, _ = database.execute(RAW_LISTING, {"seller": seller.id}).one()
    database.commit()
    for new_code in (first_code, "ZZZZZZZZZ"):  # another listing's code, a code never issued
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(
                text("UPDATE professional.property_listings SET reference_code = :code WHERE id = :id"),
                {"code": new_code, "id": second_id},
            )
    # A code reserved for one UUID cannot be taken by an insert with another UUID ...
    reserved = uuid.uuid4()
    with engine.begin() as connection:
        connection.execute(
            text("INSERT INTO professional.property_reference_codes (code, listing_id) VALUES ('RESERVED1', :id)"),
            {"id": reserved},
        )
    named = RAW_LISTING.text.replace("(seller_user_id,", "(id, reference_code, seller_user_id,").replace(
        "VALUES (:seller,", "VALUES (:id, 'RESERVED1', :seller,"
    )
    with pytest.raises(IntegrityError, match="fk_property_listings__reference_code"), engine.begin() as connection:
        connection.execute(text(named), {"id": uuid.uuid4(), "seller": seller.id})
    # ... but is accepted for its own UUID (a restore).
    with engine.begin() as connection:
        connection.execute(text(named), {"id": reserved, "seller": seller.id})
    database.expire_all()
    restored, untouched = database.get(PropertyListing, reserved), database.get(PropertyListing, first_id)
    assert restored is not None and restored.reference_code == "RESERVED1"
    assert untouched is not None and untouched.reference_code == first_code


def test_an_archived_listings_code_is_kept_and_never_issued_again(
    client: TestClient, database: Session, draws: Callable[..., None]
) -> None:
    draws("OLDCODE01", "OLDCODE01", "NEWCODE02")
    seller = owner(client, database)
    old = listed(seller)
    assert seller.delete(f"/property-listings/{old['id']}").json() == {"deleted": True}
    again = seller.post("/property-listings", json=HOUSE).json()  # the same house, listed again
    assert (old["reference_code"], again["reference_code"]) == ("OLDCODE01", "NEWCODE02")
    assert again["id"] != old["id"]
    assert registry(database) == {uuid.UUID(old["id"]): "OLDCODE01", uuid.UUID(again["id"]): "NEWCODE02"}


def test_a_rolled_back_insert_leaves_no_registry_row(database: Session) -> None:
    seller = create_user(database)
    with engine.connect() as connection:
        transaction = connection.begin()
        connection.execute(RAW_LISTING, {"seller": seller.id})
        transaction.rollback()
    assert registry(database) == {} and listing_count(database) == 0


@pytest.mark.parametrize("first_commits", [True, False])
def test_concurrent_creates_drawing_the_same_code(
    database: Session, draws: Callable[..., None], first_commits: bool
) -> None:
    """Both draw SAMECODE1. The second waits for the first: if the first commits it draws
    again, if the first rolls back it keeps SAMECODE1. Never a shared code, no deadlock."""
    draws("SAMECODE1", "SAMECODE1", "OTHERCOD2")
    seller = create_user(database)
    second: dict[str, Any] = {}

    def insert_second() -> None:
        try:
            with engine.connect() as connection, connection.begin():
                second["pid"] = connection.execute(text("SELECT pg_backend_pid()")).scalar()
                second["row"] = connection.execute(RAW_LISTING, {"seller": seller.id}).one()
        except Exception as error:  # reported by the assertion below
            second["error"] = error

    with engine.connect() as first_connection:
        first = first_connection.begin()
        first_id, first_code = first_connection.execute(RAW_LISTING, {"seller": seller.id}).one()
        thread = threading.Thread(target=insert_second)
        thread.start()
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and not waiting_on_a_lock(second.get("pid")):
            time.sleep(0.02)
        assert waiting_on_a_lock(second.get("pid")), second
        if first_commits:
            first.commit()
        else:
            first.rollback()
    thread.join(10)
    assert not thread.is_alive() and "error" not in second, second
    second_id, second_code = second["row"]
    assert first_code == "SAMECODE1"
    if first_commits:
        assert second_code == "OTHERCOD2"
        assert registry(database) == {first_id: "SAMECODE1", second_id: "OTHERCOD2"}
    else:
        assert second_code == "SAMECODE1"
        assert registry(database) == {second_id: "SAMECODE1"}


def waiting_on_a_lock(pid: int | None) -> bool:
    if pid is None:
        return False
    with engine.connect() as connection:
        state = connection.execute(
            text("SELECT wait_event_type FROM pg_stat_activity WHERE pid = :pid"), {"pid": pid}
        ).scalar()
    return state == "Lock"
