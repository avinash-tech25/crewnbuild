# Property ID: permanent reference registry (design, for review)

> **SUPERSEDED (2026-11-30) by `property-id-v2-design.md`.** Kept for its test history
> (section 10). Do not implement from this document.

> **REVIEW ONLY: NOT PRODUCTION-APPROVED.** Nothing here is in the working application. The current pending
> implementation (`property-reference-id-backend.patch` and
> `20261127_0012_property_reference_code.py`, both in this folder) is unchanged. This
> document describes a revision of that implementation, tested in an isolated copy against
> a temporary `crewnbuild_test` database (section 10).

## 1. The problem it solves

In the current pending migration 0012, downgrade drops `property_listings.reference_code`,
so every code is lost. The next upgrade then draws a new random code for every listing. A
seller who wrote down `SE-K7Q2M9X4A`, or a buyer who quoted `BY-K7Q2M9X4A` in a call, would
find that ID gone after a rollback and reapply.

The pending design also does not remember codes of deleted listings. The unique constraint
only covers codes that are currently on a listing, so a deleted listing's code can be drawn
again. The chance is very small (36^9, about 10^14 codes), but it is not zero.

Requirements:

- An existing ID never changes, including across migration 0012 downgrade and upgrade.
- A deleted listing's ID is never reused.
- UUID primary keys are unchanged.
- Buy and Sell share the same underlying code. Only the prefix differs: `BY-` for a buyer,
  `SE-` for the seller.
- Existing application flows are unchanged: create, edit, gallery, status moves, publish,
  browse, enquiries and delete.

## 2. Registry table

```text
professional.property_reference_codes        append-only
    code        varchar(9)   PRIMARY KEY            pk_property_reference_codes
    listing_id  uuid         NOT NULL, UNIQUE       uq_property_reference_codes__listing_id
    created_at  timestamptz  NOT NULL DEFAULT now()
    UNIQUE (code, listing_id)                        uq_property_reference_codes__code_listing_id
    trigger property_reference_codes_append_only    BEFORE UPDATE OR DELETE -> raise
```

- **One row per code ever issued.** The primary key on `code` is what makes a code
  impossible to issue twice, whether its listing is live, deleted, or the database is
  downgraded.
- **`listing_id` is deliberately not a foreign key.** The row must outlive its listing: it
  survives listing deletion and a 0012 downgrade. The row holds a code and a UUID, so no
  personal data stays behind after an account or listing is deleted.
- **`UNIQUE (listing_id)`:** a listing has at most one code, ever.
- **`UNIQUE (code, listing_id)`:** this is the target of the listing's composite foreign
  key (section 3).
- **Append-only, enforced by the database.** A trigger refuses every UPDATE and DELETE.
  This copies the existing `admin_audit_logs` pattern (`app/modules/admin/models.py`): a
  `plpgsql` function created with the table, then dropped after the table. Even the
  application's own role cannot rewrite or remove an issued code. `TRUNCATE` is not a
  row-level operation and is not blocked. Only the test teardown uses it, and only in
  `crewnbuild_test`.

## 3. Relationship to `property_listings`

```text
property_listings
    id              uuid        PRIMARY KEY (unchanged, UUIDv7)
    reference_code  varchar(9)  NOT NULL, UNIQUE     uq_property_listings__reference_code
    FOREIGN KEY (reference_code, id)
        REFERENCES property_reference_codes (code, listing_id)
                                                     fk_property_listings__reference_code
```

- The column stays on the listing, so reads need no join and the API payload code is
  unchanged: `reference_code` plus `property_reference` = prefix + code.
- **The composite key ties the code to this exact listing.** A listing cannot carry a code
  that was never issued, nor one issued to another listing, live or deleted. Every case
  was checked in the database (section 10).
- The foreign key points only from listing to registry, so there is no circular
  dependency. The registry row is inserted first.
- The explicit constraint name `fk_property_listings__reference_code` is needed. The
  naming convention would produce `fk_property_listings__reference_code_id__property_reference_codes`,
  which is 65 characters, and PostgreSQL truncates names at 63.

## 4. Generation and permanent reservation

- **The code:** nine characters drawn with `secrets.choice` from `0-9A-Z`, using
  `new_reference_code()`, unchanged from the pending patch.
- **Reservation:** the registry row is written in the same transaction as the listing, by a
  mapper `before_insert` hook on `PropertyListing` (`register_reference_code`). The hook:
  1. assigns `listing.id = new_uuid7()` if the ORM has not yet assigned one, so the
     registry row and the listing share the same UUID (the UUID format and key are
     unchanged);
  2. assigns `listing.reference_code` if the caller did not set one;
  3. inserts `(code, listing_id)` into the registry, right before the listing's INSERT.

  The hook runs on every ORM insert, through the service or not, so a listing can never
  exist without its registry row.
- **The API cannot choose or change a code.** `reference_code` is not in the
  create or update schemas, so a value sent by the client is ignored on create and on
  PATCH (both tested).
