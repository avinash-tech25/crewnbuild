"""Create the fixed House Owner, Builder, Supplier and Site Engineer test accounts used by
TEST_OTP_LOGIN_ENABLED.

    python -m app.seeds.seed_test_accounts
    python -m app.seeds.seed_test_accounts --allow-database-host <host>   (staging database)

Creates, only where missing, a House Owner on 9000000001, a Builder on 9000000002, a
Material Supplier on 9000000004, a Site Engineer on 9000000005, an Equipment Supplier on
9000000006 and a Labour Supplier on 9000000007, each with a complete
profile (a verified example.com e-mail, the demo address and the demo pincode, and the
role's required fields) so that sign-in opens the dashboard rather than the pincode step
or Complete Profile. Like phone-first sign-up, the password is random and unusable.
Nothing existing is ever changed or deleted: an account already on the number with the
right role is reported "ready", however complete it is; a number or e-mail held by any
other account is reported as a conflict and left alone. Safe to run again.

The Global Super Admin number (9000000003) is never created or changed here: it is
reported "ready" when an administrator of that role holds it, and "NOT LINKED" when
none does. Its sign-in code, like the others, comes from the environment.

Refused (exit code 1) when ENVIRONMENT=production, and unless TEST_OTP_LOGIN_ENABLED=true
on a development, test or staging deployment. Refused as well when DATABASE_URL is not
on this machine, unless ENVIRONMENT=staging and --allow-database-host names exactly that
host; and always for crewnbuild_legacy. Exit code 0 when every account is ready, 2 on
any conflict, 3 when the administrator number is not linked.
"""

import ipaddress
import secrets
import sys

from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.local_time import utc_now
from app.core.security.password_hashing import hash_secret
from app.modules.accounts.models import (
    SITE_ENGINEER_SPECIALIZATION,
    BuilderProfile,
    EngineerProfile,
    OwnerProfile,
    SupplierProfile,
)
from app.modules.accounts.service import (
    EQUIPMENT_SUPPLIER_CATEGORY,
    LABOR_SUPPLIER_CATEGORY,
    MATERIAL_SUPPLIER_CATEGORY,
)
from app.modules.identity.models import (
    DEFAULT_COUNTRY,
    ROLE_BUILDER,
    ROLE_ENGINEER,
    ROLE_OWNER,
    ROLE_SUPPLIER,
    User,
)
from app.modules.identity.otp_test_accounts import (
    OTP_TEST_ACCOUNTS,
    OTP_TEST_SEEDED_ROLES,
    OtpTestAccount,
    otp_test_login_on,
)
from app.modules.identity.phone_verification_service import phone_in_use
from app.modules.identity.repository import UserRepository

READY, CREATED, CONFLICT, NOT_LINKED = "ready", "created", "conflict", "not_linked"

# The demo location, the same for every test account: defined here once.
DEMO_PINCODE = "500032"
DEMO_ADDRESS = "Demo account – not a real address"  # noqa: RUF001 the en dash is the chosen wording
# What the pincode step would store as the India Post branch display ("Branch, District,
# State"); no branch is named, so this is the city and state only.
DEMO_LOCATION = "Hyderabad, Telangana"
DEMO_CITY = "Hyderabad"
DEMO_EMAILS = {
    ROLE_OWNER: "test-house-owner@example.com",
    ROLE_BUILDER: "test-builder@example.com",
    ROLE_SUPPLIER: "test-supplier@example.com",
    ROLE_ENGINEER: "test-site-engineer@example.com",
}
# The other supplier numbers, each with its own address (DEMO_EMAILS has one per role).
DEMO_SUPPLIER_EMAILS = {
    "9000000006": "test-equipment-supplier@example.com",
    "9000000007": "test-labour-supplier@example.com",
}
# Each supplier number's Supplier Category and what it supplies: a value the sign-up form
# offers that category (a material, an equipment name, a trade from LABOR_TRADES).
SUPPLIER_TEST_PROFILES = {
    "9000000004": (MATERIAL_SUPPLIER_CATEGORY, "Cement"),
    "9000000006": (EQUIPMENT_SUPPLIER_CATEGORY, "Concrete Mixer"),
    "9000000007": (LABOR_SUPPLIER_CATEGORY, "Mason"),
}
DEMO_ABOUT = "Demo account for testing. Not a real business."

