"""Deleting a listing archives it: the row, its UUID, Property ID, photos and enquiries all
stay, and from then on it answers exactly as a removed listing did (404, absent from every
list, no contact, no request). The database holds to this too: a DELETE archives, TRUNCATE
is refused, the id never changes, an archived listing stays archived, the photo and
enquiry keys are RESTRICT. Account deletion leaves listings as before."""

import uuid
from typing import Any

import pytest
from conftest import ClientFactory, empty_written_tables
from fastapi.testclient import TestClient
from files.test_files import FakeStorage
from identity.helpers import FakeEmailSender
from projects.helpers import owner
from projects.test_projects import detail
from sqlalchemy import exc, func, inspect, select, text
from sqlalchemy.orm import Session
from support.test_support import build

from app.database.session import engine
from app.modules.property import links
from app.modules.property.models import (
    PropertyEnquiry,
    PropertyListing,
    PropertyListingImage,
    PropertyReferenceCode,
)
from property.test_property import listed

GUARD_TRIGGERS = {
    "property_listings_archive_on_delete",
    "property_listings_guard_update",
    "property_listings_refuse_truncate",
    "property_listings_issue_reference_code",
    "property_reference_codes_append_only",
    "property_reference_codes_refuse_truncate",
}


@pytest.fixture
def client(make_client: ClientFactory) -> TestClient:
    return build(make_client, FakeEmailSender(), FakeStorage())


def stored(database: Session, listing_id: Any) -> PropertyListing:
    database.expire_all()
    listing = database.get(PropertyListing, uuid.UUID(str(listing_id)))
    assert listing is not None
    return listing


def rows(database: Session, model: Any, listing_id: Any) -> set[uuid.UUID]:
    column = model.property_listing_id if model is PropertyEnquiry else model.listing_id
    return set(database.scalars(select(model.id).where(column == uuid.UUID(str(listing_id)))))


def test_a_deleted_listing_is_archived_with_everything_and_hidden_as_before(
    client: TestClient, database: Session
) -> None:
    seller = owner(client, database)
    cover = uuid.uuid4()
    listing = listed(seller, cover_image_url=f"/files/{cover}", image_urls=["/files/a", "/files/b"])
    base = f"/property-listings/{listing['id']}"
    buyer = owner(client, database, "buyer@example.in", "9876500009")
    accepted = buyer.post(f"{base}/request").json()["id"]
    assert seller.post("/project-requests/accept", json={"request_id": accepted}).json() == {"status": "accepted"}
    second = owner(client, database, "second@example.in", "9876500011")
    pending = second.post(f"{base}/request").json()["id"]
    # Before: the accepted enquiry opens the contact, the pending one is in the seller's list.
    assert buyer.get(base).json()["seller_phone"] == "9876500001"
    assert links.accepted_enquiry_between(database, buyer.user.id, seller.user.id)
    assert pending in {row["id"] for row in seller.get("/project-requests/incoming").json()}
    photos, enquiries = (
        rows(database, PropertyListingImage, listing["id"]),
        rows(database, PropertyEnquiry, listing["id"]),
    )
    assert len(photos) == 2 and len(enquiries) == 2

    assert seller.delete(base).json() == {"deleted": True}

    # Kept: the same row, UUID and Property ID, its photos and enquiries.
    archived = stored(database, listing["id"])
    assert archived.deleted_at is not None and archived.reference_code == listing["reference_code"]
    assert rows(database, PropertyListingImage, listing["id"]) == photos
    assert rows(database, PropertyEnquiry, listing["id"]) == enquiries
    assert (
        database.scalar(select(PropertyReferenceCode.code).where(PropertyReferenceCode.listing_id == archived.id))
        == listing["reference_code"]
    )

    # Hidden exactly as a removed listing was.
    assert seller.get("/property-listings/mine").json() == []
    assert buyer.get("/property-listings").json()["listings"] == []
    for answer in (
        seller.get(base),
        buyer.get(base),
        seller.patch(base, json={"price": 1}),
        seller.patch(f"{base}/status", json={"status": "WITHDRAWN"}),
        seller.get(f"{base}/requests"),
        seller.delete(base),
        owner(client, database, "third@example.in", "9876500012").post(f"{base}/request"),
    ):
        assert (answer.status_code, detail(answer)) == (404, "Property listing not found")
    assert not links.listing_shows_file_to(database, seller.user.id, cover, buyer.user)
    assert not links.listing_shows_file_to(database, seller.user.id, cover, seller.user)
    # Its enquiries no longer open the contact, are in no list, and answer as an unknown request.
    assert not links.accepted_enquiry_between(database, buyer.user.id, seller.user.id)
    assert pending not in {row["id"] for row in seller.get("/project-requests/incoming").json()}
    unknown = seller.post("/project-requests/accept", json={"request_id": str(uuid.uuid4())})
    archived_answer = seller.post("/project-requests/accept", json={"request_id": pending})
    assert (archived_answer.status_code, archived_answer.json()) == (unknown.status_code, unknown.json())
    assert stored(database, listing["id"]).deleted_at == archived.deleted_at  # the second delete changed nothing


