"""The fixed test accounts are created only outside production, only when the test sign-in
is on, only in a local database (or a staging one named on the command line), complete
enough to open their dashboards, and never twice; existing rows are never changed."""

import re

import pytest
from conftest import make_settings
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.modules.accounts.models import CATEGORY_SITE_ENGINEER
from app.modules.accounts.profile_completion import profile_complete
from app.modules.accounts.service import (
    EQUIPMENT_SUPPLIER_CATEGORY,
    LABOR_SUPPLIER_CATEGORY,
    MATERIAL_SUPPLIER_CATEGORY,
)
from app.modules.identity.models import ROLE_OWNER, User
from app.seeds.seed_test_accounts import (
    CONFLICT,
    CREATED,
    DEMO_ADDRESS,
    DEMO_EMAILS,
    DEMO_LOCATION,
    DEMO_PINCODE,
    DEMO_SUPPLIER_EMAILS,
    NOT_LINKED,
    READY,
    SeedRefusedError,
    allowed_host_from,
    ensure_allowed,
    is_local_host,
    provision,
)
from identity.helpers import create_user

CODES = {
    "test_owner_otp_code": "246810",
    "test_builder_otp_code": "135791",
    "test_admin_otp_code": "112233",
    "test_supplier_otp_code": "975310",
    "test_site_engineer_otp_code": "864200",
}
SEEDED = {
    "9000000001": "OWNER",
    "9000000002": "BUILDER",
    "9000000004": "SUPPLIER",
    "9000000005": "ENGINEER",
    "9000000006": "SUPPLIER",
    "9000000007": "SUPPLIER",
}
REMOTE_URL = "postgresql+psycopg://crewnbuild_professional:change-me@db.staging.example.net:5432/crewnbuild"


def seed_settings() -> Settings:
    return make_settings(test_otp_login_enabled=True, **CODES)


def on_database(settings: Settings, url: str, environment: str | None = None) -> Settings:
    settings.database_url = SecretStr(url)
    if environment:
        settings.environment = environment
    return settings


def test_refused_in_production(database: Session) -> None:
    settings = make_settings()
    settings.environment = "production"
    settings.test_otp_login_enabled = True
    with pytest.raises(SeedRefusedError, match="production"):
        provision(database, settings)
    assert database.scalars(select(User)).first() is None


def test_refused_while_the_test_sign_in_is_off(database: Session) -> None:
    with pytest.raises(SeedRefusedError, match="TEST_OTP_LOGIN_ENABLED"):
        provision(database, make_settings())


def test_creates_the_six_accounts_once(database: Session) -> None:
    first = provision(database, seed_settings())
    assert {phone: first[phone][0] for phone in SEEDED} == dict.fromkeys(SEEDED, CREATED)
    assert first["9000000003"][0] == NOT_LINKED
    assert {user.phone: user.role for user in database.scalars(select(User))} == SEEDED

    second = provision(database, seed_settings())
    assert {phone: second[phone][0] for phone in SEEDED} == dict.fromkeys(SEEDED, READY)
    assert len(list(database.scalars(select(User)))) == len(SEEDED)


def test_new_accounts_open_their_dashboards(database: Session) -> None:
    provision(database, seed_settings())
    for user in database.scalars(select(User)):
        assert profile_complete(user), user.role
        assert (
            user.email == DEMO_SUPPLIER_EMAILS.get(user.phone, DEMO_EMAILS[user.role])
            and user.email_verified_at is not None
        )
        assert (user.pincode, user.address, user.location) == (DEMO_PINCODE, DEMO_ADDRESS, DEMO_LOCATION)
    categories = {
        user.phone: (user.name, user.supplier_profile.supplier_category, user.supplier_profile.categories)
        for user in database.scalars(select(User).where(User.role == "SUPPLIER"))
    }
    assert categories == {
        "9000000004": ("Avinash", MATERIAL_SUPPLIER_CATEGORY, "Cement"),
        "9000000006": ("Devipriya", EQUIPMENT_SUPPLIER_CATEGORY, "Concrete Mixer"),
        "9000000007": ("Srikanth", LABOR_SUPPLIER_CATEGORY, "Mason"),
    }
    engineer = database.scalars(select(User).where(User.phone == "9000000005")).one()
    assert engineer.engineer_profile.category == CATEGORY_SITE_ENGINEER


