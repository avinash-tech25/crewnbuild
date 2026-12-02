"""Property listings are archived, never removed (V2, docs/pending/property-id-v2-design.md).

    property_listings.deleted_at   set by the delete; an archived listing is hidden everywhere
    photos and enquiries           ON DELETE CASCADE -> RESTRICT
    triggers                       a DELETE archives the row instead; TRUNCATE is refused;
                                   a listing's id never changes; an archived one stays archived

downgrade refuses while any listing is archived: dropping deleted_at would show archived
listings again, and removing them would lose their UUIDs. With none archived it reverses
everything.
"""

import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None

SCHEMA = "professional"
FIXED_PATH = "SET search_path = pg_catalog, pg_temp"
CHILD_KEYS = (
    ("property_listing_images", "fk_property_listing_images__listing_id__property_listings"),
    ("property_enquiries", "fk_property_enquiries__listing_id__property_listings"),
)
GUARDS = (
    ("property_listings_archive_on_delete", "BEFORE DELETE", "ROW"),
    ("property_listings_guard_update", "BEFORE UPDATE", "ROW"),
    ("property_listings_refuse_truncate", "BEFORE TRUNCATE", "STATEMENT"),
)
# The same SQL as LISTING_GUARDS_SQL in app/modules/property/models.py.
GUARD_FUNCTIONS_SQL = f"""
CREATE OR REPLACE FUNCTION {SCHEMA}.property_listings_archive_on_delete() RETURNS trigger
LANGUAGE plpgsql {FIXED_PATH} AS $$
BEGIN
    UPDATE {SCHEMA}.property_listings SET deleted_at = now() WHERE id = OLD.id AND deleted_at IS NULL;
    RETURN NULL;
END;
$$;
CREATE OR REPLACE FUNCTION {SCHEMA}.property_listings_guard_update() RETURNS trigger
LANGUAGE plpgsql {FIXED_PATH} AS $$
BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
        RAISE EXCEPTION USING ERRCODE = 'restrict_violation',
            MESSAGE = 'property_listings: a listing id never changes';
    END IF;
    IF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
        RAISE EXCEPTION USING ERRCODE = 'restrict_violation',
            MESSAGE = 'property_listings: an archived listing stays archived';
    END IF;
    RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION {SCHEMA}.property_listings_refuse_truncate() RETURNS trigger
LANGUAGE plpgsql {FIXED_PATH} AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE = 'restrict_violation',
        MESSAGE = 'property_listings: TRUNCATE is not permitted (a listing is archived, never removed)';
END;
$$;
"""
REFUSAL = (
    "0012 cannot be downgraded: archived property listings exist. Dropping deleted_at would show them "
    "again and removing them would lose their UUIDs (docs: property-id-v2-design.md, Release A)."
)


def child_keys(ondelete: str) -> None:
    for table, key in CHILD_KEYS:
        op.drop_constraint(op.f(key), table, type_="foreignkey", schema=SCHEMA)
        op.create_foreign_key(
            op.f(key),
            table,
            "property_listings",
            ["listing_id"],
            ["id"],
            source_schema=SCHEMA,
            referent_schema=SCHEMA,
            ondelete=ondelete,
        )


def upgrade() -> None:
    op.add_column(
        "property_listings", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True), schema=SCHEMA
    )
    op.create_index(
        op.f("ix_property_listings__seller_user_id_deleted_at"),
        "property_listings",
        ["seller_user_id", "deleted_at"],
        unique=False,
        schema=SCHEMA,
    )
    child_keys("RESTRICT")
    op.execute(GUARD_FUNCTIONS_SQL)
    for name, timing, level in GUARDS:
        op.execute(
            f"CREATE TRIGGER {name} {timing} ON {SCHEMA}.property_listings "
            f"FOR EACH {level} EXECUTE FUNCTION {SCHEMA}.{name}()"
        )


def downgrade() -> None:
    archived = op.get_bind().execute(
        sa.text(f"SELECT EXISTS (SELECT 1 FROM {SCHEMA}.property_listings WHERE deleted_at IS NOT NULL)")
    )
    if archived.scalar():
        raise RuntimeError(REFUSAL)
    for name, _timing, _level in GUARDS:
        op.execute(f"DROP TRIGGER IF EXISTS {name} ON {SCHEMA}.property_listings")
        op.execute(f"DROP FUNCTION IF EXISTS {SCHEMA}.{name}()")
    child_keys("CASCADE")
    op.drop_index(
        op.f("ix_property_listings__seller_user_id_deleted_at"), table_name="property_listings", schema=SCHEMA
    )
    op.drop_column("property_listings", "deleted_at", schema=SCHEMA)