def test_listing_the_same_house_again_is_a_new_listing(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    old = listed(seller)
    assert seller.delete(f"/property-listings/{old['id']}").json() == {"deleted": True}
    new = listed(seller)
    assert new["id"] != old["id"] and new["reference_code"] != old["reference_code"]
    assert [row["id"] for row in seller.get("/property-listings/mine").json()] == [new["id"]]
    kept = stored(database, old["id"])
    assert (kept.deleted_at is not None, kept.reference_code) == (True, old["reference_code"])


def test_the_database_never_removes_a_listing(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    listing = listed(seller, image_urls=["/files/a"])
    buyer = owner(client, database, "buyer@example.in", "9876500009")
    buyer.post(f"/property-listings/{listing['id']}/request")
    listing_id = uuid.UUID(listing["id"])

    # A DELETE (raw SQL, or an older backend) archives the row; a second one changes nothing.
    with engine.begin() as connection:
        removed = connection.execute(
            text("DELETE FROM professional.property_listings WHERE id = :id"), {"id": listing_id}
        )
        assert removed.rowcount == 0
    first_archived = stored(database, listing_id).deleted_at
    assert first_archived is not None
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM professional.property_listings"))
    assert stored(database, listing_id).deleted_at == first_archived
    assert database.scalar(select(func.count(PropertyListing.id))) == 1
    assert (
        len(rows(database, PropertyListingImage, listing_id)) == len(rows(database, PropertyEnquiry, listing_id)) == 1
    )

    # End this session's read first: TRUNCATE waits for every lock on the table, even a read.
    database.rollback()
    for statement, message in (
        ("TRUNCATE professional.property_listings CASCADE", "TRUNCATE is not permitted"),
        ("TRUNCATE professional.users CASCADE", "TRUNCATE is not permitted"),  # reached through CASCADE
        (f"UPDATE professional.property_listings SET id = '{uuid.uuid4()}'", "a listing id never changes"),  # noqa: S608
        ("UPDATE professional.property_listings SET deleted_at = NULL", "an archived listing stays archived"),
        ("UPDATE professional.property_listings SET deleted_at = now() - interval '1 day'", "stays archived"),
    ):
        with pytest.raises(exc.IntegrityError, match=message), engine.begin() as connection:
            connection.exec_driver_sql(statement)
    assert stored(database, listing_id).deleted_at == first_archived

    # Photos and enquiries hold their listing (RESTRICT), the second line of defence.
    for table in ("property_listing_images", "property_enquiries"):
        keys = inspect(database.connection()).get_foreign_keys(table, schema="professional")
        assert [key["options"].get("ondelete") for key in keys if key["referred_table"] == "property_listings"] == [
            "RESTRICT"
        ], table


def test_an_older_backend_deleting_through_the_orm_archives(client: TestClient, database: Session) -> None:
    """What the backend before 0012 did: session.delete(listing). It still answers, and the
    listing is archived, not removed (SQLAlchemy only warns that no row was deleted)."""
    seller = owner(client, database)
    listing = listed(seller, image_urls=["/files/a"])
    target = stored(database, listing["id"])
    database.delete(target)
    with pytest.warns(exc.SAWarning, match="expected to delete 1 row"):
        database.commit()
    kept = stored(database, listing["id"])
    assert kept.deleted_at is not None and kept.reference_code == listing["reference_code"]
    assert len(rows(database, PropertyListingImage, listing["id"])) == 1


def test_account_deletion_leaves_the_sellers_listings_as_before(client: TestClient, database: Session) -> None:
    seller = owner(client, database)
    listing = listed(seller)
    form = {"full_name": "owner", "role": "OWNER", "email": "owner@example.in", "phone": "9876500001",
            "reason_code": "NO_LONGER_NEEDED", "confirm_deletion": True, "confirmation_text": "DELETE"}  # fmt: skip
    deleted = seller.post("/account/delete", json=form)
    assert deleted.status_code == 200, deleted.text
    kept = stored(database, listing["id"])
    assert (kept.id, kept.reference_code, kept.deleted_at) == (
        uuid.UUID(listing["id"]),
        listing["reference_code"],
        None,
    )


def test_test_cleanup_empties_the_guarded_tables_and_switches_every_guard_back_on(
    client: TestClient, database: Session
) -> None:
    listed(owner(client, database), image_urls=["/files/a"])
    database.commit()
    empty_written_tables()
    assert database.scalar(select(func.count(PropertyListing.id))) == 0
    assert database.scalar(select(func.count(PropertyReferenceCode.id))) == 0
    enabled = dict(
        database.execute(
            text(
                "SELECT t.tgname, t.tgenabled FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid "
                "JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'professional' AND NOT t.tgisinternal"
            )
        ).all()
    )
    assert {name: enabled.get(name) for name in GUARD_TRIGGERS} == dict.fromkeys(GUARD_TRIGGERS, "O")