def test_an_existing_test_account_is_never_changed(database: Session) -> None:
    existing = create_user(database, role=ROLE_OWNER, name="Old Owner", phone="9000000001", email=None)
    before = (existing.name, existing.email, existing.pincode, existing.address, existing.location)
    assert provision(database, seed_settings())["9000000001"][0] == READY
    database.refresh(existing)
    assert (existing.name, existing.email, existing.pincode, existing.address, existing.location) == before
    assert existing.pincode != DEMO_PINCODE and existing.email is None


def test_a_number_held_by_another_role_is_left_alone(database: Session) -> None:
    holder = create_user(database, role=ROLE_OWNER, phone="9000000004", email="holder@example.in")
    assert provision(database, seed_settings())["9000000004"][0] == CONFLICT
    database.refresh(holder)
    assert holder.role == ROLE_OWNER and holder.supplier_profile is None


def test_an_email_held_by_another_account_is_a_conflict(database: Session) -> None:
    create_user(database, role=ROLE_OWNER, phone="9876500444", email=DEMO_EMAILS["SUPPLIER"])
    outcome = provision(database, seed_settings())
    assert outcome["9000000004"][0] == CONFLICT
    assert database.scalars(select(User).where(User.phone == "9000000004")).first() is None


@pytest.mark.parametrize("host", [None, "localhost", "127.0.0.1", "::1", "[::1]", "db.localhost"])
def test_local_hosts_are_local(host: str | None) -> None:
    assert is_local_host(host)


@pytest.mark.parametrize("host", ["db.staging.example.net", "10.0.0.5", "192.168.1.20", "localhost.example.com"])
def test_other_hosts_are_not_local(host: str) -> None:
    assert not is_local_host(host)


@pytest.mark.parametrize("environment", ["development", "test"])
def test_a_remote_database_is_refused_outside_staging(environment: str) -> None:
    settings = on_database(seed_settings(), REMOTE_URL, environment)
    with pytest.raises(SeedRefusedError, match="only a local database"):
        ensure_allowed(settings, "db.staging.example.net")


def test_a_staging_database_needs_the_host_on_the_command_line() -> None:
    settings = on_database(seed_settings(), REMOTE_URL, "staging")
    with pytest.raises(SeedRefusedError, match=re.escape("--allow-database-host db.staging.example.net")):
        ensure_allowed(settings)


def test_the_named_host_must_match_the_database() -> None:
    settings = on_database(seed_settings(), REMOTE_URL, "staging")
    with pytest.raises(SeedRefusedError, match="does not match"):
        ensure_allowed(settings, "other.example.net")


def test_a_staging_database_named_on_the_command_line_is_allowed() -> None:
    ensure_allowed(on_database(seed_settings(), REMOTE_URL, "staging"), "DB.Staging.Example.Net")


def test_production_is_refused_even_with_the_host_named() -> None:
    settings = on_database(seed_settings(), REMOTE_URL, "production")
    with pytest.raises(SeedRefusedError, match="production"):
        ensure_allowed(settings, "db.staging.example.net")


def test_the_legacy_database_is_always_refused() -> None:
    settings = on_database(
        seed_settings(), "postgresql+psycopg://crewnbuild_professional:change-me@localhost:5432/crewnbuild_legacy"
    )
    with pytest.raises(SeedRefusedError, match="crewnbuild_legacy"):
        ensure_allowed(settings)


def test_the_command_line_takes_only_the_host_flag() -> None:
    assert allowed_host_from([]) is None
    assert allowed_host_from(["--allow-database-host", "db.example.net"]) == "db.example.net"
    for wrong in (["--allow-database-host"], ["--force"], ["--allow-database-host", " "]):
        with pytest.raises(SystemExit):
            allowed_host_from(wrong)
