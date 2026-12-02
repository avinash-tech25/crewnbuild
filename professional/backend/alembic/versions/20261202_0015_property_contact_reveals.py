"""Get Owner Details: who asked for a seller's phone (app/modules/property/models.py
PropertyContactReveal).

    property_contact_reveals   one row per listing and buyer: the buyer's confirmed
                               number, how many times they asked, first and last time

upgrade creates the new, empty table; no existing table, column or row is touched.
downgrade drops the table, and with it every reveal record (who asked for which
seller's phone); nothing else is affected.
"""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None

SCHEMA = "professional"
TABLE = "property_contact_reveals"


def upgrade() -> None:
    op.create_table(
        TABLE,
        sa.Column("listing_id", sa.Uuid(), nullable=False),
        sa.Column("buyer_user_id", sa.Uuid(), nullable=False),
        sa.Column("seller_user_id", sa.Uuid(), nullable=False),
        sa.Column("contact_phone", sa.String(length=15), nullable=False),
        sa.Column("reveal_count", sa.Integer(), server_default="1", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("last_revealed_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False),
        sa.CheckConstraint("reveal_count >= 1", name=op.f("ck_property_contact_reveals__reveal_count")),
        sa.ForeignKeyConstraint(
            ["listing_id"],
            [f"{SCHEMA}.property_listings.id"],
            name=op.f("fk_property_contact_reveals__listing_id__property_listings"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["buyer_user_id"],
            [f"{SCHEMA}.users.id"],
            name=op.f("fk_property_contact_reveals__buyer_user_id__users"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["seller_user_id"],
            [f"{SCHEMA}.users.id"],
            name=op.f("fk_property_contact_reveals__seller_user_id__users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_property_contact_reveals")),
        sa.UniqueConstraint(
            "listing_id", "buyer_user_id", name=op.f("uq_property_contact_reveals__listing_id_buyer_user_id")
        ),
        schema=SCHEMA,
    )
    op.create_index(
        op.f("ix_property_contact_reveals__buyer_user_id"), TABLE, ["buyer_user_id"], unique=False, schema=SCHEMA
    )
    op.create_index(
        op.f("ix_property_contact_reveals__seller_user_id_created_at"),
        TABLE,
        ["seller_user_id", "created_at"],
        unique=False,
        schema=SCHEMA,
    )


def downgrade() -> None:
    # Removes every reveal record; the indexes and constraints go with the table.
    op.drop_index(op.f("ix_property_contact_reveals__seller_user_id_created_at"), table_name=TABLE, schema=SCHEMA)
    op.drop_index(op.f("ix_property_contact_reveals__buyer_user_id"), table_name=TABLE, schema=SCHEMA)
    op.drop_table(TABLE, schema=SCHEMA)
