"""Property listings gain a short Property ID.

    property_listings.reference_code   nine characters of A-Z / 0-9, unique, NOT NULL

The application draws the code when it creates a listing (app/modules/property/models.py)
and never changes it; the API shows it as SE-<code> to the seller and BY-<code> to a
buyer. upgrade gives every existing listing its own code before the column becomes NOT
NULL. downgrade drops the column (the codes only; nothing else refers to them).
"""

import secrets

import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None

SCHEMA = "professional"
# The same alphabet and length as the application's new_reference_code().
ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
LENGTH = 9


def new_code() -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(LENGTH))


def upgrade() -> None:
    op.add_column("property_listings", sa.Column("reference_code", sa.String(length=LENGTH)), schema=SCHEMA)
    connection = op.get_bind()
    listing_ids = connection.execute(sa.text(f"SELECT id FROM {SCHEMA}.property_listings ORDER BY id")).scalars()  # noqa: S608 our schema
    used: set[str] = set()
    for listing_id in listing_ids.all():
        code = new_code()
        while code in used:
            code = new_code()
        used.add(code)
        connection.execute(
            sa.text(f"UPDATE {SCHEMA}.property_listings SET reference_code = :code WHERE id = :id"),  # noqa: S608 our schema
            {"code": code, "id": listing_id},
        )
    op.alter_column("property_listings", "reference_code", nullable=False, schema=SCHEMA)
    op.create_unique_constraint(
        op.f("uq_property_listings__reference_code"), "property_listings", ["reference_code"], schema=SCHEMA
    )


def downgrade() -> None:
    op.drop_constraint(op.f("uq_property_listings__reference_code"), "property_listings", type_="unique", schema=SCHEMA)
    op.drop_column("property_listings", "reference_code", schema=SCHEMA)
