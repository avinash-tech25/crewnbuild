# Property ID V2: listing archival, permanent ID registry (final design, for review)

> **STATUS (2026-12-01): IMPLEMENTED AND VERIFIED IN ISOLATION, NOT INTEGRATED, NOT
> PRODUCTION-APPROVED.** The V2 implementation exists only as the package in
> `docs/pending/` (section 12). It passed every Phase 4 test on a disposable database
> (section 14); nothing has been applied to the working application or to any real
> database. Integration waits for the product owner's explicit approval; production release
> additionally requires the conditions in sections 7 and 13.
>
> It replaces `property-reference-registry-design.md` (V1 registry, kept for its test
> history) and the V1 pending patch and migration (`property-reference-id-backend.patch`,
> `20261127_0012_property_reference_code.py`, kept unchanged, **not to be integrated**).

Status labels used below: **Decided** (approved by the product owner on 2026-11-30),
**Verified** (proved by the Phase 4 tests, section 14) / **Unverified** (not yet proved; listed
in section 14).

---

## 1. Requirements and decisions

| # | Requirement | Source |
|---|---|---|
| R1 | A listing's UUID is never regenerated, replaced or physically deleted in normal operation | Decided |
| R2 | Deleting a listing archives it (soft delete); photos, enquiries, messages, notifications stay | Decided |
| R3 | Archived listings stay hidden from sellers and buyers exactly as a deleted one is today; no new screen | Decided |
| R4 | Contact access and the shared request lists behave as today (an archived listing's enquiries count as gone) | Decided |
| R5 | Property ID: one 9-character code `[0-9A-Z]`, shown `SE-` to the seller and `BY-` to buyers | Decided |
| R6 | A code is generated only by a PostgreSQL `BEFORE INSERT` trigger (ORM, bulk, raw SQL, older backends) | Decided |
| R7 | An issued code is never changed and never reused, also after archival or physical removal | Decided |
| R8 | Photo and enquiry keys `RESTRICT`; database-level protection against physical deletion of listings | Decided |
| R9 | Registry protected against `UPDATE`, `DELETE` and `TRUNCATE`; owner-bypass limits documented; no new roles | Decided |
| R10 | Translations for ar, hi, kn, ml, ta, te, marked for native-speaker review | Decided |
| R11 | Re-listing the same physical property creates a new listing (new UUID, new code); the old one stays archived | Decided |

The Property ID identifies a **listing record**, not the physical property. It is a display
reference only: never a key in URLs, never an access credential, never accepted from a client.

---

## 2. Migration order: a correction to the Phase 1 plan

Phase 1 proposed 0012 registry, 0013 connect, 0014 archival. **That order is unsafe** and is
changed here:

Alembic is linear (one head per service). With archival on top (0014), rolling back the
Property ID (downgrading 0013) first requires downgrading 0014, and 0014 cannot be downgraded
once any listing is archived (dropping `deleted_at` would make archived listings visible again).
So the Property ID could never be rolled back in production after the first deletion.

Archival is a permanent foundation (once listings are archived it is forward-only); the
Property ID is the part that must stay reversible. The foundation goes first:

| Migration | Title | Reversible in production? |
|---|---|---|
| **0012** | `property_listing_archival` | Only while no listing is archived (downgrade refuses otherwise) |
| **0013** | `property_reference_registry` | Yes (only before 0014 is applied, or after it is downgraded) |
| **0014** | `property_reference_code` | Yes, at any time; codes are kept in the registry and restored |

Files (Alembic, Professional): `20261130_0012_property_listing_archival.py`,
`20261130_0013_property_reference_registry.py`, `20261130_0014_property_reference_code.py`,
revision chain `0011 -> 0012 -> 0013 -> 0014`.

**This changes the numbering you approved (0012 registry, 0013 connect). It needs your confirmation.**
The registry/connect split itself is unchanged; it moves one number up.

---

## 3. Database objects

All objects are in schema `professional`, owned by `crewnbuild_professional`. Names follow the
naming convention in `app/database/base.py`; the composite key is named explicitly because the
generated name (65 characters) exceeds PostgreSQL's 63.

### 3.1 Changes to `property_listings` (0012 and 0014)

| Object | Kind | Migration | Purpose |
|---|---|---|---|
| `deleted_at timestamptz NULL` | column | 0012 | Archival instant; `NULL` = live |
| `ix_property_listings__seller_user_id_deleted_at` | index | 0012 | My Listings: `seller = ? AND deleted_at IS NULL` |
| `property_listings_archive_on_delete` | trigger `BEFORE DELETE FOR EACH ROW` | 0012 | Turns any `DELETE` into an archive (3.3) |
| `property_listings_refuse_truncate` | trigger `BEFORE TRUNCATE FOR EACH STATEMENT` | 0012 | Refuses `TRUNCATE` (also via `CASCADE` from another table) |
| `property_listings_guard_update` | trigger `BEFORE UPDATE FOR EACH ROW` | 0012 | Refuses changing `id`; refuses changing `deleted_at` once set (archival is irreversible) |
| `reference_code varchar(9) NOT NULL` | column | 0014 | The issued code |
| `uq_property_listings__reference_code` | unique | 0014 | One listing per code (also the index for a future lookup) |
| `fk_property_listings__reference_code` | foreign key `(reference_code, id)` -> `property_reference_codes (code, listing_id)`, `ON UPDATE NO ACTION ON DELETE NO ACTION` | 0014 | The listing's code must be the code the registry issued **to this UUID** |
| `property_listings_issue_reference_code` | trigger `BEFORE INSERT FOR EACH ROW WHEN (NEW.reference_code IS NULL)` | 0014 | Issues the code (3.4) |

### 3.2 Changes to the child keys (0012)

| Key | Today | V2 |
|---|---|---|
| `fk_property_listing_images__listing_id__property_listings` | `ON DELETE CASCADE` | `ON DELETE RESTRICT` |
| `fk_property_enquiries__listing_id__property_listings` | `ON DELETE CASCADE` | `ON DELETE RESTRICT` |

Removing one photo from a gallery (`replace_property_listing_images`, an existing edit) still
deletes that photo's row; that is an edit, not a listing deletion, and is unchanged.

The ORM side matches: `PropertyListing.images` keeps `cascade="all, delete-orphan"` (the gallery
edit relies on it) and `passive_deletes=True`; the enquiry key's `ondelete` becomes `RESTRICT`.

### 3.3 Deletion protection (0012): why `DELETE` archives instead of failing

A `BEFORE DELETE` row trigger that updates the row and returns `NULL`:

```sql
UPDATE professional.property_listings SET deleted_at = COALESCE(deleted_at, now()) WHERE id = OLD.id;
RETURN NULL;   -- the DELETE itself is skipped
```

Chosen over a trigger that raises an error, because:

- **No release window.** Between applying 0012 and deploying the new backend, the old backend
  still runs `session.delete(listing)`. With a refusing trigger every seller's Delete would fail
  (500) during that window; with this trigger the old backend's delete archives the listing and
  answers as before. (SQLAlchemy logs a warning that 0 rows were deleted; it does not fail.)
- **Raw SQL is safe too.** An accidental `DELETE FROM property_listings ...` archives the rows.
- The new backend does not rely on it: it sets `deleted_at` explicitly. The trigger is the
  safety net.

`TRUNCATE` is refused outright (an archive of a whole table is never intended). `RESTRICT` on
the child keys is the second layer: even if the trigger were disabled, a listing with photos or
enquiries could not be removed. `DROP TABLE` is not covered by any trigger (3.7).

### 3.4 Property ID registry (0013)

`professional.property_reference_codes`

| Column / constraint | Definition |
|---|---|
| `id` | `uuid`, primary key `pk_property_reference_codes` (UUIDv7, like every table: CLAUDE.md "Keys") |
| `code` | `varchar(9) NOT NULL`, unique `uq_property_reference_codes__code` (the `ON CONFLICT` target) |
| `listing_id` | `uuid NOT NULL`, unique `uq_property_reference_codes__listing_id`. **Deliberately not a foreign key**, so the row outlives any listing |
| `created_at` | `timestamptz NOT NULL DEFAULT now()` |
| `ck_property_reference_codes__code` | `CHECK (code ~ '^[0-9A-Z]{9}$')` |
| `uq_property_reference_codes__code_listing_id` | `UNIQUE (code, listing_id)`: required by PostgreSQL as the target of the composite key |
| `property_reference_codes_append_only` | trigger `BEFORE UPDATE OR DELETE FOR EACH ROW`: raises |
| `property_reference_codes_refuse_truncate` | trigger `BEFORE TRUNCATE FOR EACH STATEMENT`: raises |

Functions (0013), all `LANGUAGE plpgsql`, `SECURITY INVOKER`, with
`SET search_path = pg_catalog, pg_temp` and fully qualified table names (no search-path hijack):

| Function | Does |
|---|---|
| `property_reference_new_code() RETURNS varchar` | Nine characters from `0-9A-Z`, cryptographically random: bytes of `uuid_send(gen_random_uuid())` (PostgreSQL core, `pg_strong_random`), skipping the fixed version/variant bytes, rejection sampling (`byte < 252`, then `byte % 36`) so every character is uniform. No extension is needed |
| `property_reference_issue(listing uuid) RETURNS varchar` | 1. if the registry already holds a code for `listing`, return it (restore); 2. otherwise up to **10** times: new code, `INSERT ... ON CONFLICT (code) DO NOTHING`, return it if inserted; 3. after 10 collisions `RAISE ... USING ERRCODE = 'unique_violation', CONSTRAINT = 'uq_property_reference_codes__code'` |
| `property_reference_codes_refuse_change() RETURNS trigger` | Raises for `UPDATE`, `DELETE`, `TRUNCATE` |

0014 adds `property_listings_issue_reference_code() RETURNS trigger`:
`NEW.reference_code := professional.property_reference_issue(NEW.id); RETURN NEW;`
(`NEW.id` is already set: column defaults, including `uuidv7()`, are applied before `BEFORE`
triggers run).

### 3.5 Relationships

```text
property_reference_codes (id PK, code UNIQUE, listing_id UNIQUE, UNIQUE(code, listing_id))
        ^  (reference_code, id)   composite FK, no cascade
        |
property_listings (id PK uuidv7, reference_code UNIQUE NOT NULL, deleted_at)
        ^  listing_id  RESTRICT                 ^  listing_id  RESTRICT
        |                                       |
property_listing_images                property_enquiries
```

The registry never points at listings; listings point at the registry. There is no cycle.
Messages, conversations and notifications have no key to listings (they carry the title as
text) and are untouched by any of this.

### 3.6 What the database guarantees, and how

| Guarantee | Enforced by |
|---|---|
| Every listing has a code | `NOT NULL` + the insert trigger |
| The code was issued to this exact UUID | composite FK `(reference_code, id)` -> `(code, listing_id)` |
| A listing's code never changes | the composite FK: the registry holds one code per `listing_id` (unique), so any other value fails |
| A listing's UUID never changes | the update guard (explicit error); also the composite FK and the child keys (no `ON UPDATE`) |
| A code is never issued twice or reused | unique `code` in the registry; registry rows can't be updated, deleted or truncated |
| A listing is never physically removed by `DELETE` / `TRUNCATE` | delete trigger (archives), truncate trigger (refuses), child keys `RESTRICT` |
| Archival can't be undone | update guard on `deleted_at` |
| No half-issued code | the registry row is inserted inside the listing's own statement and transaction; a rollback removes both |
| Concurrent inserts can't share a code | `ON CONFLICT (code) DO NOTHING` waits for the other transaction; if it commits, this one draws again |

### 3.7 Limits of trigger protection (accepted, documented)

The application role `crewnbuild_professional` **owns** these tables (as it owns every table,
including `admin_audit_logs`). An owner can `ALTER TABLE ... DISABLE TRIGGER`, `DROP TABLE` or
`ALTER TABLE ... DROP CONSTRAINT`. The triggers protect against mistakes in application code,
scripts and manual SQL, not against a deliberate act by the owner. This is the same exposure the
admin audit log has today. Closing it needs a separate migration-owner role and a reduced
application role; per your instruction **no role is added**. It is listed as a future option (11).

The registry may also receive inserts directly (the owner can insert). An inserted row only
reserves a code; it cannot attach that code to an existing listing (the FK requires the pair).

---

## 4. Migration details

### 4.1 0012 `property_listing_archival`

Upgrade:
1. `ADD COLUMN deleted_at timestamptz NULL` (no default, no table rewrite).
2. Create `ix_property_listings__seller_user_id_deleted_at`.
3. Drop and recreate the two child keys with `ON DELETE RESTRICT`.
4. Create the three listing guard functions and triggers (3.1, 3.3).

Downgrade:
1. **Refuse** if `EXISTS (SELECT 1 FROM property_listings WHERE deleted_at IS NOT NULL)`, with a
   message explaining why (dropping the column would publish archived listings again; deleting
   them would break R1). Nothing is changed when it refuses.
2. Otherwise drop the triggers and functions, restore both keys to `CASCADE`, drop the index and
   the column.

### 4.2 0013 `property_reference_registry`

Upgrade: create the table, its constraints, the three functions and the two triggers. Touches
nothing else.

Downgrade: drop the triggers, the functions and the table. **This destroys every issued code**,
by design: it is the full removal of the feature. It is only reachable after 0014 is downgraded.

### 4.3 0014 `property_reference_code`

Upgrade (one transaction):
1. `ADD COLUMN reference_code varchar(9) NULL`.
2. Backfill, set-based, one statement:
   `UPDATE professional.property_listings SET reference_code = professional.property_reference_issue(id)`.
   For a listing the registry already knows, the function returns its original code (restore);
   for any other it issues a new one. Archived listings are included (they keep their code).
3. `SET NOT NULL`; add `uq_property_listings__reference_code`; add the composite FK.
4. Create the insert trigger and its function.

The `UPDATE` in step 2 fires the 0012 update guard; it changes neither `id` nor `deleted_at`, so
it passes.

Downgrade: drop the insert trigger and function, the FK, the unique constraint and the column.
**The registry and every issued code stay.** Upgrading again restores every code (step 2).

### 4.4 Behaviour across cycles

| Operation | Listings, UUIDs | Codes |
|---|---|---|
| Upgrade 0012 | unchanged | (none yet) |
| Upgrade 0013 | unchanged | registry created, empty |
| Upgrade 0014 | unchanged | every listing issued a code (new database: none to issue) |
| Downgrade 0014 | unchanged | column gone, registry keeps all codes |
| Listing created while at 0013 | new UUID | none yet; issued on the next upgrade |
| Upgrade 0014 again | unchanged | every earlier listing gets its **original** code back; the new one gets a fresh code |
| Repeat any number of times | unchanged | unchanged |
| Downgrade 0013 | unchanged | **registry dropped: codes lost** (full feature removal; documented) |
| Downgrade 0012 | unchanged | refused if any listing is archived |

### 4.5 Feature rollback vs. destructive rebuild

- **Feature rollback** = downgrade to 0013. Safe, repeatable, loses nothing.
- **Full feature removal** = downgrade to 0012. Destroys the registry; codes issued afterwards
  start from scratch. Only on an explicit decision.
- **Archival rollback** = downgrade to 0011. Possible only before the first archival.
- **Destructive rebuild** (`migrate.py --down`, a new database, restoring a backup) is not a
  rollback. `migrate.py --down` on a database with archived listings stops at 0012 (refusal);
  an empty or test database goes all the way down cleanly. A restored backup (`pg_dump` /
  `pg_restore`) brings back the registry together with the listings, so codes survive it; the
  insert trigger only fires for rows whose code is `NULL`, which a dump never contains.

---

## 5. Backend (Professional)

| File | Change |
|---|---|
| `app/modules/property/models.py` | `PropertyReferenceCode` model; `PropertyListing.reference_code` (`server_default=FetchedValue()`, never set in Python) and `deleted_at`; child key `ondelete="RESTRICT"`; the functions and triggers as `DDL` `after_create` / `after_drop` events (the `admin_audit_logs` pattern) so test databases built with `create_all` match the migrations; docstring: new delete rules |
| `app/modules/property/service.py` | archival (below); `property_listing_payload(..., *, as_seller: bool)` (required, keyword-only) adds `reference_code` and `property_reference` (`SE-`/`BY-` + code); create catches `IntegrityError` whose `error.orig.diag.constraint_name == "uq_property_reference_codes__code"` -> rollback, **503** "Could not create the property listing, please try again"; anything else re-raised. No retry loop in Python (the trigger retries) |
| `app/modules/property/links.py` | archived listings excluded (below) |
| `app/modules/property/router.py` | delete docstring only ("archives"); routes, guards and answers unchanged |

The prefix comes only from the session: `as_seller` is `listing.seller_id == user.id` (detail)
or fixed by the endpoint (seller endpoints `True`, browse `False`). No request parameter can
influence it. `reference_code` stays out of `PropertyListingCreate` / `PropertyListingUpdate`;
Pydantic ignores unknown fields, so a client-sent value never reaches the model, and the
trigger only fills `NULL` anyway.

### 5.1 Archival: every place a deleted listing must stay invisible

One helper, `live_listing(database, listing_id)` (the row or `None` when missing **or archived**),
and the filter `PropertyListing.deleted_at.is_(None)` in queries.

| Place | Today after a delete | V2 |
|---|---|---|
| `delete_property_listing` | row removed, `{"deleted": true}` | `deleted_at = now()`, `{"deleted": true}`; a second delete 404 (as today) |
| `owned_property_listing` (edit, gallery, status, delete, enquiry list) | 404 | 404 |
| `fetch_my_property_listings` | absent | filtered out |
| `browse_property_listings` (also the assistant's browse tool) | absent | filtered out |
| `fetch_property_listing` | 404 | 404 |
| `send_property_request` | 404 | 404 |
| `links.listing_shows_file_to` (photo/video access) | not shown | archived listings skipped |
| `links.accepted_enquiry_between` (contact rule) | enquiry gone, so `False` | enquiries of archived listings ignored, so `False` |
| `links.enquiries_of` (/project-requests lists) | gone | enquiries of archived listings left out |
| `links.lock_enquiry` (accept / reject) | `None` (not an enquiry) | `None` for an archived listing's enquiry |

`projects/request_service.py`, `projects/people.py`, `files/file_access.py` and
`assistant/tools.py` reach listings only through these functions and need **no change**.

### 5.2 Account deletion

Unchanged and unaffected: it is already a soft delete; it never touches property rows; a deleted
account's listings keep their UUID and code. **Existing behaviour reported, not changed:** a
deleted owner's LISTED listings stay visible to buyers (seller shown as "Deleted account").
That predates this work and is outside its scope.

### 5.3 Bulk and raw inserts

Covered by the trigger: ORM `add`, `bulk_save_objects`, Core `insert(PropertyListing)`, raw SQL,
`COPY`, the R9 data import, older backends. One limit: after a bulk or Core insert the Python
objects do not hold the generated code; read it back (`RETURNING` or a query) if needed.

---

## 6. Frontend

The Property ID display was built earlier (2026-11-27) and is in the working tree of the
application, **not yet committed** as far as this package can tell (no Git commands were run, so
it could not be diffed against the committed version). It renders whatever `property_reference`
the API returns and nothing when it is absent, so it is harmless before the backend ships. It is
part of the V2 integration package (section 12) and must go into the same change:

| File | Property ID part |
|---|---|
| `src/features/property/components/PropertyId.jsx` | the whole file (new): the ID with a copy button; truncated on cards, wrapped in the detail panel; nothing when the ID is missing |
| `src/features/property/components/SellListingCard.jsx` | line 19 `import PropertyId`, line 87 `<PropertyId reference={listing.property_reference} />` |
| `src/features/property/components/PropertyDetailPanel.jsx` | line 38 `import PropertyId`, line 155 `<PropertyId reference={listing.property_reference} wrap />` |
| `src/features/property/propertyCards.test.jsx` | the three Property ID tests (lines 64-121): Buy cards and detail panel show the backend ID and copy it whole; My Listings cards show `SE-`; no ID shows nothing |
| `src/i18n/locales/en.js` | lines 3763-3765: `property.id`, `property.copyId`, `property.idCopied` |

Full snapshots of the first four files (identical to the working tree on 2026-12-01) are in
`property-id-v2-frontend-ui/`; `en.js` (342 KB) is not copied, its three lines are listed above.
`PropertyBuySellHub.jsx` is unchanged (it already reloads a listing's detail from the API).

`property-id-v2-frontend.patch` adds the same three keys to `src/i18n/locales/{ar,hi,kn,ml,ta,te}.js`,
each block marked `// NEEDS NATIVE-SPEAKER REVIEW: Property ID strings (added 2026-11-30, not
reviewed).` No layout or workflow changes; delete messages and the delete button are unchanged
(the API answer is unchanged).

---

## 7. Release and rollback

Two releases, independent of each other. Deployment is **not** assumed atomic: every step below
is safe while the previous backend version is still running.

### Release A: archival

| Step | Action | Old backend meanwhile |
|---|---|---|
| A1 | Apply 0012 | Works, but see **the transition window** below: its `DELETE` archives (trigger) and answers `{"deleted": true}`, yet it still shows the archived listing |
| A2 | Deploy the new backend | n/a |

#### The transition window (between A1 and A2, and during a pre-archival rollback)

The old backend does not know `deleted_at`. While it runs against a database that has 0012, a
listing deleted through it is archived by the trigger, not removed, and the old backend keeps
treating it as live:

- **Visibility:** the archived listing stays in the seller's My Listings, and, if it was LISTED or
  UNDER_OFFER, in buyers' browse results and detail view. The seller sees the listing they just
  deleted come back; deleting it again answers `{"deleted": true}` and changes nothing.
- **Contact access:** its accepted enquiries still unlock the seller's and buyer's phone and
  e-mail (the contact rule), and its pending enquiries can still be accepted or rejected.
- **Files:** its photos and video still open for anyone who may see it.

This contradicts R3 and R4 for as long as the window lasts. Nothing is lost (the row, UUID,
photos and enquiries are kept), and everything is hidden correctly once the new backend runs.
The same exposure happens if the old backend is redeployed while 0012 is still applied (the
pre-archival rollback below), and a delete during that time also makes the rollback impossible
(the rollback gate fails).

**Required procedure (one of the two):**

1. **Back to back (preferred).** In one announced maintenance window: take the backup, apply
   0012, deploy the new backend immediately, smoke-test (delete a listing; confirm it is gone from
   My Listings, browse, detail and the request lists). Keep the gap between A1 and A2 as short as
   the deployment allows; any delete in the gap is exposed until A2.
2. **Deletion paused.** If A1 and A2 cannot run back to back, pause property deletion for the
   whole transition before applying 0012 (for example a maintenance notice on Buy & Sell, or
   blocking `DELETE /api/v1/property-listings/{id}` at the proxy), and lift it only after A2 is
   live. This needs no code change; the mechanism depends on the hosting and must be chosen and
   rehearsed with the release.

The same rule applies to a pre-archival rollback: pause deletion (or run it back to back) from
redeploying the old backend until 0012 is downgraded.

Rollback of A:
- Before any listing is archived: deploy the old backend, then downgrade 0012.
- **After the first archival, A is forward-only.** The old backend does not know `deleted_at` and
  would show archived listings again; 0012 refuses to downgrade. Problems are fixed forward. This
  is the main operational risk of the whole change (10).

### Release A: backup, rehearsal and recovery (required before production)

1. **Backup.** Immediately before A1, take a full `pg_dump -Fc` of `crewnbuild` (both schemas) and
   prove it by restoring it into a scratch database. Record both Alembic versions. Keep WAL
   archiving / point-in-time recovery on if the host provides it.
2. **Rehearsal** on a restored copy of production, with the release builds, using the chosen
   transition procedure (back to back, or deletion paused): apply 0012 while the old backend
   runs; delete a listing through the old backend (it must answer `{"deleted": true}` and archive,
   and it will stay visible until the new backend runs: the transition window); deploy the new
   backend; check that archived listings appear nowhere (My Listings,
   browse, detail, request lists, contact). Rehearse the pre-archival rollback (old backend, then
   downgrade 0012) on a second copy.
3. **Rollback gate.** Before any backend rollback, run
   `SELECT count(*) FROM professional.property_listings WHERE deleted_at IS NOT NULL`.
   Zero: the A rollback above is allowed. Above zero: **no backend older than A2 may be deployed**
   (it would publish archived listings again), and 0012 refuses to downgrade. Fix forward.
4. **Recovery from data damage** (not a rollback): restore the backup into a new database, compare,
   and copy back what is needed; a full restore loses everything written since the backup and is
   the last resort. Archived rows and the registry are in every backup, so a restore never
   re-issues or loses a Property ID.

### Release B: Property ID

| Step | Action | Old backend meanwhile |
|---|---|---|
| B1 | Apply 0013 | Unaffected |
| B2 | Apply 0014 | Works: the trigger fills `reference_code`, which it never mentions |
| B3 | Deploy the new backend (answers carry `property_reference`) | n/a |
| B4 | Deploy the frontend (translations) | Can go any time; it shows nothing until B3 |

Rollback of B (in this order: **code first, then the database**):
1. Deploy the previous backend (it runs fine against 0014).
2. Optionally downgrade 0014; the codes stay in the registry and return on the next upgrade.
3. Downgrade 0013 only to remove the feature for good (destroys the codes).

Order of releases: A then B, so B can be rolled back without touching A. They may ship together
(A1, B1, B2, then one backend deploy); rollback still follows the tables above.

---

## 8. Tests (permanent, in the Professional suite)

| File | Covers |
|---|---|
| `tests/property/test_property_reference.py` (new) | automatic generation; format; client-supplied value ignored (create and update); `SE-` for every seller view, `BY-` for browse and buyer detail; same code for both; stable across edit, gallery change, status moves, archival; registry row written; duplicate code refused; forced collisions retried (generator replaced for the test); exhaustion -> 503 and nothing left behind; append-only (`UPDATE`, `DELETE`, `TRUNCATE` refused); code of an archived listing kept and never reissued; composite key refuses a foreign or changed code; raw SQL insert gets a code; bulk ORM insert gets a code; insert with a pre-registered code for its own UUID accepted, for another UUID refused; concurrent creates on two connections (no shared code, no deadlock); rolled-back insert leaves no registry row |
| `tests/property/test_property_archival.py` (new) | delete archives (row, UUID, code, photos, enquiries kept); hidden from My Listings, browse, detail, enquiry, file access; contact rule and request lists as before; accept/reject on an archived listing's enquiry as before; raw `DELETE` archives; `TRUNCATE` refused; child keys `RESTRICT`; `id` change refused; un-archiving refused; re-listing creates a new UUID and code, old row untouched; account deletion leaves listings, UUIDs, codes |
| `tests/property/test_property.py` | existing delete tests also assert the row is kept |
| `tests/test_migration_0012.py` (replaces the skipped V1 test) | 0012 up/down/up; UUIDs and rows unchanged; downgrade refused with an archived row; keys and triggers present/absent |
| `tests/test_migration_0013_0014.py` (new) | empty backfill; existing-listing backfill; 0014 down/up restores every code; listing created while at 0013 gets a fresh code; repeated cycles; no UUID or code change; downgrade to 0012 leaves no registry objects; row counts equal |
| `tests/test_migrations.py`, `tests/test_health_db.py` | expected head `0014` |
| `tests/conftest.py` | `empty_written_tables` only: every table with a trigger gets `ALTER TABLE ... DISABLE TRIGGER USER`, then `TRUNCATE ... CASCADE`, then `ENABLE TRIGGER USER`, all in one transaction, so an error rolls the switch back and the triggers are never left off. Nothing else ever disables them. `test_property_archival.py` checks that every guard is enabled after a cleanup |

Plus: the full Professional suite, `ruff`, `mypy` (no new errors), the frontend suite, lint and
build, and the full-chain run (9).

---

## 9. Full migration-chain verification

On a disposable `crewnbuild_test` with **both** schemas, laid out exactly as
`infrastructure/database/create_database_and_roles.sql` does it (no new roles, no role or
permission changes):

```text
python scripts/migrate.py --up      Professional 0001 -> Partner head -> Professional 0014
python scripts/migrate.py --check   models and database match, both services
python scripts/migrate.py --down    in reverse, to empty (no archived rows in this run)
python scripts/migrate.py --up
```

then, with seeded synthetic listings (live, archived, with photos and enquiries), Professional
cycles `0014 -> 0013 -> 0014` and `0014 -> 0011` refusal at 0012, comparing UUIDs, codes and row
counts after each step. `migrate.py` is used unchanged; it receives the test database through
`PROFESSIONAL_DATABASE_URL` / `PARTNER_DATABASE_URL`, built in memory by a temporary helper from
each backend's own settings with only the database name replaced (never printed, logged or
written to disk). **Verified** on 2026-11-30: all of it ran and passed (section 14).

---

## 10. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| Release A is forward-only once a listing is archived | MEDIUM | Ship A on its own first; rehearse on a restored copy of production |
| Transition window: the old backend shows archived listings and their enquiries still open contact details (7) | MAJOR (time-limited) | Apply 0012 and deploy the new backend back to back, or pause property deletion for the transition (7) |
| Archived listings' details and photo references are kept indefinitely; no purge path (13) | MAJOR (release condition) | Privacy policy and terms confirmed before production release (13) |
| The Property ID UI is uncommitted working-tree code outside the patches (6) | MEDIUM | Integrate the files listed in 6 / 12 in the same change |
| The application role owns the tables and can bypass every trigger | MEDIUM (accepted) | Same as the audit log; future migration-owner role (11) |
| `migrate.py --down` stops at 0012 on a database with archived listings | LOW | Intended (R1); documented; teardown of such a database is a rebuild, not a downgrade |
| Downgrading 0013 destroys the codes | LOW | Only reachable on purpose (after 0014 down); documented |
| The old backend logs a SQLAlchemy "0 rows deleted" warning during release A | LOW | Expected; gone after A2 |
| The listing delete trigger hides an intended `DELETE` (e.g. a future erasure request) | LOW | Such a requirement would need its own reviewed migration; nothing does it today |
| Translations by a non-native writer | LOW | Marked for review |
| Deleted owners' LISTED listings remain visible to buyers | LOW (pre-existing) | Reported only |

## 11. Not in scope (possible later)

A migration-owner role separate from the application role; search by Property ID; the ID in
enquiry and assistant answers; an admin view of archived listings.

## 12. The V2 integration package (`docs/pending/`)

### V2: to integrate (all of these, in one change, after approval)

| Package item | Applies to | Contents |
|---|---|---|
| `property-id-v2-backend.patch` | `professional/backend` | 15 files: `app/modules/property/{models,service,links,router}.py`; the three migrations (new files); `tests/conftest.py`; `tests/property/test_property.py`; new `tests/property/test_property_reference.py` and `tests/property/test_property_archival.py`; `tests/test_migration_0012.py` (replaces the skipped V1 test); new `tests/test_migration_0013_0014.py`; `tests/test_migrations.py` and `tests/test_health_db.py` (head `0014`) |
| `property-id-v2-migrations/` | `professional/backend/alembic/versions/` | `20261130_0012_property_listing_archival.py`, `20261130_0013_property_reference_registry.py`, `20261130_0014_property_reference_code.py`: identical to the copies inside the backend patch, kept as plain files for reading |
| `property-id-v2-frontend-ui/` | `professional/frontend/src/features/property/` | snapshots of `components/PropertyId.jsx`, `components/SellListingCard.jsx`, `components/PropertyDetailPanel.jsx`, `propertyCards.test.jsx` (already in the working tree; include them, do not copy over them) |
| `src/i18n/locales/en.js` (working tree, not copied) | `professional/frontend` | lines 3763-3765, the three English strings |
| `property-id-v2-frontend.patch` | `professional/frontend` | the three strings in `ar`, `hi`, `kn`, `ml`, `ta`, `te` (marked for native-speaker review) |
| `property-id-v2-docs.patch` | `docs/` | `technical-architecture.md` (DB-08 in 9.3, the `property_listings` row in section 10) and `coverage-professional.md` (the same row) |
| `property-id-v2-design.md` | (reference) | this document |

`docs/schema-comparison.md` maps old columns to their new homes and lists no new-only column,
and `docs/CONNECTIONS.md` describes the old application's code paths: neither changes.

### V1: superseded, not to be integrated (kept for history only)

| File | Status |
|---|---|
| `property-reference-id-backend.patch` | V1 backend: a Python-generated code, no registry, no archival. Unchanged since 2026-11-27 |
| `20261127_0012_property_reference_code.py` | V1 migration 0012: its downgrade loses every code. Unchanged since 2026-11-27; V2 reuses the number 0012 for archival |
| `property-reference-registry-design.md` | V1 registry design with the V1 test history; marked superseded on 2026-11-30 (its 0004/0005 claim corrected) |

The working tree also holds `tests/test_migration_0012.py` in its V1 form (skipped); the V2
backend patch replaces it.

Unchanged and not needed: `tests/marketplace/test_purchase_migration.py` (the readiness-round
isolation fix is not needed: the V2 schema comparison looks only at the property tables).

---

## 13. Data retention (mandatory production-release condition)

What V2 keeps, and for how long:

- When a seller deletes a listing, the listing row is **archived, not removed, and kept
  indefinitely**: title, description, property type, address, pincode, city, state, price and
  every other listing field; the cover image and video addresses; the gallery photo addresses
  (`property_listing_images`); its enquiries with buyer, seller, status and offer amount; and its
  UUID and Property ID. The uploaded files themselves were never removed by a listing delete,
  before or after V2.
- The Property ID registry keeps every issued code with its listing UUID, indefinitely
  (append-only).
- There is **no purge or expiry path**: no job, endpoint or migration removes archived listings,
  and the database guards refuse `DELETE` (it archives) and `TRUNCATE`. Removing archived data
  (for example on an erasure request) would need its own reviewed change.
- Account deletion is unchanged: it anonymises the account and leaves its listings as they were
  (section 5.2).

What this changes for users: before V2 a seller's delete removed the listing, its photos'
addresses and its enquiries from the database; with V2 they are kept, only hidden.

**Release condition (mandatory, not met yet):** before Release A reaches production, the owner of
the legal documents (`docs/legal/README.md`) must confirm that the Privacy Policy and the Terms
cover this retention (what is kept after a listing is deleted, for how long, and how a person can
ask for its removal), and record that confirmation with this release. This document does not
propose any legal wording. If the current documents do not cover it, the release waits for their
update through the existing legal-documents process.

---

## 14. Implementation and verification status (Phase 4, 2026-11-30)

The package in section 12 was applied to an isolated copy outside the repository and tested
against a disposable `crewnbuild_test` (both schemas, created and dropped for this run; no roles
created or changed; `crewnbuild` never connected to).

| Check | Result |
|---|---|
| Targeted backend tests (reference, archival, migrations 0012 / 0013-0014, existing property tests, health, migration history) | **31 / 31 passed** |
| Full Professional backend suite | **580 / 580 passed** (the original 560, minus the skipped V1 test it replaces, plus 21 new) |
| Frontend tests | **597 / 597 passed** |
| Frontend lint / production build | 0 errors (the existing 45 warnings) / passed |
| ruff / mypy | clean / 1,081 errors, unchanged from the original (none added) |
| `scripts/migrate.py --up`, `--check`, `--down`, `--up`, Professional and Partner | **passed**; 0012, 0013, 0014 run after the Partner chain; `--check` finds no difference in either service; after `--down` only the two empty `alembic_version` tables remain |
| Seeded database checks on the migrated database (3 listings, one archived, a photo, an enquiry) | **24 / 24 passed**: raw `DELETE` archives; three 0014 down/up cycles keep every UUID and Property ID; full removal keeps every UUID; the 0012 downgrade is refused while a listing is archived; photos and enquiries kept throughout |
| Patches | apply cleanly and reproduce every V2 file exactly |
| Cleanup | `crewnbuild_test` dropped and verified absent (`crewnbuild_test_remaining = 0`); isolated copy, helper scripts, logs and caches deleted; no synthetic data anywhere else |

Defects found in Phase 4 were in the new tests only (a lock wait, a result conversion, a
transaction opened twice, one wrong expectation) and are fixed in the backend patch; the product
code and the migrations did not change.

**Not verified:** the Partner test suite (no Partner code changed); the Property ID UI files in
section 6 against a diff of the committed version (no Git commands were run); a manual browser
check; the Release A rehearsal on a restored copy of production (section 7, required before
release); native-speaker review of the six translations; the privacy/terms confirmation
(section 13, required before release).