ALLOW_HOST_FLAG = "--allow-database-host"
LEGACY_DATABASE = "crewnbuild_legacy"


class SeedRefusedError(RuntimeError):
    """Raised before anything is written."""


def database_target(settings: Settings) -> tuple[str | None, str | None]:
    """(host, database name) of DATABASE_URL; host None means a local socket."""
    url = make_url(settings.database_url.get_secret_value().strip())
    host = url.host or None
    socket_host = url.query.get("host")
    if host is None and isinstance(socket_host, str) and not socket_host.startswith("/"):
        host = socket_host
    return host, url.database


def is_local_host(host: str | None) -> bool:
    if host is None:
        return True
    name = host.strip().strip("[]").lower()
    if name == "localhost" or name.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(name).is_loopback
    except ValueError:
        return False


def ensure_database_allowed(settings: Settings, allowed_host: str | None) -> None:
    """Local databases as before; any other only on staging, named on the command line."""
    host, name = database_target(settings)
    if (name or "").strip().lower() == LEGACY_DATABASE:
        raise SeedRefusedError(f"Refused: test accounts are never created in {LEGACY_DATABASE}.")
    if is_local_host(host):
        return
    if settings.environment != "staging":
        raise SeedRefusedError(
            f"Refused: DATABASE_URL is not on this machine (host {host}); with ENVIRONMENT="
            f"{settings.environment} only a local database is allowed."
        )
    if not allowed_host:
        raise SeedRefusedError(
            f"Refused: DATABASE_URL is not on this machine (host {host}). On a staging server, "
            f"run again with {ALLOW_HOST_FLAG} {host} to confirm this database."
        )
    if allowed_host.strip().lower() != (host or "").lower():
        raise SeedRefusedError(f"Refused: {ALLOW_HOST_FLAG} {allowed_host} does not match DATABASE_URL's host {host}.")


def ensure_allowed(settings: Settings, allowed_host: str | None = None) -> None:
    if settings.is_production():
        raise SeedRefusedError("Refused: test accounts are never created with ENVIRONMENT=production.")
    if not otp_test_login_on(settings):
        raise SeedRefusedError(
            "Refused: set TEST_OTP_LOGIN_ENABLED=true with ENVIRONMENT=development, test or staging first."
        )
    ensure_database_allowed(settings, allowed_host)


def role_profile(
    account: OtpTestAccount, user: User
) -> OwnerProfile | BuilderProfile | SupplierProfile | EngineerProfile:
    """The role's profile row, with every field profile_complete() requires."""
    if account.role == ROLE_OWNER:
        return OwnerProfile(
            user_id=user.id,
            building_type="RESIDENTIAL",
            construction_type="CONTRACTOR",
            budget_amount=0,
            land_area=0,
            floors=1,
        )
    if account.role == ROLE_BUILDER:
        return BuilderProfile(
            user_id=user.id,
            company_name=account.name,
            license_number="DEMO-LICENCE",
            experience_years=1,
            about=DEMO_ABOUT,
            service_locations=DEMO_CITY,
            services_offered="Residential construction",
        )
    if account.role == ROLE_SUPPLIER:
        supplier_category, supplies = SUPPLIER_TEST_PROFILES[account.phone]
        return SupplierProfile(
            user_id=user.id,
            store_name=account.name,
            categories=supplies,
            supplier_category=supplier_category,
            about=DEMO_ABOUT,
            delivery_locations=DEMO_CITY,
        )
    if account.role == ROLE_ENGINEER:
        # The specialization sets engineer_profiles.category to SITE_ENGINEER.
        return EngineerProfile(
            user_id=user.id,
            specialization=SITE_ENGINEER_SPECIALIZATION,
            experience_years=1,
            about=DEMO_ABOUT,
        )
    raise ValueError(f"no test profile for role {account.role!r}")