- **Codes are permanent:** the column is never written after the INSERT, the composite
  key refuses any other value, and the registry row cannot change.

## 5. Listing creation, retries and failure scenarios

`PropertyListingService.add_with_reference_code` is the pending patch's retry loop with
one change. It retries when either of these constraints reports the clash:

```python
REFERENCE_CODE_TAKEN = ("pk_property_reference_codes", "uq_property_listings__reference_code")
```

| Scenario | What happens |
|---|---|
| Drawn code is free | One SAVEPOINT: registry row, then listing, then commit. The listing gets the code. |
| Drawn code is already issued (live listing, deleted listing, or a listing hidden by a downgrade) | The registry INSERT fails on `pk_property_reference_codes`. The SAVEPOINT rolls back, a new code is drawn, and it tries again. |
| Five draws in a row are all taken | 503 "Could not create the property listing, please try again". No listing and no registry row are written. |
| Any other integrity error (for example a bad `source_project_id`) | Re-raised unchanged. It is not mistaken for a code clash and not retried. |
| Two requests draw the same code at the same moment | The primary key lets one through. The other fails, rolls back its SAVEPOINT and draws again. |
| The transaction rolls back after the listing was written | The registry row rolls back with it, so no code is reserved and then left unused. |

With about 10^14 possible codes, a single retry is extremely rare and five in a row should
never happen unless something is wrong. The 503 is a guard, not an expected path.

## 6. Listing deletion

- **Deleting a listing** (`DELETE /property-listings/{id}`, or deleting its account)
  removes the listing, its images and its enquiries, exactly as today. The registry row
  remains, still holding the deleted listing's UUID, so the code is retired permanently.
- **A later draw of that code** fails on the registry's primary key and the service draws
  again. This was tested by forcing the deleted code as the first draw: the new listing
  got the second code.
- **Nothing outside the registry is kept.** The registry row records only that the code
  was issued. Everything else about the listing is gone.

## 7. Migration 0012 (v2)

### Upgrade

1. Create the registry, with its trigger, **only if it does not exist yet.** On a first
   upgrade from a true 0011 database it is created. After a downgrade it is already there
   with every code.
2. Add `property_listings.reference_code` as nullable.
3. **Restore:** each listing gets its registry code back in one statement,
   `UPDATE property_listings SET reference_code = registry.code FROM registry WHERE registry.listing_id = property_listings.id`.
4. **Backfill:** each listing still without a code draws one that is not in the registry,
   checked against an in-memory set of every code already issued. The new code is
   inserted into the registry and then set on the listing, in UUID order.
5. Make the column NOT NULL, add `uq_property_listings__reference_code` and add
   `fk_property_listings__reference_code`.

### Downgrade

- Drop `fk_property_listings__reference_code`, `uq_property_listings__reference_code` and
  the column.
- **Keep `property_reference_codes` and its trigger.** (Correction, 2026-11-30: an earlier
  version of this line cited migrations 0004 and 0005 as precedent. That was wrong: both
  restore their values on downgrade and then `DROP TABLE IF EXISTS` their backup tables.
  There is no precedent; V2 resolves this by splitting the registry into its own migration.)
- To give up the Property ID for good, drop the table by hand. That deliberately
  sacrifices the codes, so no migration does it automatically.

### What the sequence guarantees

| Situation at upgrade time | Result |
|---|---|
| Listing existed before the downgrade | Same UUID and same code as before (tested over two full cycles with 60 listings) |
| Listing created while on 0011 | New code, never one already issued |
| Listing deleted while on 0011 | Its code stays in the registry and is never reissued |
| No registry at all (first upgrade) | Every listing gets a unique new code, and the registry and trigger are created |

The migration still imports no application code: `test_revision_files_are_dated_and_import_no_application_code`
passes. It names every constraint explicitly with `op.f(...)`, so the names match the
models whether or not Alembic was given the naming convention.

## 8. Changes compared with the current pending patch

| File | Change |
|---|---|
| `app/modules/property/models.py` | Adds the `PropertyReferenceCode` model and its append-only trigger DDL. Adds the composite foreign key to `PropertyListing`. `reference_code` loses `default=new_reference_code`, because the `before_insert` hook now assigns it along with the registry row. |
| `app/modules/property/service.py` | The retry recognises both constraint names (`REFERENCE_CODE_TAKEN`). |
| `alembic/versions/20261127_0012_property_reference_code.py` | Replaced by v2 (section 7). |
| `tests/test_migration_0012.py` | Remove the skip marker. The test itself is unchanged and passes. |
| `tests/test_migrations.py`, `tests/test_health_db.py` | Expected head changes from `["0011"]` to `["0012"]`. |
| `tests/marketplace/test_purchase_migration.py` | Pass `opts={"target_metadata": Base.metadata}` to `MigrationContext.configure`, so migration 0008 recreates its constraints under the models' names. Without this, the test leaves misnamed constraints in the shared test tables for every later test. This is an existing test-isolation bug, independent of the Property ID. |
| Frontend | No change. `PropertyId.jsx` already shows the API's `property_reference`. |

