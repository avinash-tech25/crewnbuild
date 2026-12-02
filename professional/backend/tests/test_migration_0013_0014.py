"""Migrations 0013 (the Property ID registry) and 0014 (listings get their code).

Downgrading 0014 keeps the registry, so every listing gets its own code back on the next
upgrade, however often; a listing created meanwhile gets a new one. Downgrading 0013 too
removes the feature and its codes completely. No listing or UUID changes either way, and
the migrated schema matches the models."""

import uuid
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from identity.helpers import create_user
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session
from test_migration_0007 import run
from test_migration_0012 import function_sources, load, seed, snapshot

from app.database.base import Base

VERSIONS = Path(__file__).resolve().parents[1] / "alembic" / "versions"
REGISTRY_FUNCTIONS = {
    "property_reference_new_code",
    "property_reference_issue",
    "property_reference_codes_refuse_change",
}
ISSUE_FUNCTION = {"property_listings_issue_reference_code"}
RAW_LISTING = text(
    "INSERT INTO professional.property_listings (seller_user_id, title, description, property_type, listing_type, "
    "address, pincode, price_amount, is_negotiable, carpet_area, built_up_area, land_area, bedrooms, bathrooms, "
    "floors, age_years, status) VALUES (:seller, 'Meanwhile', '', 'PLOT', 'SALE', '1 Raw Road', '560001', 0, "
    "false, 0, 0, 0, 0, 0, 1, 0, 'DRAFT') RETURNING id"
)


@pytest.fixture
def migrations(database: Session) -> Iterator[tuple[ModuleType, ModuleType]]:
    """0013 and 0014; the database is left as the models describe it (both upgraded)."""
    registry = load(VERSIONS / "20261130_0013_property_reference_registry.py")
    codes = load(VERSIONS / "20261130_0014_property_reference_code.py")
    yield registry, codes
    database.rollback()
    if not has_registry(database):
        run(database, registry.upgrade)
    if "reference_code" not in listing_columns(database):
        run(database, codes.upgrade)


def has_registry(database: Session) -> bool:
    return inspect(database.connection()).has_table("property_reference_codes", schema="professional")


def listing_columns(database: Session) -> set[str]:
    columns = inspect(database.connection()).get_columns("property_listings", schema="professional")
    return {column["name"] for column in columns}


def listing_ids(database: Session) -> set[str]:
    return set(database.scalars(text("SELECT id::text FROM professional.property_listings")))


def registry_codes(database: Session) -> dict[str, str]:
    return dict(
        database.execute(text("SELECT listing_id::text, code FROM professional.property_reference_codes")).all()
    )


def property_differences(database: Session) -> list[str]:
    """What alembic would change in the property tables to match the models (nothing)."""
    context = MigrationContext.configure(
        database.connection(), opts={"target_metadata": Base.metadata, "include_schemas": True}
    )
    return [
        repr(difference) for difference in compare_metadata(context, Base.metadata) if "property_" in repr(difference)
    ]


def test_0014_down_and_up_gives_every_listing_its_own_code_back(
    database: Session, migrations: tuple[ModuleType, ModuleType]
) -> None:
    _registry, codes = migrations
    seed(database)
    database.execute(text("DELETE FROM professional.property_listings WHERE title = 'House 2'"))  # archived
    database.commit()
    before = snapshot(database)
    sources = function_sources(database, REGISTRY_FUNCTIONS | ISSUE_FUNCTION)
    assert len(before) == 3 and len(set(before.values())) == 3 and registry_codes(database) == before
    meanwhile: str | None = None
    meanwhile_code: str | None = None

    for cycle in range(3):
        run(database, codes.downgrade)
        assert "reference_code" not in listing_columns(database)
        # Every code kept, also the one issued to the listing created while rolled back.
        kept = {**before, meanwhile: meanwhile_code} if meanwhile and meanwhile_code else before
        assert has_registry(database) and registry_codes(database) == kept
        assert function_sources(database, ISSUE_FUNCTION) == {}
        if cycle == 0:
            # A listing created while the feature is rolled back.
            seller = database.scalar(text("SELECT seller_user_id FROM professional.property_listings LIMIT 1"))
            meanwhile = str(database.execute(RAW_LISTING, {"seller": seller}).scalar())
            database.commit()

        run(database, codes.upgrade)
        after = snapshot(database)
        assert listing_ids(database) == {*before, meanwhile}
        assert {key: after[key] for key in before} == before  # the original codes, restored
        assert meanwhile is not None and after[meanwhile] not in before.values()
        assert registry_codes(database) == after
        meanwhile_code = meanwhile_code or after[meanwhile]
        assert after[meanwhile] == meanwhile_code  # and kept from then on
        assert function_sources(database, REGISTRY_FUNCTIONS | ISSUE_FUNCTION) == sources
    assert property_differences(database) == []
    assert (
        database.scalar(text("SELECT count(*) FROM professional.property_listings WHERE deleted_at IS NOT NULL")) == 1
    )
    # The column and its constraints are as the models describe them.
    constraints = inspect(database.connection()).get_unique_constraints("property_listings", schema="professional")
    assert "uq_property_listings__reference_code" in {constraint["name"] for constraint in constraints}
    keys = inspect(database.connection()).get_foreign_keys("property_listings", schema="professional")
    assert {
        (key["name"], tuple(key["constrained_columns"]), tuple(key["referred_columns"]))
        for key in keys
        if key["referred_table"] == "property_reference_codes"
    } == {("fk_property_listings__reference_code", ("reference_code", "id"), ("code", "listing_id"))}


def test_with_no_listings_both_migrations_cycle_cleanly(
    database: Session, migrations: tuple[ModuleType, ModuleType]
) -> None:
    registry, codes = migrations
    for _cycle in range(2):
        run(database, codes.downgrade)
        run(database, registry.downgrade)
        assert not has_registry(database)
        assert function_sources(database, REGISTRY_FUNCTIONS | ISSUE_FUNCTION) == {}
        run(database, registry.upgrade)
        run(database, codes.upgrade)
        assert registry_codes(database) == {} and snapshot(database) == {}
    assert property_differences(database) == []
    # And the trigger issues codes after the cycle.
    seller = create_user(database)
    listing_id = str(database.execute(RAW_LISTING, {"seller": seller.id}).scalar())
    database.commit()
    assert list(registry_codes(database)) == [listing_id]


def test_downgrading_0013_too_removes_the_feature_but_no_listing(
    database: Session, migrations: tuple[ModuleType, ModuleType]
) -> None:
    registry, codes = migrations
    seed(database)
    ids = listing_ids(database)
    run(database, codes.downgrade)
    run(database, registry.downgrade)
    assert not has_registry(database) and listing_ids(database) == ids
    run(database, registry.upgrade)
    run(database, codes.upgrade)
    # Full removal is the one step that loses the codes: every listing gets a fresh one.
    after = snapshot(database)
    assert set(after) == ids and len(set(after.values())) == len(ids) and registry_codes(database) == after
    assert all(uuid.UUID(key) for key in after)