def provision(database: Session, settings: Settings, allowed_host: str | None = None) -> dict[str, tuple[str, str]]:
    """{phone: (status, message)} for each test account; commits each creation."""
    ensure_allowed(settings, allowed_host)
    users = UserRepository(database)
    outcome: dict[str, tuple[str, str]] = {}
    for account in OTP_TEST_ACCOUNTS:
        phone = account.phone
        label = f"{account.name} ({phone})"
        if account.role not in OTP_TEST_SEEDED_ROLES:
            admin = users.get_admin_by_phone(phone)
            if admin is not None and admin.role == account.role:
                outcome[phone] = (READY, f"{label}: ready")
            elif admin is not None or phone_in_use(database, phone):
                outcome[phone] = (CONFLICT, f"{label}: CONFLICT, number held by another account; left unchanged")
            else:
                outcome[phone] = (NOT_LINKED, f"{label}: NOT LINKED, no {account.role} holds this number")
            continue
        existing = users.get_by_phone(phone)
        if existing is not None:
            status = READY if existing.role == account.role else CONFLICT
            message = "ready" if status == READY else f"CONFLICT, held by a {existing.role} account; left unchanged"
            outcome[phone] = (status, f"{label}: {message}")
            continue
        if phone_in_use(database, phone):
            outcome[phone] = (CONFLICT, f"{label}: CONFLICT, number held by another account; left unchanged")
            continue
        email = demo_email(account)
        if users.get_by_email(email) is not None:
            outcome[phone] = (CONFLICT, f"{label}: CONFLICT, {email} held by another account; left unchanged")
            continue
        create_test_account(database, account)
        database.commit()
        outcome[phone] = (CREATED, f"{label}: created")
    return outcome


def demo_email(account: OtpTestAccount) -> str:
    return DEMO_SUPPLIER_EMAILS.get(account.phone) or DEMO_EMAILS[account.role]


def create_test_account(database: Session, account: OtpTestAccount) -> User:
    """Add one test account and its complete role profile (flushed, not committed). The
    caller has checked that the number and the e-mail are free."""
    user = User(
        name=account.name,
        email=demo_email(account),
        email_verified_at=utc_now(),
        phone=account.phone,
        password_hash=hash_secret(secrets.token_urlsafe(32)),
        role=account.role,
        address=DEMO_ADDRESS,
        pincode=DEMO_PINCODE,
        location=DEMO_LOCATION,
        country_code=DEFAULT_COUNTRY,
    )
    database.add(user)
    database.flush()
    database.add(role_profile(account, user))
    database.flush()
    return user


def allowed_host_from(argv: list[str]) -> str | None:
    """--allow-database-host <host>, the only argument; SystemExit on anything else."""
    if not argv:
        return None
    if len(argv) == 2 and argv[0] == ALLOW_HOST_FLAG and argv[1].strip():
        return argv[1].strip()
    raise SystemExit(f"usage: python -m app.seeds.seed_test_accounts [{ALLOW_HOST_FLAG} <host>]")


def main(argv: list[str] | None = None) -> int:
    from app.database.session import SessionLocal

    allowed_host = allowed_host_from(sys.argv[1:] if argv is None else argv)
    settings = get_settings()
    try:
        ensure_allowed(settings, allowed_host)
    except SeedRefusedError as refusal:
        print(refusal)  # noqa: T201 command-line output
        return 1
    host, name = database_target(settings)
    print(f"Database: {name} on {host or 'a local socket'}")  # noqa: T201 command-line output
    database = SessionLocal()
    try:
        outcome = provision(database, settings, allowed_host)
    finally:
        database.close()
    for _, message in outcome.values():
        print(message)  # noqa: T201 command-line output
    statuses = [status for status, _ in outcome.values()]
    if CONFLICT in statuses:
        return 2
    return 3 if NOT_LINKED in statuses else 0


if __name__ == "__main__":
    sys.exit(main())
