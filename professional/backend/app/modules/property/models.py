"""Property tables (technical-architecture.md section 10, domain Property): houses and
plots offered for sale, and buyers' enquiries.

    property_listings          UUID; seller_id -> seller_user_id,
                               price -> price_amount
    property_listing_images    UUID
    property_enquiries         the property rows of the old requests table
                               (request_type PROPERTY_BUYER_TO_SELLER), split out;
                               sender_id -> buyer_user_id, receiver_id -> seller_user_id,
                               quotation_amount -> offer_amount
    property_reference_codes   every Property ID ever issued, append-only

A listing is separate from a construction project: its own lifecycle (DRAFT -> LISTED
-> SOLD) and its own asking price. An enquiry keeps the old request lifecycle (pending,
accepted, rejected) and is answered through the same /project-requests accept and
reject endpoints as before; it answers the request attributes those flows read
(sender, receiver, request_type, quotation_amount, project_id None).

A listing also has a short Property ID: `reference_code`, nine characters of 0-9 / A-Z.
The database issues it, never Python: a BEFORE INSERT trigger draws a random code and
records it in property_reference_codes, so every way of inserting a listing (the ORM,
a bulk insert, raw SQL, an older backend) gets one. The registry keeps every code ever
issued, with the listing's UUID and no key to the listing, so a code is never issued
twice and a listing's code comes back after a migration cycle. The composite key
(reference_code, id) -> (code, listing_id) means a listing can only hold the code
issued to its own UUID, so the code never changes. The API shows it as SE-<code> to
the seller and BY-<code> to a buyer; only the code is stored.

Every key is a UUID. The Python attribute names stay the old ones (seller_id, price,
sender_id, receiver_id, property_listing_id ...), so the ported service and the API
keys are unchanged. Times are timestamptz read as naive UTC.

Delete rules (9.3): a listing is never removed. Its delete archives it (`deleted_at`),
and from then on it is hidden everywhere exactly as a removed one was: its photos and
enquiries stay, with the same UUID and Property ID. The database holds to this: a
DELETE of a listing row archives it instead (trigger), TRUNCATE is refused, an archived
listing cannot be brought back, a listing's id never changes, and its photos and
enquiries are RESTRICT. It keeps its seller (RESTRICT; accounts are soft-deleted); its
optional source project is SET NULL; an enquiry keeps its buyer and seller (RESTRICT).
The application role owns these tables and could disable the triggers; they guard
against mistakes, not against the owner (the admin audit log has the same limit).
"""

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    DDL,
    Boolean,
    CheckConstraint,
    FetchedValue,
    Float,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    event,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.config import PROFESSIONAL_SCHEMA
from app.database.base import Base, UuidPrimaryKeyMixin
from app.database.types import NaiveUtcTimestamp, naive_utc_now
from app.modules.labour_supply.models import account_fk, created_at_column

PROPERTY_STATUS_DRAFT = "DRAFT"
PROPERTY_STATUS_LISTED = "LISTED"
PROPERTY_STATUS_UNDER_OFFER = "UNDER_OFFER"
PROPERTY_STATUS_SOLD = "SOLD"
PROPERTY_STATUS_WITHDRAWN = "WITHDRAWN"
PROPERTY_STATUSES = (
    PROPERTY_STATUS_DRAFT,
    PROPERTY_STATUS_LISTED,
    PROPERTY_STATUS_UNDER_OFFER,
    PROPERTY_STATUS_SOLD,
    PROPERTY_STATUS_WITHDRAWN,
)
# What a buyer browsing the market can see.
PROPERTY_PUBLIC_STATUSES = (PROPERTY_STATUS_LISTED, PROPERTY_STATUS_UNDER_OFFER)
# The listing kind the Buy search shows, in every locality (a constant, not a column).
LISTING_TYPE_SALE = "SALE"
# Which status may follow which; any other move is refused.
PROPERTY_STATUS_TRANSITIONS = {
    PROPERTY_STATUS_DRAFT: (PROPERTY_STATUS_LISTED, PROPERTY_STATUS_WITHDRAWN),
    PROPERTY_STATUS_LISTED: (PROPERTY_STATUS_UNDER_OFFER, PROPERTY_STATUS_SOLD, PROPERTY_STATUS_WITHDRAWN),
    PROPERTY_STATUS_UNDER_OFFER: (PROPERTY_STATUS_LISTED, PROPERTY_STATUS_SOLD, PROPERTY_STATUS_WITHDRAWN),
    PROPERTY_STATUS_SOLD: (),
    PROPERTY_STATUS_WITHDRAWN: (PROPERTY_STATUS_LISTED,),
}