`alembic/env.py` needs no change. At head, the registry is a model table and is compared
like any other.

## 9. Known limitations and unresolved risks

1. **Full Alembic chain not run from an empty database.** Migration 0002 adds
   `booking_payment_orders.booking_id -> partner.bookings`, so `alembic upgrade head` on
   an empty database needs Partner's baseline first. The isolated tests build 0011 with
   `create_all`, where that key is added only if `partner.bookings` exists. They then run
   0012 directly. No Partner schema was created. Before release, run 0012 on a restored
   copy of real data (point 2) with the full chain, Partner included.
2. **Not run on production-shaped data.** The backfill runs one row at a time
   (two statements per listing). That is fine for thousands of listings. For a very large
   table, batch it.
3. **At 0011, `alembic check` will report the kept registry.** After a downgrade, the
   0011 models do not know `property_reference_codes`, so checking the models against the
   database reports an extra table. This is expected. Re-upgrade, or document the table as
   a retained migration table.
4. **TRUNCATE bypasses the append-only trigger,** as it does for `admin_audit_logs`.
   Only a superuser or the table owner can TRUNCATE. Keep it out of every operational
   script that runs outside `crewnbuild_test`.
5. **Manual registry deletion permanently loses codes.** Dropping
   `property_reference_codes` and then upgrading again gives every listing a new code. The
   migration docstring states this.
6. **Data import (restructure step R9).** Any import that writes `property_listings` with
   raw SQL must write the registry row first, or the composite key refuses the listing.
   Inserts through the ORM are covered by the hook.
7. **Translations.** Only `en.js` has `property.id`, `property.copyId` and
   `property.idCopied`. The other six languages fall back to English for these three
   strings. Add them to `ar`, `hi`, `kn`, `ml`, `ta` and `te` if translated labels are wanted.
8. **Untested in a real browser.** The frontend was verified by its unit tests (jsdom),
   lint and a production build, not by a manual browser session. The clipboard fallback
   for plain-http LAN addresses was not exercised in a real browser.

## 10. Verification (REVIEW ONLY: not production-approved)

Run on 2026-11-30. The design was tested in an isolated temporary copy of the
Professional backend and frontend, against a temporary `crewnbuild_test` database that
had only the `professional` schema, owned by `crewnbuild_professional`. No Partner schema
or extra roles were created. The original `crewnbuild` database was not modified,
migration 0012 was not applied to it, and no Git operations were run.

| Area | Result |
|---|---|
| Backend: targeted registry tests (Property ID tests, the corrected head/health tests, migration 0012, `test_purchase_migration.py`) | **24 / 24 passed** |
| Backend: complete Professional suite | **572 / 572 passed** (561 existing + 11 temporary registry tests); 0 failed, 0 errors, 0 skipped |
| Frontend: complete test suite | **599 / 599 passed** (597 existing + 2 temporary) |
| Frontend: lint | **Passed**: 0 errors (45 existing warnings, none in the property files) |
| Frontend: production build | **Succeeded** |
| Backend lint and types | ruff clean on `app` and the existing tests. mypy has the same 1,081 errors as the working tree, none added |
| Full `alembic upgrade` from an empty database | **Not verified.** Migration 0002 adds `booking_payment_orders.booking_id -> partner.bookings`, which needs Partner's baseline first. Instead, 0011 was built with `create_all` and migration 0012 was run directly on it (section 9, point 1) |

What the 11 temporary registry tests covered:
- a code is generated and registered even when a listing is created outside the service;
- a code sent by the client is ignored;
- the retry gives up after five taken draws (503, nothing written);
- a deleted listing's code is never issued again;
- the code stays the same through edits, image changes and every status move, shown as
  `SE-` to the seller and `BY-` to a buyer;
- the database enforces NOT NULL, uniqueness and the composite key (a code never issued,
  and a code issued to another listing, are both refused);
- the registry is append-only;
- a first upgrade with no registry backfills every listing;
- UUIDs and codes are identical after two full downgrade/upgrade cycles;
- a listing added while downgraded gets a new code, and one deleted while downgraded
  keeps its code retired;
- the models and migration match exactly, checked with Alembic's `compare_metadata`.

Fixes made during testing, all in the temporary test file and none in production code:
the append-only checks expected `InternalError`, but psycopg reports the trigger's
`RAISE` as `ProgrammingError`; and one check asked for a SOLD listing as a buyer, who
can no longer see it.

Cleanup: `crewnbuild_test` was dropped (confirmed absent). The temporary copies,
scripts, logs and caches were deleted. A final hash comparison of the repository showed
no changed or removed files, and this document as the only added file.

Status: the working application is unchanged and the Property ID is **not integrated**.
`property-reference-id-backend.patch` and `20261127_0012_property_reference_code.py` in
this folder are the original pending implementation, unchanged. The registry design
above has not been applied to them.
