"""Migration 0016 adds the Worker Register and worker-wise attendance tables, empty;
downgrade drops exactly those five; after upgrade the tables match the models."""

import importlib.util
from collections.abc import Callable, Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import inspect
from sqlalchemy.orm import Session

from app.database.base import Base

MIGRATION = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "20261203_0016_labour_worker_register.py"
TABLES = {
    "labour_workers",
    "labour_worker_allocations",
    "labour_worker_attendance",
    "labour_attendance_disputes",
    "labour_attendance_audit",
}


@pytest.fixture
def migration(database: Session) -> Iterator[ModuleType]:
    """Migration 0016; the database is left as the models describe it (upgraded)."""
    spec = importlib.util.spec_from_file_location("labour_worker_register", MIGRATION)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    yield module
    database.rollback()
    if not tables(database) >= TABLES:
        run(database, module.upgrade)


def run(database: Session, step: Callable[[], None]) -> None:
    with Operations.context(MigrationContext.configure(database.connection())):
        step()
    database.commit()
    database.expire_all()


def tables(database: Session) -> set[str]:
    return set(inspect(database.connection()).get_table_names(schema="professional"))


def differences(database: Session) -> list[Any]:
    """What autogenerate would change in the five tables to make them match the models."""

    def ours(obj: Any, name: str | None, kind: str, reflected: bool, compare_to: Any) -> bool:
        table = obj if kind == "table" else getattr(obj, "table", None)
        return (getattr(table, "name", name) or "") in TABLES

    context = MigrationContext.configure(
        database.connection(),
        opts={"include_schemas": True, "include_object": ours, "compare_type": True},
    )
    return compare_metadata(context, Base.metadata)


def test_downgrade_drops_only_the_five_tables_and_upgrade_restores_them(
    database: Session, migration: ModuleType
) -> None:
    before = tables(database)
    assert before >= TABLES
    run(database, migration.downgrade)
    assert tables(database) == before - TABLES
    run(database, migration.upgrade)
    assert tables(database) == before


def test_the_migrated_tables_match_the_models(database: Session, migration: ModuleType) -> None:
    run(database, migration.downgrade)
    # The comparison sees these tables: with them gone it asks for all five back.
    missing = {diff[1].name for diff in differences(database) if diff[0] == "add_table"}
    assert missing == TABLES
    run(database, migration.upgrade)
    assert differences(database) == []
