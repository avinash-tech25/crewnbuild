"""Migration 0012: property listings are archived, never removed (deleted_at, the listing
guards, photo and enquiry keys RESTRICT). Downgrade reverses it, but refuses while any
listing is archived; no listing, UUID or Property ID changes either way."""

import importlib.util
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType

import pytest
from identity.helpers import create_user
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session
from test_migration_0007 import run

from app.modules.property.models import PropertyListing, PropertyListingImage

MIGRATION = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "20261130_0012_property_listing_archival.py"
GUARDS = {"property_listings_archive_on_delete", "property_listings_guard_update", "property_listings_refuse_truncate"}


def load(path: Path) -> ModuleType:
    spec = importlib.util.spec_from_file_location(path.stem, path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def migration(database: Session) -> Iterator[ModuleType]:
    """Migration 0012; the database is left as the models describe it (upgraded)."""
    module = load(MIGRATION)
    yield module
    database.rollback()
    if "deleted_at" not in listing_columns(database):
        run(database, module.upgrade)


def listing_columns(database: Session) -> set[str]:
    columns = inspect(database.connection()).get_columns("property_listings", schema="professional")
    return {column["name"] for column in columns}


def listing_triggers(database: Session) -> set[str]:
    return set(
        database.scalars(
            text(
                "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal "
                "AND tgrelid = 'professional.property_listings'::regclass"
            )
        )
    )


def function_sources(database: Session, names: set[str]) -> dict[str, str]:
    return dict(
        database.execute(
            text(
                "SELECT p.proname, p.prosrc FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace "
                "WHERE n.nspname = 'professional' AND p.proname = ANY(:names)"
            ),
            {"names": list(names)},
        ).all()
    )


def child_key_rules(database: Session) -> dict[str, str | None]:
    rules = {}
    for table in ("property_listing_images", "property_enquiries"):
        for key in inspect(database.connection()).get_foreign_keys(table, schema="professional"):
            if key["referred_table"] == "property_listings":
                rules[table] = key["options"].get("ondelete")
    return rules


def snapshot(database: Session) -> dict[str, str]:
    return dict(database.execute(text("SELECT id::text, reference_code FROM professional.property_listings")).all())


def seed(database: Session) -> None:
    seller = create_user(database)
    for number in range(3):
        listing = PropertyListing(
            seller_id=seller.id,
            title=f"House {number}",
            description="",
            property_type="HOUSE",
            listing_type="SALE",
            address="12 MG Road",
            pincode="560001",
        )
        database.add(listing)
        database.flush()
        database.add(PropertyListingImage(listing_id=listing.id, image_url=f"/files/{number}"))
    database.commit()


def test_downgrade_and_upgrade_keep_every_listing(database: Session, migration: ModuleType) -> None:
    seed(database)
    before = snapshot(database)
    sources = function_sources(database, GUARDS)
    assert len(before) == 3 and len(sources) == 3

    run(database, migration.downgrade)
    assert "deleted_at" not in listing_columns(database)
    assert not listing_triggers(database) & GUARDS
    assert function_sources(database, GUARDS) == {}
    assert child_key_rules(database) == {"property_listing_images": "CASCADE", "property_enquiries": "CASCADE"}
    assert snapshot(database) == before

    for cycle in range(2):
        run(database, migration.upgrade)
        assert "deleted_at" in listing_columns(database)
        assert listing_triggers(database) >= GUARDS
        assert child_key_rules(database) == {"property_listing_images": "RESTRICT", "property_enquiries": "RESTRICT"}
        # The migration's SQL is the models' SQL.
        assert function_sources(database, GUARDS) == sources
        assert snapshot(database) == before
        if cycle == 0:
            run(database, migration.downgrade)
    assert database.scalar(text("SELECT count(*) FROM professional.property_listing_images")) == 3


def test_downgrade_refuses_while_a_listing_is_archived(database: Session, migration: ModuleType) -> None:
    seed(database)
    database.execute(text("DELETE FROM professional.property_listings WHERE title = 'House 1'"))  # archives it
    database.commit()
    before = snapshot(database)

    with pytest.raises(RuntimeError, match="archived property listings exist"):
        run(database, migration.downgrade)
    database.rollback()
    assert "deleted_at" in listing_columns(database)
    assert listing_triggers(database) >= GUARDS
    assert snapshot(database) == before
    assert (
        database.scalar(text("SELECT count(*) FROM professional.property_listings WHERE deleted_at IS NOT NULL")) == 1
    )