# The enquiry's request kind, as the old requests rows stored it.
PROPERTY_REQUEST_TYPE = "PROPERTY_BUYER_TO_SELLER"
ENQUIRY_STATUSES = ("pending", "accepted", "rejected")

# The short Property ID: the stored code, and the prefix each side reads it with.
REFERENCE_CODE_LENGTH = 9
SELL_REFERENCE_PREFIX = "SE-"
BUY_REFERENCE_PREFIX = "BY-"
# The constraint the database names when ten draws in a row were all taken.
REFERENCE_CODE_TAKEN = "uq_property_reference_codes__code"


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(value) for value in values)})"


class PropertyReferenceCode(UuidPrimaryKeyMixin, Base):
    """Every Property ID ever issued, with the listing it was issued to. Append-only;
    `listing_id` is deliberately not a foreign key, so the row outlives anything."""

    __tablename__ = "property_reference_codes"
    __table_args__ = (
        CheckConstraint("code ~ '^[0-9A-Z]{9}$'", name="code"),
        # The target of the listing's composite key (PostgreSQL needs this exact pair).
        UniqueConstraint("code", "listing_id"),
    )

    code: Mapped[str] = mapped_column(String(REFERENCE_CODE_LENGTH), nullable=False, unique=True)
    listing_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False, unique=True)
    created_at: Mapped[datetime] = created_at_column()


