"""Property listings get their Property ID (V2, docs/pending/property-id-v2-design.md).

    property_listings.reference_code   NOT NULL, unique; (reference_code, id) references
                                       property_reference_codes (code, listing_id), so a
                                       listing holds only the code issued to its own UUID
    BEFORE INSERT trigger              issues a code to every new listing that names none
                                       (the ORM, bulk and raw inserts, an older backend)

upgrade gives every existing listing, archived ones included, the code the registry
already holds for its UUID, or a new one. downgrade drops the column, its constraints and
the trigger; the registry and every issued code stay, so upgrading again restores them.
No listing id is read or written other than to look up its code.
"""

import sqlalchemy as sa
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None

SCHEMA = "professional"
FIXED_PATH = "SET search_path = pg_catalog, pg_temp"
ISSUE_FUNCTION = "property_listings_issue_reference_code"
# The same SQL as ISSUE_SQL in app/modules/property/models.py.
ISSUE_SQL = f"""
CREATE OR REPLACE FUNCTION {SCHEMA}.{ISSUE_FUNCTION}() RETURNS trigger
LANGUAGE plpgsql {FIXED_PATH} AS $$
BEGIN
    NEW.reference_code := {SCHEMA}.property_reference_issue(NEW.id);
    RETURN NEW;
END;
$$;
CREATE TRIGGER {ISSUE_FUNCTION} BEFORE INSERT ON {SCHEMA}.property_listings
    FOR EACH ROW WHEN (NEW.reference_code IS NULL) EXECUTE FUNCTION {SCHEMA}.{ISSUE_FUNCTION}();
"""


def upgrade() -> None:
    op.add_column("property_listings", sa.Column("reference_code", sa.String(length=9), nullable=True), schema=SCHEMA)
    # One statement: restored from the registry where it knows the listing, issued otherwise.
    op.execute(f"UPDATE {SCHEMA}.property_listings SET reference_code = {SCHEMA}.property_reference_issue(id)")
    op.alter_column("property_listings", "reference_code", nullable=False, schema=SCHEMA)
    op.create_unique_constraint(
        op.f("uq_property_listings__reference_code"), "property_listings", ["reference_code"], schema=SCHEMA
    )
    op.create_foreign_key(
        op.f("fk_property_listings__reference_code"),
        "property_listings",
        "property_reference_codes",
        ["reference_code", "id"],
        ["code", "listing_id"],
        source_schema=SCHEMA,
        referent_schema=SCHEMA,
    )
    op.execute(ISSUE_SQL)


def downgrade() -> None:
    op.execute(f"DROP TRIGGER IF EXISTS {ISSUE_FUNCTION} ON {SCHEMA}.property_listings")
    op.execute(f"DROP FUNCTION IF EXISTS {SCHEMA}.{ISSUE_FUNCTION}()")
    op.drop_constraint(
        op.f("fk_property_listings__reference_code"), "property_listings", type_="foreignkey", schema=SCHEMA
    )
    op.drop_constraint(op.f("uq_property_listings__reference_code"), "property_listings", type_="unique", schema=SCHEMA)
    # The registry keeps every code; the next upgrade gives each listing its own back.
    op.drop_column("property_listings", "reference_code", schema=SCHEMA)
