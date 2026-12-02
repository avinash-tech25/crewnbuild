"""The Property ID registry (V2, docs/pending/property-id-v2-design.md).

    property_reference_codes   every Property ID ever issued, with the listing UUID it was
                               issued to (no foreign key: the row outlives the listing);
                               append-only: UPDATE, DELETE and TRUNCATE are refused
    property_reference_new_code()     nine random characters of 0-9 A-Z
    property_reference_issue(uuid)    the listing's own code if it has one, else a new one

Nothing reads the registry yet; 0014 connects it to property_listings. downgrade drops
the table and its functions, and with them every issued code: it is the full removal of
the feature, reachable only after 0014 is downgraded. Rolling the feature back is
downgrading 0014 only, which keeps every code.
"""

import sqlalchemy as sa
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

SCHEMA = "professional"
FIXED_PATH = "SET search_path = pg_catalog, pg_temp"
TAKEN = "uq_property_reference_codes__code"
FUNCTIONS = (
    "property_reference_new_code()",
    "property_reference_issue(uuid)",
    "property_reference_codes_refuse_change()",
)
# The same SQL as REGISTRY_SQL in app/modules/property/models.py.
REGISTRY_SQL = f"""
CREATE OR REPLACE FUNCTION {SCHEMA}.property_reference_new_code() RETURNS varchar
LANGUAGE plpgsql VOLATILE {FIXED_PATH} AS $$
DECLARE
    alphabet constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    drawn text := '';
    random_bytes bytea;
    byte_index integer;
    byte_value integer;
BEGIN
    WHILE length(drawn) < 9 LOOP
        random_bytes := uuid_send(gen_random_uuid());
        FOREACH byte_index IN ARRAY ARRAY[0, 1, 2, 3, 4, 5, 7, 9, 10, 11, 12, 13, 14, 15] LOOP
            byte_value := get_byte(random_bytes, byte_index);
            IF byte_value < 252 AND length(drawn) < 9 THEN
                drawn := drawn || substr(alphabet, mod(byte_value, 36) + 1, 1);
            END IF;
        END LOOP;
    END LOOP;
    RETURN drawn;
END;
$$;
CREATE OR REPLACE FUNCTION {SCHEMA}.property_reference_issue(listing uuid) RETURNS varchar
LANGUAGE plpgsql VOLATILE {FIXED_PATH} AS $$
DECLARE
    issued varchar;
BEGIN
    SELECT code INTO issued FROM {SCHEMA}.property_reference_codes WHERE listing_id = listing;
    IF FOUND THEN
        RETURN issued;
    END IF;
    FOR attempt IN 1..10 LOOP
        INSERT INTO {SCHEMA}.property_reference_codes (code, listing_id)
        VALUES ({SCHEMA}.property_reference_new_code(), listing)
        ON CONFLICT (code) DO NOTHING
        RETURNING code INTO issued;
        IF issued IS NOT NULL THEN
            RETURN issued;
        END IF;
    END LOOP;
    RAISE EXCEPTION USING ERRCODE = 'unique_violation', CONSTRAINT = '{TAKEN}',
        MESSAGE = 'property_reference_codes: no free Property ID after 10 draws';
END;
$$;
CREATE OR REPLACE FUNCTION {SCHEMA}.property_reference_codes_refuse_change() RETURNS trigger
LANGUAGE plpgsql {FIXED_PATH} AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE = 'restrict_violation',
        MESSAGE = 'property_reference_codes is append-only; ' || TG_OP || ' is not permitted';
END;
$$;
CREATE TRIGGER property_reference_codes_append_only BEFORE UPDATE OR DELETE ON {SCHEMA}.property_reference_codes
    FOR EACH ROW EXECUTE FUNCTION {SCHEMA}.property_reference_codes_refuse_change();
CREATE TRIGGER property_reference_codes_refuse_truncate BEFORE TRUNCATE ON {SCHEMA}.property_reference_codes
    FOR EACH STATEMENT EXECUTE FUNCTION {SCHEMA}.property_reference_codes_refuse_change();
"""


def upgrade() -> None:
    op.create_table(
        "property_reference_codes",
        sa.Column("code", sa.String(length=9), nullable=False),
        sa.Column("listing_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.CheckConstraint("code ~ '^[0-9A-Z]{9}$'", name=op.f("ck_property_reference_codes__code")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_property_reference_codes")),
        sa.UniqueConstraint("code", name=op.f(TAKEN)),
        sa.UniqueConstraint("listing_id", name=op.f("uq_property_reference_codes__listing_id")),
        sa.UniqueConstraint("code", "listing_id", name=op.f("uq_property_reference_codes__code_listing_id")),
        schema=SCHEMA,
    )
    op.execute(REGISTRY_SQL)


def downgrade() -> None:
    # The triggers go with the table.
    op.drop_table("property_reference_codes", schema=SCHEMA)
    for signature in FUNCTIONS:
        op.execute(f"DROP FUNCTION IF EXISTS {SCHEMA}.{signature}")