class PropertyListing(UuidPrimaryKeyMixin, Base):
    __tablename__ = "property_listings"
    __table_args__ = (
        CheckConstraint(_in("status", PROPERTY_STATUSES), name="status"),
        CheckConstraint("price_amount >= 0", name="price"),
        # Named here: the generated name is longer than PostgreSQL's 63 characters.
        ForeignKeyConstraint(
            ["reference_code", "id"],
            ["property_reference_codes.code", "property_reference_codes.listing_id"],
            name="fk_property_listings__reference_code",
        ),
        Index("ix_property_listings__seller_user_id_deleted_at", "seller_user_id", "deleted_at"),
    )

    seller_id: Mapped[uuid.UUID] = account_fk("seller_user_id")
    # Issued by the database on insert (never set here); read back after the insert.
    reference_code: Mapped[str] = mapped_column(
        String(REFERENCE_CODE_LENGTH), nullable=False, unique=True, server_default=FetchedValue()
    )
    # Optional origin; deleting a construction project never deletes a listing.
    source_project_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL"), index=True
    )
    title: Mapped[str] = mapped_column(String(180), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    property_type: Mapped[str] = mapped_column(String(60), nullable=False)
    listing_type: Mapped[str] = mapped_column(String(30), nullable=False)
    address: Mapped[str] = mapped_column(Text, nullable=False)
    pincode: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    country: Mapped[str | None] = mapped_column(String(60), default="India", index=True)
    state: Mapped[str | None] = mapped_column(String(120))
    city: Mapped[str | None] = mapped_column(String(120))
    price: Mapped[Decimal] = mapped_column("price_amount", Numeric(14, 2), nullable=False, default=0)
    is_negotiable: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    carpet_area: Mapped[float] = mapped_column(Float, default=0)
    built_up_area: Mapped[float] = mapped_column(Float, default=0)
    land_area: Mapped[float] = mapped_column(Float, default=0)
    bedrooms: Mapped[int] = mapped_column(Integer, default=0)
    bathrooms: Mapped[int] = mapped_column(Integer, default=0)
    floors: Mapped[int] = mapped_column(Integer, default=1)
    floor_type: Mapped[str | None] = mapped_column(String(40))
    furnishing: Mapped[str | None] = mapped_column(String(60))
    age_years: Mapped[int] = mapped_column(Integer, default=0)
    facing: Mapped[str | None] = mapped_column(String(40))
    status: Mapped[str] = mapped_column(String(30), nullable=False, default=PROPERTY_STATUS_DRAFT, index=True)
    cover_image_url: Mapped[str | None] = mapped_column(String(500))
    video_url: Mapped[str | None] = mapped_column(String(500))
    listed_at: Mapped[datetime | None] = mapped_column(NaiveUtcTimestamp)
    sold_at: Mapped[datetime | None] = mapped_column(NaiveUtcTimestamp)
    created_at: Mapped[datetime] = created_at_column()
    # Set by the delete; an archived listing is hidden everywhere, and stays archived.
    deleted_at: Mapped[datetime | None] = mapped_column(NaiveUtcTimestamp)

    seller = relationship("User", foreign_keys=[seller_id])
    images = relationship(
        "PropertyListingImage",
        back_populates="listing",
        cascade="all, delete-orphan",
        passive_deletes=True,
        order_by="(PropertyListingImage.sort_order, PropertyListingImage.id)",
    )


class PropertyListingImage(UuidPrimaryKeyMixin, Base):
    """A gallery photo on a listing: the address the upload service returned."""

    __tablename__ = "property_listing_images"

    listing_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("property_listings.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    image_url: Mapped[str] = mapped_column(String(500), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = created_at_column()

    listing = relationship("PropertyListing", back_populates="images")


class PropertyEnquiry(UuidPrimaryKeyMixin, Base):
    """A buyer's enquiry (with an optional offer) about one listing."""

    __tablename__ = "property_enquiries"
    __table_args__ = (
        CheckConstraint(_in("status", ENQUIRY_STATUSES), name="status"),
        CheckConstraint("offer_amount IS NULL OR offer_amount > 0", name="offer_amount"),
    )

    property_listing_id: Mapped[uuid.UUID] = mapped_column(
        "listing_id", ForeignKey("property_listings.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    sender_id: Mapped[uuid.UUID] = account_fk("buyer_user_id")
    receiver_id: Mapped[uuid.UUID] = account_fk("seller_user_id")
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="pending", index=True)
    quotation_amount: Mapped[Decimal | None] = mapped_column("offer_amount", Numeric(14, 2))
    quotation_created_at: Mapped[datetime | None] = mapped_column("offered_at", NaiveUtcTimestamp)
    created_at: Mapped[datetime] = created_at_column()

    sender = relationship("User", foreign_keys=[sender_id])
    receiver = relationship("User", foreign_keys=[receiver_id])
    listing = relationship("PropertyListing")

    # The request attributes the shared /project-requests flows read.
    request_type = PROPERTY_REQUEST_TYPE
    project_id = None
    project = None


class PropertyContactReveal(UuidPrimaryKeyMixin, Base):
    """A buyer who asked for a seller's phone through Get Owner Details (migration 0015):
    one row per listing and buyer, counted again when they ask again. `contact_phone` is
    the buyer's own number as they confirmed it, kept so the seller knows who asked."""

    __tablename__ = "property_contact_reveals"
    __table_args__ = (
        UniqueConstraint("listing_id", "buyer_user_id"),
        CheckConstraint("reveal_count >= 1", name="reveal_count"),
        Index("ix_property_contact_reveals__seller_user_id_created_at", "seller_user_id", "created_at"),
    )

    listing_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("property_listings.id", ondelete="RESTRICT"), nullable=False
    )
    buyer_id: Mapped[uuid.UUID] = account_fk("buyer_user_id")
    seller_id: Mapped[uuid.UUID] = mapped_column(
        "seller_user_id", ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    contact_phone: Mapped[str] = mapped_column(String(15), nullable=False)
    reveal_count: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    created_at: Mapped[datetime] = created_at_column()
    last_revealed_at: Mapped[datetime] = mapped_column(
        NaiveUtcTimestamp, nullable=False, default=naive_utc_now, server_default=text("now()")
    )


# ---- the database side: the same SQL as migrations 0012, 0013 and 0014 (tests compare
# the two), so a database built from these models behaves as a migrated one ----

SCHEMA = PROFESSIONAL_SCHEMA
# Every function runs with a fixed search path and names its tables in full.
FIXED_PATH = "SET search_path = pg_catalog, pg_temp"

# 0012: a listing is never removed, never brought back from the archive, never renumbered.
LISTING_GUARD_FUNCTIONS = (
    "property_listings_archive_on_delete()",
    "property_listings_guard_update()",
    "property_listings_refuse_truncate()",
)
LISTING_GUARDS_SQL = f"""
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
CREATE TRIGGER property_listings_archive_on_delete BEFORE DELETE ON {SCHEMA}.property_listings
    FOR EACH ROW EXECUTE FUNCTION {SCHEMA}.property_listings_archive_on_delete();
CREATE TRIGGER property_listings_guard_update BEFORE UPDATE ON {SCHEMA}.property_listings
    FOR EACH ROW EXECUTE FUNCTION {SCHEMA}.property_listings_guard_update();
CREATE TRIGGER property_listings_refuse_truncate BEFORE TRUNCATE ON {SCHEMA}.property_listings
    FOR EACH STATEMENT EXECUTE FUNCTION {SCHEMA}.property_listings_refuse_truncate();
"""  # noqa: S608 (our own schema and names)

# 0013: the registry. New codes: nine characters, each uniform over 0-9 A-Z, from the
# random bytes of gen_random_uuid() (pg_strong_random; bytes 6 and 8 carry the version
# and variant and are skipped; a byte of 252 or more is skipped so mod 36 stays uniform).
NEW_CODE_SQL = f"""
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
"""
REGISTRY_FUNCTIONS = (
    "property_reference_new_code()",
    "property_reference_issue(uuid)",
    "property_reference_codes_refuse_change()",
)
# A listing the registry already knows gets its own code back; any other gets a new one,
# drawn again (up to ten times) while the draw is taken. ON CONFLICT waits for a
# concurrent insert of the same code and then draws again if that one committed.
REGISTRY_SQL = f"""{NEW_CODE_SQL.strip()}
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
    RAISE EXCEPTION USING ERRCODE = 'unique_violation', CONSTRAINT = '{REFERENCE_CODE_TAKEN}',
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
"""  # noqa: S608 (our own schema and names)

# 0014: every new listing whose insert names no code gets one.
ISSUE_FUNCTION = "property_listings_issue_reference_code"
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


def drop_functions_sql(signatures: tuple[str, ...]) -> str:
    return "".join(f"DROP FUNCTION IF EXISTS {SCHEMA}.{signature};\n" for signature in signatures)


def ddl(statement: str) -> DDL:
    return DDL(statement)  # type: ignore[no-untyped-call]


event.listen(PropertyReferenceCode.__table__, "after_create", ddl(REGISTRY_SQL))
event.listen(PropertyReferenceCode.__table__, "after_drop", ddl(drop_functions_sql(REGISTRY_FUNCTIONS)))
event.listen(PropertyListing.__table__, "after_create", ddl(LISTING_GUARDS_SQL + ISSUE_SQL))
event.listen(
    PropertyListing.__table__, "after_drop", ddl(drop_functions_sql((*LISTING_GUARD_FUNCTIONS, f"{ISSUE_FUNCTION}()")))
)
