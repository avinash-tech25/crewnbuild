"""Load the reference data of both services (MG-03), after scripts/migrate.py.

    python scripts/seed.py                       reference data (every environment)
    python scripts/seed.py --with-test-accounts  also the OTP test accounts (never production)
    python scripts/seed.py --with-test-accounts --allow-database-host <host>
                                                 the same on a staging server whose database
                                                 is not on this machine

Reference data, in order: Professional's master catalog and subscription plan prices,
then Partner's service catalog and checklist templates. Every seed is idempotent, so the
script can be run again at any time. The first administrator is separate, because it
needs its own settings: python -m app.seeds.seed_admin_account (in professional/backend).

Like scripts/migrate.py, each backend uses its own .env; PROFESSIONAL_DATABASE_URL or
PARTNER_DATABASE_URL in the environment replace that backend's DATABASE_URL.
"""

import sys

from migrate import run_module

REFERENCE = [
    ("professional", "app.seeds.seed_master_catalog"),
    ("professional", "app.seeds.seed_subscription_plan_prices"),
    ("partner", "app.seeds.seed_service_catalog"),
    ("partner", "app.seeds.seed_service_checklists"),
]
TEST_ACCOUNTS = ("professional", "app.seeds.seed_test_accounts")
ALLOW_HOST_FLAG = "--allow-database-host"
USAGE = f"usage: python scripts/seed.py [--with-test-accounts [{ALLOW_HOST_FLAG} <host>]]"


def main(argv: list[str]) -> None:
    extra = argv[1:]
    with_test_accounts = extra[:1] == ["--with-test-accounts"]
    host_arguments = extra[1:]
    if extra and not with_test_accounts:
        sys.exit(USAGE)
    if host_arguments and (len(host_arguments) != 2 or host_arguments[0] != ALLOW_HOST_FLAG):
        sys.exit(USAGE)
    for service, module in REFERENCE:
        run_module(service, module)
    if with_test_accounts:
        run_module(*TEST_ACCOUNTS, *host_arguments)
    print("\nDone.")


if __name__ == "__main__":
    main(sys.argv)
