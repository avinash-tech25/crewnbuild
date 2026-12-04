# CrewnBuild database report

Read-only study of commit `15601b8` (branch `restructure`), 24 November 2026.

**How this was made.** Every `models.py` and migration was read. The service code behind the main journeys was read; other modules were searched for where each table is created and used. The table catalogue (section 2) was generated from the SQLAlchemy models without a database connection. The migrations were replayed as SQL text and compared with the models. No database was contacted, no `.env` file was opened, and nothing was migrated. The live databases may therefore differ from what is described here.

**Path shorthand.** `P/` is `professional/backend/app/modules/`. `R/` is `partner/backend/app/modules/`. Inside section 2, a path such as `identity/service.py` is relative to that service's `app/modules/`, except `seeds/...` and `scripts/...`, which are relative to `app/`.

**Contents:** 1 Overview · 2 Table catalogue · 3 RBAC · 4 Professional-Partner connection · 5 Data flows · 6 Diagrams · 7 Observations and open questions

---

## 1. Overview

### 1.1 Stack

| | Professional | Partner |
|---|---|---|
| Language and framework | Python 3.12, FastAPI 0.162.6 | Same |
| ORM | SQLAlchemy 2.1.8 (declarative, typed) | Same |
| Migrations | Alembic 1.14.0, head `0011` | Alembic 1.14.0, head `0003` |
| Driver | psycopg 3.3.9 | Same |
| Database | PostgreSQL 18, database `crewnbuild` | **Same database** |
| Schema | `professional` | `partner` |
| Database role | `crewnbuild_professional` | `crewnbuild_partner` |
| Tables in models | 99 | 24 |
| Views published | `professional.v_partner_requesters` | `partner.v_professional_bookings` |
| Files | S3 (`files` table); old bytes in `files.content` | Local disk, encrypted job photos and face captures |

Sources: `professional/backend/requirements.txt`, `partner/backend/requirements.txt`, `infrastructure/database/create_database_and_roles.sql`, `app/core/config.py` and `app/database/` in each service. Tests use `crewnbuild_test`, which has the same layout.

### 1.2 How the services are separated

One shared database, with one schema and one database role per service. There is no shared or separate auth service: each service has its own accounts, sessions, cookies and rate-limit tables. A House Owner's account exists only in `professional.users`; a technician's account exists only in `partner.technicians`.

| What crosses | How | Where |
|---|---|---|
| Who the requester is | ES256 hand-off token, valid for at most 60 seconds, one use | `app/core/security/access_tokens.py` in both services |
| Requester details | Partner reads `professional.v_partner_requesters` (SELECT only) | `P/accounts/partner_view.py`, `R/requesters/repository.py` |
| Booking state | Professional reads `partner.v_professional_bookings` (SELECT only) | `R/bookings/professional_view.py`, `P/accounts/repository.py:60` |
| Foreign key Partner to Professional | `partner.bookings.requested_by_user_id` -> `professional.users.id`, RESTRICT | Partner migration `0001`; `R/bookings/models.py` |
| Foreign key Professional to Partner | `professional.booking_payment_orders.booking_id` -> `partner.bookings.id`, RESTRICT (table now unused) | Professional migration `0002` |
| HTTP calls or an event bus between services | **None found** | |

Partner's realtime messages use PostgreSQL LISTEN/NOTIFY, but only between Partner's own processes (`R/realtime/hub.py`).

### 1.3 Migration order

The schemas refer to each other, so `scripts/migrate.py` runs: Professional `0001` -> Partner head -> Professional head. Partner's `alembic/env.py` refuses to run before Professional's baseline exists.

| Service | Revision | What it does |
|---|---|---|
| Professional | 0001 | All baseline tables, audit trigger, requester view and grants |
| Professional | 0002 | Foreign key from `booking_payment_orders` to `partner.bookings` |
| Professional | 0003 | `rate_limit_events` |
| Professional | 0004 | Data fix: names that were phone numbers; creates `migration_0004_names_backup` |
| Professional | 0005 | Data fix: engineer category; creates `migration_0005_engineer_category_backup` |
| Professional | 0006 | Drops seven Store Manager tables; narrows engineer category to SITE_ENGINEER |
| Professional | 0007 | Terms and privacy consent on `users` |
| Professional | 0008 | Purchase payment tables; `purchase_orders.project_id` becomes nullable |
| Professional | 0009 | `purchase_orders.request_key`, `purchase_order_items.received_at` |
| Professional | 0010 | Store usage: `site_material_usages.daily_record_id` nullable, plus `note` |
| Professional | 0011 | Assistant conversations and messages |
| Partner | 0001 | All baseline tables, requester foreign key, bookings view and grants |
| Partner | 0002 | `rate_limit_events`, `weather_forecasts` |
| Partner | 0003 | Terms and privacy consent on `technicians` |

**Models against migrations.** The replay matched every column, constraint and index, with one difference: see 7.2 item 4. The two backup tables exist only in migrations (by design). Each schema also has `alembic_version`.

### 1.4 Seeds

| Seed | Loads |
|---|---|
| `professional/backend/app/seeds/seed_master_catalog.py` + `master_catalog_seed.sql` | Catalog categories, subcategories, brands, units, products, variants (idempotent). `master_catalog_checks.sql` is read-only checks |
| `.../seeds/seed_admin_account.py` | The first Global Super Admin (run by hand) |
| `.../seeds/seed_test_accounts.py` | Test House Owner and Builder; refused in production |
| `partner/backend/app/seeds/seed_service_catalog.py` | `catalog_services` |
| `.../seeds/seed_service_checklists.py` | `catalog_service_checklist_steps` |

### 1.5 Conventions

- Keys are UUIDs, mostly UUIDv7 made by the application (camera tables mostly use UUIDv4). Exceptions with other keys are shown in the catalogue.
- Python attribute names are often older than column names: `contractor_id` in code is column `builder_id`; `register_id` is `daily_record_id`; `service_request_id` is `booking_id`. The catalogue shows both.
- Times are `timestamptz`. Ported code reads them as naive UTC through `NaiveUtcTimestamp` (`app/database/types.py`).
- Enums are text columns with a CHECK constraint, or plain text with no constraint. No PostgreSQL enum types are used.

---

## 2. Table catalogue

### 2.1 How to read it

- **Default:** `db:` is a database default, `app:` is set by SQLAlchemy. `on update` is set on ORM updates.
- **Other indexes** leaves out primary keys and unique constraints.
- Generated index names follow `ix_<table>__<columns>`; unnamed unique constraints follow `uq_<table>__<columns>`.
- Meanings come from model comments and docstrings. Where a column has no comment, the meaning is a plain reading of its name and foreign key.

### 2.2 Professional service: schema `professional`, 99 tables

#### Professional module `identity`

##### `professional.users`

- **Model:** `User`, `professional/backend/app/modules/identity/models.py:88`
- **Purpose:** The account of every Professional person: House Owner, Builder, Engineer, Supplier, administrator.
- **Row created:** Sign-up (`identity/service.py` `_signup`), OAuth sign-up (`identity/oauth_sign_in_service.py`), admin creation (`admin/account_service.py`), seeds.
- **Status / enums / soft delete:** role: see CHECK. status: ACTIVE, SUSPENDED, DELETED. Soft delete: `deleted_at` + status DELETED (anonymised by `accounts/account_deletion_service.py`).
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `name` | VARCHAR(150) | no | - | Name |
| `email` | VARCHAR(255) | yes | - | Email |
| `email_verified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: email verified |
| `phone` | VARCHAR(20) | no | db: empty text | Mobile number; "" when none yet (administrators' number is on admin_profiles) |
| `password_hash` | VARCHAR(255) | no | - | One-way hash: password |
| `role` | VARCHAR(30) | no | - | Role |
| `status` | VARCHAR(20) | no | db: ACTIVE; app: 'ACTIVE' | Status (values above) |
| `address` | TEXT | no | db: empty text | Address |
| `pincode` | VARCHAR(10) | no | db: empty text | Pincode |
| `location` | VARCHAR(180) | yes | - | Area, district, state from the PIN code |
| `country_code` | VARCHAR(60) | yes | app: 'India' | Country **name** as free text, default "India" (not a code) |
| `rating` | FLOAT | no | db: 0; app: 0 | Stored rating; no code writes it |
| `profile_image_url` | VARCHAR(500) | yes | - | Address: profile image |
| `terms_version` | VARCHAR(20) | yes | - | Terms version |
| `privacy_version` | VARCHAR(20) | yes | - | Privacy version |
| `terms_accepted_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: terms accepted |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |
| `deleted_at` | TIMESTAMP WITH TIME ZONE | yes | - | When deleted (soft delete) |

- **Foreign keys:** none
- **Unique:** `uq_users__country_code_phone` (upper(coalesce(nullif(btrim(country_code), ''), 'India')), phone) where `phone <> '' AND deleted_at IS NULL`; `uq_users__email` (lower(email)) where `email IS NOT NULL AND deleted_at IS NULL`
- **Other indexes:** (pincode); (role)
- **CHECK:** `role`: `role IN ('OWNER', 'BUILDER', 'SUPPLIER', 'ENGINEER', 'PROFESSIONAL', 'GLOBAL_SUPER_ADMIN', 'LOCATION_SUPER_ADMIN', 'MANAGER')`; `status`: `status IN ('ACTIVE', 'SUSPENDED', 'DELETED')`
- **Relationships:** referenced by 63 Professional tables and by `partner.bookings`

##### `professional.user_sessions`

- **Model:** `UserSession`, `professional/backend/app/modules/identity/models.py:167`
- **Purpose:** One refresh token of one sign-in (a token family).
- **Row created:** Sign-in, sign-up and every refresh (`identity/session_service.py`).
- **Status / enums / soft delete:** revoke_reason (no CHECK): rotated, logout, reuse, password_reset, expired, revoked_by_user, account_deleted, admin_phone_changed.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `user_id` | UUID | no | - | User (row of `users`) |
| `token_family_id` | UUID | no | - | Groups the rows of one sign-in |
| `refresh_token_hash` | VARCHAR(64) | no | - | SHA-256 of the refresh token |
| `csrf_secret_hash` | VARCHAR(64) | no | - | SHA-256 of the family's CSRF token |
| `replaced_by_session_id` | UUID | yes | - | Next session row of the family |
| `user_agent` | VARCHAR(400) | yes | - | User agent |
| `ip_address` | INET | yes | - | Ip address |
| `expires_at` | TIMESTAMP WITH TIME ZONE | no | - | When: expires |
| `last_used_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | When: last used |
| `revoked_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: revoked |
| `revoke_reason` | VARCHAR(20) | yes | - | Revoke reason |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `replaced_by_session_id` -> `user_sessions.id` (SET NULL); `user_id` -> `users.id` (CASCADE)
- **Unique:** (refresh_token_hash)
- **Other indexes:** (replaced_by_session_id); (token_family_id); (user_id); (user_id) where `revoked_at IS NULL`
- **Relationships:** many-to-one to `user_sessions`; many-to-one to `users`; one-to-many from `user_sessions`

##### `professional.user_oauth_identities`

- **Model:** `UserOAuthIdentity`, `professional/backend/app/modules/identity/models.py:199`
- **Purpose:** A linked Google or Microsoft account.
- **Row created:** OAuth sign-up or connect. Removed on account deletion.
- **Status / enums / soft delete:** provider: google, microsoft (no CHECK).
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `user_id` | UUID | no | - | User (row of `users`) |
| `provider` | VARCHAR(20) | no | - | Provider |
| `subject` | VARCHAR(255) | no | - | The provider's stable account id |
| `email` | VARCHAR(255) | yes | - | Email |
| `last_login_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last login |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `user_id` -> `users.id` (CASCADE)
- **Unique:** (provider, subject); (provider, user_id)
- **Other indexes:** (user_id)
- **Relationships:** many-to-one to `users`

##### `professional.email_verification_codes`

- **Model:** `EmailVerificationCode`, `professional/backend/app/modules/identity/models.py:219`
- **Purpose:** Current e-mail code for an address (one row per address, overwritten).
- **Row created:** Requesting an e-mail code (`identity/email_verification_service.py`).
- **Status / enums / soft delete:** purpose (no CHECK): SIGNUP, password reset, or PROFILE:<hash>.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `email` | VARCHAR(255) | no | - | Email |
| `purpose` | VARCHAR(30) | no | app: 'SIGNUP' | Purpose |
| `code_hash` | VARCHAR(255) | no | - | One-way hash: code |
| `expires_at` | TIMESTAMP WITH TIME ZONE | no | - | When: expires |
| `attempts` | INTEGER | no | db: 0; app: 0 | Attempts |
| `last_sent_at` | TIMESTAMP WITH TIME ZONE | no | - | When: last sent |
| `verified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: verified |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** none
- **Unique:** (email)
- **Other indexes:** none
- **Relationships:** none

##### `professional.phone_verification_codes`

- **Model:** `PhoneVerificationCode`, `professional/backend/app/modules/identity/models.py:235`
- **Purpose:** Current WhatsApp code for a mobile number (one row per number).
- **Row created:** Requesting a WhatsApp code (`identity/phone_verification_service.py`).
- **Status / enums / soft delete:** purpose (no CHECK): SIGNUP, LOGIN.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `phone` | VARCHAR(15) | no | - | Phone |
| `purpose` | VARCHAR(30) | no | app: 'SIGNUP' | Purpose |
| `code_hash` | VARCHAR(255) | no | - | One-way hash: code |
| `expires_at` | TIMESTAMP WITH TIME ZONE | no | - | When: expires |
| `attempts` | INTEGER | no | db: 0; app: 0 | Attempts |
| `last_sent_at` | TIMESTAMP WITH TIME ZONE | no | - | When: last sent |
| `verified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: verified |
| `verification_token_hash` | VARCHAR(64) | yes | - | Hash of the one-time token given after a correct code |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** none
- **Unique:** (phone)
- **Other indexes:** none
- **Relationships:** none

##### `professional.otp_send_events`

- **Model:** `OtpSendEvent`, `professional/backend/app/modules/identity/models.py:256`
- **Purpose:** One counted WhatsApp code request, for send limits.
- **Row created:** Each code request (`identity/repository.py`). Rows over a day old are removed as new ones are written.
- **Status / enums / soft delete:** kind: PHONE, IP.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `kind` | VARCHAR(10) | no | - | Kind (values above) |
| `subject_hash` | VARCHAR(64) | no | - | SHA-256 of the number or address |
| `occurred_at` | TIMESTAMP WITH TIME ZONE | no | - | When: occurred |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** none
- **Unique:** none
- **Other indexes:** (kind, subject_hash, occurred_at); (occurred_at)
- **CHECK:** `kind`: `kind IN ('PHONE', 'IP')`
- **Relationships:** none

##### `professional.user_verification_reviews`

- **Model:** `UserVerificationReview`, `professional/backend/app/modules/identity/models.py:272`
- **Purpose:** An administrator's decision on a builder's or supplier's documents; history is kept.
- **Row created:** Admin > Verification (`admin/verification_service.py`).
- **Status / enums / soft delete:** status (no CHECK): APPROVED, REJECTED, MORE_INFO_REQUESTED; PENDING is derived when no row exists. `is_current` marks the live decision.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `user_id` | UUID | no | - | User (row of `users`) |
| `verification_type` | VARCHAR(60) | no | app: 'IDENTITY' | Verification type |
| `status` | VARCHAR(30) | no | - | Status (values above) |
| `documents_reviewed` | TEXT | yes | - | Documents reviewed |
| `reviewer_id` | UUID | yes | - | Reviewer (row of `users`) |
| `reviewer_email` | VARCHAR(255) | yes | - | Reviewer email |
| `scope` | VARCHAR(20) | no | - | Scope (values above) |
| `notes` | TEXT | yes | - | Notes |
| `expires_on` | DATE | yes | - | Date: expires |
| `is_current` | BOOLEAN | no | db: true; app: True | Whether this is the live decision |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `reviewer_id` -> `users.id` (SET NULL); `user_id` -> `users.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (is_current); (reviewer_id); (scope); (status); (user_id)
- **Relationships:** many-to-one to `users`

#### Professional module `accounts`

##### `professional.owner_profiles`

- **Model:** `OwnerProfile`, `professional/backend/app/modules/accounts/models.py:83`
- **Purpose:** House Owner's stated requirement.
- **Row created:** House Owner sign-up; edited at complete-profile (`accounts/service.py`).
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `user_id` | UUID | no | - | User (row of `users`) |
| `building_type` | VARCHAR(60) | no | app: 'RESIDENTIAL' | Building type |
| `construction_type` | VARCHAR(60) | no | app: 'CONTRACTOR' | CONTRACTOR or SELF_CONSTRUCTION |
| `budget_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): budget |
| `land_area` | FLOAT | no | app: 0 | Land area |
| `floors` | INTEGER | no | app: 1 | Floors |
| `floor_type` | VARCHAR(40) | yes | - | Floor type |
| `project_title` | VARCHAR(180) | yes | - | Project title |
| `project_description` | TEXT | yes | - | Project description |
| `site_status` | VARCHAR(120) | yes | - | Site status |
| `start_timeline` | VARCHAR(120) | yes | - | Start timeline |
| `design_status` | VARCHAR(120) | yes | - | Design status |
| `contact_preference` | VARCHAR(120) | yes | - | Contact preference |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `user_id` -> `users.id` (CASCADE)
- **Unique:** (user_id)
- **Other indexes:** none
- **Relationships:** one-to-one to `users`

##### `professional.builder_profiles`

- **Model:** `BuilderProfile`, `professional/backend/app/modules/accounts/models.py:103`
- **Purpose:** Builder's company profile and portfolio.
- **Row created:** Builder sign-up; edited at complete-profile.
- **Status / enums / soft delete:** signup_plan_code and signup_duration_code are leftovers of removed subscriptions.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `user_id` | UUID | no | - | User (row of `users`) |
| `company_name` | VARCHAR(160) | no | - | Company name |
| `license_number` | VARCHAR(100) | yes | - | License number |
| `experience_years` | INTEGER | no | app: 0 | Experience years |
| `completed_projects` | INTEGER | no | app: 0 | Completed projects |
| `completed_project_details` | TEXT | yes | - | Portfolio projects (JSON text) |
| `gallery` | TEXT | yes | - | Gallery pictures (text list) |
| `company_logo_url` | VARCHAR(500) | yes | - | Address: company logo |
| `about` | TEXT | yes | - | About |
| `gstin` | VARCHAR(60) | yes | - | Gstin |
| `pan` | VARCHAR(60) | yes | - | Pan |
| `website` | VARCHAR(255) | yes | - | Website |
| `business_type` | VARCHAR(120) | yes | - | Business type |
| `registration_year` | INTEGER | yes | - | Registration year |
| `team_size` | VARCHAR(80) | yes | - | Team size |
| `has_insurance` | BOOLEAN | no | app: False | Yes/no: insurance |
| `service_locations` | TEXT | yes | - | Service locations |
| `services_offered` | TEXT | yes | - | Services offered |
| `equipment_owned` | TEXT | yes | - | Equipment owned |
| `documents` | TEXT | yes | - | Verification documents ("Type: url" text list) |
| `signup_plan_code` | VARCHAR(20) | yes | - | Plan chosen at sign-up (unused) |
| `signup_duration_code` | VARCHAR(20) | yes | - | Plan duration chosen at sign-up (unused) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `user_id` -> `users.id` (CASCADE)
- **Unique:** (user_id)
- **Other indexes:** none
- **CHECK:** `signup_plan`: `(signup_plan_code IS NULL AND signup_duration_code IS NULL) OR (signup_plan_code IN ('PROFESSIONAL', 'BUSINESS') AND signup_duration_code IN ('MONTHLY', 'ANNUAL'))`
- **Relationships:** one-to-one to `users`

##### `professional.supplier_profiles`

- **Model:** `SupplierProfile`, `professional/backend/app/modules/accounts/models.py:140`
- **Purpose:** Supplier's store profile; `supplier_category` decides material, labour or equipment.
- **Row created:** Supplier sign-up; edited at complete-profile; `PATCH /auth/supplier-category`.
- **Status / enums / soft delete:** supplier_category (no CHECK, chosen once): "Material Supplier", "Labor Supplier", "Equipment Supplier".
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `user_id` | UUID | no | - | User (row of `users`) |
| `store_name` | VARCHAR(160) | no | - | Store name |
| `categories` | TEXT | no | app: '' | Categories |
| `about` | TEXT | yes | - | About |
| `gstin` | VARCHAR(60) | yes | - | Gstin |
| `pan` | VARCHAR(60) | yes | - | Pan |
| `website` | VARCHAR(255) | yes | - | Website |
| `business_type` | VARCHAR(120) | yes | - | Business type |
| `supplier_category` | VARCHAR(60) | yes | - | Supplier category |
| `registration_year` | INTEGER | yes | - | Registration year |
| `delivery_locations` | TEXT | yes | - | Delivery locations |
| `documents` | TEXT | yes | - | Verification documents ("Type: url" text list) |
| `gallery` | TEXT | yes | - | Gallery pictures (text list) |
| `store_logo_url` | VARCHAR(500) | yes | - | Address: store logo |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `user_id` -> `users.id` (CASCADE)
- **Unique:** (user_id)
- **Other indexes:** none
- **Relationships:** one-to-one to `users`

##### `professional.engineer_profiles`

- **Model:** `EngineerProfile`, `professional/backend/app/modules/accounts/models.py:162`
- **Purpose:** Engineer's profile; category SITE_ENGINEER unlocks Site Engineer abilities.
- **Row created:** Engineer sign-up; edited at complete-profile; `PATCH /auth/engineer-category`.
- **Status / enums / soft delete:** category: NULL or SITE_ENGINEER, derived from `specialization`. 14 specializations in `ENGINEER_CATEGORIES`.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `user_id` | UUID | no | - | User (row of `users`) |
| `qualification` | VARCHAR(160) | yes | - | Qualification |
| `specialization` | VARCHAR(160) | yes | - | Engineer category the person chose |
| `category` | VARCHAR(20) | yes | - | Category |
| `experience_years` | INTEGER | no | app: 0 | Experience years |
| `license_number` | VARCHAR(100) | yes | - | License number |
| `about` | TEXT | yes | - | About |
| `profile_image_url` | VARCHAR(500) | yes | - | Address: profile image |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `user_id` -> `users.id` (CASCADE)
- **Unique:** (user_id)
- **Other indexes:** (category)
- **CHECK:** `category`: `category IS NULL OR category IN ('SITE_ENGINEER')`
- **Relationships:** one-to-one to `users`

##### `professional.admin_profiles`

- **Model:** `AdminProfile`, `professional/backend/app/modules/accounts/models.py:191`
- **Purpose:** Scope, permission grants and sign-in number of an administrator.
- **Row created:** `admin/account_service.py`, `seeds/seed_admin_account.py`.
- **Status / enums / soft delete:** scope: GLOBAL, IN.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `user_id` | UUID | no | - | User (row of `users`) |
| `scope` | VARCHAR(20) | no | - | Scope (values above) |
| `permissions` | TEXT | no | db: empty text; app: '' | Comma-separated permission keys |
| `created_by_id` | UUID | yes | - | Created by (row of `users`) |
| `phone` | VARCHAR(30) | no | db: empty text; app: '' | Phone |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `created_by_id` -> `users.id` (SET NULL); `user_id` -> `users.id` (CASCADE)
- **Unique:** (user_id); `uq_admin_profiles__phone` (phone) where `phone <> ''`
- **Other indexes:** (created_by_id); (scope)
- **CHECK:** `scope`: `scope IN ('GLOBAL', 'IN')`
- **Relationships:** many-to-one to `users`; one-to-one to `users`

##### `professional.account_deletion_requests`

- **Model:** `AccountDeletionRequest`, `professional/backend/app/modules/accounts/models.py:223`
- **Purpose:** Record of an account deletion (older rows: an approval workflow).
- **Row created:** In the deletion transaction (`accounts/account_deletion_service.py`); the app now only writes DELETED / IN_APP.
- **Status / enums / soft delete:** status, source: see CHECK.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `reference` | VARCHAR(20) | no | - | Reference |
| `original_user_id` | UUID | yes | - | Id of the deleted account (no FK, by design) |
| `account_created_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: account created |
| `reason_code` | VARCHAR(40) | yes | - | Reason code |
| `source` | VARCHAR(10) | no | db: PUBLIC; app: 'PUBLIC' | Source |
| `user_id` | UUID | yes | - | User (row of `users`) |
| `account_name` | VARCHAR(255) | yes | - | Account name |
| `account_email` | VARCHAR(255) | yes | - | Account email |
| `submitted_name` | VARCHAR(255) | yes | - | Submitted name |
| `policy_accepted_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: policy accepted |
| `submitted_email` | VARCHAR(255) | no | - | Submitted email |
| `submitted_phone` | VARCHAR(30) | no | - | Submitted phone |
| `submitted_role` | VARCHAR(30) | no | - | Submitted role |
| `account_role` | VARCHAR(30) | no | - | Account role |
| `email_matches_account` | BOOLEAN | no | app: False | Email matches account |
| `reason` | TEXT | yes | - | Reason |
| `status` | VARCHAR(20) | no | app: 'PENDING' | Status (values above) |
| `client_hash` | VARCHAR(64) | yes | - | SHA-256 of the client address |
| `decision_note` | TEXT | yes | - | Decision note |
| `decided_by_id` | UUID | yes | - | Decided by (row of `users`) |
| `verified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: verified |
| `approved_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: approved |
| `rejected_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: rejected |
| `deleted_at` | TIMESTAMP WITH TIME ZONE | yes | - | When deleted (soft delete) |
| `deleted_by_id` | UUID | yes | - | Deleted by (row of `users`) |
| `retained_records` | JSONB | yes | - | Retained records (JSON) |
| `deletion_summary` | JSONB | yes | - | Deletion summary (JSON) |
| `last_failure` | TEXT | yes | - | Last failure |
| `last_failure_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last failure |
| `company_notified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: company notified |
| `requester_notified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: requester notified |
| `notification_attempts` | INTEGER | no | db: 0; app: 0 | Notification attempts |
| `notification_error` | TEXT | yes | - | Notification error |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `decided_by_id` -> `users.id` (SET NULL); `deleted_by_id` -> `users.id` (SET NULL); `user_id` -> `users.id` (SET NULL)
- **Unique:** (reference); `uq_account_deletion_requests__user_id_active` (user_id) where `status IN ('PENDING', 'VERIFICATION', 'APPROVED')`
- **Other indexes:** (client_hash); (decided_by_id); (deleted_by_id); (original_user_id); (status); (user_id)
- **CHECK:** `source`: `source IN ('PUBLIC', 'IN_APP')`; `status`: `status IN ('PENDING', 'VERIFICATION', 'APPROVED', 'REJECTED', 'DELETED')`
- **Relationships:** many-to-one to `users`

#### Professional module `admin`

##### `professional.admin_audit_logs`

- **Model:** `AdminAuditLog`, `professional/backend/app/modules/admin/models.py:24`
- **Purpose:** Append-only log of admin actions and refusals; a trigger refuses UPDATE and DELETE.
- **Row created:** Each admin action (`admin/audit_log.py`).
- **Status / enums / soft delete:** Append-only.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `actor_id` | UUID | yes | - | Actor (row of `users`) |
| `actor_email` | VARCHAR(255) | no | - | Actor email |
| `actor_role` | VARCHAR(40) | no | - | Actor role |
| `scope` | VARCHAR(20) | no | - | Scope (values above) |
| `action` | VARCHAR(80) | no | - | Action |
| `target_type` | VARCHAR(40) | yes | - | Target type |
| `target_id` | VARCHAR(64) | yes | - | Id of the target as text (no FK, by design) |
| `summary` | TEXT | no | app: '' | Summary |
| `reason` | TEXT | yes | - | Reason |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `actor_id` -> `users.id` (RESTRICT)
- **Unique:** none
- **Other indexes:** (action); (actor_id); (scope); (target_id); (target_type)
- **Relationships:** many-to-one to `users`

#### Professional module `files`

##### `professional.files`

- **Model:** `File`, `professional/backend/app/modules/files/models.py:16`
- **Purpose:** Metadata of an uploaded file, served at `/files/<id>`.
- **Row created:** Any upload (`files/upload_service.py`).
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `storage_key` | VARCHAR(512) | no | - | Storage key of the stored object |
| `bucket` | VARCHAR(255) | yes | - | S3 bucket (blank: bytes are in `content`) |
| `filename` | VARCHAR(255) | no | - | Filename |
| `content_type` | VARCHAR(120) | no | - | Content type |
| `content` | BYTEA | yes | - | Bytes of files stored before S3 |
| `size_bytes` | INTEGER | no | - | Size bytes |
| `owner_user_id` | UUID | yes | - | Owner user (row of `users`) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `owner_user_id` -> `users.id` (SET NULL)
- **Unique:** (storage_key)
- **Other indexes:** (owner_user_id)
- **Relationships:** many-to-one to `users`; one-to-many from `catalog_product_media`, `support_tickets`

#### Professional module `projects`

##### `professional.projects`

- **Model:** `Project`, `professional/backend/app/modules/projects/models.py:98`
- **Purpose:** A construction project of one House Owner.
- **Row created:** Create project, or the first project made at complete-profile (`projects/project_service.py`).
- **Status / enums / soft delete:** status default "active" (no CHECK); no code changes it. Hard delete. construction_type (no CHECK): CONTRACTOR, SELF_CONSTRUCTION.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `owner_id` | UUID | no | - | Owner (row of `users`) |
| `builder_id` | UUID | yes | - | Awarded builder; NULL until assigned (Python name `contractor_id`) |
| `title` | VARCHAR(180) | no | - | Title |
| `description` | TEXT | no | - | Description |
| `address` | TEXT | no | - | Address |
| `pincode` | VARCHAR(20) | no | - | Pincode |
| `project_country` | VARCHAR(60) | yes | app: 'India' | Project country |
| `project_state` | VARCHAR(120) | yes | - | Project state |
| `project_city` | VARCHAR(120) | yes | - | Project city |
| `building_type` | VARCHAR(60) | no | app: 'RESIDENTIAL' | Building type |
| `construction_type` | VARCHAR(60) | no | app: 'CONTRACTOR' | CONTRACTOR or SELF_CONSTRUCTION |
| `budget_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): budget (Python name `budget`) |
| `land_area` | FLOAT | no | app: 0 | Land area |
| `floors` | INTEGER | no | app: 1 | Floors |
| `floor_type` | VARCHAR(40) | yes | - | Floor type |
| `status` | VARCHAR(40) | no | app: 'active' | Status (values above) |
| `compliance_status` | VARCHAR(40) | yes | app: 'Pending Verification' | Compliance label |
| `completion_percentage` | INTEGER | no | app: 0 | Legacy manual figure; not trusted or writable |
| `cover_image_url` | VARCHAR(500) | yes | - | Address: cover image |
| `estimated_cost_amount` | NUMERIC(14, 2) | yes | - | Money (INR): estimated cost (Python name `estimated_cost`) |
| `estimated_duration_days` | INTEGER | yes | - | Estimated duration days |
| `material_estimate_amount` | NUMERIC(14, 2) | yes | - | Money (INR): material estimate (Python name `material_estimate`) |
| `labour_estimate_amount` | NUMERIC(14, 2) | yes | - | Money (INR): labour estimate (Python name `labour_estimate`) |
| `starts_on` | DATE | yes | - | Date: starts (Python name `start_date`) |
| `ends_on` | DATE | yes | - | Date: ends (Python name `end_date`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (RESTRICT); `owner_id` -> `users.id` (RESTRICT)
- **Unique:** none
- **Other indexes:** (builder_id); (owner_id); (pincode); (pincode, status); (project_country); (status)
- **CHECK:** `schedule_order`: `ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on`
- **Relationships:** many-to-one to `users`; one-to-many from `cart_items`, `cctv_channels`, `cctv_devices`, `cctv_discovery_results`, `cctv_playback_sessions`, `cctv_project_access`, `equipment_requests`, `labour_requests`, `legacy_labour_logs`, `legacy_material_logs`, `project_awards`, `project_engineer_assignments`, `project_escrow_milestones`, `project_material_stock`, `project_photos`, `project_requests`, `project_reviews`, `project_supplier_assignments`, `project_timeline_entries`, `property_listings`, `purchase_orders`, `site_daily_record_adjustments`, `site_daily_records`, `site_material_usages`, `weather_alerts`, `weather_site_locations`, `weather_snapshots`

##### `professional.project_timeline_entries`

- **Model:** `ProjectTimeline`, `professional/backend/app/modules/projects/models.py:143`
- **Purpose:** An activity entry in the project calendar.
- **Row created:** Timeline update, daily workflow (`site_operations/service.py`), supplier fulfilment (`marketplace/order_service.py`).
- **Status / enums / soft delete:** completion_status (no CHECK): client text, IN_PROGRESS / CLOSED (daily workflow), FULFILLED (delivery).
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `created_by_user_id` | UUID | yes | - | Created by user (row of `users`) (Python name `created_by_id`) |
| `title` | VARCHAR(160) | no | - | Title |
| `description` | TEXT | no | - | Description |
| `activity_at` | TIMESTAMP WITH TIME ZONE | no | - | The day of the activity (Python name `date`) |
| `completion_status` | VARCHAR(40) | no | app: 'active' | Completion status |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `created_by_user_id` -> `users.id` (SET NULL); `project_id` -> `projects.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (created_by_user_id); (project_id)
- **Relationships:** many-to-one to `users`; many-to-one to `projects`; one-to-many from `project_photos`

##### `professional.project_photos`

- **Model:** `ProjectImage`, `professional/backend/app/modules/projects/models.py:164`
- **Purpose:** A site photo or video.
- **Row created:** Uploads on a timeline entry or daily record (`save_upload_files`).
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `timeline_entry_id` | UUID | yes | - | Timeline entry (row of `project_timeline_entries`) (Python name `timeline_id`) |
| `image_url` | VARCHAR(500) | no | - | Address: image |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `project_id` -> `projects.id` (CASCADE); `timeline_entry_id` -> `project_timeline_entries.id` (SET NULL)
- **Unique:** none
- **Other indexes:** (project_id); (timeline_entry_id)
- **Relationships:** many-to-one to `projects`; many-to-one to `project_timeline_entries`

##### `professional.project_requests`

- **Model:** `ProjectRequest`, `professional/backend/app/modules/projects/models.py:181`
- **Purpose:** A request between two accounts: quotation, supplier or engineer invitation, specialist invitation.
- **Row created:** `projects/request_service.py` `send_project_request`; specialists in `projects/team_service.py`.
- **Status / enums / soft delete:** status (no CHECK): pending, accepted, rejected, withdrawn. request_type (no CHECK): OWNER_TO_CONTRACTOR, CONTRACTOR_TO_OWNER, OWNER_TO_SUPPLIER, SUPPLIER_TO_OWNER, OWNER_TO_ENGINEER, SUPPLIER_TO_CONTRACTOR, CONTRACTOR_TO_SUPPLIER, SITE_ENGINEER_TO_SPECIALIST.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | yes | - | Project (row of `projects`) |
| `sender_id` | UUID | no | - | Sender (row of `users`) |
| `receiver_id` | UUID | no | - | Receiver (row of `users`) |
| `request_type` | VARCHAR(60) | no | - | Request type |
| `status` | VARCHAR(30) | no | app: 'pending' | Status (values above) |
| `quotation_amount` | NUMERIC(14, 2) | yes | - | Quoted amount |
| `quotation_created_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: quotation created |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `project_id` -> `projects.id` (CASCADE); `receiver_id` -> `users.id` (RESTRICT); `sender_id` -> `users.id` (RESTRICT)
- **Unique:** none
- **Other indexes:** (project_id); (project_id, request_type, status); (receiver_id); (sender_id); (status)
- **Relationships:** many-to-one to `projects`; many-to-one to `users`; one-to-many from `project_awards`

##### `professional.project_awards`

- **Model:** `ProjectAward`, `professional/backend/app/modules/projects/models.py:206`
- **Purpose:** The negotiation and confirmation with one builder on one project.
- **Row created:** House Owner assigns or negotiates (`assign_project_to_contractor`).
- **Status / enums / soft delete:** status: awaiting_builder, negotiating, confirmed, declined, cancelled. One of the first three per project.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `request_id` | UUID | no | - | Request (row of `project_requests`) |
| `builder_id` | UUID | no | - | Builder account |
| `status` | VARCHAR(30) | no | - | Status (values above) |
| `agreed_offer_id` | UUID | yes | - | The offer both sides agreed; must belong to this award |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `responded_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: responded |
| `confirmed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: confirmed |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `agreed_offer_id, id` -> `project_award_offers.id, project_award_offers.award_id` (NO ACTION); `builder_id` -> `users.id` (RESTRICT); `project_id` -> `projects.id` (CASCADE); `request_id` -> `project_requests.id` (CASCADE)
- **Unique:** `uq_project_awards__project_id_active` (project_id) where `status IN ('awaiting_builder', 'negotiating', 'confirmed')`
- **Other indexes:** (agreed_offer_id); (builder_id); (project_id); (request_id)
- **CHECK:** `confirmed_at`: `(status = 'confirmed') = (confirmed_at IS NOT NULL)`; `status`: `status IN ('awaiting_builder', 'negotiating', 'confirmed', 'declined', 'cancelled')`
- **Relationships:** many-to-one to `project_award_offers`; many-to-one to `users`; many-to-one to `projects`; many-to-one to `project_requests`; one-to-many from `project_award_offers`

##### `professional.project_award_offers`

- **Model:** `AwardOffer`, `professional/backend/app/modules/projects/models.py:242`
- **Purpose:** An offer or counter-offer inside an award.
- **Row created:** `submit_award_offer`, `carry_last_agreed_amount` (`projects/award_service.py`).
- **Status / enums / soft delete:** status: open, accepted, rejected, superseded, withdrawn. One open per award.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `award_id` | UUID | no | - | Award (row of `project_awards`) |
| `proposed_by_user_id` | UUID | no | - | Proposed by user (row of `users`) (Python name `proposed_by_id`) |
| `amount` | NUMERIC(14, 2) | no | - | Amount |
| `note` | TEXT | yes | - | Note |
| `status` | VARCHAR(30) | no | - | Status (values above) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `responded_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: responded |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `award_id` -> `project_awards.id` (CASCADE); `proposed_by_user_id` -> `users.id` (RESTRICT)
- **Unique:** (id, award_id); `uq_project_award_offers__award_id_open` (award_id) where `status = 'open'`
- **Other indexes:** (award_id); (award_id, created_at); (proposed_by_user_id)
- **CHECK:** `amount_positive`: `amount > 0`; `status`: `status IN ('open', 'accepted', 'rejected', 'superseded', 'withdrawn')`
- **Relationships:** many-to-one to `project_awards`; many-to-one to `users`; one-to-many from `project_awards`

##### `professional.project_engineer_assignments`

- **Model:** `ProjectEngineer`, `professional/backend/app/modules/projects/models.py:265`
- **Purpose:** The Site Engineer working on a project.
- **Row created:** Builder assigns (`projects/team_service.py`) or Owner hires (`projects/request_service.py`).
- **Status / enums / soft delete:** status (no CHECK): ACTIVE, REMOVED; re-activated in place.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `engineer_id` | UUID | no | - | Engineer (row of `users`) |
| `status` | VARCHAR(30) | no | app: 'ACTIVE' | Status (values above) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `engineer_id` -> `users.id` (RESTRICT); `project_id` -> `projects.id` (CASCADE)
- **Unique:** (project_id, engineer_id)
- **Other indexes:** (engineer_id); (project_id); (status)
- **Relationships:** many-to-one to `users`; many-to-one to `projects`; **join table** (many-to-many)

##### `professional.project_supplier_assignments`

- **Model:** `ProjectSupplier`, `professional/backend/app/modules/projects/models.py:283`
- **Purpose:** A supplier the builder put on a project for one Site Engineer.
- **Row created:** `projects/supplier_service.py` `assign_supplier_to_project`.
- **Status / enums / soft delete:** status (no CHECK): ACTIVE, REMOVED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `supplier_id` | UUID | no | - | Supplier (row of `users`) |
| `engineer_id` | UUID | no | - | Engineer (row of `users`) |
| `builder_id` | UUID | no | - | Builder account (Python name `contractor_id`) |
| `status` | VARCHAR(30) | no | app: 'ACTIVE' | Status (values above) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (RESTRICT); `engineer_id` -> `users.id` (RESTRICT); `project_id` -> `projects.id` (CASCADE); `supplier_id` -> `users.id` (RESTRICT)
- **Unique:** (project_id, supplier_id, engineer_id)
- **Other indexes:** (builder_id); (engineer_id); (project_id); (status); (supplier_id)
- **Relationships:** many-to-one to `users`; many-to-one to `projects`; one-to-many from `equipment_requests`, `labour_requests`; **join table** (many-to-many)

##### `professional.team_invitations`

- **Model:** `EngineerInvitation`, `professional/backend/app/modules/projects/models.py:305`
- **Purpose:** A builder's invitation code for a Site Engineer.
- **Row created:** `projects/team_service.py` `create_engineer_invitation`.
- **Status / enums / soft delete:** status (no CHECK): PENDING, USED, REVOKED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `builder_id` | UUID | no | - | Builder account (Python name `contractor_id`) |
| `invite_code` | VARCHAR(40) | no | - | Invite code |
| `phone` | VARCHAR(30) | yes | - | Phone |
| `email` | VARCHAR(255) | yes | - | Email |
| `status` | VARCHAR(30) | no | app: 'PENDING' | Status (values above) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (CASCADE)
- **Unique:** (invite_code)
- **Other indexes:** (builder_id); (status)
- **Relationships:** many-to-one to `users`

##### `professional.team_memberships`

- **Model:** `ContractorEngineer`, `professional/backend/app/modules/projects/models.py:321`
- **Purpose:** A Site Engineer on a builder's team.
- **Row created:** Builder request, join request or invitation code (`projects/team_service.py`).
- **Status / enums / soft delete:** status (no CHECK): PENDING, ACTIVE, REJECTED. request_sender_role: CONTRACTOR, ENGINEER, NULL (code).
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `builder_id` | UUID | no | - | Builder account (Python name `contractor_id`) |
| `engineer_id` | UUID | no | - | Engineer (row of `users`) |
| `status` | VARCHAR(30) | no | app: 'PENDING' | Status (values above) |
| `request_sender_role` | VARCHAR(20) | yes | - | Request sender role |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (CASCADE); `engineer_id` -> `users.id` (CASCADE)
- **Unique:** (builder_id, engineer_id)
- **Other indexes:** (builder_id); (engineer_id); (status)
- **Relationships:** many-to-one to `users`; **join table** (many-to-many)

##### `professional.project_reviews`

- **Model:** `Review`, `professional/backend/app/modules/projects/models.py:335`
- **Purpose:** A rating one account gives another on a project.
- **Row created:** **No code creates rows**; it is only read.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `reviewer_id` | UUID | no | - | Reviewer (row of `users`) |
| `reviewee_id` | UUID | no | - | Reviewee (row of `users`) |
| `rating` | INTEGER | no | - | Rating value |
| `comment` | TEXT | no | - | Comment |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `project_id` -> `projects.id` (CASCADE); `reviewee_id` -> `users.id` (RESTRICT); `reviewer_id` -> `users.id` (RESTRICT)
- **Unique:** none
- **Other indexes:** (project_id); (reviewee_id); (reviewer_id)
- **Relationships:** many-to-one to `projects`; many-to-one to `users`

##### `professional.project_escrow_milestones`

- **Model:** `EscrowMilestone`, `professional/backend/app/modules/projects/models.py:350`
- **Purpose:** A construction stage's share of the project amount (no money moves).
- **Row created:** Project creation (`add_project_launch_records`); re-split by `resize_escrow_to_contract`.
- **Status / enums / soft delete:** status (no CHECK): only "pending" is written.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `name` | VARCHAR(160) | no | - | Name |
| `amount` | NUMERIC(14, 2) | no | - | Amount |
| `status` | VARCHAR(30) | no | app: 'pending' | Status (values above) |
| `sort_order` | INTEGER | no | db: 0; app: 0 | Sort order |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `project_id` -> `projects.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (project_id)
- **Relationships:** many-to-one to `projects`

#### Professional module `site_operations`

##### `professional.site_daily_records`

- **Model:** `DailyCostRegister`, `professional/backend/app/modules/site_operations/models.py:64`
- **Purpose:** One Site Engineer's record of one day on a project.
- **Row created:** Daily workflow or cost register (`site_operations/service.py`).
- **Status / enums / soft delete:** status (no CHECK): IN_PROGRESS, CLOSED; COMPLETED is also read as closed.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `builder_id` | UUID | no | - | Awarded builder, **or the House Owner on a self-construction project** (`resolve_project_contractor`) (Python name `contractor_id`) |
| `created_by_user_id` | UUID | yes | - | Created by user (row of `users`) (Python name `created_by_id`) |
| `work_on` | DATE | no | - | Date: work (Python name `work_date`) |
| `floor` | VARCHAR(80) | no | - | Floor |
| `block` | VARCHAR(80) | no | - | Block |
| `work_type` | VARCHAR(120) | no | - | Work type |
| `activity_category` | VARCHAR(120) | yes | - | Activity category |
| `boq_reference` | VARCHAR(80) | yes | - | Boq reference |
| `activity_unit` | VARCHAR(40) | yes | - | Activity unit |
| `planned_quantity` | NUMERIC(12, 3) | yes | - | Planned quantity |
| `completed_quantity` | NUMERIC(12, 3) | yes | - | Completed quantity |
| `progress_note` | TEXT | yes | - | Progress note |
| `status` | VARCHAR(30) | no | app: 'IN_PROGRESS' | Status (values above) |
| `inspection_remarks` | TEXT | yes | - | Inspection remarks |
| `labour_worker_count` | INTEGER | no | app: 0 | Labour worker count |
| `total_expenses_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): total expenses (Python name `total_expenses`) |
| `labour_cost_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): labour cost (Python name `labour_cost`) |
| `material_cost_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): material cost (Python name `material_cost`) |
| `equipment_cost_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): equipment cost (Python name `equipment_cost`) |
| `material_used` | TEXT | yes | - | Material used |
| `equipment_used` | TEXT | yes | - | Equipment used |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `closed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: closed |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (RESTRICT); `created_by_user_id` -> `users.id` (SET NULL); `project_id` -> `projects.id` (RESTRICT)
- **Unique:** none
- **Other indexes:** (builder_id); (created_by_user_id); (project_id); (project_id, work_on); (status); (work_on)
- **Relationships:** many-to-one to `users`; many-to-one to `projects`; one-to-many from `site_daily_record_adjustments`, `site_expenses`, `site_labour_entries`, `site_machinery_usages`, `site_material_purchases`, `site_material_usages`, `site_payments`

##### `professional.builder_workers`

- **Model:** `CostWorker`, `professional/backend/app/modules/site_operations/models.py:109`
- **Purpose:** Workers named on labour entries.
- **Row created:** First labour entry naming the worker.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `builder_id` | UUID | no | - | Builder, or the House Owner on self-construction (Python name `contractor_id`) |
| `name` | VARCHAR(120) | no | - | Name |
| `category` | VARCHAR(80) | no | - | Category |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (builder_id); (builder_id, name)
- **Relationships:** many-to-one to `users`; one-to-many from `site_labour_entries`

##### `professional.builder_offline_suppliers`

- **Model:** `CostSupplier`, `professional/backend/app/modules/site_operations/models.py:123`
- **Purpose:** Off-platform suppliers.
- **Row created:** First offline purchase naming the supplier.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `builder_id` | UUID | no | - | Builder, or the House Owner on self-construction (Python name `contractor_id`) |
| `name` | VARCHAR(160) | no | - | Name |
| `phone` | VARCHAR(40) | yes | - | Phone |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (builder_id); (builder_id, name)
- **Relationships:** many-to-one to `users`; one-to-many from `site_material_purchases`

##### `professional.project_material_stock`

- **Model:** `CostMaterialInventory`, `professional/backend/app/modules/site_operations/models.py:137`
- **Purpose:** Stock of one material on one site.
- **Row created:** First delivery, purchase or usage of the material.
- **Status / enums / soft delete:** Stock state is computed (IN_STOCK, LOW_STOCK, OUT_OF_STOCK).
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `builder_id` | UUID | no | - | Awarded builder, or the House Owner on self-construction (Python name `contractor_id`) |
| `listing_id` | UUID | yes | - | Listing (row of `supplier_listings`) (Python name `product_id`) |
| `material` | VARCHAR(120) | no | - | Material |
| `unit` | VARCHAR(40) | no | - | Unit |
| `current_stock` | FLOAT | no | app: 0 | Current stock |
| `minimum_stock` | FLOAT | no | app: 0 | Low-stock level (0: off) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (RESTRICT); `listing_id` -> `supplier_listings.id` (SET NULL); `project_id` -> `projects.id` (CASCADE)
- **Unique:** `uq_project_material_stock__project_id_material` (project_id, material)
- **Other indexes:** (builder_id); (listing_id); (project_id)
- **Relationships:** many-to-one to `users`; many-to-one to `supplier_listings`; many-to-one to `projects`

##### `professional.site_labour_entries`

- **Model:** `CostLabourEntry`, `professional/backend/app/modules/site_operations/models.py:160`
- **Purpose:** Attendance and wages on a daily record.
- **Row created:** `save_cost_labour_entry`.
- **Status / enums / soft delete:** attendance_status (no CHECK): Present, Half Day, Overtime, Absent, Leave.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `daily_record_id` | UUID | no | - | Daily record (row of `site_daily_records`) (Python name `register_id`) |
| `worker_id` | UUID | yes | - | Worker (row of `builder_workers`) |
| `labour_category` | VARCHAR(80) | no | - | Labour category |
| `worker_name` | VARCHAR(120) | yes | - | Worker name |
| `worker_count` | INTEGER | no | - | Worker count |
| `daily_wage_amount` | NUMERIC(14, 2) | no | - | Money (INR): daily wage (Python name `daily_wage`) |
| `attendance_status` | VARCHAR(40) | no | - | Attendance status |
| `overtime_hours` | FLOAT | no | app: 0 | Overtime hours |
| `overtime_rate_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): overtime rate (Python name `overtime_rate`) |
| `advance_paid_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): advance paid (Python name `advance_paid`) |
| `remarks` | TEXT | yes | - | Remarks |
| `regular_amount` | NUMERIC(14, 2) | no | - | Money (INR): regular |
| `overtime_amount` | NUMERIC(14, 2) | no | - | Money (INR): overtime |
| `total_amount` | NUMERIC(14, 2) | no | - | Money (INR): total |
| `payable_amount` | NUMERIC(14, 2) | no | - | Money (INR): payable |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `daily_record_id` -> `site_daily_records.id` (CASCADE); `worker_id` -> `builder_workers.id` (SET NULL)
- **Unique:** none
- **Other indexes:** (daily_record_id); (worker_id)
- **Relationships:** many-to-one to `site_daily_records`; many-to-one to `builder_workers`

##### `professional.site_material_usages`

- **Model:** `CostMaterialUsage`, `professional/backend/app/modules/site_operations/models.py:185`
- **Purpose:** Material used on site.
- **Row created:** Daily record usage, or the Store (`store_service.record_store_usage`; then `daily_record_id` is NULL).
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `daily_record_id` | UUID | yes | - | Daily record (row of `site_daily_records`) (Python name `register_id`) |
| `listing_id` | UUID | yes | - | Listing (row of `supplier_listings`) (Python name `product_id`) |
| `project_id` | UUID | yes | - | Project; set for Store and daily-workflow usage, left NULL by `save_cost_material_usage` |
| `engineer_id` | UUID | yes | - | Engineer (row of `users`) |
| `material` | VARCHAR(120) | no | - | Material |
| `opening_stock` | FLOAT | no | - | Stock before the usage |
| `quantity_used` | FLOAT | no | - | Quantity used |
| `unit` | VARCHAR(40) | no | - | Unit |
| `rate_amount` | NUMERIC(14, 2) | no | - | Money (INR): rate (Python name `rate`) |
| `total_cost_amount` | NUMERIC(14, 2) | no | - | Money (INR): total cost (Python name `total_cost`) |
| `closing_stock` | FLOAT | no | - | Stock after the usage |
| `work_on` | DATE | yes | - | Date: work (Python name `work_date`) |
| `note` | TEXT | yes | - | Note |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `daily_record_id` -> `site_daily_records.id` (CASCADE); `engineer_id` -> `users.id` (SET NULL); `listing_id` -> `supplier_listings.id` (SET NULL); `project_id` -> `projects.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (daily_record_id); (engineer_id); (listing_id); (project_id); (project_id, material, work_on); (work_on)
- **Relationships:** many-to-one to `site_daily_records`; many-to-one to `users`; many-to-one to `supplier_listings`; many-to-one to `projects`

##### `professional.site_material_purchases`

- **Model:** `CostMaterialPurchase`, `professional/backend/app/modules/site_operations/models.py:213`
- **Purpose:** An offline purchase on a daily record.
- **Row created:** `save_cost_material_purchase`.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `daily_record_id` | UUID | no | - | Daily record (row of `site_daily_records`) (Python name `register_id`) |
| `offline_supplier_id` | UUID | yes | - | Offline supplier (row of `builder_offline_suppliers`) (Python name `supplier_id`) |
| `supplier_name` | VARCHAR(160) | no | - | Supplier name |
| `invoice_number` | VARCHAR(80) | yes | - | Invoice number |
| `material` | VARCHAR(120) | no | - | Material |
| `quantity` | FLOAT | no | - | Quantity |
| `unit` | VARCHAR(40) | no | - | Unit |
| `rate_amount` | NUMERIC(14, 2) | no | - | Money (INR): rate (Python name `rate`) |
| `transport_cost_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): transport cost (Python name `transport_cost`) |
| `loading_cost_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): loading cost (Python name `loading_cost`) |
| `unloading_cost_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): unloading cost (Python name `unloading_cost`) |
| `gst_percent` | FLOAT | no | app: 0 | Gst percent |
| `discount_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): discount (Python name `discount`) |
| `subtotal_amount` | NUMERIC(14, 2) | no | - | Money (INR): subtotal (Python name `subtotal`) |
| `tax_amount` | NUMERIC(14, 2) | no | - | Money (INR): tax |
| `total_amount` | NUMERIC(14, 2) | no | - | Money (INR): total |
| `purchased_on` | DATE | no | - | Date: purchased (Python name `purchase_date`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `daily_record_id` -> `site_daily_records.id` (CASCADE); `offline_supplier_id` -> `builder_offline_suppliers.id` (SET NULL)
- **Unique:** none
- **Other indexes:** (daily_record_id); (offline_supplier_id); (purchased_on)
- **Relationships:** many-to-one to `site_daily_records`; many-to-one to `builder_offline_suppliers`

##### `professional.site_expenses`

- **Model:** `CostExpense`, `professional/backend/app/modules/site_operations/models.py:238`
- **Purpose:** An expense on a daily record.
- **Row created:** `save_cost_expense`; one DAILY_WORKFLOW_TOTAL row per saved day.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `daily_record_id` | UUID | no | - | Daily record (row of `site_daily_records`) (Python name `register_id`) |
| `category` | VARCHAR(80) | no | - | Category |
| `description` | TEXT | yes | - | Description |
| `amount` | NUMERIC(14, 2) | no | - | Amount |
| `expense_on` | DATE | no | - | Date: expense (Python name `expense_date`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `daily_record_id` -> `site_daily_records.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (daily_record_id); (expense_on)
- **Relationships:** many-to-one to `site_daily_records`

##### `professional.site_machinery_usages`

- **Model:** `CostMachineryUsage`, `professional/backend/app/modules/site_operations/models.py:249`
- **Purpose:** Machinery hours and cost on a daily record.
- **Row created:** `save_cost_machinery_usage`.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `daily_record_id` | UUID | no | - | Daily record (row of `site_daily_records`) (Python name `register_id`) |
| `machine` | VARCHAR(120) | no | - | Machine |
| `hours` | FLOAT | no | - | Hours |
| `rate_per_hour_amount` | NUMERIC(14, 2) | no | - | Money (INR): rate per hour (Python name `rate_per_hour`) |
| `operator_charge_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): operator charge (Python name `operator_charge`) |
| `fuel_cost_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): fuel cost (Python name `fuel_cost`) |
| `maintenance_cost_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): maintenance cost (Python name `maintenance_cost`) |
| `total_cost_amount` | NUMERIC(14, 2) | no | - | Money (INR): total cost (Python name `total_cost`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `daily_record_id` -> `site_daily_records.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (daily_record_id)
- **Relationships:** many-to-one to `site_daily_records`

##### `professional.site_payments`

- **Model:** `CostPayment`, `professional/backend/app/modules/site_operations/models.py:263`
- **Purpose:** A payment noted on a daily record (a note, no gateway).
- **Row created:** `save_cost_payment`.
- **Status / enums / soft delete:** direction: IN, OUT (checked in code, no CHECK).
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `daily_record_id` | UUID | no | - | Daily record (row of `site_daily_records`) (Python name `register_id`) |
| `direction` | VARCHAR(20) | no | - | Direction |
| `payment_type` | VARCHAR(80) | no | - | Payment type |
| `party_name` | VARCHAR(160) | yes | - | Party name |
| `amount` | NUMERIC(14, 2) | no | - | Amount |
| `paid_on` | DATE | no | - | Date: paid (Python name `payment_date`) |
| `remarks` | TEXT | yes | - | Remarks |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `daily_record_id` -> `site_daily_records.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (daily_record_id); (paid_on)
- **Relationships:** many-to-one to `site_daily_records`

##### `professional.site_daily_record_adjustments`

- **Model:** `DailyRecordAdjustment`, `professional/backend/app/modules/site_operations/models.py:276`
- **Purpose:** A builder's audited correction of a closed day's total.
- **Row created:** `billing/premium_service.py` `create_adjustment`.
- **Status / enums / soft delete:** field_name: see CHECK.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `daily_record_id` | UUID | no | - | Daily record (row of `site_daily_records`) (Python name `register_id`) |
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `builder_id` | UUID | yes | - | Builder account |
| `builder_name` | VARCHAR(150) | no | - | Builder name |
| `field_name` | VARCHAR(40) | no | - | Field name |
| `original_value` | NUMERIC(14, 2) | no | - | Original value |
| `adjusted_value` | NUMERIC(14, 2) | no | - | Adjusted value |
| `reason` | TEXT | no | - | Reason |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (SET NULL); `daily_record_id` -> `site_daily_records.id` (CASCADE); `project_id` -> `projects.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (builder_id); (daily_record_id); (project_id)
- **CHECK:** `field`: `field_name IN ('labour_cost', 'material_cost', 'equipment_cost', 'total_expenses')`; `value`: `adjusted_value >= 0`
- **Relationships:** many-to-one to `users`; many-to-one to `site_daily_records`; many-to-one to `projects`

##### `professional.legacy_material_logs`

- **Model:** `MaterialLog`, `professional/backend/app/modules/site_operations/models.py:301`
- **Purpose:** Old material log, marked deprecated.
- **Row created:** `POST /materials/create` (deprecated) **and every supplier fulfilment** (`marketplace/order_service.py:370`).
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `material_name` | VARCHAR(80) | no | - | Material name, copied |
| `quantity` | FLOAT | no | - | Quantity |
| `unit` | VARCHAR(40) | no | - | Unit |
| `cost_amount` | NUMERIC(14, 2) | no | - | Money (INR): cost (Python name `cost`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `project_id` -> `projects.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (project_id)
- **Relationships:** many-to-one to `projects`

##### `professional.legacy_labour_logs`

- **Model:** `LabourLog`, `professional/backend/app/modules/site_operations/models.py:316`
- **Purpose:** Old labour log, marked deprecated.
- **Row created:** `POST /labour/create` (deprecated).
- **Status / enums / soft delete:** No status; counts as "work started".
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `labour_count` | INTEGER | no | - | Labour count |
| `labour_cost_amount` | NUMERIC(14, 2) | no | - | Money (INR): labour cost (Python name `labour_cost`) |
| `worked_at` | TIMESTAMP WITH TIME ZONE | no | - | When: worked (Python name `work_date`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `project_id` -> `projects.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (project_id)
- **Relationships:** many-to-one to `projects`

#### Professional module `marketplace`

##### `professional.supplier_listings`

- **Model:** `SupplierProduct`, `professional/backend/app/modules/marketplace/models.py:94`
- **Purpose:** A Material Supplier's offer of a product, with price and stock.
- **Row created:** `marketplace/listing_service.py`.
- **Status / enums / soft delete:** stock_alert_state: IN_STOCK, LOW_STOCK, OUT_OF_STOCK; is_published. Hard delete.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `supplier_user_id` | UUID | no | - | Supplier user (row of `users`) (Python name `supplier_id`) |
| `name` | VARCHAR(160) | no | - | Name |
| `brand` | VARCHAR(120) | yes | - | Brand |
| `size` | VARCHAR(80) | yes | - | Size |
| `category` | VARCHAR(80) | no | - | Category |
| `image_url` | VARCHAR(500) | yes | - | Own picture (only listings made before the catalog) |
| `features` | TEXT | yes | - | Features |
| `description` | TEXT | yes | - | Description |
| `product_type` | VARCHAR(80) | yes | - | Product type |
| `grade` | VARCHAR(80) | yes | - | Grade |
| `usage` | TEXT | yes | - | Usage |
| `unit` | VARCHAR(40) | no | - | Unit |
| `price_amount` | NUMERIC(14, 2) | no | - | Base price (Python name `price`) |
| `stock_quantity` | NUMERIC(14, 3) | no | - | Stock quantity (Python name `quantity`) |
| `low_stock_threshold` | NUMERIC(14, 3) | no | app: 0 | Low stock threshold |
| `stock_alert_state` | VARCHAR(30) | no | app: 'IN_STOCK' | Stock alert state |
| `is_published` | BOOLEAN | no | db: true; app: True | Yes/no: published |
| `discount_percentage` | NUMERIC(5, 2) | no | db: 0; app: 0 | Discount percentage |
| `catalog_product_id` | UUID | yes | - | Catalog product (row of `catalog_products`) (Python name `master_product_id`) |
| `catalog_variant_id` | UUID | yes | - | Catalog variant (row of `catalog_product_variants`) (Python name `master_variant_id`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `catalog_product_id` -> `catalog_products.id` (RESTRICT); `catalog_variant_id` -> `catalog_product_variants.id` (RESTRICT); `supplier_user_id` -> `users.id` (RESTRICT)
- **Unique:** `uq_supplier_listings__supplier_catalog_product_variant` (supplier_user_id, catalog_product_id, COALESCE(catalog_variant_id, '00000000-0000-0000-0000-000000000000'::uuid)) where `catalog_product_id IS NOT NULL`
- **Other indexes:** (brand); (catalog_product_id); (catalog_variant_id); (supplier_user_id); (supplier_user_id, is_published)
- **CHECK:** `discount_percentage`: `discount_percentage BETWEEN 0 AND 100`; `stock_alert_state`: `stock_alert_state IN ('IN_STOCK', 'LOW_STOCK', 'OUT_OF_STOCK')`
- **Relationships:** many-to-one to `catalog_products`; many-to-one to `catalog_product_variants`; many-to-one to `users`; one-to-many from `cart_items`, `project_material_stock`, `purchase_order_items`, `site_material_usages`, `supplier_listing_price_tiers`

##### `professional.supplier_listing_price_tiers`

- **Model:** `SupplierBulkPrice`, `professional/backend/app/modules/marketplace/models.py:169`
- **Purpose:** A quantity price tier of a listing.
- **Row created:** Bulk pricing save (`marketplace/listings.py`).
- **Status / enums / soft delete:** is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `listing_id` | UUID | no | - | Listing (row of `supplier_listings`) (Python name `supplier_product_id`) |
| `min_quantity` | NUMERIC(14, 3) | no | - | Min quantity |
| `max_quantity` | NUMERIC(14, 3) | yes | - | Upper quantity (NULL: no limit) |
| `unit_price_amount` | NUMERIC(14, 2) | no | - | Money (INR): unit price (Python name `unit_price`) |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `listing_id` -> `supplier_listings.id` (CASCADE)
- **Unique:** (listing_id, min_quantity)
- **Other indexes:** (listing_id)
- **CHECK:** `min_quantity`: `min_quantity >= 1`; `quantity_range`: `max_quantity IS NULL OR max_quantity >= min_quantity`; `unit_price`: `unit_price_amount > 0`
- **Relationships:** many-to-one to `supplier_listings`

##### `professional.cart_items`

- **Model:** `CartItem`, `professional/backend/app/modules/marketplace/models.py:191`
- **Purpose:** A listing put aside for a project.
- **Row created:** Add to cart (`marketplace/cart.py`); deleted at checkout.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `user_id` | UUID | no | - | User (row of `users`) |
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `supplier_user_id` | UUID | no | - | Supplier user (row of `users`) (Python name `supplier_id`) |
| `listing_id` | UUID | no | - | Listing (row of `supplier_listings`) (Python name `product_id`) |
| `quantity` | NUMERIC(14, 3) | no | - | Quantity |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `listing_id` -> `supplier_listings.id` (CASCADE); `project_id` -> `projects.id` (CASCADE); `supplier_user_id` -> `users.id` (CASCADE); `user_id` -> `users.id` (CASCADE)
- **Unique:** (user_id, project_id, listing_id)
- **Other indexes:** (listing_id); (project_id); (supplier_user_id); (user_id)
- **CHECK:** `quantity`: `quantity > 0`
- **Relationships:** many-to-one to `supplier_listings`; many-to-one to `projects`; many-to-one to `users`; **join table** (many-to-many)

##### `professional.purchase_orders`

- **Model:** `PurchaseOrder`, `professional/backend/app/modules/marketplace/models.py:215`
- **Purpose:** A buy request to one supplier for one project.
- **Row created:** Cart checkout or `POST /material-requests` (`order_service.create_material_request`).
- **Status / enums / soft delete:** status: see CHECK; PARTIAL when its lines differ.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `request_key` | UUID | yes | - | Buyer's idempotency key |
| `order_number` | VARCHAR(40) | no | - | Order code (old request_code) |
| `project_id` | UUID | yes | - | Project (row of `projects`) |
| `buyer_user_id` | UUID | no | - | Buyer (House Owner or Site Engineer) (Python name `buyer_id`) |
| `supplier_user_id` | UUID | no | - | Supplier user (row of `users`) (Python name `supplier_id`) |
| `status` | VARCHAR(20) | no | app: 'PENDING' | Status (values above) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `buyer_user_id` -> `users.id` (RESTRICT); `project_id` -> `projects.id` (RESTRICT); `supplier_user_id` -> `users.id` (RESTRICT)
- **Unique:** (buyer_user_id, request_key); (order_number)
- **Other indexes:** (buyer_user_id); (project_id); (supplier_user_id)
- **CHECK:** `status`: `status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'FULFILLED', 'PARTIAL')`
- **Relationships:** many-to-one to `users`; many-to-one to `projects`; one-to-many from `purchase_order_items`, `purchase_payments`

##### `professional.purchase_order_items`

- **Model:** `PurchaseOrderItem`, `professional/backend/app/modules/marketplace/models.py:251`
- **Purpose:** One line of a purchase order.
- **Row created:** With its order.
- **Status / enums / soft delete:** status: PENDING, ACCEPTED, REJECTED, FULFILLED; `received_at` = buyer confirmed receipt.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `purchase_order_id` | UUID | no | - | Purchase order (row of `purchase_orders`) |
| `listing_id` | UUID | no | - | Listing (row of `supplier_listings`) (Python name `product_id`) |
| `material_name` | VARCHAR(160) | no | - | Material name, copied |
| `category` | VARCHAR(80) | yes | - | Category |
| `unit_price_amount` | NUMERIC(14, 2) | yes | - | Unit price agreed when ordered (Python name `price`) |
| `quantity` | NUMERIC(14, 3) | no | - | Quantity |
| `unit` | VARCHAR(40) | no | - | Unit |
| `status` | VARCHAR(20) | no | app: 'PENDING' | Status (values above) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `fulfilled_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: fulfilled |
| `received_at` | TIMESTAMP WITH TIME ZONE | yes | - | When the buyer confirmed receipt |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `listing_id` -> `supplier_listings.id` (RESTRICT); `purchase_order_id` -> `purchase_orders.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (listing_id); (purchase_order_id); (status); (status, fulfilled_at)
- **CHECK:** `quantity`: `quantity > 0`; `status`: `status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'FULFILLED')`
- **Relationships:** many-to-one to `supplier_listings`; many-to-one to `purchase_orders`

##### `professional.purchase_payments`

- **Model:** `PurchasePayment`, `professional/backend/app/modules/marketplace/models.py:302`
- **Purpose:** Razorpay state of a purchase (removed feature).
- **Row created:** **No code uses it.**
- **Status / enums / soft delete:** payment_status, supplier_status, refund_status: see CHECK.
- **Primary key:** `order_id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `order_id` | UUID | no | - | Order (row of `purchase_orders`) |
| `checkout_key` | UUID | no | - | Checkout key |
| `project_snapshot_id` | UUID | no | - | Copy of the project id (no FK) |
| `snapshot` | JSON | no | - | Copy of the purchase (JSON) |
| `amount_paise` | BIGINT | no | - | Amount in paise |
| `currency` | VARCHAR(3) | no | app: 'INR' | Currency |
| `gateway_create_started_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: gateway create started |
| `gateway_order_id` | VARCHAR(80) | yes | - | Gateway order |
| `gateway_payment_id` | VARCHAR(80) | yes | - | Gateway payment |
| `gateway_refund_id` | VARCHAR(80) | yes | - | Gateway refund |
| `payment_status` | VARCHAR(16) | no | app: 'PENDING' | Payment status |
| `supplier_status` | VARCHAR(32) | no | app: 'NOT_SUBMITTED' | Supplier status |
| `refund_status` | VARCHAR(16) | no | app: 'NOT_REQUIRED' | Refund status |
| `paid_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: paid |
| `submitted_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: submitted |
| `decision_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: decision |
| `refunded_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: refunded |
| `checked_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: checked |
| `rejection_reason` | VARCHAR(500) | yes | - | Rejection reason |

- **Foreign keys:** `order_id` -> `purchase_orders.id` (RESTRICT)
- **Unique:** (checkout_key); (gateway_order_id); (gateway_payment_id); (gateway_refund_id)
- **Other indexes:** (checked_at, payment_status, refund_status)
- **CHECK:** `amount`: `amount_paise > 0 AND currency = 'INR'`; `capture_reference`: `(payment_status = 'SUCCESSFUL') = (paid_at IS NOT NULL AND gateway_payment_id IS NOT NULL)`; `payment_status`: `payment_status IN ('PENDING', 'FAILED', 'SUCCESSFUL')`; `refund_required`: `supplier_status <> 'REJECTED' OR refund_status <> 'NOT_REQUIRED'`; `refund_status`: `refund_status IN ('NOT_REQUIRED', 'PENDING', 'COMPLETED', 'FAILED')`; `supplier_status`: `supplier_status IN ('NOT_SUBMITTED', 'AWAITING_SUPPLIER_ACCEPTANCE', 'ACCEPTED', 'REJECTED')`; `verified_decision`: `supplier_status = 'NOT_SUBMITTED' OR payment_status = 'SUCCESSFUL'`
- **Relationships:** one-to-one to `purchase_orders`; one-to-many from `purchase_payment_attempts`

##### `professional.purchase_gateway_events`

- **Model:** `PurchaseGatewayEvent`, `professional/backend/app/modules/marketplace/models.py:345`
- **Purpose:** Processed gateway event ids (removed feature).
- **Row created:** **No code uses it.**
- **Status / enums / soft delete:** No status.
- **Primary key:** `event_key`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `event_key` | VARCHAR(64) | no | - | Event identity |
| `received_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | When: received |

- **Foreign keys:** none
- **Unique:** none
- **Other indexes:** none
- **Relationships:** none

##### `professional.purchase_payment_attempts`

- **Model:** `PurchasePaymentAttempt`, `professional/backend/app/modules/marketplace/models.py:356`
- **Purpose:** Payment attempts (removed feature).
- **Row created:** **No code uses it.**
- **Status / enums / soft delete:** status: text.
- **Primary key:** `gateway_payment_id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `gateway_payment_id` | VARCHAR(80) | no | - | Gateway payment |
| `order_id` | UUID | no | - | Order (row of `purchase_payments`) |
| `status` | VARCHAR(16) | no | - | Status (values above) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `order_id` -> `purchase_payments.order_id` (RESTRICT)
- **Unique:** none
- **Other indexes:** (order_id)
- **Relationships:** many-to-one to `purchase_payments`

#### Professional module `billing`

##### `professional.subscription_plan_prices`

- **Model:** `SubscriptionPlanPrice`, `professional/backend/app/modules/billing/models.py:102`
- **Purpose:** Builder plan prices (removed feature).
- **Row created:** **No code uses it**; its seed was deleted.
- **Status / enums / soft delete:** is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `plan_code` | VARCHAR(20) | no | - | Plan code |
| `duration_code` | VARCHAR(20) | no | - | Duration code |
| `amount_paise` | BIGINT | no | - | Amount in paise |
| `currency` | VARCHAR(3) | no | app: 'INR' | Currency |
| `is_active` | BOOLEAN | no | app: True | Yes/no: active |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** none
- **Unique:** (plan_code, duration_code, currency)
- **Other indexes:** none
- **CHECK:** `amount`: `amount_paise > 0`; `currency`: `currency = 'INR'`; `duration`: `duration_code IN ('MONTHLY', 'SIX_MONTHS', 'ANNUAL')`; `plan`: `plan_code IN ('PROFESSIONAL', 'BUSINESS')`
- **Relationships:** none

##### `professional.subscription_payments`

- **Model:** `SubscriptionPayment`, `professional/backend/app/modules/billing/models.py:123`
- **Purpose:** Builder plan payments (removed feature).
- **Row created:** **No code uses it.**
- **Status / enums / soft delete:** status: see CHECK.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `builder_id` | UUID | no | - | Builder account |
| `plan_code` | VARCHAR(20) | no | - | Plan code |
| `duration_code` | VARCHAR(20) | no | - | Duration code |
| `amount_paise` | BIGINT | no | - | Amount in paise |
| `currency` | VARCHAR(3) | no | app: 'INR' | Currency |
| `razorpay_order_id` | VARCHAR(64) | no | - | Razorpay order |
| `razorpay_payment_id` | VARCHAR(64) | yes | - | Razorpay payment |
| `status` | VARCHAR(12) | no | app: 'CREATED' | Status (values above) |
| `gateway_mode` | VARCHAR(8) | no | - | test or mock |
| `signature_verified` | BOOLEAN | no | app: False | Whether the gateway signature was checked |
| `payment_method` | VARCHAR(32) | yes | - | Payment method |
| `failure_code` | VARCHAR(64) | yes | - | Failure code |
| `failure_description` | VARCHAR(255) | yes | - | Failure description |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `paid_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: paid |
| `refunded_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: refunded |
| `disputed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: disputed |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (RESTRICT)
- **Unique:** (razorpay_order_id); `uq_subscription_payments__razorpay_payment_id` (razorpay_payment_id) where `razorpay_payment_id IS NOT NULL`
- **Other indexes:** (builder_id)
- **CHECK:** `amount`: `amount_paise > 0`; `currency`: `currency = 'INR'`; `duration`: `duration_code IN ('MONTHLY', 'SIX_MONTHS', 'ANNUAL')`; `gateway_mode`: `gateway_mode IN ('test', 'mock')`; `plan`: `plan_code IN ('PROFESSIONAL', 'BUSINESS')`; `status`: `status IN ('CREATED', 'FAILED', 'PAID', 'REFUNDED', 'DISPUTED')`
- **Relationships:** many-to-one to `users`; one-to-many from `builder_subscriptions`, `subscription_coupon_redemptions`

##### `professional.builder_subscriptions`

- **Model:** `BuilderSubscription`, `professional/backend/app/modules/billing/models.py:162`
- **Purpose:** Builder paid periods (removed feature).
- **Row created:** **No code uses it.**
- **Status / enums / soft delete:** status: ACTIVE, REVOKED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `builder_id` | UUID | no | - | Builder account |
| `payment_id` | UUID | no | - | Payment (row of `subscription_payments`) |
| `plan_code` | VARCHAR(20) | no | - | Plan code |
| `duration_code` | VARCHAR(20) | no | - | Duration code |
| `status` | VARCHAR(12) | no | app: 'ACTIVE' | Status (values above) |
| `subscription_start` | TIMESTAMP WITH TIME ZONE | no | - | Subscription start |
| `subscription_end` | TIMESTAMP WITH TIME ZONE | no | - | Subscription end |
| `revoked_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: revoked |
| `revoked_reason` | VARCHAR(40) | yes | - | Revoked reason |
| `reminder_sent_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: reminder sent |
| `expiry_notified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: expiry notified |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (RESTRICT); `payment_id` -> `subscription_payments.id` (RESTRICT)
- **Unique:** (payment_id)
- **Other indexes:** (builder_id); (builder_id, subscription_end)
- **CHECK:** `duration`: `duration_code IN ('MONTHLY', 'SIX_MONTHS', 'ANNUAL')`; `period`: `subscription_end > subscription_start`; `plan`: `plan_code IN ('PROFESSIONAL', 'BUSINESS')`; `status`: `status IN ('ACTIVE', 'REVOKED')`
- **Relationships:** many-to-one to `users`; one-to-one to `subscription_payments`

##### `professional.payment_webhook_events`

- **Model:** `PaymentWebhookEvent`, `professional/backend/app/modules/billing/models.py:194`
- **Purpose:** Processed Razorpay webhooks (removed feature).
- **Row created:** **No code uses it.**
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `event_id` | VARCHAR(80) | no | - | Event |
| `event_type` | VARCHAR(60) | no | - | Event type |
| `outcome` | VARCHAR(40) | no | - | Outcome |
| `received_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | When: received |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** none
- **Unique:** (event_id)
- **Other indexes:** none
- **Relationships:** none

##### `professional.subscription_coupons`

- **Model:** `SubscriptionCoupon`, `professional/backend/app/modules/billing/models.py:222`
- **Purpose:** Builder plan coupons (removed feature).
- **Row created:** **No code uses it.**
- **Status / enums / soft delete:** is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `code` | VARCHAR(40) | no | - | Code |
| `country` | VARCHAR(2) | no | - | Country |
| `currency` | VARCHAR(3) | no | - | Currency |
| `discount_minor` | BIGINT | no | - | Discount in paise |
| `plan_code` | VARCHAR(20) | yes | - | Plan code |
| `duration_code` | VARCHAR(20) | yes | - | Duration code |
| `starts_on` | DATE | no | - | Date: starts |
| `expires_on` | DATE | no | - | Date: expires |
| `max_redemptions` | INTEGER | yes | - | Max redemptions |
| `max_per_builder` | INTEGER | yes | - | Max per builder |
| `is_active` | BOOLEAN | no | app: True | Yes/no: active |
| `created_by_user_id` | UUID | yes | - | Created by user (row of `users`) (Python name `created_by_id`) |
| `updated_by_user_id` | UUID | yes | - | Updated by user (row of `users`) (Python name `updated_by_id`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `created_by_user_id` -> `users.id` (SET NULL); `updated_by_user_id` -> `users.id` (SET NULL)
- **Unique:** (code)
- **Other indexes:** (country); (created_by_user_id); (updated_by_user_id)
- **CHECK:** `code_upper`: `code = upper(code)`; `country`: `country = 'IN'`; `currency`: `currency = 'INR'`; `dates`: `expires_on >= starts_on`; `discount`: `discount_minor > 0`; `duration`: `duration_code IN ('MONTHLY', 'SIX_MONTHS', 'ANNUAL')`; `max_builder`: `max_per_builder IS NULL OR max_per_builder > 0`; `max_total`: `max_redemptions IS NULL OR max_redemptions > 0`; `plan`: `plan_code IN ('PROFESSIONAL', 'BUSINESS')`
- **Relationships:** many-to-one to `users`; one-to-many from `subscription_coupon_redemptions`

##### `professional.subscription_coupon_redemptions`

- **Model:** `SubscriptionCouponRedemption`, `professional/backend/app/modules/billing/models.py:254`
- **Purpose:** Coupon use on a payment (removed feature).
- **Row created:** **No code uses it.**
- **Status / enums / soft delete:** status: RESERVED, REDEEMED, RELEASED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `coupon_id` | UUID | no | - | Coupon (row of `subscription_coupons`) |
| `payment_id` | UUID | no | - | Payment (row of `subscription_payments`) |
| `builder_id` | UUID | no | - | Builder account |
| `status` | VARCHAR(12) | no | app: 'RESERVED' | Status (values above) |
| `currency` | VARCHAR(3) | no | - | Currency |
| `original_amount_minor` | BIGINT | no | - | Amount before discount, in paise |
| `discount_minor` | BIGINT | no | - | Discount in paise |
| `final_amount_minor` | BIGINT | no | - | Charged amount in paise |
| `reserved_until` | TIMESTAMP WITH TIME ZONE | no | - | Reserved until |
| `redeemed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: redeemed |
| `released_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: released |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (RESTRICT); `coupon_id` -> `subscription_coupons.id` (RESTRICT); `payment_id` -> `subscription_payments.id` (RESTRICT)
- **Unique:** (payment_id)
- **Other indexes:** (builder_id); (coupon_id); (coupon_id, builder_id); (coupon_id, status)
- **CHECK:** `amounts`: `discount_minor > 0 AND final_amount_minor > 0 AND final_amount_minor + discount_minor = original_amount_minor`; `status`: `status IN ('RESERVED', 'REDEEMED', 'RELEASED')`
- **Relationships:** many-to-one to `users`; many-to-one to `subscription_coupons`; one-to-one to `subscription_payments`

##### `professional.booking_payment_orders`

- **Model:** `BookingPaymentOrder`, `professional/backend/app/modules/billing/models.py:301`
- **Purpose:** Razorpay order for a technician booking (removed feature).
- **Row created:** **No code uses it.**
- **Status / enums / soft delete:** status: CREATED, PAID.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `booking_id` | UUID | no | - | **`partner.bookings.id`** (cross-schema FK added by migration 0002) |
| `customer_user_id` | UUID | no | - | Customer user (row of `users`) (Python name `customer_id`) |
| `razorpay_order_id` | VARCHAR(64) | no | - | Razorpay order |
| `amount_paise` | BIGINT | no | - | Amount in paise |
| `currency` | VARCHAR(3) | no | app: 'INR' | Currency |
| `status` | VARCHAR(12) | no | app: 'CREATED' | Status (values above) |
| `gateway_mode` | VARCHAR(8) | no | - | test or mock |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `paid_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: paid |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `customer_user_id` -> `users.id` (RESTRICT); `booking_id` -> `partner.bookings.id` (RESTRICT, cross-schema, `fk_booking_payment_orders__booking_id__bookings`)
- **Unique:** (razorpay_order_id); `uq_booking_payment_orders__booking_id_paid` (booking_id) where `status = 'PAID'`
- **Other indexes:** (booking_id); (customer_user_id)
- **CHECK:** `amount`: `amount_paise > 0`; `currency`: `currency = 'INR'`; `gateway_mode`: `gateway_mode IN ('test', 'mock')`; `status`: `status IN ('CREATED', 'PAID')`
- **Relationships:** many-to-one to `users`; one-to-many from `booking_payment_receipts`, `booking_payment_transactions`

##### `professional.booking_payment_transactions`

- **Model:** `BookingPaymentTransaction`, `professional/backend/app/modules/billing/models.py:329`
- **Purpose:** Payment attempt for a booking (removed feature).
- **Row created:** **No code uses it.**
- **Status / enums / soft delete:** status: SUCCESS, FAILED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `booking_payment_order_id` | UUID | no | - | Booking payment order (row of `booking_payment_orders`) (Python name `payment_order_id`) |
| `booking_id` | UUID | no | - | `partner.bookings.id` value (no FK) |
| `razorpay_payment_id` | VARCHAR(64) | yes | - | Razorpay payment |
| `razorpay_order_id` | VARCHAR(64) | no | - | Razorpay order |
| `amount_paise` | BIGINT | no | - | Amount in paise |
| `currency` | VARCHAR(3) | no | app: 'INR' | Currency |
| `payment_method` | VARCHAR(32) | yes | - | Payment method |
| `status` | VARCHAR(12) | no | - | Status (values above) |
| `signature_verified` | BOOLEAN | no | app: False | Whether the gateway signature was checked |
| `failure_code` | VARCHAR(64) | yes | - | Failure code |
| `failure_description` | VARCHAR(255) | yes | - | Failure description |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `paid_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: paid |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `booking_payment_order_id` -> `booking_payment_orders.id` (RESTRICT)
- **Unique:** `uq_booking_payment_transactions__order_id_success` (booking_payment_order_id) where `status = 'SUCCESS'`; `uq_booking_payment_transactions__razorpay_payment_id` (razorpay_payment_id) where `razorpay_payment_id IS NOT NULL`
- **Other indexes:** (booking_id); (booking_payment_order_id)
- **CHECK:** `currency`: `currency = 'INR'`; `status`: `status IN ('SUCCESS', 'FAILED')`
- **Relationships:** many-to-one to `booking_payment_orders`; one-to-many from `booking_payment_receipts`

##### `professional.booking_payment_receipts`

- **Model:** `BookingPaymentReceipt`, `professional/backend/app/modules/billing/models.py:369`
- **Purpose:** Test receipt of a paid booking (removed feature).
- **Row created:** **No code uses it.**
- **Status / enums / soft delete:** status: SUCCESS.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `receipt_number` | VARCHAR(40) | no | - | Receipt number |
| `booking_id` | UUID | no | - | `partner.bookings.id` value (no FK) |
| `booking_payment_order_id` | UUID | no | - | Booking payment order (row of `booking_payment_orders`) (Python name `payment_order_id`) |
| `booking_payment_transaction_id` | UUID | no | - | Booking payment transaction (row of `booking_payment_transactions`) (Python name `payment_transaction_id`) |
| `amount_paise` | BIGINT | no | - | Amount in paise |
| `currency` | VARCHAR(3) | no | app: 'INR' | Currency |
| `payment_method` | VARCHAR(32) | yes | - | Payment method |
| `razorpay_payment_id` | VARCHAR(64) | no | - | Razorpay payment |
| `razorpay_order_id` | VARCHAR(64) | no | - | Razorpay order |
| `issued_at` | TIMESTAMP WITH TIME ZONE | no | app: now | When: issued |
| `status` | VARCHAR(12) | no | app: 'SUCCESS' | Status (values above) |
| `is_test` | BOOLEAN | no | app: True | Yes/no: test |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `booking_payment_order_id` -> `booking_payment_orders.id` (RESTRICT); `booking_payment_transaction_id` -> `booking_payment_transactions.id` (RESTRICT)
- **Unique:** (booking_id); (booking_payment_order_id); (booking_payment_transaction_id); (receipt_number)
- **Other indexes:** none
- **CHECK:** `currency`: `currency = 'INR'`; `status`: `status = 'SUCCESS'`; `test_only`: `is_test`
- **Relationships:** one-to-one to `booking_payment_orders`; one-to-one to `booking_payment_transactions`

#### Professional module `labour_supply`

##### `professional.labour_services`

- **Model:** `LaborService`, `professional/backend/app/modules/labour_supply/models.py:89`
- **Purpose:** A trade a Labour Supplier offers, with capacity.
- **Row created:** `labour_supply/service.py` `create_labor_service`.
- **Status / enums / soft delete:** is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `supplier_user_id` | UUID | no | - | Supplier user (row of `users`) (Python name `supplier_id`) |
| `trade` | VARCHAR(60) | no | - | Trade |
| `skill_level` | VARCHAR(20) | yes | - | Skill level |
| `worker_capacity` | INTEGER | no | - | Worker capacity |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `notes` | TEXT | yes | - | Notes |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `supplier_user_id` -> `users.id` (CASCADE)
- **Unique:** (supplier_user_id, trade)
- **Other indexes:** (supplier_user_id)
- **CHECK:** `worker_capacity`: `worker_capacity >= 0`
- **Relationships:** many-to-one to `users`

##### `professional.labour_requests`

- **Model:** `LaborRequest`, `professional/backend/app/modules/labour_supply/models.py:108`
- **Purpose:** A Site Engineer's request for workers.
- **Row created:** `labour_supply/service.py` `create_labor_request`.
- **Status / enums / soft delete:** status: PENDING, ACCEPTED, REJECTED, CANCELLED, COMPLETED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `supplier_assignment_id` | UUID | no | - | Supplier assignment (row of `project_supplier_assignments`) |
| `supplier_user_id` | UUID | no | - | Supplier user (row of `users`) (Python name `supplier_id`) |
| `engineer_user_id` | UUID | no | - | Engineer user (row of `users`) (Python name `engineer_id`) |
| `builder_id` | UUID | no | - | Builder account (Python name `contractor_id`) |
| `trade` | VARCHAR(60) | no | - | Trade |
| `workers_required` | INTEGER | no | - | Workers required |
| `workers_allocated` | INTEGER | yes | - | Workers allocated |
| `starts_on` | DATE | no | - | Date: starts (Python name `start_date`) |
| `ends_on` | DATE | yes | - | Date: ends (Python name `end_date`) |
| `work_description` | TEXT | yes | - | Work description |
| `status` | VARCHAR(12) | no | app: 'PENDING' | Status (values above) |
| `decision_note` | TEXT | yes | - | Decision note |
| `decided_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: decided |
| `completed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: completed |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (RESTRICT); `engineer_user_id` -> `users.id` (RESTRICT); `project_id` -> `projects.id` (CASCADE); `supplier_assignment_id` -> `project_supplier_assignments.id` (CASCADE); `supplier_user_id` -> `users.id` (RESTRICT)
- **Unique:** none
- **Other indexes:** (builder_id); (engineer_user_id); (project_id); (status); (supplier_assignment_id); (supplier_user_id)
- **CHECK:** `allocated_when_accepted`: `status NOT IN ('ACCEPTED', 'COMPLETED') OR workers_allocated IS NOT NULL`; `dates`: `ends_on IS NULL OR ends_on >= starts_on`; `status`: `status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED', 'COMPLETED')`; `workers_allocated`: `workers_allocated IS NULL OR (workers_allocated > 0 AND workers_allocated <= workers_required)`; `workers_required`: `workers_required > 0`
- **Relationships:** many-to-one to `users`; many-to-one to `projects`; many-to-one to `project_supplier_assignments`; one-to-many from `labour_attendance_records`

##### `professional.labour_attendance_records`

- **Model:** `LaborDailyRecord`, `professional/backend/app/modules/labour_supply/models.py:150`
- **Purpose:** A day's head-count on an accepted request.
- **Row created:** Upsert (`labour_supply/repository.py`).
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `labour_request_id` | UUID | no | - | Labour request (row of `labour_requests`) (Python name `labor_request_id`) |
| `work_on` | DATE | no | - | Date: work (Python name `work_date`) |
| `present_count` | INTEGER | no | app: 0 | Present count |
| `absent_count` | INTEGER | no | app: 0 | Absent count |
| `half_day_count` | INTEGER | no | app: 0 | Half day count |
| `overtime_workers` | INTEGER | no | app: 0 | Overtime workers |
| `overtime_hours` | NUMERIC(6, 2) | no | app: 0 | Overtime hours |
| `activity` | VARCHAR(255) | yes | - | Activity |
| `notes` | TEXT | yes | - | Notes |
| `recorded_by_user_id` | UUID | no | - | Recorded by user (row of `users`) (Python name `recorded_by_id`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `labour_request_id` -> `labour_requests.id` (CASCADE); `recorded_by_user_id` -> `users.id` (RESTRICT)
- **Unique:** (labour_request_id, work_on)
- **Other indexes:** (labour_request_id); (recorded_by_user_id)
- **CHECK:** `counts`: `present_count >= 0 AND absent_count >= 0 AND half_day_count >= 0 AND overtime_workers >= 0`; `overtime_hours`: `overtime_hours >= 0`
- **Relationships:** many-to-one to `labour_requests`; many-to-one to `users`

#### Professional module `equipment_supply`

##### `professional.equipment_listings`

- **Model:** `EquipmentItem`, `professional/backend/app/modules/equipment_supply/models.py:75`
- **Purpose:** Equipment an Equipment Supplier rents or sells.
- **Row created:** `equipment_supply/service.py` `create_equipment_item`.
- **Status / enums / soft delete:** mode, condition: see CHECK; is_active (delete deactivates).
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `supplier_user_id` | UUID | no | - | Supplier user (row of `users`) (Python name `supplier_id`) |
| `name` | VARCHAR(120) | no | - | Name |
| `category` | VARCHAR(60) | no | - | Category |
| `brand` | VARCHAR(80) | yes | - | Brand |
| `model` | VARCHAR(80) | yes | - | Model |
| `specifications` | TEXT | yes | - | Specifications |
| `condition` | VARCHAR(10) | no | - | Condition |
| `mode` | VARCHAR(10) | no | - | Mode |
| `quantity_total` | INTEGER | no | - | Quantity total |
| `hourly_rate_amount` | NUMERIC(14, 2) | yes | - | Money (INR): hourly rate (Python name `hourly_rate`) |
| `daily_rate_amount` | NUMERIC(14, 2) | yes | - | Money (INR): daily rate (Python name `daily_rate`) |
| `weekly_rate_amount` | NUMERIC(14, 2) | yes | - | Money (INR): weekly rate (Python name `weekly_rate`) |
| `monthly_rate_amount` | NUMERIC(14, 2) | yes | - | Money (INR): monthly rate (Python name `monthly_rate`) |
| `sale_price_amount` | NUMERIC(14, 2) | yes | - | Money (INR): sale price (Python name `sale_price`) |
| `image_url` | VARCHAR(500) | yes | - | Address: image |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `supplier_user_id` -> `users.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (supplier_user_id); (supplier_user_id, is_active)
- **CHECK:** `buy_has_price`: `mode = 'RENT' OR sale_price_amount IS NOT NULL`; `condition`: `condition IN ('NEW', 'USED')`; `mode`: `mode IN ('RENT', 'BUY', 'RENT_BUY')`; `prices_positive`: `(hourly_rate_amount IS NULL OR hourly_rate_amount > 0) AND (daily_rate_amount IS NULL OR daily_rate_amount > 0) AND (weekly_rate_amount IS NULL OR weekly_rate_amount > 0) AND (monthly_rate_amount IS NULL OR monthly_rate_amount > 0) AND (sale_price_amount IS NULL OR sale_price_amount > 0)`; `quantity_total`: `quantity_total >= 0`; `rent_has_rate`: `mode = 'BUY' OR (hourly_rate_amount IS NOT NULL OR daily_rate_amount IS NOT NULL OR weekly_rate_amount IS NOT NULL OR monthly_rate_amount IS NOT NULL)`
- **Relationships:** many-to-one to `users`; one-to-many from `equipment_requests`

##### `professional.equipment_requests`

- **Model:** `EquipmentRequest`, `professional/backend/app/modules/equipment_supply/models.py:115`
- **Purpose:** A Site Engineer's request to rent or buy equipment.
- **Row created:** `create_equipment_request`.
- **Status / enums / soft delete:** status: PENDING, ACCEPTED, REJECTED, CANCELLED, COMPLETED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `supplier_assignment_id` | UUID | no | - | Supplier assignment (row of `project_supplier_assignments`) |
| `supplier_user_id` | UUID | no | - | Supplier user (row of `users`) (Python name `supplier_id`) |
| `engineer_user_id` | UUID | no | - | Engineer user (row of `users`) (Python name `engineer_id`) |
| `builder_id` | UUID | no | - | Builder account (Python name `contractor_id`) |
| `listing_id` | UUID | no | - | Listing (row of `equipment_listings`) (Python name `equipment_item_id`) |
| `request_kind` | VARCHAR(4) | no | - | Request kind |
| `quantity` | INTEGER | no | - | Quantity |
| `rate_unit` | VARCHAR(5) | yes | - | HOUR, DAY, WEEK or MONTH |
| `unit_price_amount` | NUMERIC(14, 2) | no | - | Listing price when the request was made (Python name `unit_price`) |
| `starts_on` | DATE | yes | - | Date: starts (Python name `start_date`) |
| `ends_on` | DATE | yes | - | Date: ends (Python name `end_date`) |
| `notes` | TEXT | yes | - | Notes |
| `decision_note` | TEXT | yes | - | Decision note |
| `status` | VARCHAR(12) | no | app: 'PENDING' | Status (values above) |
| `decided_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: decided |
| `completed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: completed |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `builder_id` -> `users.id` (RESTRICT); `engineer_user_id` -> `users.id` (RESTRICT); `listing_id` -> `equipment_listings.id` (RESTRICT); `project_id` -> `projects.id` (CASCADE); `supplier_assignment_id` -> `project_supplier_assignments.id` (CASCADE); `supplier_user_id` -> `users.id` (RESTRICT)
- **Unique:** none
- **Other indexes:** (builder_id); (engineer_user_id); (listing_id); (listing_id, status); (project_id); (project_id, status); (supplier_assignment_id); (supplier_user_id); (supplier_user_id, status)
- **CHECK:** `dates`: `ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on`; `kind_fields`: `(request_kind = 'RENT' AND rate_unit IS NOT NULL AND starts_on IS NOT NULL AND ends_on IS NOT NULL) OR (request_kind = 'BUY' AND rate_unit IS NULL)`; `quantity`: `quantity > 0`; `rate_unit`: `rate_unit IS NULL OR rate_unit IN ('HOUR', 'DAY', 'WEEK', 'MONTH')`; `request_kind`: `request_kind IN ('RENT', 'BUY')`; `status`: `status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED', 'COMPLETED')`; `unit_price`: `unit_price_amount > 0`
- **Relationships:** many-to-one to `users`; many-to-one to `equipment_listings`; many-to-one to `projects`; many-to-one to `project_supplier_assignments`; one-to-many from `equipment_usage_logs`

##### `professional.equipment_usage_logs`

- **Model:** `EquipmentUsageLog`, `professional/backend/app/modules/equipment_supply/models.py:164`
- **Purpose:** A rental's hours on one day.
- **Row created:** Upsert (`equipment_supply/repository.py`).
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `equipment_request_id` | UUID | no | - | Equipment request (row of `equipment_requests`) |
| `usage_on` | DATE | no | - | Date: usage (Python name `usage_date`) |
| `hours_used` | NUMERIC(6, 2) | no | - | Hours used |
| `notes` | TEXT | yes | - | Notes |
| `recorded_by_user_id` | UUID | no | - | Recorded by user (row of `users`) (Python name `recorded_by_id`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `equipment_request_id` -> `equipment_requests.id` (CASCADE); `recorded_by_user_id` -> `users.id` (RESTRICT)
- **Unique:** (equipment_request_id, usage_on)
- **Other indexes:** (equipment_request_id); (recorded_by_user_id)
- **CHECK:** `hours_used`: `hours_used >= 0`
- **Relationships:** many-to-one to `equipment_requests`; many-to-one to `users`

#### Professional module `catalog`

##### `professional.catalog_categories`

- **Model:** `CatalogCategory`, `professional/backend/app/modules/catalog/models.py:44`
- **Purpose:** Master catalog category.
- **Row created:** Seed SQL; Admin > Master Catalog.
- **Status / enums / soft delete:** is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `country_code` | VARCHAR(2) | yes | - | Country code |
| `slug` | VARCHAR(80) | no | - | Slug |
| `name` | VARCHAR(120) | no | - | Name |
| `description` | TEXT | yes | - | Description |
| `image_url` | VARCHAR(500) | yes | - | Address: image |
| `sort_order` | INTEGER | no | db: 0; app: 0 | Sort order |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** none
- **Unique:** `uq_catalog_categories__country_code_slug` (country_code, slug) where `country_code IS NOT NULL`
- **Other indexes:** (country_code, is_active, sort_order); (is_active, sort_order)
- **CHECK:** `country`: `country_code IS NULL OR country_code = 'IN'`
- **Relationships:** one-to-many from `catalog_subcategories`

##### `professional.catalog_subcategories`

- **Model:** `CatalogSubcategory`, `professional/backend/app/modules/catalog/models.py:70`
- **Purpose:** Master catalog subcategory.
- **Row created:** Seed SQL; admin.
- **Status / enums / soft delete:** is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `category_id` | UUID | no | - | Category (row of `catalog_categories`) |
| `slug` | VARCHAR(80) | no | - | Slug |
| `name` | VARCHAR(120) | no | - | Name |
| `description` | TEXT | yes | - | Description |
| `image_url` | VARCHAR(500) | yes | - | Address: image |
| `sort_order` | INTEGER | no | db: 0; app: 0 | Sort order |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `category_id` -> `catalog_categories.id` (RESTRICT)
- **Unique:** `uq_catalog_subcategories__category_id_slug` (category_id, slug)
- **Other indexes:** (category_id, is_active, sort_order)
- **Relationships:** many-to-one to `catalog_categories`; one-to-many from `catalog_products`

##### `professional.catalog_brands`

- **Model:** `CatalogBrand`, `professional/backend/app/modules/catalog/models.py:90`
- **Purpose:** Master catalog brand.
- **Row created:** Seed SQL; admin.
- **Status / enums / soft delete:** is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `slug` | VARCHAR(80) | no | - | Slug |
| `name` | VARCHAR(120) | no | - | Name |
| `manufacturer` | VARCHAR(160) | yes | - | Manufacturer |
| `description` | TEXT | yes | - | Description |
| `logo_url` | VARCHAR(500) | yes | - | Address: logo |
| `sort_order` | INTEGER | no | db: 0; app: 0 | Sort order |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** none
- **Unique:** (slug)
- **Other indexes:** none
- **Relationships:** one-to-many from `catalog_products`

##### `professional.catalog_units`

- **Model:** `CatalogUnit`, `professional/backend/app/modules/catalog/models.py:104`
- **Purpose:** Unit of measure.
- **Row created:** Seed SQL only.
- **Status / enums / soft delete:** is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `code` | VARCHAR(40) | no | - | Code |
| `name` | VARCHAR(80) | no | - | Name |
| `unit_family` | VARCHAR(20) | yes | - | Unit family |
| `sort_order` | INTEGER | no | db: 0; app: 0 | Sort order |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** none
- **Unique:** (code)
- **Other indexes:** none
- **CHECK:** `unit_family`: `unit_family IS NULL OR unit_family IN ('PACK', 'COUNT', 'WEIGHT', 'LENGTH', 'AREA', 'VOLUME', 'OTHER')`
- **Relationships:** one-to-many from `catalog_product_variants`, `catalog_products`

##### `professional.catalog_products`

- **Model:** `CatalogProduct`, `professional/backend/app/modules/catalog/models.py:117`
- **Purpose:** Master catalog product.
- **Row created:** Seed SQL; admin.
- **Status / enums / soft delete:** is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `country_code` | VARCHAR(2) | yes | - | Country code |
| `subcategory_id` | UUID | no | - | Subcategory (row of `catalog_subcategories`) |
| `brand_id` | UUID | yes | - | Brand (row of `catalog_brands`) |
| `slug` | VARCHAR(140) | no | - | Slug |
| `name` | VARCHAR(200) | no | - | Name |
| `normalized_name` | VARCHAR(200) | yes | - | Normalized name |
| `short_description` | TEXT | yes | - | Short description |
| `description` | TEXT | yes | - | Description |
| `product_type` | VARCHAR(120) | yes | - | Product type |
| `search_keywords` | TEXT | yes | - | Search keywords |
| `standard_code` | VARCHAR(80) | yes | - | Standard code |
| `unit_id` | UUID | yes | - | Unit (row of `catalog_units`) |
| `specifications` | JSONB | no | db: '{}'::jsonb; app: dict | Specifications (JSON) |
| `highlights` | JSONB | no | db: '[]'::jsonb; app: list | Highlights (JSON) |
| `faqs` | JSONB | no | db: '[]'::jsonb; app: list | Faqs (JSON) |
| `returns_exchange_policy` | TEXT | yes | - | Returns exchange policy |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `created_by_user_id` | UUID | yes | - | Created by user (row of `users`) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `brand_id` -> `catalog_brands.id` (RESTRICT); `created_by_user_id` -> `users.id` (SET NULL); `subcategory_id` -> `catalog_subcategories.id` (RESTRICT); `unit_id` -> `catalog_units.id` (RESTRICT)
- **Unique:** `uq_catalog_products__country_code_slug` (country_code, slug) where `country_code IS NOT NULL`
- **Other indexes:** (brand_id, is_active); (country_code, is_active); (created_by_user_id); (normalized_name); (product_type); (specifications); (subcategory_id, is_active); (unit_id)
- **CHECK:** `country`: `country_code IS NULL OR country_code = 'IN'`
- **Relationships:** many-to-one to `catalog_brands`; many-to-one to `users`; many-to-one to `catalog_subcategories`; many-to-one to `catalog_units`; one-to-many from `catalog_product_media`, `catalog_product_variants`, `supplier_listings`

##### `professional.catalog_product_variants`

- **Model:** `CatalogProductVariant`, `professional/backend/app/modules/catalog/models.py:181`
- **Purpose:** Size or variant of a product.
- **Row created:** Seed SQL; admin.
- **Status / enums / soft delete:** is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `product_id` | UUID | no | - | Product (row of `catalog_products`) |
| `slug` | VARCHAR(80) | no | - | Slug |
| `name` | VARCHAR(140) | no | - | Name |
| `unit_id` | UUID | yes | - | Unit (row of `catalog_units`) |
| `specifications` | JSONB | no | db: '{}'::jsonb; app: dict | Specifications (JSON) |
| `sort_order` | INTEGER | no | db: 0; app: 0 | Sort order |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `product_id` -> `catalog_products.id` (CASCADE); `unit_id` -> `catalog_units.id` (RESTRICT)
- **Unique:** `uq_catalog_product_variants__product_id_slug` (product_id, slug)
- **Other indexes:** (product_id, is_active, sort_order); (unit_id)
- **Relationships:** many-to-one to `catalog_products`; many-to-one to `catalog_units`; one-to-many from `catalog_product_media`, `supplier_listings`

##### `professional.catalog_product_media`

- **Model:** `CatalogProductMedia`, `professional/backend/app/modules/catalog/models.py:202`
- **Purpose:** Product pictures and video.
- **Row created:** Admin uploads.
- **Status / enums / soft delete:** media_type: IMAGE, VIDEO.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `product_id` | UUID | no | - | Product (row of `catalog_products`) |
| `variant_id` | UUID | yes | - | Variant (row of `catalog_product_variants`) |
| `file_id` | UUID | yes | - | File (row of `files`) |
| `image_url` | VARCHAR(500) | no | - | Address: image |
| `thumbnail_url` | VARCHAR(500) | yes | - | Address: thumbnail |
| `alt_text` | VARCHAR(200) | yes | - | Alt text |
| `media_type` | VARCHAR(10) | no | db: 'IMAGE'; app: 'IMAGE' | Media type |
| `is_primary` | BOOLEAN | no | db: false; app: False | Yes/no: primary |
| `sort_order` | INTEGER | no | db: 0; app: 0 | Sort order |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `file_id` -> `files.id` (SET NULL); `product_id` -> `catalog_products.id` (CASCADE); `variant_id` -> `catalog_product_variants.id` (CASCADE)
- **Unique:** `uq_catalog_product_media__product_id_primary` (product_id) where `is_primary`
- **Other indexes:** (file_id); (product_id, is_primary, media_type); (product_id, media_type, sort_order); (product_id, sort_order); (variant_id)
- **CHECK:** `media_type`: `media_type IN ('IMAGE', 'VIDEO')`; `video_not_primary`: `media_type = 'IMAGE' OR is_primary = false`
- **Relationships:** many-to-one to `files`; many-to-one to `catalog_products`; many-to-one to `catalog_product_variants`

#### Professional module `messaging`

##### `professional.conversations`

- **Model:** `Conversation`, `professional/backend/app/modules/messaging/models.py:36`
- **Purpose:** A chat thread.
- **Row created:** First message or workflow event (`messaging/service.py`).
- **Status / enums / soft delete:** conversation_type: DIRECT by default (no CHECK).
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `title` | VARCHAR(180) | no | - | Title |
| `conversation_type` | VARCHAR(40) | no | app: 'DIRECT' | Conversation type |
| `direct_key` | VARCHAR(120) | yes | - | Key built from the two member ids; one direct thread per pair |
| `last_message` | TEXT | yes | - | Last message |
| `last_message_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last message |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** none
- **Unique:** (direct_key)
- **Other indexes:** (last_message_at)
- **Relationships:** one-to-many from `conversation_participants`, `messages`

##### `professional.conversation_participants`

- **Model:** `ConversationParticipant`, `professional/backend/app/modules/messaging/models.py:52`
- **Purpose:** A member of a thread and their unread count.
- **Row created:** With the thread.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `conversation_id` | UUID | no | - | Conversation (row of `conversations`) |
| `user_id` | UUID | no | - | User (row of `users`) |
| `unread_count` | INTEGER | no | db: 0; app: 0 | Unread count |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `conversation_id` -> `conversations.id` (CASCADE); `user_id` -> `users.id` (CASCADE)
- **Unique:** (conversation_id, user_id)
- **Other indexes:** (conversation_id); (user_id)
- **Relationships:** many-to-one to `conversations`; many-to-one to `users`; **join table** (many-to-many)

##### `professional.messages`

- **Model:** `Message`, `professional/backend/app/modules/messaging/models.py:66`
- **Purpose:** A chat message or workflow card.
- **Row created:** Sending a message; request, quotation and assignment events.
- **Status / enums / soft delete:** message_type (no CHECK): TEXT, IMAGE, DOCUMENT, FILE (people); REQUEST, QUOTATION, ASSIGNMENT (system).
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `conversation_id` | UUID | no | - | Conversation (row of `conversations`) |
| `sender_user_id` | UUID | no | - | Sender user (row of `users`) (Python name `sender_id`) |
| `receiver_user_id` | UUID | yes | - | Receiver user (row of `users`) (Python name `receiver_id`) |
| `message_type` | VARCHAR(30) | no | app: 'TEXT' | Message type |
| `body` | TEXT | no | - | Body |
| `attachment_url` | VARCHAR(500) | yes | - | Address: attachment |
| `delivered_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: delivered |
| `read_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: read |
| `edited_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: edited |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `conversation_id` -> `conversations.id` (CASCADE); `receiver_user_id` -> `users.id` (SET NULL); `sender_user_id` -> `users.id` (RESTRICT)
- **Unique:** none
- **Other indexes:** (conversation_id); (conversation_id, created_at); (conversation_id, receiver_user_id) where `read_at IS NULL`; (receiver_user_id); (sender_user_id)
- **Relationships:** many-to-one to `conversations`; many-to-one to `users`

##### `professional.notifications`

- **Model:** `Notification`, `professional/backend/app/modules/messaging/models.py:101`
- **Purpose:** An in-app notice.
- **Row created:** `messaging/notifications.py`, from most workflows.
- **Status / enums / soft delete:** category (no CHECK): PROJECT, MATERIAL, ENGINEER, NEGOTIATION, SUPPLIER, ASSIGNMENT, LABOR, PROPERTY, ACCOUNT, MESSAGE, ANNOUNCEMENT and others.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `user_id` | UUID | no | - | User (row of `users`) |
| `title` | VARCHAR(160) | no | - | Title |
| `body` | TEXT | no | - | Body |
| `is_read` | BOOLEAN | no | db: false; app: False | Yes/no: read |
| `category` | VARCHAR(20) | yes | - | Category |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `user_id` -> `users.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (user_id)
- **Relationships:** many-to-one to `users`

#### Professional module `property`

##### `professional.property_listings`

- **Model:** `PropertyListing`, `professional/backend/app/modules/property/models.py:72`
- **Purpose:** A house or plot for sale.
- **Row created:** `property/service.py` (House Owner or Builder).
- **Status / enums / soft delete:** status: DRAFT, LISTED, UNDER_OFFER, SOLD, WITHDRAWN, with fixed transitions. Hard delete.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `seller_user_id` | UUID | no | - | Seller user (row of `users`) (Python name `seller_id`) |
| `source_project_id` | UUID | yes | - | Source project (row of `projects`) |
| `title` | VARCHAR(180) | no | - | Title |
| `description` | TEXT | no | - | Description |
| `property_type` | VARCHAR(60) | no | - | Property type |
| `listing_type` | VARCHAR(30) | no | - | Listing type |
| `address` | TEXT | no | - | Address |
| `pincode` | VARCHAR(20) | no | - | Pincode |
| `country` | VARCHAR(60) | yes | app: 'India' | Country |
| `state` | VARCHAR(120) | yes | - | State |
| `city` | VARCHAR(120) | yes | - | City |
| `price_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): price (Python name `price`) |
| `is_negotiable` | BOOLEAN | no | app: False | Yes/no: negotiable |
| `carpet_area` | FLOAT | no | app: 0 | Carpet area |
| `built_up_area` | FLOAT | no | app: 0 | Built up area |
| `land_area` | FLOAT | no | app: 0 | Land area |
| `bedrooms` | INTEGER | no | app: 0 | Bedrooms |
| `bathrooms` | INTEGER | no | app: 0 | Bathrooms |
| `floors` | INTEGER | no | app: 1 | Floors |
| `floor_type` | VARCHAR(40) | yes | - | Floor type |
| `furnishing` | VARCHAR(60) | yes | - | Furnishing |
| `age_years` | INTEGER | no | app: 0 | Age years |
| `facing` | VARCHAR(40) | yes | - | Facing |
| `status` | VARCHAR(30) | no | app: 'DRAFT' | Status (values above) |
| `cover_image_url` | VARCHAR(500) | yes | - | Address: cover image |
| `video_url` | VARCHAR(500) | yes | - | Address: video |
| `listed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: listed |
| `sold_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: sold |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `seller_user_id` -> `users.id` (RESTRICT); `source_project_id` -> `projects.id` (SET NULL)
- **Unique:** none
- **Other indexes:** (country); (pincode); (seller_user_id); (source_project_id); (status)
- **CHECK:** `price`: `price_amount >= 0`; `status`: `status IN ('DRAFT', 'LISTED', 'UNDER_OFFER', 'SOLD', 'WITHDRAWN')`
- **Relationships:** many-to-one to `users`; many-to-one to `projects`; one-to-many from `property_enquiries`, `property_listing_images`

##### `professional.property_listing_images`

- **Model:** `PropertyListingImage`, `professional/backend/app/modules/property/models.py:122`
- **Purpose:** Gallery photo of a listing.
- **Row created:** `replace_property_listing_images`.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `listing_id` | UUID | no | - | Listing (row of `property_listings`) |
| `image_url` | VARCHAR(500) | no | - | Address: image |
| `sort_order` | INTEGER | no | app: 0 | Sort order |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `listing_id` -> `property_listings.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (listing_id)
- **Relationships:** many-to-one to `property_listings`

##### `professional.property_enquiries`

- **Model:** `PropertyEnquiry`, `professional/backend/app/modules/property/models.py:137`
- **Purpose:** A buyer's enquiry or offer.
- **Row created:** `POST /property-listings/{id}/request`.
- **Status / enums / soft delete:** status: pending, accepted, rejected.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `listing_id` | UUID | no | - | Listing (row of `property_listings`) (Python name `property_listing_id`) |
| `buyer_user_id` | UUID | no | - | Buyer user (row of `users`) (Python name `sender_id`) |
| `seller_user_id` | UUID | no | - | Seller user (row of `users`) (Python name `receiver_id`) |
| `status` | VARCHAR(30) | no | app: 'pending' | Status (values above) |
| `offer_amount` | NUMERIC(14, 2) | yes | - | Money (INR): offer (Python name `quotation_amount`) |
| `offered_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: offered (Python name `quotation_created_at`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `buyer_user_id` -> `users.id` (RESTRICT); `listing_id` -> `property_listings.id` (CASCADE); `seller_user_id` -> `users.id` (RESTRICT)
- **Unique:** none
- **Other indexes:** (buyer_user_id); (listing_id); (seller_user_id); (status)
- **CHECK:** `offer_amount`: `offer_amount IS NULL OR offer_amount > 0`; `status`: `status IN ('pending', 'accepted', 'rejected')`
- **Relationships:** many-to-one to `users`; many-to-one to `property_listings`

#### Professional module `support`

##### `professional.support_tickets`

- **Model:** `SupportTicket`, `professional/backend/app/modules/support/models.py:50`
- **Purpose:** A support request from a visitor or account.
- **Row created:** `support/ticket_service.py`.
- **Status / enums / soft delete:** status, priority: see CHECK.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `reference_number` | BIGINT | no | db: identity | Reference number |
| `reference` | VARCHAR(40) | no | - | Reference |
| `user_id` | UUID | yes | - | User (row of `users`) |
| `locality` | VARCHAR(4) | no | - | Administrators' scope that may see it (IN) |
| `contact_name` | VARCHAR(120) | no | - | Contact name |
| `contact_email` | VARCHAR(255) | no | - | Contact email |
| `contact_phone` | VARCHAR(20) | yes | - | Contact phone |
| `contact_dial_code` | VARCHAR(6) | yes | - | Contact dial code |
| `account_type` | VARCHAR(30) | no | - | Account type |
| `category` | VARCHAR(40) | no | - | Category |
| `issue_type` | VARCHAR(40) | no | - | Issue type |
| `subject` | VARCHAR(160) | no | - | Subject |
| `description` | TEXT | no | - | Description |
| `details` | JSONB | no | db: {}; app: dict | Details (JSON) |
| `attachment_file_id` | UUID | yes | - | Attachment file (row of `files`) |
| `priority` | VARCHAR(10) | no | db: NORMAL; app: 'NORMAL' | Priority |
| `status` | VARCHAR(20) | no | db: OPEN; app: 'OPEN' | Status (values above) |
| `client_request_id` | UUID | yes | - | Idempotency id from the form |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `attachment_file_id` -> `files.id` (SET NULL); `user_id` -> `users.id` (SET NULL)
- **Unique:** (client_request_id); (reference); (reference_number)
- **Other indexes:** (attachment_file_id); (category); (locality); (status); (user_id)
- **CHECK:** `priority`: `priority IN ('NORMAL', 'URGENT')`; `status`: `status IN ('OPEN', 'IN_PROGRESS', 'WAITING_FOR_USER', 'RESOLVED', 'CLOSED')`
- **Relationships:** many-to-one to `files`; many-to-one to `users`; one-to-many from `support_ticket_messages`

##### `professional.support_ticket_messages`

- **Model:** `SupportTicketMessage`, `professional/backend/app/modules/support/models.py:88`
- **Purpose:** A reply in a ticket.
- **Row created:** User or staff reply.
- **Status / enums / soft delete:** author_kind: USER, STAFF.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `ticket_id` | UUID | no | - | Ticket (row of `support_tickets`) |
| `author_kind` | VARCHAR(10) | no | - | Author kind |
| `author_user_id` | UUID | yes | - | Author user (row of `users`) |
| `body` | TEXT | no | - | Body |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `author_user_id` -> `users.id` (SET NULL); `ticket_id` -> `support_tickets.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (author_user_id); (ticket_id)
- **CHECK:** `author_kind`: `author_kind IN ('USER', 'STAFF')`
- **Relationships:** many-to-one to `users`; many-to-one to `support_tickets`

##### `professional.user_reports`

- **Model:** `UserReport`, `professional/backend/app/modules/support/models.py:102`
- **Purpose:** A complaint about an account or a project.
- **Row created:** `support/report_service.py`.
- **Status / enums / soft delete:** status, category: see CHECK.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `reporter_id` | UUID | no | - | Reporter (row of `users`) |
| `subject_type` | VARCHAR(40) | no | - | user or project |
| `subject_id` | VARCHAR(64) | no | - | Id of the reported record (no FK, by design) |
| `category` | VARCHAR(40) | no | app: 'OTHER' | Category |
| `description` | TEXT | no | - | Description |
| `status` | VARCHAR(30) | no | app: 'NEW' | Status (values above) |
| `scope` | VARCHAR(20) | no | - | Scope (values above) |
| `resolved_by_id` | UUID | yes | - | Resolved by (row of `users`) |
| `resolved_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: resolved |
| `resolution_note` | TEXT | yes | - | Resolution note |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `reporter_id` -> `users.id` (RESTRICT); `resolved_by_id` -> `users.id` (SET NULL)
- **Unique:** none
- **Other indexes:** (reporter_id); (resolved_by_id); (scope); (status); (subject_id)
- **CHECK:** `category`: `category IN ('WORK_QUALITY', 'PAYMENT', 'CONDUCT', 'MATERIALS', 'FRAUD', 'OTHER')`; `status`: `status IN ('NEW', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED')`
- **Relationships:** many-to-one to `users`

#### Professional module `cctv`

##### `professional.cctv_devices`

- **Model:** `CctvDevice`, `professional/backend/app/modules/cctv/models.py:93`
- **Purpose:** A DVR, NVR or IP camera on a project.
- **Row created:** Camera setup (`cctv/services/setup.py`, `devices.py`).
- **Status / enums / soft delete:** status, device_type: see CHECK; is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: gen_random_uuid(); app: uuid4 | Primary key (UUID) |
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `name` | VARCHAR(120) | no | - | Name |
| `device_type` | VARCHAR(16) | no | - | Device type |
| `manufacturer` | VARCHAR(120) | yes | - | Manufacturer |
| `model` | VARCHAR(120) | yes | - | Model |
| `firmware_version` | VARCHAR(120) | yes | - | Firmware version |
| `serial_number` | VARCHAR(120) | yes | - | Serial number |
| `onvif_endpoint_reference` | VARCHAR(255) | yes | - | Onvif endpoint reference |
| `host` | VARCHAR(253) | no | - | Host |
| `rtsp_port` | INTEGER | no | - | Rtsp port |
| `onvif_port` | INTEGER | yes | - | Onvif port |
| `onvif_use_tls` | BOOLEAN | no | db: false; app: False | Onvif use tls |
| `onvif_service_path` | VARCHAR(255) | yes | - | ONVIF path (a path, never a URL) |
| `connection_method` | VARCHAR(16) | no | - | Connection method |
| `status` | VARCHAR(16) | no | db: 'UNKNOWN'; app: 'UNKNOWN' | Status (values above) |
| `status_detail` | VARCHAR(255) | yes | - | Status detail |
| `last_checked_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last checked |
| `last_online_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last online |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `created_by_user_id` | UUID | no | - | Created by user (row of `users`) |
| `updated_by_user_id` | UUID | yes | - | Updated by user (row of `users`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `created_by_user_id` -> `users.id` (RESTRICT); `project_id` -> `projects.id` (CASCADE); `updated_by_user_id` -> `users.id` (SET NULL)
- **Unique:** (id, project_id); (project_id, host, rtsp_port)
- **Other indexes:** (created_by_user_id); (project_id); (updated_by_user_id)
- **CHECK:** `connection_method`: `connection_method IN ('ONVIF', 'MANUAL')`; `device_type`: `device_type IN ('DVR', 'NVR', 'IP_CAMERA')`; `host_format`: `host ~ '^[a-z0-9.:-]{1,253}$'`; `name_not_blank`: `length(btrim(name)) > 0`; `onvif_port_range`: `onvif_port IS NULL OR onvif_port BETWEEN 1 AND 65535`; `onvif_service_path`: `onvif_service_path IS NULL OR (left(onvif_service_path, 1) = '/' AND strpos(onvif_service_path, '://') = 0 AND strpos(onvif_service_path, '@') = 0)`; `rtsp_port_range`: `rtsp_port BETWEEN 1 AND 65535`; `status`: `status IN ('UNKNOWN', 'ONLINE', 'OFFLINE', 'UNREACHABLE', 'AUTH_FAILED', 'ERROR')`
- **Relationships:** many-to-one to `users`; many-to-one to `projects`; one-to-many from `cctv_channels`, `cctv_device_credentials`, `cctv_discovery_results`, `cctv_project_access`

##### `professional.cctv_device_credentials`

- **Model:** `CctvDeviceCredential`, `professional/backend/app/modules/cctv/models.py:152`
- **Purpose:** Encrypted login of a device.
- **Row created:** With the device.
- **Status / enums / soft delete:** encryption_scheme: FERNET.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: gen_random_uuid(); app: uuid4 | Primary key (UUID) |
| `device_id` | UUID | no | - | Device (row of `cctv_devices`) |
| `username_ciphertext` | BYTEA | no | - | Username, encrypted |
| `password_ciphertext` | BYTEA | no | - | Password, encrypted |
| `encryption_scheme` | VARCHAR(16) | no | db: 'FERNET'; app: 'FERNET' | Encryption scheme |
| `key_version` | SMALLINT | no | db: 1; app: 1 | Key version |
| `last_verified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last verified |
| `created_by_user_id` | UUID | no | - | Created by user (row of `users`) |
| `updated_by_user_id` | UUID | yes | - | Updated by user (row of `users`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `created_by_user_id` -> `users.id` (RESTRICT); `device_id` -> `cctv_devices.id` (CASCADE); `updated_by_user_id` -> `users.id` (SET NULL)
- **Unique:** (device_id)
- **Other indexes:** (created_by_user_id); (updated_by_user_id)
- **CHECK:** `encryption_scheme`: `encryption_scheme IN ('FERNET')`; `key_version`: `key_version >= 1`; `password_present`: `octet_length(password_ciphertext) > 0`; `username_present`: `octet_length(username_ciphertext) > 0`
- **Relationships:** many-to-one to `users`; one-to-one to `cctv_devices`

##### `professional.cctv_channels`

- **Model:** `CctvChannel`, `professional/backend/app/modules/cctv/models.py:201`
- **Purpose:** A camera channel.
- **Row created:** Setup or discovery (`devices.py`, `connectivity.py`).
- **Status / enums / soft delete:** status: see CHECK; is_enabled.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: gen_random_uuid(); app: uuid4 | Primary key (UUID) |
| `device_id` | UUID | no | - | Device (row of `cctv_devices`) |
| `project_id` | UUID | no | - | Project (row of `cctv_devices`) |
| `channel_number` | INTEGER | no | - | Channel number |
| `name` | VARCHAR(120) | no | - | Name |
| `location_label` | VARCHAR(160) | yes | - | Location label |
| `onvif_video_source_token` | VARCHAR(128) | yes | - | Onvif video source token |
| `main_profile_token` | VARCHAR(128) | yes | - | Main profile token |
| `sub_profile_token` | VARCHAR(128) | yes | - | Sub profile token |
| `main_stream_path` | VARCHAR(512) | yes | - | Main stream path (a path, never a URL) |
| `sub_stream_path` | VARCHAR(512) | yes | - | Sub stream path (a path, never a URL) |
| `main_codec` | VARCHAR(16) | yes | - | Main codec |
| `sub_codec` | VARCHAR(16) | yes | - | Sub codec |
| `main_width` | INTEGER | yes | - | Main width |
| `main_height` | INTEGER | yes | - | Main height |
| `sub_width` | INTEGER | yes | - | Sub width |
| `sub_height` | INTEGER | yes | - | Sub height |
| `preferred_stream` | VARCHAR(4) | no | db: 'SUB'; app: 'SUB' | Preferred stream |
| `status` | VARCHAR(20) | no | db: 'UNKNOWN'; app: 'UNKNOWN' | Status (values above) |
| `status_detail` | VARCHAR(255) | yes | - | Status detail |
| `last_checked_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last checked |
| `is_enabled` | BOOLEAN | no | db: true; app: True | Yes/no: enabled |
| `display_order` | INTEGER | no | db: 0; app: 0 | Display order |
| `created_by_user_id` | UUID | no | - | Created by user (row of `users`) |
| `updated_by_user_id` | UUID | yes | - | Updated by user (row of `users`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `created_by_user_id` -> `users.id` (RESTRICT); `device_id, project_id` -> `cctv_devices.id, cctv_devices.project_id` (CASCADE); `project_id` -> `projects.id` (CASCADE); `updated_by_user_id` -> `users.id` (SET NULL)
- **Unique:** (device_id, channel_number); (id, project_id)
- **Other indexes:** (created_by_user_id); (project_id); (updated_by_user_id)
- **CHECK:** `channel_number`: `channel_number >= 1`; `dimensions`: `(main_width IS NULL OR main_width > 0) AND (main_height IS NULL OR main_height > 0) AND (sub_width IS NULL OR sub_width > 0) AND (sub_height IS NULL OR sub_height > 0)`; `display_order`: `display_order >= 0`; `enabled_has_source`: `NOT is_enabled OR COALESCE(main_stream_path, sub_stream_path, main_profile_token, sub_profile_token) IS NOT NULL`; `main_codec`: `main_codec IS NULL OR main_codec IN ('H264', 'H265', 'MJPEG', 'MPEG4', 'OTHER')`; `main_stream_path`: `main_stream_path IS NULL OR (left(main_stream_path, 1) = '/' AND strpos(main_stream_path, '://') = 0 AND strpos(main_stream_path, '@') = 0)`; `name_not_blank`: `length(btrim(name)) > 0`; `preferred_stream`: `preferred_stream IN ('MAIN', 'SUB')`; `status`: `status IN ('UNKNOWN', 'ONLINE', 'OFFLINE', 'NO_SIGNAL', 'UNSUPPORTED_CODEC', 'ERROR')`; `sub_codec`: `sub_codec IS NULL OR sub_codec IN ('H264', 'H265', 'MJPEG', 'MPEG4', 'OTHER')`; `sub_stream_path`: `sub_stream_path IS NULL OR (left(sub_stream_path, 1) = '/' AND strpos(sub_stream_path, '://') = 0 AND strpos(sub_stream_path, '@') = 0)`
- **Relationships:** many-to-one to `users`; many-to-one to `cctv_devices`; many-to-one to `projects`; one-to-many from `cctv_playback_sessions`

##### `professional.cctv_playback_sessions`

- **Model:** `CctvPlaybackSession`, `professional/backend/app/modules/cctv/models.py:278`
- **Purpose:** A viewer's short playback session.
- **Row created:** Starting playback (`playback.py`).
- **Status / enums / soft delete:** status, end_reason: see CHECK.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: gen_random_uuid(); app: uuid4 | Primary key (UUID) |
| `channel_id` | UUID | no | - | Channel (row of `cctv_channels`) |
| `project_id` | UUID | no | - | Project (row of `cctv_channels`) |
| `viewer_user_id` | UUID | no | - | Viewer user (row of `users`) |
| `viewer_role` | VARCHAR(16) | no | - | Viewer role |
| `access_basis` | VARCHAR(20) | no | - | Why the viewer may watch |
| `stream_variant` | VARCHAR(4) | no | - | Stream variant |
| `transport` | VARCHAR(16) | no | db: 'WEBRTC'; app: 'WEBRTC' | Transport |
| `token_hash` | BYTEA | no | - | SHA-256 of the session token |
| `gateway_path` | VARCHAR(128) | yes | - | Gateway path |
| `gateway_session_ref` | VARCHAR(128) | yes | - | Gateway session ref |
| `status` | VARCHAR(12) | no | db: 'PENDING'; app: 'PENDING' | Status (values above) |
| `end_reason` | VARCHAR(24) | yes | - | End reason |
| `client_ip` | INET | yes | - | Client ip |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `expires_at` | TIMESTAMP WITH TIME ZONE | no | - | When: expires |
| `started_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: started |
| `last_authorized_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last authorized |
| `ended_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: ended |

- **Foreign keys:** `channel_id, project_id` -> `cctv_channels.id, cctv_channels.project_id` (CASCADE); `project_id` -> `projects.id` (CASCADE); `viewer_user_id` -> `users.id` (RESTRICT)
- **Unique:** (token_hash)
- **Other indexes:** (channel_id, status); (expires_at) where `status IN ('PENDING', 'ACTIVE')`; (project_id); (viewer_user_id)
- **CHECK:** `access_basis`: `access_basis IN ('PROJECT_OWNER', 'AWARDED_BUILDER', 'ASSIGNED_ENGINEER')`; `end_reason`: `end_reason IS NULL OR end_reason IN ('USER_STOPPED', 'EXPIRED', 'ACCESS_REVOKED', 'DEVICE_OFFLINE', 'UNSUPPORTED_CODEC', 'GATEWAY_ERROR', 'REPLACED', 'SERVER_RESTART')`; `expires_after_created`: `expires_at > created_at`; `gateway_path`: `gateway_path IS NULL OR gateway_path ~ '^[A-Za-z0-9_-]+$'`; `status`: `status IN ('PENDING', 'ACTIVE', 'ENDED', 'EXPIRED', 'REVOKED', 'FAILED')`; `stream_variant`: `stream_variant IN ('MAIN', 'SUB')`; `terminal_has_ended_at`: `status IN ('PENDING', 'ACTIVE') OR ended_at IS NOT NULL`; `token_hash_length`: `octet_length(token_hash) = 32`; `transport`: `transport IN ('WEBRTC', 'LL_HLS')`; `viewer_role`: `viewer_role IN ('OWNER', 'BUILDER', 'ENGINEER')`
- **Relationships:** many-to-one to `cctv_channels`; many-to-one to `projects`; many-to-one to `users`

##### `professional.cctv_audit_events`

- **Model:** `CctvAuditEvent`, `professional/backend/app/modules/cctv/models.py:344`
- **Purpose:** Camera audit trail (append-only by application rule).
- **Row created:** Camera actions (`audit.py`).
- **Status / enums / soft delete:** outcome: SUCCESS, DENIED, FAILED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: gen_random_uuid(); app: uuid4 | Primary key (UUID) |
| `occurred_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | When: occurred |
| `actor_user_id` | UUID | yes | - | Actor user |
| `actor_role` | VARCHAR(30) | yes | - | Actor role |
| `action` | VARCHAR(64) | no | - | Action |
| `outcome` | VARCHAR(8) | no | - | Outcome |
| `project_id` | UUID | yes | - | Project |
| `device_id` | UUID | yes | - | Device |
| `channel_id` | UUID | yes | - | Channel |
| `playback_session_id` | UUID | yes | - | Playback session |
| `client_ip` | INET | yes | - | Client ip |
| `detail` | JSONB | no | db: '{}'::jsonb; app: dict | Detail (JSON) |

- **Foreign keys:** none
- **Unique:** none
- **Other indexes:** (action); (actor_user_id); (channel_id); (device_id); (occurred_at); (project_id, occurred_at)
- **CHECK:** `action_format`: `action ~ '^[a-z]+(\.[a-z_]+)+$'`; `detail_is_object`: `jsonb_typeof(detail) = 'object'`; `outcome`: `outcome IN ('SUCCESS', 'DENIED', 'FAILED')`
- **Relationships:** none

##### `professional.cctv_project_access`

- **Model:** `CctvProjectAccess`, `professional/backend/app/modules/cctv/models.py:383`
- **Purpose:** Proof that a person verified the recorder login for a project.
- **Row created:** Camera setup (`setup.py`).
- **Status / enums / soft delete:** Live while `revoked_at` is NULL.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: gen_random_uuid(); app: uuid4 | Primary key (UUID) |
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `user_id` | UUID | no | - | User (row of `users`) |
| `device_id` | UUID | no | - | Device (row of `cctv_devices`) |
| `verified_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | When: verified |
| `revoked_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: revoked |

- **Foreign keys:** `device_id` -> `cctv_devices.id` (CASCADE); `project_id` -> `projects.id` (CASCADE); `user_id` -> `users.id` (CASCADE)
- **Unique:** (project_id, user_id)
- **Other indexes:** (device_id); (project_id); (user_id)
- **Relationships:** many-to-one to `cctv_devices`; many-to-one to `projects`; many-to-one to `users`; **join table** (many-to-many)

##### `professional.cctv_discovery_results`

- **Model:** `CctvDiscoveryResult`, `professional/backend/app/modules/cctv/models.py:434`
- **Purpose:** Temporary ONVIF discovery result.
- **Row created:** **No code reads or writes it**; discovery is kept in process memory (`cctv/services/connectivity.py:348`).
- **Status / enums / soft delete:** Expires at `expires_at`.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | app: uuid4 | Primary key (UUID) |
| `device_id` | UUID | no | - | Device (row of `cctv_devices`) |
| `project_id` | UUID | no | - | Project (row of `projects`) |
| `user_id` | UUID | no | - | User (row of `users`) |
| `fingerprint` | VARCHAR(64) | no | - | SHA-256 of the device settings at discovery |
| `candidates` | JSONB | no | - | Discovered channels (JSON) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `expires_at` | TIMESTAMP WITH TIME ZONE | no | - | When: expires |

- **Foreign keys:** `device_id` -> `cctv_devices.id` (CASCADE); `project_id` -> `projects.id` (CASCADE); `user_id` -> `users.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (device_id); (expires_at); (user_id)
- **CHECK:** `candidates_is_array`: `jsonb_typeof(candidates) = 'array'`; `expires_after_created`: `expires_at > created_at`
- **Relationships:** many-to-one to `cctv_devices`; many-to-one to `projects`; many-to-one to `users`

##### `professional.cctv_rate_limit_events`

- **Model:** `CctvRateLimitEvent`, `professional/backend/app/modules/cctv/models.py:477`
- **Purpose:** A counted device check.
- **Row created:** Raw SQL (`cctv/services/rate_limits.py`).
- **Status / enums / soft delete:** scope: see CHECK.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `scope` | VARCHAR(32) | no | - | Scope (values above) |
| `subject` | VARCHAR(64) | no | - | Device or user id, as text |
| `occurred_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | When: occurred |

- **Foreign keys:** none
- **Unique:** none
- **Other indexes:** (scope, subject, occurred_at)
- **CHECK:** `scope`: `scope IN ('DEVICE_CHECK_DEVICE', 'DEVICE_CHECK_USER')`
- **Relationships:** none

#### Professional module `weather`

##### `professional.weather_site_locations`

- **Model:** `WeatherSiteLocation`, `professional/backend/app/modules/weather/models.py:37`
- **Purpose:** Where a project's or account's weather site is.
- **Row created:** `weather/service.py`.
- **Status / enums / soft delete:** source (no CHECK): MANUAL, SEARCH, AUTO_CITY.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | yes | - | Project (row of `projects`) |
| `user_id` | UUID | yes | - | User (row of `users`) |
| `latitude` | FLOAT | no | - | Latitude |
| `longitude` | FLOAT | no | - | Longitude |
| `location_name` | VARCHAR(255) | yes | - | Location name |
| `country_code` | VARCHAR(2) | yes | - | Country code |
| `timezone` | VARCHAR(64) | yes | - | Timezone |
| `source` | VARCHAR(20) | no | app: 'MANUAL' | Source |
| `updated_by_user_id` | UUID | yes | - | Updated by user (row of `users`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `project_id` -> `projects.id` (CASCADE); `updated_by_user_id` -> `users.id` (SET NULL); `user_id` -> `users.id` (CASCADE)
- **Unique:** (project_id); (user_id)
- **Other indexes:** (updated_by_user_id)
- **CHECK:** `one_site`: `(project_id IS NULL) <> (user_id IS NULL)`
- **Relationships:** one-to-one to `projects`; many-to-one to `users`; one-to-one to `users`

##### `professional.weather_geocode_cache`

- **Model:** `WeatherGeocodeCache`, `professional/backend/app/modules/weather/models.py:61`
- **Purpose:** Cached place search.
- **Row created:** `weather/service.py`.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `query_key` | VARCHAR(255) | no | - | Query key |
| `results` | JSONB | no | app: list | Results (JSON) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** none
- **Unique:** (query_key)
- **Other indexes:** none
- **Relationships:** none

##### `professional.weather_snapshots`

- **Model:** `WeatherSnapshot`, `professional/backend/app/modules/weather/models.py:73`
- **Purpose:** Last forecast of a site.
- **Row created:** `weather/service.py`.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | yes | - | Project (row of `projects`) |
| `user_id` | UUID | yes | - | User (row of `users`) |
| `provider` | VARCHAR(40) | yes | - | Provider |
| `latitude` | FLOAT | yes | - | Latitude |
| `longitude` | FLOAT | yes | - | Longitude |
| `weather_data` | JSONB | yes | - | Weather data (JSON) |
| `fetched_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: fetched |
| `expires_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: expires |
| `last_attempt_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last attempt |
| `last_error` | VARCHAR(255) | yes | - | Last error |
| `last_error_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last error |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `project_id` -> `projects.id` (CASCADE); `user_id` -> `users.id` (CASCADE)
- **Unique:** (project_id); (user_id)
- **Other indexes:** none
- **CHECK:** `one_site`: `(project_id IS NULL) <> (user_id IS NULL)`
- **Relationships:** one-to-one to `projects`; one-to-one to `users`

##### `professional.weather_alerts`

- **Model:** `WeatherAlert`, `professional/backend/app/modules/weather/models.py:93`
- **Purpose:** A weather alert of a site.
- **Row created:** Weather monitor job and weather reads (`weather/service.py`).
- **Status / enums / soft delete:** No CHECKs: status ACTIVE, RESOLVED, EXPIRED; severity INFO, WATCH, WARNING, SEVERE; source FORECAST, OFFICIAL.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `project_id` | UUID | yes | - | Project (row of `projects`) |
| `user_id` | UUID | yes | - | User (row of `users`) |
| `event_key` | VARCHAR(120) | no | - | Event identity |
| `alert_type` | VARCHAR(40) | no | - | Alert type |
| `severity` | VARCHAR(10) | no | - | Severity |
| `source` | VARCHAR(10) | no | app: 'FORECAST' | Source |
| `title` | VARCHAR(200) | no | - | Title |
| `message` | TEXT | no | - | Message |
| `weather_condition` | VARCHAR(40) | yes | - | Weather condition |
| `metrics` | JSONB | yes | - | Metrics (JSON) |
| `expected_start` | TIMESTAMP WITH TIME ZONE | yes | - | Expected start |
| `expected_end` | TIMESTAMP WITH TIME ZONE | yes | - | Expected end |
| `status` | VARCHAR(10) | no | app: 'ACTIVE' | Status (values above) |
| `provider_alert_id` | VARCHAR(255) | yes | - | Provider alert |
| `notified_severity` | VARCHAR(10) | yes | - | Notified severity |
| `notified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: notified |
| `resolved_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: resolved |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `project_id` -> `projects.id` (CASCADE); `user_id` -> `users.id` (CASCADE)
- **Unique:** `uq_weather_alerts__project_id_event_key_active` (project_id, event_key) where `status = 'ACTIVE'`; `uq_weather_alerts__user_id_event_key_active` (user_id, event_key) where `status = 'ACTIVE' AND user_id IS NOT NULL`
- **Other indexes:** (alert_type); (project_id); (project_id, created_at); (severity); (status); (user_id, created_at)
- **CHECK:** `one_site`: `(project_id IS NULL) <> (user_id IS NULL)`
- **Relationships:** many-to-one to `projects`; many-to-one to `users`; one-to-many from `weather_alert_acknowledgements`

##### `professional.weather_alert_acknowledgements`

- **Model:** `WeatherAlertAcknowledgement`, `professional/backend/app/modules/weather/models.py:143`
- **Purpose:** Who acknowledged an alert.
- **Row created:** Acknowledge action.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `alert_id` | UUID | no | - | Alert (row of `weather_alerts`) |
| `user_id` | UUID | no | - | User (row of `users`) |
| `acknowledged_at` | TIMESTAMP WITH TIME ZONE | no | app: now | When: acknowledged |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `alert_id` -> `weather_alerts.id` (CASCADE); `user_id` -> `users.id` (CASCADE)
- **Unique:** (alert_id, user_id)
- **Other indexes:** (alert_id); (user_id)
- **Relationships:** many-to-one to `weather_alerts`; many-to-one to `users`; **join table** (many-to-many)

#### Professional module `content`

##### `professional.ads`

- **Model:** `Ad`, `professional/backend/app/modules/content/models.py:28`
- **Purpose:** An advert.
- **Row created:** `admin/advert_service.py`.
- **Status / enums / soft delete:** No CHECKs: status DRAFT, ACTIVE, PAUSED; scope GLOBAL, IN; pricing_model FLAT, PER_1000_VIEWS, PER_CLICK.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `title` | VARCHAR(160) | no | - | Title |
| `image_url` | VARCHAR(500) | no | - | Address: image |
| `link_url` | VARCHAR(500) | yes | - | Address: link |
| `placements` | TEXT | no | app: '' | Comma-separated screen@position entries |
| `scope` | VARCHAR(10) | no | - | Scope (values above) |
| `status` | VARCHAR(20) | no | app: 'DRAFT' | Status (values above) |
| `starts_on` | DATE | yes | - | Date: starts |
| `ends_on` | DATE | yes | - | Date: ends |
| `display_width` | VARCHAR(10) | no | db: FULL; app: 'FULL' | Display width |
| `price_amount` | NUMERIC(14, 2) | yes | - | Money (INR): price |
| `currency` | VARCHAR(3) | yes | - | Currency |
| `pricing_model` | VARCHAR(20) | yes | - | Pricing model |
| `created_by_user_id` | UUID | yes | - | Created by user (row of `users`) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); on update: now | Last change (UTC) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `created_by_user_id` -> `users.id` (SET NULL)
- **Unique:** none
- **Other indexes:** (created_by_user_id); (scope); (status)
- **Relationships:** many-to-one to `users`; one-to-many from `ad_daily_stats`

##### `professional.ad_daily_stats`

- **Model:** `AdDailyStat`, `professional/backend/app/modules/content/models.py:55`
- **Purpose:** Views and clicks per advert, screen and day.
- **Row created:** First view or click of the day (`content/ad_service.py`).
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `ad_id` | UUID | no | - | Ad (row of `ads`) |
| `placement` | VARCHAR(40) | no | - | Placement |
| `day` | DATE | no | - | Day |
| `views` | INTEGER | no | db: 0; app: 0 | Views |
| `clicks` | INTEGER | no | db: 0; app: 0 | Clicks |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `ad_id` -> `ads.id` (CASCADE)
- **Unique:** (ad_id, placement, day)
- **Other indexes:** (ad_id); (day)
- **Relationships:** many-to-one to `ads`

##### `professional.cost_estimates`

- **Model:** `CostEstimate`, `professional/backend/app/modules/content/models.py:68`
- **Purpose:** Old saved estimates.
- **Row created:** **No code uses it** (kept for the data copy, per `content/models.py`).
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `owner_id` | UUID | no | - | Owner (row of `users`) |
| `location` | VARCHAR(160) | no | - | Location |
| `pincode` | VARCHAR(20) | no | - | Pincode |
| `plot_area` | FLOAT | no | - | Plot area |
| `floors` | INTEGER | no | - | Floors |
| `floor_type` | VARCHAR(40) | yes | - | Floor type |
| `construction_type` | VARCHAR(60) | no | - | CONTRACTOR or SELF_CONSTRUCTION |
| `building_type` | VARCHAR(60) | no | - | Building type |
| `finishing_type` | VARCHAR(60) | no | - | Finishing type |
| `budget_amount` | NUMERIC(14, 2) | no | app: 0 | Money (INR): budget |
| `estimated_cost_amount` | NUMERIC(14, 2) | no | - | Money (INR): estimated cost |
| `estimated_duration_days` | INTEGER | no | - | Estimated duration days |
| `material_estimate_amount` | NUMERIC(14, 2) | no | - | Money (INR): material estimate |
| `labour_estimate_amount` | NUMERIC(14, 2) | no | - | Money (INR): labour estimate |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now() | Row creation time (UTC) |

- **Foreign keys:** `owner_id` -> `users.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (owner_id); (pincode)
- **Relationships:** many-to-one to `users`

#### Professional module `assistant`

##### `professional.assistant_conversations`

- **Model:** `AssistantConversation`, `professional/backend/app/modules/assistant/models.py:28`
- **Purpose:** A user's chat with the assistant (Viswa).
- **Row created:** First signed-in chat (`assistant/service.py`).
- **Status / enums / soft delete:** One per user.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `user_id` | UUID | no | - | User (row of `users`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `last_message_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | When: last message |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `user_id` -> `users.id` (CASCADE)
- **Unique:** (user_id)
- **Other indexes:** none
- **Relationships:** one-to-one to `users`; one-to-many from `assistant_messages`

##### `professional.assistant_messages`

- **Model:** `AssistantMessage`, `professional/backend/app/modules/assistant/models.py:41`
- **Purpose:** A question or answer in that chat.
- **Row created:** Each turn; purged after ASSISTANT_HISTORY_DAYS.
- **Status / enums / soft delete:** role: user, assistant; vote: up, down.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `conversation_id` | UUID | no | - | Conversation (row of `assistant_conversations`) |
| `role` | VARCHAR(20) | no | - | Role |
| `content` | TEXT | no | - | Content |
| `answer_type` | VARCHAR(30) | yes | - | Answer type |
| `tools_used` | JSON | yes | - | Tools used (JSON) |
| `buttons` | JSON | yes | - | Buttons (JSON) |
| `vote` | VARCHAR(4) | yes | - | Vote |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `conversation_id` -> `assistant_conversations.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (conversation_id, created_at); (created_at)
- **CHECK:** `role`: `role IN ('user', 'assistant')`; `vote`: `vote IS NULL OR vote IN ('up', 'down')`
- **Relationships:** many-to-one to `assistant_conversations`

#### Professional module `rate_limits`

##### `professional.rate_limit_events`

- **Model:** `RateLimitEvent`, `professional/backend/app/modules/rate_limits/models.py:21`
- **Purpose:** A counted attempt for shared rate limits (the same table exists separately in each schema).
- **Row created:** `rate_limits/service.py`; purged after a day.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `bucket` | VARCHAR(40) | no | - | What is being limited |
| `key_hash` | CHAR(64) | no | - | SHA-256 of the limited key |
| `occurred_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | When: occurred |

- **Foreign keys:** none
- **Unique:** none
- **Other indexes:** (bucket, key_hash, occurred_at)
- **Relationships:** none

### 2.3 Partner service: schema `partner`, 24 tables

#### Partner module `identity`

##### `partner.technicians`

- **Model:** `Technician`, `partner/backend/app/modules/identity/models.py:58`
- **Purpose:** A Partner account (Carpenter, Electrician, Plumber, Painter).
- **Row created:** After the e-mail code is verified (`identity/auth_service.py` `verify_signup`).
- **Status / enums / soft delete:** status: ONBOARDING, ACTIVE, SUSPENDED. No code sets SUSPENDED or `deleted_at`.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `email` | VARCHAR(255) | yes | - | Email |
| `phone` | VARCHAR(30) | no | - | Mobile number (not unique) |
| `password_hash` | VARCHAR(255) | yes | - | One-way hash: password |
| `status` | VARCHAR(20) | no | db: ONBOARDING; app: 'ONBOARDING' | Status (values above) |
| `email_verified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: email verified |
| `onboarding_completed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: onboarding completed |
| `name` | VARCHAR(150) | yes | - | Name |
| `address` | TEXT | yes | - | Address |
| `pincode` | VARCHAR(20) | yes | - | Pincode |
| `area` | VARCHAR(120) | yes | - | Area |
| `block` | VARCHAR(120) | yes | - | Block |
| `division` | VARCHAR(120) | yes | - | Division |
| `district` | VARCHAR(120) | yes | - | District |
| `state` | VARCHAR(120) | yes | - | State |
| `terms_version` | VARCHAR(20) | yes | - | Terms version |
| `privacy_version` | VARCHAR(20) | yes | - | Privacy version |
| `terms_accepted_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: terms accepted |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `deleted_at` | TIMESTAMP WITH TIME ZONE | yes | - | When deleted (soft delete) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** none
- **Unique:** `uq_technicians__email` (lower(email)) where `email IS NOT NULL`
- **Other indexes:** (district); (pincode)
- **CHECK:** `status`: `status IN ('ONBOARDING', 'ACTIVE', 'SUSPENDED')`
- **Relationships:** one-to-many from `booking_media`, `booking_offers`, `booking_ratings`, `booking_start_codes`, `bookings`, `technician_earnings`, `technician_identity_verifications`, `technician_locations`, `technician_payout_accounts`, `technician_profiles`, `technician_services`, `technician_working_hours`

##### `partner.sessions`

- **Model:** `Session`, `partner/backend/app/modules/identity/models.py:128`
- **Purpose:** A refresh token of a technician or a requester session.
- **Row created:** Sign-in, refresh, hand-off (`identity/session_service.py`).
- **Status / enums / soft delete:** principal_type: technician, requester; scope: onboarding, partner, NULL. revoke_reason (no CHECK): rotated, logout, reuse, expired, password_change.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `principal_type` | VARCHAR(12) | no | - | Principal type |
| `user_id` | UUID | no | - | `technicians.id` or `professional.users.id`, by principal_type (no FK) |
| `scope` | VARCHAR(12) | yes | - | Scope (values above) |
| `refresh_token_hash` | VARCHAR(64) | no | - | SHA-256 of the refresh token |
| `token_family_id` | UUID | no | - | Groups the rows of one sign-in |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `expires_at` | TIMESTAMP WITH TIME ZONE | no | - | When: expires |
| `last_used_at` | TIMESTAMP WITH TIME ZONE | no | app: now | When: last used |
| `revoked_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: revoked |
| `revoke_reason` | VARCHAR(20) | yes | - | Revoke reason |
| `replaced_by_session_id` | UUID | yes | - | Next session row of the family |
| `user_agent` | VARCHAR(400) | yes | - | User agent |
| `ip_address` | VARCHAR(64) | yes | - | Ip address |
| `handoff_jti` | VARCHAR(64) | yes | - | Id of the hand-off used; unique, so one use only |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** none
- **Unique:** (handoff_jti); (refresh_token_hash)
- **Other indexes:** (principal_type, user_id) where `revoked_at IS NULL`; (token_family_id); (user_id)
- **CHECK:** `principal_type`: `principal_type IN ('technician', 'requester')`
- **Relationships:** none

##### `partner.email_otp_codes`

- **Model:** `EmailOtpCode`, `partner/backend/app/modules/identity/models.py:166`
- **Purpose:** A live e-mail code; deleted when used.
- **Row created:** `identity/otp_service.py`.
- **Status / enums / soft delete:** purpose: SIGNUP, LOGIN, PASSWORD_RESET.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `email` | VARCHAR(255) | no | - | Email |
| `purpose` | VARCHAR(20) | no | - | Purpose |
| `code_hash` | VARCHAR(255) | no | - | One-way hash: code |
| `expires_at` | TIMESTAMP WITH TIME ZONE | no | - | When: expires |
| `attempts` | INTEGER | no | db: 0; app: 0 | Attempts |
| `last_sent_at` | TIMESTAMP WITH TIME ZONE | no | - | When: last sent |
| `send_window_started_at` | TIMESTAMP WITH TIME ZONE | no | - | When: send window started |
| `sends_in_window` | INTEGER | no | db: 1; app: 1 | Codes sent in the current window |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** none
- **Unique:** (email, purpose)
- **Other indexes:** none
- **CHECK:** `purpose`: `purpose IN ('SIGNUP', 'LOGIN', 'PASSWORD_RESET')`
- **Relationships:** none

#### Partner module `technicians`

##### `partner.technician_profiles`

- **Model:** `TechnicianProfile`, `partner/backend/app/modules/technicians/models.py:107`
- **Purpose:** Trade, work status and preferences.
- **Row created:** At e-mail verification.
- **Status / enums / soft delete:** technician_type: the trade, set once; work_status: OFFLINE, AVAILABLE, PAUSED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `technician_id` | UUID | no | - | Technician (row of `technicians`) (Python name `user_id`) |
| `technician_type` | VARCHAR(20) | yes | - | Trade: PAINTER, PLUMBER, ELECTRICIAN, CARPENTER |
| `experience_years` | INTEGER | no | db: 0; app: 0 | Experience years |
| `work_status` | VARCHAR(12) | no | db: OFFLINE; app: 'OFFLINE' | Work status |
| `profile_image_url` | VARCHAR(500) | yes | - | Address: profile image |
| `service_radius_km` | SMALLINT | yes | - | Travel limit in km (NULL: none) |
| `offers_all_services` | BOOLEAN | no | db: true; app: True | Offers every service of the trade |
| `working_schedule_enabled` | BOOLEAN | no | db: false; app: False | Working schedule enabled |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `technician_id` -> `technicians.id` (CASCADE)
- **Unique:** (technician_id)
- **Other indexes:** (technician_type, work_status)
- **CHECK:** `experience_years`: `experience_years BETWEEN 0 AND 60`; `service_radius_km`: `service_radius_km IS NULL OR service_radius_km IN (2, 5, 10, 15)`; `technician_type`: `technician_type IN ('PAINTER', 'PLUMBER', 'ELECTRICIAN', 'CARPENTER')`; `work_status`: `work_status IN ('OFFLINE', 'AVAILABLE', 'PAUSED')`
- **Relationships:** one-to-one to `technicians`

##### `partner.technician_identity_verifications`

- **Model:** `IdentityVerification`, `partner/backend/app/modules/technicians/models.py:145`
- **Purpose:** Face and Aadhaar status.
- **Row created:** At e-mail verification; filled in onboarding; decided by `scripts/identity_review.py`.
- **Status / enums / soft delete:** face_status, aadhaar_status: see CHECK.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `technician_id` | UUID | no | - | Technician (row of `technicians`) (Python name `user_id`) |
| `face_status` | VARCHAR(20) | no | db: NOT_STARTED; app: 'NOT_STARTED' | Face status |
| `face_consent_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: face consent |
| `face_provider` | VARCHAR(40) | yes | - | Face provider |
| `face_provider_reference` | VARCHAR(120) | yes | - | Face provider reference |
| `face_capture_key_version` | SMALLINT | yes | - | Version of the key that encrypted it |
| `face_submitted_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: face submitted |
| `face_capture_expires_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: face capture expires |
| `face_verified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: face verified |
| `aadhaar_status` | VARCHAR(24) | no | db: NOT_SUBMITTED; app: 'NOT_SUBMITTED' | Aadhaar status |
| `aadhaar_consent_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: aadhaar consent |
| `aadhaar_last4` | VARCHAR(4) | yes | - | Last four digits, for masked display |
| `aadhaar_fingerprint` | VARCHAR(64) | yes | - | Keyed HMAC, so one Aadhaar cannot be on two accounts |
| `aadhaar_ciphertext` | BYTEA | yes | - | Aadhaar, encrypted |
| `aadhaar_key_version` | SMALLINT | yes | - | Version of the key that encrypted it |
| `aadhaar_submitted_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: aadhaar submitted |
| `aadhaar_verified_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: aadhaar verified |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |

- **Foreign keys:** `technician_id` -> `technicians.id` (CASCADE)
- **Unique:** (aadhaar_fingerprint); (technician_id)
- **Other indexes:** none
- **CHECK:** `aadhaar_key_version`: `aadhaar_ciphertext IS NULL OR aadhaar_key_version IS NOT NULL`; `aadhaar_status`: `aadhaar_status IN ('NOT_SUBMITTED', 'PENDING_VERIFICATION', 'VERIFIED', 'FAILED')`; `face_status`: `face_status IN ('NOT_STARTED', 'PENDING', 'VERIFIED', 'FAILED')`
- **Relationships:** one-to-one to `technicians`

##### `partner.technician_services`

- **Model:** `TechnicianService`, `partner/backend/app/modules/technicians/models.py:212`
- **Purpose:** Services a technician chose to offer.
- **Row created:** `technicians/work_preferences_service.py`.
- **Status / enums / soft delete:** A row means chosen.
- **Primary key:** `technician_id`, `catalog_service_id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `technician_id` | UUID | no | - | Technician (row of `technicians`) |
| `catalog_service_id` | UUID | no | - | Catalog service (row of `catalog_services`) (Python name `service_id`) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |

- **Foreign keys:** `catalog_service_id` -> `catalog_services.id` (RESTRICT); `technician_id` -> `technicians.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (catalog_service_id)
- **Relationships:** many-to-one to `catalog_services`; many-to-one to `technicians`; **join table** (many-to-many)

##### `partner.technician_working_hours`

- **Model:** `TechnicianWorkingHours`, `partner/backend/app/modules/technicians/models.py:228`
- **Purpose:** A weekly working window.
- **Row created:** `technicians/work_preferences_service.py`.
- **Status / enums / soft delete:** No row = day off.
- **Primary key:** `technician_id`, `weekday`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `technician_id` | UUID | no | - | Technician (row of `technicians`) |
| `weekday` | SMALLINT | no | - | 1 Monday to 7 Sunday |
| `start_time` | TIME WITHOUT TIME ZONE | no | - | Start time |
| `end_time` | TIME WITHOUT TIME ZONE | yes | - | End of window (NULL: end of the day) |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `technician_id` -> `technicians.id` (CASCADE)
- **Unique:** none
- **Other indexes:** none
- **CHECK:** `weekday`: `weekday BETWEEN 1 AND 7`; `window`: `end_time IS NULL OR start_time < end_time`
- **Relationships:** many-to-one to `technicians`

##### `partner.technician_locations`

- **Model:** `TechnicianLocation`, `partner/backend/app/modules/technicians/models.py:247`
- **Purpose:** A technician's current position (no history).
- **Row created:** Location updates (`technicians/repository.py`); deleted when offline or stale.
- **Status / enums / soft delete:** No status.
- **Primary key:** `technician_id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `technician_id` | UUID | no | - | Technician (row of `technicians`) |
| `latitude` | FLOAT | no | - | Latitude |
| `longitude` | FLOAT | no | - | Longitude |
| `accuracy` | FLOAT | yes | - | Accuracy |
| `heading` | FLOAT | yes | - | Heading |
| `speed` | FLOAT | yes | - | Speed |
| `altitude` | FLOAT | yes | - | Altitude |
| `device_timestamp` | TIMESTAMP WITH TIME ZONE | yes | - | Device time of the fix (only to drop out-of-order fixes) |
| `last_location_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Server time of the last write (freshness) |

- **Foreign keys:** `technician_id` -> `technicians.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (last_location_at); (latitude, longitude)
- **CHECK:** `accuracy`: `accuracy IS NULL OR accuracy >= 0`; `latitude`: `latitude BETWEEN -90 AND 90`; `longitude`: `longitude BETWEEN -180 AND 180`
- **Relationships:** one-to-one to `technicians`

##### `partner.technician_earnings`

- **Model:** `TechnicianEarning`, `partner/backend/app/modules/technicians/models.py:317`
- **Purpose:** What a technician earned for a completed, priced job.
- **Row created:** In the transaction completing the job (`technicians/earnings_service.py`).
- **Status / enums / soft delete:** status: RECORDED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `technician_id` | UUID | no | - | Technician (row of `technicians`) |
| `booking_id` | UUID | yes | - | Booking (row of `bookings`) (Python name `service_request_id`) |
| `service_name` | VARCHAR(120) | yes | - | Service name |
| `service_kind` | VARCHAR(12) | yes | - | Service kind |
| `gross_amount` | NUMERIC(12, 2) | no | - | Quoted price of the job |
| `commission_rate` | NUMERIC(5, 2) | no | - | Commission percent, copied at completion |
| `commission_amount` | NUMERIC(12, 2) | no | - | Money (INR): commission |
| `net_amount` | NUMERIC(12, 2) | no | - | Gross less commission |
| `currency` | CHAR(3) | no | - | Currency |
| `status` | VARCHAR(12) | no | db: RECORDED; app: 'RECORDED' | Status (values above) |
| `earned_at` | TIMESTAMP WITH TIME ZONE | no | - | When: earned |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |

- **Foreign keys:** `booking_id` -> `bookings.id` (SET NULL); `technician_id` -> `technicians.id` (RESTRICT)
- **Unique:** (booking_id)
- **Other indexes:** (technician_id, earned_at)
- **CHECK:** `commission`: `commission_amount >= 0 AND commission_amount <= gross_amount`; `commission_matches_rate`: `commission_amount = round(gross_amount * commission_rate / 100, 2)`; `currency`: `currency = 'INR'`; `gross`: `gross_amount >= 0`; `net`: `net_amount >= 0`; `net_is_gross_less_commission`: `net_amount = gross_amount - commission_amount`; `rate`: `commission_rate >= 0 AND commission_rate <= 100`; `status`: `status IN ('RECORDED')`
- **Relationships:** one-to-one to `bookings`; many-to-one to `technicians`

##### `partner.technician_payout_accounts`

- **Model:** `TechnicianBankAccount`, `partner/backend/app/modules/technicians/models.py:404`
- **Purpose:** A technician's encrypted bank account.
- **Row created:** `PUT` bank-account (`technicians/bank_account_service.py`).
- **Status / enums / soft delete:** verification_status: UNVERIFIED, PENDING, VERIFIED, REJECTED; no code outside models sets the last three.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `technician_id` | UUID | no | - | Technician (row of `technicians`) |
| `account_holder_name` | VARCHAR(120) | no | - | Account holder name |
| `bank_name` | VARCHAR(120) | no | - | Bank name |
| `account_number_ciphertext` | BYTEA | no | - | Account number, encrypted |
| `account_number_key_version` | SMALLINT | no | - | Version of the key that encrypted it |
| `account_number_last4` | CHAR(4) | no | - | Last four digits, for display |
| `ifsc_code` | CHAR(11) | no | - | Ifsc code |
| `verification_status` | VARCHAR(12) | no | db: UNVERIFIED; app: 'UNVERIFIED' | Verification status |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `technician_id` -> `technicians.id` (CASCADE)
- **Unique:** (technician_id)
- **Other indexes:** none
- **CHECK:** `bank_name`: `btrim(bank_name) <> ''`; `holder`: `btrim(account_holder_name) <> ''`; `ifsc_code`: `ifsc_code ~ '^[A-Z]{4}0[A-Z0-9]{6}$'`; `last4`: `account_number_last4 ~ '^[0-9]{4}$'`; `verification_status`: `verification_status IN ('UNVERIFIED', 'PENDING', 'VERIFIED', 'REJECTED')`
- **Relationships:** one-to-one to `technicians`

#### Partner module `catalog`

##### `partner.catalog_services`

- **Model:** `Service`, `partner/backend/app/modules/catalog/models.py:50`
- **Purpose:** A bookable service and its price.
- **Row created:** `seeds/seed_service_catalog.py`.
- **Status / enums / soft delete:** trade, service_kind: see CHECK; is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `trade` | VARCHAR(20) | no | - | Trade |
| `slug` | VARCHAR(80) | no | - | Slug |
| `service_name` | VARCHAR(120) | no | - | Service name |
| `service_kind` | VARCHAR(12) | no | - | Service kind |
| `image_url` | VARCHAR(500) | yes | - | Address: image |
| `description` | TEXT | yes | - | Description |
| `includes` | TEXT | yes | - | Includes |
| `price` | NUMERIC(12, 2) | no | - | Price |
| `currency` | VARCHAR(3) | no | db: 'INR'; app: 'INR' | Currency |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `sort_order` | INTEGER | no | db: 0; app: 0 | Sort order |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** none
- **Unique:** (trade, slug)
- **Other indexes:** (trade, is_active, sort_order)
- **CHECK:** `currency`: `currency = 'INR'`; `price`: `price >= 0`; `service_kind`: `service_kind IN ('SERVICE', 'CONSULTATION')`; `trade`: `trade IN ('PAINTER', 'PLUMBER', 'ELECTRICIAN', 'CARPENTER')`
- **Relationships:** one-to-many from `bookings`, `catalog_service_checklist_steps`, `technician_services`

##### `partner.catalog_service_checklist_steps`

- **Model:** `ServiceStepTemplate`, `partner/backend/app/modules/catalog/models.py:116`
- **Purpose:** Default checklist of a service.
- **Row created:** `seeds/seed_service_checklists.py`.
- **Status / enums / soft delete:** is_active.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `catalog_service_id` | UUID | no | - | Catalog service (row of `catalog_services`) (Python name `service_id`) |
| `position` | SMALLINT | no | - | Order of the step |
| `title` | VARCHAR(120) | no | - | Title |
| `is_active` | BOOLEAN | no | db: true; app: True | Yes/no: active |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `catalog_service_id` -> `catalog_services.id` (RESTRICT)
- **Unique:** (catalog_service_id, position)
- **Other indexes:** (catalog_service_id)
- **CHECK:** `position`: `position BETWEEN 1 AND 20`; `title`: `btrim(title) <> ''`
- **Relationships:** many-to-one to `catalog_services`; one-to-many from `booking_checklist_steps`

#### Partner module `bookings`

##### `partner.bookings`

- **Model:** `ServiceRequest`, `partner/backend/app/modules/bookings/models.py:195`
- **Purpose:** A technician booking by a House Owner or Site Engineer. **The main Professional-Partner link.**
- **Row created:** `POST` bookings (`bookings/dispatch_service.py` `create_booking`).
- **Status / enums / soft delete:** status: SEARCHING, OFFERED, ACCEPTED, EN_ROUTE, ARRIVED, IN_PROGRESS, COMPLETED, CANCELLED, NO_TECHNICIAN_FOUND, EXPIRED; moves only through `transition()`.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `requested_by_user_id` | UUID | no | - | **`professional.users.id`** (cross-schema FK added by migration 0001) |
| `requested_by_role` | VARCHAR(20) | no | - | OWNER or SITE_ENGINEER, copied at booking |
| `technician_id` | UUID | yes | - | Technician holding the job (NULL while searching) |
| `technician_type` | VARCHAR(20) | no | - | Trade: PAINTER, PLUMBER, ELECTRICIAN, CARPENTER |
| `service_address` | TEXT | no | - | Address copied from Professional at booking |
| `service_area` | VARCHAR(120) | yes | - | Area copied from Professional at booking |
| `pincode` | VARCHAR(20) | no | - | Pincode |
| `service_latitude` | FLOAT | yes | - | Service latitude |
| `service_longitude` | FLOAT | yes | - | Service longitude |
| `description` | TEXT | yes | - | Description |
| `catalog_service_id` | UUID | yes | - | Catalog service (row of `catalog_services`) (Python name `service_id`) |
| `service_kind` | VARCHAR(12) | yes | - | Service kind |
| `quoted_amount` | NUMERIC(12, 2) | yes | - | Catalog price copied at booking |
| `currency` | VARCHAR(3) | yes | - | Currency |
| `status` | VARCHAR(24) | no | db: SEARCHING; app: 'SEARCHING' | Status (values above) |
| `service_notes` | TEXT | yes | - | Service notes |
| `service_notes_updated_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: service notes updated |
| `dispatch_round` | SMALLINT | no | db: 1; app: 1 | Search round number |
| `dispatch_attempts` | SMALLINT | no | db: 0; app: 0 | Batches sent in this round |
| `last_dispatched_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last dispatched |
| `assigned_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: assigned |
| `accepted_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: accepted |
| `en_route_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: en route |
| `arrived_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: arrived |
| `started_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: started |
| `completed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: completed |
| `cancelled_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: cancelled |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `catalog_service_id` -> `catalog_services.id` (RESTRICT); `technician_id` -> `technicians.id` (RESTRICT); `requested_by_user_id` -> `professional.users.id` (RESTRICT, cross-schema, `fk_bookings__requested_by_user_id__users`)
- **Unique:** `uq_bookings__technician_active_job` (technician_id) where `status IN ('ACCEPTED', 'EN_ROUTE', 'ARRIVED', 'IN_PROGRESS')`
- **Other indexes:** (catalog_service_id); (created_at); (requested_by_user_id); (status); (technician_id); (technician_id, status)
- **CHECK:** `currency`: `currency IS NULL OR currency = 'INR'`; `dispatch_attempts`: `dispatch_attempts >= 0`; `dispatch_round`: `dispatch_round >= 1`; `quoted_amount`: `quoted_amount IS NULL OR quoted_amount >= 0`; `requested_by_role`: `requested_by_role IN ('OWNER', 'SITE_ENGINEER')`; `service_kind`: `service_kind IS NULL OR service_kind IN ('SERVICE', 'CONSULTATION')`; `service_latitude`: `service_latitude IS NULL OR service_latitude BETWEEN -90 AND 90`; `service_longitude`: `service_longitude IS NULL OR service_longitude BETWEEN -180 AND 180`; `service_notes`: `service_notes IS NULL OR char_length(service_notes) <= 2000`; `status`: `status IN ('SEARCHING', 'OFFERED', 'ACCEPTED', 'EN_ROUTE', 'ARRIVED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_TECHNICIAN_FOUND', 'EXPIRED')`; `technician_type`: `technician_type IN ('PAINTER', 'PLUMBER', 'ELECTRICIAN', 'CARPENTER')`
- **Relationships:** many-to-one to `catalog_services`; many-to-one to `technicians`; one-to-many from `booking_checklist_steps`, `booking_destinations`, `booking_media`, `booking_offers`, `booking_ratings`, `booking_start_codes`, `booking_work_bills`, `technician_earnings`

##### `partner.booking_offers`

- **Model:** `ServiceRequestAssignment`, `partner/backend/app/modules/bookings/models.py:406`
- **Purpose:** An offer of a booking to one technician.
- **Row created:** Dispatch (`dispatch_service._dispatch`).
- **Status / enums / soft delete:** status: OFFERED, ACCEPTED, REJECTED, EXPIRED, CANCELLED, LOST_RACE, TECHNICIAN_CANCELLED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `booking_id` | UUID | no | - | Booking (row of `bookings`) (Python name `service_request_id`) |
| `technician_id` | UUID | no | - | Technician (row of `technicians`) |
| `status` | VARCHAR(20) | no | db: OFFERED; app: 'OFFERED' | Status (values above) |
| `status_reason` | VARCHAR(40) | yes | - | Status reason |
| `dispatch_round` | SMALLINT | no | db: 1; app: 1 | Search round number |
| `batch_number` | SMALLINT | no | db: 1; app: 1 | Batch number |
| `rank` | SMALLINT | yes | - | Rank |
| `score` | FLOAT | yes | - | Score |
| `score_breakdown` | JSONB | yes | - | Ranking inputs and weights (JSON) |
| `match_type` | VARCHAR(16) | yes | - | Old match type, kept for old offers |
| `distance_meters` | FLOAT | yes | - | Distance meters |
| `eta_seconds` | FLOAT | yes | - | Road travel time, when known |
| `offered_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | When: offered |
| `expires_at` | TIMESTAMP WITH TIME ZONE | no | - | When: expires |
| `responded_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: responded |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `booking_id` -> `bookings.id` (CASCADE); `technician_id` -> `technicians.id` (CASCADE)
- **Unique:** (booking_id, technician_id, dispatch_round); `uq_booking_offers__one_accepted` (booking_id) where `status = 'ACCEPTED'`
- **Other indexes:** (booking_id); (expires_at) where `status = 'OFFERED'`; (technician_id, offered_at); (technician_id, status)
- **CHECK:** `batch_number`: `batch_number >= 1`; `dispatch_round`: `dispatch_round >= 1`; `status`: `status IN ('OFFERED', 'ACCEPTED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'LOST_RACE', 'TECHNICIAN_CANCELLED')`
- **Relationships:** many-to-one to `bookings`; many-to-one to `technicians`

##### `partner.booking_destinations`

- **Model:** `ServiceRequestTracking`, `partner/backend/app/modules/bookings/models.py:500`
- **Purpose:** The job's map pin.
- **Row created:** With the booking; requester may move it.
- **Status / enums / soft delete:** No status.
- **Primary key:** `booking_id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `booking_id` | UUID | no | - | Booking (row of `bookings`) (Python name `service_request_id`) |
| `destination_latitude` | FLOAT | yes | - | Destination latitude |
| `destination_longitude` | FLOAT | yes | - | Destination longitude |
| `destination_accuracy` | FLOAT | yes | - | Destination accuracy |
| `destination_set_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: destination set |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `booking_id` -> `bookings.id` (CASCADE)
- **Unique:** none
- **Other indexes:** none
- **CHECK:** `destination_latitude`: `destination_latitude IS NULL OR destination_latitude BETWEEN -90 AND 90`; `destination_longitude`: `destination_longitude IS NULL OR destination_longitude BETWEEN -180 AND 180`
- **Relationships:** one-to-one to `bookings`

##### `partner.booking_checklist_steps`

- **Model:** `ServiceRequestStep`, `partner/backend/app/modules/bookings/models.py:556`
- **Purpose:** Checklist copied onto the booking.
- **Row created:** With the booking (`snapshot_steps`).
- **Status / enums / soft delete:** Done when `completed_at` is set.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `booking_id` | UUID | no | - | Booking (row of `bookings`) (Python name `service_request_id`) |
| `position` | SMALLINT | no | - | Order of the step |
| `title` | VARCHAR(120) | no | - | Title |
| `template_id` | UUID | yes | - | Checklist template it was copied from |
| `completed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: completed |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `booking_id` -> `bookings.id` (CASCADE); `template_id` -> `catalog_service_checklist_steps.id` (SET NULL)
- **Unique:** (booking_id, position)
- **Other indexes:** (booking_id); (template_id)
- **Relationships:** many-to-one to `bookings`; many-to-one to `catalog_service_checklist_steps`

##### `partner.booking_media`

- **Model:** `ServiceRequestMedia`, `partner/backend/app/modules/bookings/models.py:630`
- **Purpose:** Encrypted job photo metadata.
- **Row created:** Upload by requester or technician.
- **Status / enums / soft delete:** kind: CUSTOMER, BEFORE, AFTER, MATERIAL, BILL.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `booking_id` | UUID | no | - | Booking (row of `bookings`) (Python name `service_request_id`) |
| `kind` | VARCHAR(12) | no | - | Kind (values above) |
| `uploaded_by_requester_id` | UUID | yes | - | Professional account that uploaded (no FK, by design) |
| `uploaded_by_technician_id` | UUID | yes | - | Uploaded by technician (row of `technicians`) |
| `bill_item_id` | UUID | yes | - | Bill item (row of `booking_work_bill_items`) |
| `storage_key` | CHAR(48) | no | - | Storage key of the stored object |
| `content_type` | VARCHAR(16) | no | - | Content type |
| `byte_size` | INTEGER | no | - | Byte size |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |

- **Foreign keys:** `bill_item_id` -> `booking_work_bill_items.id` (CASCADE); `booking_id` -> `bookings.id` (CASCADE); `uploaded_by_technician_id` -> `technicians.id` (CASCADE)
- **Unique:** (storage_key)
- **Other indexes:** (bill_item_id); (booking_id, kind, created_at); (uploaded_by_technician_id)
- **CHECK:** `bill_item`: `(kind = 'MATERIAL') = (bill_item_id IS NOT NULL)`; `byte_size`: `byte_size BETWEEN 1 AND 5242880`; `content_type`: `content_type IN ('image/jpeg', 'image/png', 'image/webp')`; `kind`: `kind IN ('CUSTOMER', 'BEFORE', 'AFTER', 'MATERIAL', 'BILL')`; `uploader`: `(kind = 'CUSTOMER' AND uploaded_by_requester_id IS NOT NULL AND uploaded_by_technician_id IS NULL) OR (kind IN ('BEFORE', 'AFTER', 'MATERIAL', 'BILL') AND uploaded_by_technician_id IS NOT NULL AND uploaded_by_requester_id IS NULL)`
- **Relationships:** many-to-one to `booking_work_bill_items`; many-to-one to `bookings`; many-to-one to `technicians`

##### `partner.booking_start_codes`

- **Model:** `ServiceRequestStartOtp`, `partner/backend/app/modules/bookings/models.py:709`
- **Purpose:** Start Work code.
- **Row created:** Requester opens an ARRIVED booking (`start_otp_service.py`).
- **Status / enums / soft delete:** status: ACTIVE, CONSUMED, SUPERSEDED, EXPIRED, LOCKED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `booking_id` | UUID | no | - | Booking (row of `bookings`) (Python name `service_request_id`) |
| `code_ciphertext` | TEXT | yes | - | Code, encrypted; erased once unusable |
| `code_key_version` | SMALLINT | yes | - | Version of the key that encrypted it |
| `code_digest` | CHAR(64) | no | - | HMAC of the code |
| `status` | VARCHAR(12) | no | db: ACTIVE; app: 'ACTIVE' | Status (values above) |
| `failed_attempts` | SMALLINT | no | db: 0; app: 0 | Failed attempts |
| `last_failed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: last failed |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `expires_at` | TIMESTAMP WITH TIME ZONE | no | - | When: expires |
| `consumed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: consumed |
| `consumed_by_technician_id` | UUID | yes | - | Consumed by technician (row of `technicians`) |
| `closed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: closed |
| `requested_by_user_id` | UUID | yes | - | Professional account the code was issued to (no FK) |

- **Foreign keys:** `booking_id` -> `bookings.id` (CASCADE); `consumed_by_technician_id` -> `technicians.id` (SET NULL)
- **Unique:** `uq_booking_start_codes__one_active` (booking_id) where `status = 'ACTIVE'`
- **Other indexes:** (booking_id, created_at)
- **CHECK:** `attempts`: `failed_attempts BETWEEN 0 AND 100`; `ciphertext`: `(status = 'ACTIVE') = (code_ciphertext IS NOT NULL)`; `consumed`: `(status = 'CONSUMED') = (consumed_at IS NOT NULL)`; `digest`: `code_digest ~ '^[0-9a-f]{64}$'`; `expiry`: `expires_at > created_at`; `status`: `status IN ('ACTIVE', 'CONSUMED', 'SUPERSEDED', 'EXPIRED', 'LOCKED')`
- **Relationships:** many-to-one to `bookings`; many-to-one to `technicians`

##### `partner.booking_work_bills`

- **Model:** `ServiceRequestBill`, `partner/backend/app/modules/bookings/models.py:789`
- **Purpose:** Bill of extra materials and labour (information only).
- **Row created:** Technician's first bill entry; finalised at completion.
- **Status / enums / soft delete:** status: DRAFT, FINALIZED.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `booking_id` | UUID | no | - | Booking (row of `bookings`) (Python name `service_request_id`) |
| `status` | VARCHAR(12) | no | db: DRAFT; app: 'DRAFT' | Status (values above) |
| `notes` | TEXT | yes | - | Notes |
| `service_price` | NUMERIC(12, 2) | yes | - | Service price |
| `materials_total` | NUMERIC(12, 2) | yes | - | Materials total |
| `additional_labour_total` | NUMERIC(12, 2) | yes | - | Additional labour total |
| `bill_total` | NUMERIC(12, 2) | yes | - | Bill total |
| `currency` | CHAR(3) | no | db: INR; app: 'INR' | Currency |
| `finalized_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: finalized |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `booking_id` -> `bookings.id` (CASCADE)
- **Unique:** (booking_id)
- **Other indexes:** none
- **CHECK:** `amounts`: `(service_price IS NULL OR service_price >= 0) AND (materials_total IS NULL OR materials_total >= 0) AND (additional_labour_total IS NULL OR additional_labour_total >= 0)`; `currency`: `currency = 'INR'`; `notes`: `notes IS NULL OR char_length(notes) <= 2000`; `status`: `status IN ('DRAFT', 'FINALIZED')`; `totals`: `(status = 'DRAFT' AND finalized_at IS NULL AND service_price IS NULL AND materials_total IS NULL AND additional_labour_total IS NULL AND bill_total IS NULL) OR (status = 'FINALIZED' AND finalized_at IS NOT NULL AND materials_total IS NOT NULL AND additional_labour_total IS NOT NULL AND bill_total IS NOT NULL AND bill_total = coalesce(service_price, 0) + materials_total + additional_labour_total)`
- **Relationships:** one-to-one to `bookings`; one-to-many from `booking_work_bill_items`

##### `partner.booking_work_bill_items`

- **Model:** `ServiceRequestBillItem`, `partner/backend/app/modules/bookings/models.py:859`
- **Purpose:** A line of the work bill.
- **Row created:** Technician, while IN_PROGRESS.
- **Status / enums / soft delete:** kind: MATERIAL, LABOUR.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `bill_id` | UUID | no | - | Bill (row of `booking_work_bills`) |
| `kind` | VARCHAR(10) | no | - | Kind (values above) |
| `name` | VARCHAR(120) | no | - | Name |
| `description` | TEXT | yes | - | Description |
| `quantity` | NUMERIC(10, 2) | no | - | Quantity |
| `unit` | VARCHAR(16) | no | - | Unit |
| `unit_price` | NUMERIC(12, 2) | no | - | Unit price |
| `amount` | NUMERIC(12, 2) | no | - | Amount |
| `work_date` | DATE | yes | - | Work date |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |
| `updated_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now; on update: now | Last change (UTC) |

- **Foreign keys:** `bill_id` -> `booking_work_bills.id` (CASCADE)
- **Unique:** none
- **Other indexes:** (bill_id, created_at)
- **CHECK:** `amount`: `amount = round(quantity * unit_price, 2) AND amount <= 1000000`; `description`: `description IS NULL OR char_length(description) <= 500`; `kind`: `kind IN ('MATERIAL', 'LABOUR')`; `name`: `btrim(name) <> ''`; `quantity`: `quantity > 0`; `unit`: `btrim(unit) <> ''`; `unit_price`: `unit_price >= 0`; `work_date`: `kind = 'LABOUR' OR work_date IS NULL`
- **Relationships:** many-to-one to `booking_work_bills`; one-to-many from `booking_media`

##### `partner.booking_ratings`

- **Model:** `ServiceRequestRating`, `partner/backend/app/modules/bookings/models.py:906`
- **Purpose:** The requester's star rating of a job.
- **Row created:** After COMPLETED (`rating_service.py`).
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `booking_id` | UUID | no | - | Booking (row of `bookings`) (Python name `service_request_id`) |
| `technician_id` | UUID | no | - | Technician (row of `technicians`) |
| `stars` | SMALLINT | no | - | Stars |
| `created_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | Row creation time (UTC) |

- **Foreign keys:** `booking_id` -> `bookings.id` (CASCADE); `technician_id` -> `technicians.id` (RESTRICT)
- **Unique:** (booking_id)
- **Other indexes:** (technician_id)
- **CHECK:** `stars`: `stars BETWEEN 1 AND 5`
- **Relationships:** one-to-one to `bookings`; many-to-one to `technicians`; one-to-many from `booking_rating_tags`

##### `partner.booking_rating_tags`

- **Model:** `ServiceRequestRatingTag`, `partner/backend/app/modules/bookings/models.py:929`
- **Purpose:** A feedback tag on a rating.
- **Row created:** With the rating.
- **Status / enums / soft delete:** Tag list is in code.
- **Primary key:** `rating_id`, `tag`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `rating_id` | UUID | no | - | Rating (row of `booking_ratings`) |
| `tag` | VARCHAR(40) | no | - | Tag |

- **Foreign keys:** `rating_id` -> `booking_ratings.id` (CASCADE)
- **Unique:** none
- **Other indexes:** none
- **CHECK:** `tag`: `tag ~ '^[a-z_]{2,40}$'`
- **Relationships:** many-to-one to `booking_ratings`

#### Partner module `weather`

##### `partner.weather_forecasts`

- **Model:** `WeatherForecast`, `partner/backend/app/modules/weather/models.py:20`
- **Purpose:** Forecast cache per rounded place.
- **Row created:** `weather/weather_service.py`.
- **Status / enums / soft delete:** No status.
- **Primary key:** `latitude`, `longitude`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `latitude` | NUMERIC(5, 2) | no | - | Latitude |
| `longitude` | NUMERIC(6, 2) | no | - | Longitude |
| `data` | JSONB | yes | - | Data (JSON) |
| `fetched_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: fetched |
| `error` | VARCHAR(200) | yes | - | Error |
| `failed_at` | TIMESTAMP WITH TIME ZONE | yes | - | When: failed |

- **Foreign keys:** none
- **Unique:** none
- **Other indexes:** none
- **Relationships:** none

#### Partner module `rate_limits`

##### `partner.rate_limit_events`

- **Model:** `RateLimitEvent`, `partner/backend/app/modules/rate_limits/models.py:21`
- **Purpose:** A counted attempt for shared rate limits (the same table exists separately in each schema).
- **Row created:** `rate_limits/service.py`; purged after a day.
- **Status / enums / soft delete:** No status.
- **Primary key:** `id`

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `id` | UUID | no | db: uuidv7(); app: uuid7 | Primary key (UUID) |
| `bucket` | VARCHAR(40) | no | - | What is being limited |
| `key_hash` | CHAR(64) | no | - | SHA-256 of the limited key |
| `occurred_at` | TIMESTAMP WITH TIME ZONE | no | db: now(); app: now | When: occurred |

- **Foreign keys:** none
- **Unique:** none
- **Other indexes:** (bucket, key_hash, occurred_at)
- **Relationships:** none

### 2.4 Tables and views that are not models

| Object | Schema | Purpose |
|---|---|---|
| `v_partner_requesters` | professional | Columns `id, name, email, phone, status, address, pincode, location, requester_role`. `requester_role` is OWNER, SITE_ENGINEER or NULL. Leaves out deleted accounts |
| `v_professional_bookings` | partner | Columns `id, requested_by_user_id, requested_by_role, status, trade, quoted_amount, currency, completed_at, service_name, technician_name` |
| `migration_0004_names_backup` | professional | Old values kept for a downgrade of 0004 (personal data: old names) |
| `migration_0005_engineer_category_backup` | professional | Old values kept for a downgrade of 0005 |
| `alembic_version` | both | Current migration |
| `admin_audit_logs_refuse_change()` + trigger | professional | Makes `admin_audit_logs` append-only |

---

## 3. RBAC design

### 3.1 Where roles and permissions are stored

There are **no** roles, permissions or user-role mapping tables. Each account has exactly one role.

| What | Where |
|---|---|
| Professional role | `professional.users.role` (CHECK): OWNER, BUILDER, SUPPLIER, ENGINEER, PROFESSIONAL, GLOBAL_SUPER_ADMIN, LOCATION_SUPER_ADMIN, MANAGER |
| Site Engineer | Computed per request: role ENGINEER and `engineer_profiles.category = 'SITE_ENGINEER'` (`P/identity/policies.py` `session_role`) |
| Supplier kind | `supplier_profiles.supplier_category` text |
| Permission map | In code: `professional/backend/app/auth/permissions.py`. One permission, `handoff:create`, for OWNER and SITE_ENGINEER |
| Admin scope and grants | `admin_profiles.scope` and `admin_profiles.permissions` (comma-separated). 17 keys in `P/admin/admin_identity.py`. Global and Location Super Admins hold all keys |
| Partner technician | Any `partner.technicians` row. Trade is `technician_profiles.technician_type`: CARPENTER, ELECTRICIAN, PLUMBER, PAINTER |
| Partner requester | Not stored as a role. Read from the view on every request; copied to `bookings.requested_by_role` |

The four trades are one role with a different trade value. No code gives one trade more data access than another; the trade decides which bookings and services it matches. Professional's `PROFESSIONAL` role is reserved and refused at sign-in (`ensure_may_sign_in`).

### 3.2 What each role creates, reads and updates

Everyone signed in to Professional also uses their own `users`, `user_sessions`, `files`, `messages`, `notifications`, `support_tickets`, `user_reports` and `assistant_*` rows.

| Role | Creates | Reads | Updates |
|---|---|---|---|
| House Owner | `owner_profiles`, `projects`, `project_escrow_milestones`, `project_requests`, `project_awards`, `project_award_offers`, `project_engineer_assignments` (self-construction), `cart_items`, `purchase_orders` + items, `property_listings`, `property_enquiries`, camera tables; in Partner: `bookings`, `booking_destinations`, `booking_media` (CUSTOMER), `booking_ratings` | Own projects, timeline, photos, store stock, restricted analysis (cost records refused), builders and suppliers near the project, own bookings | Own profile and projects, request answers, `projects.builder_id` (assign or cancel), listing status, own bookings (cancel, retry, pin) |
| Builder | `builder_profiles`, `project_requests`, `project_award_offers`, `team_invitations`, `team_memberships`, `project_engineer_assignments`, `project_supplier_assignments`, `site_daily_record_adjustments`, `property_listings`, camera tables, legacy logs | Awarded projects, cost records, portfolio, own team | Request answers, awards (confirm, decline), assignments, stock threshold |
| Engineer (not Site Engineer) | `engineer_profiles`, `team_memberships` (join) | Own profile, invitations. Project data only through an ACTIVE assignment | Specialist invitation answers |
| Site Engineer | All of the above, plus `site_daily_records` and its child tables, `project_material_stock`, `site_material_usages`, `project_timeline_entries`, `project_photos`, `cart_items`, `purchase_orders`, `labour_requests`, `labour_attendance_records`, `equipment_requests`, `equipment_usage_logs`; in Partner the same as a House Owner | Assigned project, its costs, allowed suppliers, cameras (view only) | Own open daily record, receipt of order lines, own requests |
| Supplier (Material) | `supplier_profiles`, `supplier_listings`, `supplier_listing_price_tiers`, `project_requests`; on fulfilment `project_material_stock`, `legacy_material_logs`, `project_timeline_entries` | Own listings and orders, nearby clients, assigned projects | Own stock, order line statuses |
| Supplier (Labour) | `labour_services`, `project_requests` | Own requests and attendance | `labour_services`, accept or reject `labour_requests` |
| Supplier (Equipment) | `equipment_listings`, `project_requests` | Own requests and usage | `equipment_listings`, accept, reject or complete `equipment_requests` |
| Carpenter, Electrician, Plumber, Painter | `technicians`, `technician_*` rows, `booking_media` (BEFORE, AFTER, MATERIAL, BILL), `booking_work_bills` + items; `technician_earnings` through completion | Own profile, earnings, own offers, jobs they hold, requester contact in certain job states | Work status, location, offers (accept, decline), `bookings.status` of the held job, checklist, notes, bill |
| Administrators | `admin_profiles`, `admin_audit_logs`, `user_verification_reviews`, `ads`, catalog rows, `notifications`, ticket replies | Accounts and projects in scope | `users.status`, reports, tickets, ads, catalog. **No access to Partner** |

### 3.3 How checks are enforced

| Layer | Professional | Partner |
|---|---|---|
| Session on every route | `enforce_route_access` (`professional/backend/app/auth/dependencies.py:102`), mounted on every module router in `app/api/v1/router.py` | Per-route dependencies (no router-wide check in `app/api/v1/router.py`) |
| Public list | `app/auth/public_routes.py` | `app/auth/public_routes.py` |
| Live session check | `authenticate_access_token` (`:51`), on every request | `get_technician_session` (`:84`), `get_current_requester` (`:139`) |
| Active technician | | `get_active_technician` (`:112`): ACTIVE, onboarding complete, scope `partner` |
| Role check | `require_roles` (`:145`); mostly `ensure_role` (`P/projects/access.py:33`) inside services | Principal type (technician or requester) |
| Permission check | `require_permission` (`:157`); defined, but no route uses it | |
| Ownership | `P/projects/access.py`, `P/marketplace/cart.py`, `P/cctv/services/access.py`, module services | Queries filter by technician or requester |
| Admin | `require_admin("<permission>")` (`P/admin/dependencies.py`), scope in `P/admin/scope.py`; refusals are written to the audit log | None: no admin API exists |
| Contact privacy | `P/projects/people.py` | `R/bookings/booking_responses.py` |
| CSRF | `CsrfProtectionMiddleware` (`app/core/security/csrf_protection.py`) and a match with `user_sessions.csrf_secret_hash` | Same middleware; token derived from the session family |
| Frontend (hides only) | `professional/frontend/src/app/router/routes.jsx` | `partner/frontend/src/app/router/AppRouter.jsx` |
| Tests of the guards | `tests/identity/test_route_access.py` | `tests/test_route_access.py` |

---

## 4. Professional <-> Partner connection

There is **no hiring, invitation or membership** between a Professional and a Partner. The only link is a **booking**, made through the Book Technician hand-off. A booking is not tied to a project. Builders, suppliers and engineers who are not Site Engineers cannot book.

### 4.1 Columns that hold the link

| Column | Points to | Enforced |
|---|---|---|
| `partner.bookings.requested_by_user_id` | `professional.users.id` | FK RESTRICT |
| `partner.bookings.requested_by_role` | Copy of OWNER or SITE_ENGINEER | CHECK |
| `partner.bookings.technician_id` | `partner.technicians.id` | FK RESTRICT; NULL until accepted |
| `partner.bookings.service_address`, `service_area`, `pincode` | Copied from the view when booking | No |
| `partner.booking_offers.technician_id` | Technicians who were asked | FK CASCADE |
| `partner.sessions.user_id` (principal_type `requester`) | `professional.users.id` | No FK |
| `partner.sessions.handoff_jti` | Hand-off id | Unique: one use |
| `partner.booking_media.uploaded_by_requester_id` | `professional.users.id` | No FK (documented) |
| `partner.booking_start_codes.requested_by_user_id` | `professional.users.id` | No FK |
| `professional.booking_payment_orders.booking_id`, `customer_user_id` | `partner.bookings.id`, `users.id` | FK; table unused |

### 4.2 How the link is created and updated

1. `POST /auth/partner-handoff` (`P/identity/router.py:418`): checks `can_create_partner_handoff`, returns a signed token. No row is written.
2. The Professional page passes the token to Partner's window with `postMessage`.
3. `POST /requester/session` (`R/requesters/router.py:48`): verifies the token, reads the view, inserts `partner.sessions` with `handoff_jti`.
4. `POST` requester bookings (`R/bookings/requester_router.py:55`): inserts `bookings` (SEARCHING), `booking_checklist_steps`, `booking_destinations`, then `booking_offers`.
5. First technician to accept sets `bookings.technician_id` and ACCEPTED. Other offers become LOST_RACE.
6. A technician who hands the job back sets `technician_id` to NULL and starts a new dispatch round.
7. Every requester call reads the view again, so a suspended, deleted or re-categorised account loses access at once.

**Unique guards:** one active job per technician (`uq_bookings__technician_active_job`), one accepted offer per booking (`uq_booking_offers__one_accepted`), one offer per technician per round.

### 4.3 Booking state machine (`R/bookings/models.py`)

| From | To |
|---|---|
| SEARCHING | OFFERED, NO_TECHNICIAN_FOUND, EXPIRED, CANCELLED |
| OFFERED | OFFERED (next batch), SEARCHING, ACCEPTED, NO_TECHNICIAN_FOUND, EXPIRED, CANCELLED |
| ACCEPTED | EN_ROUTE, SEARCHING (handed back), CANCELLED |
| EN_ROUTE | ARRIVED, SEARCHING, CANCELLED |
| ARRIVED | IN_PROGRESS (needs the Start Work code) |
| IN_PROGRESS | COMPLETED |
| NO_TECHNICIAN_FOUND, EXPIRED | SEARCHING (retry), CANCELLED |
| COMPLETED, CANCELLED | none |

---

## 5. Data flows

Tables are in write order. "Notify" means rows in `notifications`.

### 5.1 Registration and onboarding

| Journey | Writes, in order | Code |
|---|---|---|
| E-mail code | `email_verification_codes` | `P/identity/email_verification_service.py` |
| WhatsApp code | `phone_verification_codes`, `otp_send_events` | `P/identity/phone_verification_service.py` |
| House Owner sign-up | `users`, `owner_profiles`, codes consumed, then `user_sessions` | `P/identity/service.py` `_signup`, `add_role_profile` |
| Builder sign-up | `users`, `builder_profiles`, then the same | Same |
| Supplier sign-up | `users`, `supplier_profiles`, then the same | Same |
| Engineer sign-up | `users`, `engineer_profiles` (category derived), then the same | Same |
| Complete profile | `users`, the role's profile; House Owner with project details also gets `projects`, `project_escrow_milestones`, notify | `P/accounts/service.py` `complete_user_profile` |
| Verification | `user_verification_reviews`, `admin_audit_logs`, notify | `P/admin/verification_service.py` |
| Technician (all four trades) | `email_otp_codes`; on verify: `technicians` (ONBOARDING), `technician_profiles`, `technician_identity_verifications`, `sessions` (scope onboarding); face and Aadhaar steps update `technician_identity_verifications`; profile step updates `technicians` (ACTIVE, password) and `technician_profiles`, optionally `technician_services` and `technician_working_hours` | `R/identity/auth_service.py`, `R/technicians/identity_service.py`, `R/technicians/onboarding_service.py` |

### 5.2 Projects and people

| Journey | Writes, in order | Code |
|---|---|---|
| Create project | (`files` for a cover), `projects`, `project_escrow_milestones`, notify nearby builders (or suppliers for self-construction) | `P/projects/project_service.py` |
| Owner asks a builder / builder quotes | `project_requests` (pending), `conversations`, `messages`, notify | `P/projects/request_service.py` `send_project_request` |
| Accept a request | `project_requests` (accepted, quotation), `messages`, notify. **This is a shortlist, not an award** | `accept_project_request` |
| Negotiate | `project_awards` (negotiating), `project_award_offers`, `messages`, notify | `assign_project_to_contractor`, `submit_award_offer` |
| Award, first Assign | `project_awards` (awaiting_builder), `messages`, notify | `assign_project_to_contractor` |
| Builder confirms | `project_awards` (confirmed) | `confirm_award` |
| Award, second Assign | `projects.builder_id`, `messages` (ASSIGNMENT), notify, `project_escrow_milestones` re-split | `assign_project_to_contractor` |
| Cancel or decline | `project_award_offers` (withdrawn), `project_awards`, `projects.builder_id` = NULL, `project_engineer_assignments` (REMOVED), escrow re-split | `release_award` |
| Builder's team | `team_invitations` or `team_memberships`, notify | `P/projects/team_service.py` |
| Builder assigns Site Engineer | row locks, `project_engineer_assignments` (ACTIVE), notify | `assign_engineer_to_project` |
| Owner hires Site Engineer (self-construction) | `project_requests` (OWNER_TO_ENGINEER), accepted, then `project_engineer_assignments` | `assign_engineer_from_request` |
| Builder assigns supplier | `project_supplier_assignments`, notify (needs an accepted supplier-builder request) | `P/projects/supplier_service.py` |
| Delete project | `purchase_orders` deleted, `projects` deleted (children CASCADE), `files` rows deleted | `purge_project` |

### 5.3 Site work

| Journey | Writes, in order | Code |
|---|---|---|
| Daily workflow | `site_daily_records`, `site_expenses` (DAILY_WORKFLOW_TOTAL), `project_timeline_entries`, `project_material_stock` + `site_material_usages`, `files` + `project_photos`, notify | `P/site_operations/service.py:874` |
| Cost entries | `site_labour_entries` (+ `builder_workers`), `site_material_usages`, `site_material_purchases` (+ `builder_offline_suppliers`, `project_material_stock`), `site_expenses`, `site_machinery_usages`, `site_payments` | Same file |
| Store usage | `site_material_usages`, `project_material_stock`, notify | `P/site_operations/store_service.py` |
| Builder correction | `site_daily_record_adjustments` | `P/billing/premium_service.py` |

### 5.4 Orders, labour and equipment

| Journey | Writes, in order | Code |
|---|---|---|
| Cart | `cart_items` | `P/marketplace/cart.py` |
| Checkout | `purchase_orders`, `purchase_order_items` (PENDING), notify, `cart_items` deleted | `P/marketplace/shop_service.py`, `order_service.py` |
| Supplier accepts or rejects | `purchase_order_items.status`, `purchase_orders.status`, notify | `order_service.py` |
| Supplier fulfils a line | `supplier_listings` (stock down), `purchase_order_items` (FULFILLED), `project_material_stock` (stock up), `legacy_material_logs`, `project_timeline_entries`, notify | `fulfil_line` |
| Site Engineer receives | `purchase_order_items.received_at` | `P/marketplace/purchase_router.py` |
| Labour | `labour_requests` (PENDING -> ACCEPTED -> COMPLETED), `labour_attendance_records`, notify | `P/labour_supply/service.py` |
| Equipment | `equipment_requests`, `equipment_listings.quantity_total` (on an accepted purchase), `equipment_usage_logs`, notify | `P/equipment_supply/service.py` |

### 5.5 Technician booking

| Step | Writes, in order | Code |
|---|---|---|
| Book | `bookings`, `booking_checklist_steps`, `booking_destinations`, `booking_offers` | `R/bookings/dispatch_service.py:396` |
| Accept | `booking_offers` (ACCEPTED, LOST_RACE), `bookings` | `answer_offer` |
| Travel and arrive | `technician_locations`, `bookings` | `act_on_job`, `R/tracking/` |
| Start | `booking_start_codes` (ACTIVE -> CONSUMED), `bookings` (IN_PROGRESS) | `start_with_otp` |
| Work | `booking_checklist_steps`, `booking_media`, `booking_work_bills`, `booking_work_bill_items` | `job_execution_service.py`, `work_bill_service.py` |
| Complete | `technician_earnings` (only when priced), `booking_work_bills` (FINALIZED), `bookings` (COMPLETED), in one transaction | `_apply_transition` |
| Rate | `booking_ratings`, `booking_rating_tags` | `rating_service.py` |

### 5.6 Payments and reviews

- **Payments:** no code takes a payment. Commit `2757a97` removed Razorpay, subscriptions, coupons and booking payments. The tables remain. `project_escrow_milestones`, `site_payments`, `booking_work_bills` and `technician_earnings` are records only.
- **Reviews:** technicians are rated through `booking_ratings`. `project_reviews` has no writer.

### 5.7 Other

| Journey | Writes, in order | Code |
|---|---|---|
| Property sale | `property_listings`, `property_listing_images`; enquiry: `property_enquiries`, notify | `P/property/service.py` |
| Account deletion | `account_deletion_requests`, `users` and profile (anonymised), `supplier_listings` deleted, `user_sessions` revoked, `user_oauth_identities` deleted, `assistant_*` deleted; then unreferenced `files` | `P/accounts/account_deletion_service.py` |

---

## 6. Diagrams

Boxes show the primary key and the status or role column. Section 2 has every column. Professional is split by area so the diagrams stay readable; together they cover all 99 tables.

### 6.1 Professional service

**Identity, accounts, admin, files, support**

```mermaid
erDiagram
    users ||--o| owner_profiles : "user_id"
    users ||--o| builder_profiles : "user_id"
    users ||--o| supplier_profiles : "user_id"
    users ||--o| engineer_profiles : "user_id"
    users |o--o{ admin_profiles : "created_by_id"
    users ||--o| admin_profiles : "user_id"
    users |o--o{ account_deletion_requests : "decided_by_id"
    users |o--o{ account_deletion_requests : "deleted_by_id"
    users |o--o{ account_deletion_requests : "user_id"
    users |o--o{ admin_audit_logs : "actor_id"
    users |o--o{ files : "owner_user_id"
    user_sessions |o--o{ user_sessions : "replaced_by_session_id"
    users ||--o{ user_sessions : "user_id"
    users ||--o{ user_oauth_identities : "user_id"
    users |o--o{ user_verification_reviews : "reviewer_id"
    users ||--o{ user_verification_reviews : "user_id"
    files |o--o{ support_tickets : "attachment_file_id"
    users |o--o{ support_tickets : "user_id"
    users |o--o{ support_ticket_messages : "author_user_id"
    support_tickets ||--o{ support_ticket_messages : "ticket_id"
    users ||--o{ user_reports : "reporter_id"
    users |o--o{ user_reports : "resolved_by_id"
    owner_profiles {
        uuid id PK
    }
    builder_profiles {
        uuid id PK
    }
    supplier_profiles {
        uuid id PK
    }
    engineer_profiles {
        uuid id PK
    }
    admin_profiles {
        uuid id PK
    }
    account_deletion_requests {
        uuid id PK
        varchar status
    }
    admin_audit_logs {
        uuid id PK
    }
    files {
        uuid id PK
    }
    users {
        uuid id PK
        varchar role
        varchar status
    }
    user_sessions {
        uuid id PK
    }
    user_oauth_identities {
        uuid id PK
    }
    email_verification_codes {
        uuid id PK
    }
    phone_verification_codes {
        uuid id PK
    }
    otp_send_events {
        uuid id PK
    }
    user_verification_reviews {
        uuid id PK
        varchar status
    }
    support_tickets {
        uuid id PK
        varchar status
    }
    support_ticket_messages {
        uuid id PK
    }
    user_reports {
        uuid id PK
        varchar status
    }
```

**Projects and teams**

```mermaid
erDiagram
    users |o--o{ projects : "builder_id"
    users ||--o{ projects : "owner_id"
    users |o--o{ project_timeline_entries : "created_by_user_id"
    projects ||--o{ project_timeline_entries : "project_id"
    projects ||--o{ project_photos : "project_id"
    project_timeline_entries |o--o{ project_photos : "timeline_entry_id"
    projects |o--o{ project_requests : "project_id"
    users ||--o{ project_requests : "receiver_id"
    users ||--o{ project_requests : "sender_id"
    project_award_offers |o--o{ project_awards : "agreed_offer_id"
    users ||--o{ project_awards : "builder_id"
    projects ||--o{ project_awards : "project_id"
    project_requests ||--o{ project_awards : "request_id"
    project_awards ||--o{ project_award_offers : "award_id"
    users ||--o{ project_award_offers : "proposed_by_user_id"
    users ||--o{ project_engineer_assignments : "engineer_id"
    projects ||--o{ project_engineer_assignments : "project_id"
    users ||--o{ project_supplier_assignments : "builder_id"
    users ||--o{ project_supplier_assignments : "engineer_id"
    projects ||--o{ project_supplier_assignments : "project_id"
    users ||--o{ project_supplier_assignments : "supplier_id"
    users ||--o{ team_invitations : "builder_id"
    users ||--o{ team_memberships : "builder_id"
    users ||--o{ team_memberships : "engineer_id"
    projects ||--o{ project_reviews : "project_id"
    users ||--o{ project_reviews : "reviewee_id"
    users ||--o{ project_reviews : "reviewer_id"
    projects ||--o{ project_escrow_milestones : "project_id"
    projects {
        uuid id PK
        varchar status
    }
    project_timeline_entries {
        uuid id PK
    }
    project_photos {
        uuid id PK
    }
    project_requests {
        uuid id PK
        varchar status
    }
    project_awards {
        uuid id PK
        varchar status
    }
    project_award_offers {
        uuid id PK
        varchar status
    }
    project_engineer_assignments {
        uuid id PK
        varchar status
    }
    project_supplier_assignments {
        uuid id PK
        varchar status
    }
    team_invitations {
        uuid id PK
        varchar status
    }
    team_memberships {
        uuid id PK
        varchar status
    }
    project_reviews {
        uuid id PK
    }
    project_escrow_milestones {
        uuid id PK
        varchar status
    }
```

**Site operations**

```mermaid
erDiagram
    users ||--o{ site_daily_records : "builder_id"
    users |o--o{ site_daily_records : "created_by_user_id"
    projects ||--o{ site_daily_records : "project_id"
    users ||--o{ builder_workers : "builder_id"
    users ||--o{ builder_offline_suppliers : "builder_id"
    users ||--o{ project_material_stock : "builder_id"
    supplier_listings |o--o{ project_material_stock : "listing_id"
    projects ||--o{ project_material_stock : "project_id"
    site_daily_records ||--o{ site_labour_entries : "daily_record_id"
    builder_workers |o--o{ site_labour_entries : "worker_id"
    site_daily_records |o--o{ site_material_usages : "daily_record_id"
    users |o--o{ site_material_usages : "engineer_id"
    supplier_listings |o--o{ site_material_usages : "listing_id"
    projects |o--o{ site_material_usages : "project_id"
    site_daily_records ||--o{ site_material_purchases : "daily_record_id"
    builder_offline_suppliers |o--o{ site_material_purchases : "offline_supplier_id"
    site_daily_records ||--o{ site_expenses : "daily_record_id"
    site_daily_records ||--o{ site_machinery_usages : "daily_record_id"
    site_daily_records ||--o{ site_payments : "daily_record_id"
    users |o--o{ site_daily_record_adjustments : "builder_id"
    site_daily_records ||--o{ site_daily_record_adjustments : "daily_record_id"
    projects ||--o{ site_daily_record_adjustments : "project_id"
    projects ||--o{ legacy_material_logs : "project_id"
    projects ||--o{ legacy_labour_logs : "project_id"
    site_daily_records {
        uuid id PK
        varchar status
    }
    builder_workers {
        uuid id PK
    }
    builder_offline_suppliers {
        uuid id PK
    }
    project_material_stock {
        uuid id PK
    }
    site_labour_entries {
        uuid id PK
    }
    site_material_usages {
        uuid id PK
    }
    site_material_purchases {
        uuid id PK
    }
    site_expenses {
        uuid id PK
    }
    site_machinery_usages {
        uuid id PK
    }
    site_payments {
        uuid id PK
    }
    site_daily_record_adjustments {
        uuid id PK
    }
    legacy_material_logs {
        uuid id PK
    }
    legacy_labour_logs {
        uuid id PK
    }
```

**Marketplace and catalog**

```mermaid
erDiagram
    catalog_categories ||--o{ catalog_subcategories : "category_id"
    catalog_brands |o--o{ catalog_products : "brand_id"
    users |o--o{ catalog_products : "created_by_user_id"
    catalog_subcategories ||--o{ catalog_products : "subcategory_id"
    catalog_units |o--o{ catalog_products : "unit_id"
    catalog_products ||--o{ catalog_product_variants : "product_id"
    catalog_units |o--o{ catalog_product_variants : "unit_id"
    files |o--o{ catalog_product_media : "file_id"
    catalog_products ||--o{ catalog_product_media : "product_id"
    catalog_product_variants |o--o{ catalog_product_media : "variant_id"
    catalog_products |o--o{ supplier_listings : "catalog_product_id"
    catalog_product_variants |o--o{ supplier_listings : "catalog_variant_id"
    users ||--o{ supplier_listings : "supplier_user_id"
    supplier_listings ||--o{ supplier_listing_price_tiers : "listing_id"
    supplier_listings ||--o{ cart_items : "listing_id"
    projects ||--o{ cart_items : "project_id"
    users ||--o{ cart_items : "supplier_user_id"
    users ||--o{ cart_items : "user_id"
    users ||--o{ purchase_orders : "buyer_user_id"
    projects |o--o{ purchase_orders : "project_id"
    users ||--o{ purchase_orders : "supplier_user_id"
    supplier_listings ||--o{ purchase_order_items : "listing_id"
    purchase_orders ||--o{ purchase_order_items : "purchase_order_id"
    purchase_orders ||--o| purchase_payments : "order_id"
    purchase_payments ||--o{ purchase_payment_attempts : "order_id"
    catalog_categories {
        uuid id PK
    }
    catalog_subcategories {
        uuid id PK
    }
    catalog_brands {
        uuid id PK
    }
    catalog_units {
        uuid id PK
    }
    catalog_products {
        uuid id PK
    }
    catalog_product_variants {
        uuid id PK
    }
    catalog_product_media {
        uuid id PK
    }
    supplier_listings {
        uuid id PK
    }
    supplier_listing_price_tiers {
        uuid id PK
    }
    cart_items {
        uuid id PK
    }
    purchase_orders {
        uuid id PK
        varchar status
    }
    purchase_order_items {
        uuid id PK
        varchar status
    }
    purchase_payments {
        uuid order_id PK
    }
    purchase_gateway_events {
        varchar event_key PK
    }
    purchase_payment_attempts {
        varchar gateway_payment_id PK
        varchar status
    }
```

**Labour and equipment supply**

```mermaid
erDiagram
    users ||--o{ labour_services : "supplier_user_id"
    users ||--o{ labour_requests : "builder_id"
    users ||--o{ labour_requests : "engineer_user_id"
    projects ||--o{ labour_requests : "project_id"
    project_supplier_assignments ||--o{ labour_requests : "supplier_assignment_id"
    users ||--o{ labour_requests : "supplier_user_id"
    labour_requests ||--o{ labour_attendance_records : "labour_request_id"
    users ||--o{ labour_attendance_records : "recorded_by_user_id"
    users ||--o{ equipment_listings : "supplier_user_id"
    users ||--o{ equipment_requests : "builder_id"
    users ||--o{ equipment_requests : "engineer_user_id"
    equipment_listings ||--o{ equipment_requests : "listing_id"
    projects ||--o{ equipment_requests : "project_id"
    project_supplier_assignments ||--o{ equipment_requests : "supplier_assignment_id"
    users ||--o{ equipment_requests : "supplier_user_id"
    equipment_requests ||--o{ equipment_usage_logs : "equipment_request_id"
    users ||--o{ equipment_usage_logs : "recorded_by_user_id"
    labour_services {
        uuid id PK
    }
    labour_requests {
        uuid id PK
        varchar status
    }
    labour_attendance_records {
        uuid id PK
    }
    equipment_listings {
        uuid id PK
    }
    equipment_requests {
        uuid id PK
        varchar status
    }
    equipment_usage_logs {
        uuid id PK
    }
```

**Messaging, property, content, assistant**

```mermaid
erDiagram
    users ||--o| assistant_conversations : "user_id"
    assistant_conversations ||--o{ assistant_messages : "conversation_id"
    users |o--o{ ads : "created_by_user_id"
    ads ||--o{ ad_daily_stats : "ad_id"
    users ||--o{ cost_estimates : "owner_id"
    conversations ||--o{ conversation_participants : "conversation_id"
    users ||--o{ conversation_participants : "user_id"
    conversations ||--o{ messages : "conversation_id"
    users |o--o{ messages : "receiver_user_id"
    users ||--o{ messages : "sender_user_id"
    users ||--o{ notifications : "user_id"
    users ||--o{ property_listings : "seller_user_id"
    projects |o--o{ property_listings : "source_project_id"
    property_listings ||--o{ property_listing_images : "listing_id"
    users ||--o{ property_enquiries : "buyer_user_id"
    property_listings ||--o{ property_enquiries : "listing_id"
    users ||--o{ property_enquiries : "seller_user_id"
    assistant_conversations {
        uuid id PK
    }
    assistant_messages {
        uuid id PK
        varchar role
    }
    ads {
        uuid id PK
        varchar status
    }
    ad_daily_stats {
        uuid id PK
    }
    cost_estimates {
        uuid id PK
    }
    conversations {
        uuid id PK
    }
    conversation_participants {
        uuid id PK
    }
    messages {
        uuid id PK
    }
    notifications {
        uuid id PK
    }
    property_listings {
        uuid id PK
        varchar status
    }
    property_listing_images {
        uuid id PK
    }
    property_enquiries {
        uuid id PK
        varchar status
    }
```

**Cameras, weather, rate limits**

```mermaid
erDiagram
    users ||--o{ cctv_devices : "created_by_user_id"
    projects ||--o{ cctv_devices : "project_id"
    users |o--o{ cctv_devices : "updated_by_user_id"
    users ||--o{ cctv_device_credentials : "created_by_user_id"
    cctv_devices ||--o| cctv_device_credentials : "device_id"
    users |o--o{ cctv_device_credentials : "updated_by_user_id"
    users ||--o{ cctv_channels : "created_by_user_id"
    cctv_devices ||--o{ cctv_channels : "device_id"
    projects ||--o{ cctv_channels : "project_id"
    users |o--o{ cctv_channels : "updated_by_user_id"
    cctv_channels ||--o{ cctv_playback_sessions : "channel_id"
    projects ||--o{ cctv_playback_sessions : "project_id"
    users ||--o{ cctv_playback_sessions : "viewer_user_id"
    cctv_devices ||--o{ cctv_project_access : "device_id"
    projects ||--o{ cctv_project_access : "project_id"
    users ||--o{ cctv_project_access : "user_id"
    cctv_devices ||--o{ cctv_discovery_results : "device_id"
    projects ||--o{ cctv_discovery_results : "project_id"
    users ||--o{ cctv_discovery_results : "user_id"
    projects |o--o| weather_site_locations : "project_id"
    users |o--o{ weather_site_locations : "updated_by_user_id"
    users |o--o| weather_site_locations : "user_id"
    projects |o--o| weather_snapshots : "project_id"
    users |o--o| weather_snapshots : "user_id"
    projects |o--o{ weather_alerts : "project_id"
    users |o--o{ weather_alerts : "user_id"
    weather_alerts ||--o{ weather_alert_acknowledgements : "alert_id"
    users ||--o{ weather_alert_acknowledgements : "user_id"
    cctv_devices {
        uuid id PK
        varchar status
    }
    cctv_device_credentials {
        uuid id PK
    }
    cctv_channels {
        uuid id PK
        varchar status
    }
    cctv_playback_sessions {
        uuid id PK
        varchar status
    }
    cctv_audit_events {
        uuid id PK
    }
    cctv_project_access {
        uuid id PK
    }
    cctv_discovery_results {
        uuid id PK
    }
    cctv_rate_limit_events {
        uuid id PK
    }
    rate_limit_events {
        uuid id PK
    }
    weather_site_locations {
        uuid id PK
    }
    weather_geocode_cache {
        uuid id PK
    }
    weather_snapshots {
        uuid id PK
    }
    weather_alerts {
        uuid id PK
        varchar status
    }
    weather_alert_acknowledgements {
        uuid id PK
    }
```

**Billing (unused tables)**

```mermaid
erDiagram
    users ||--o{ subscription_payments : "builder_id"
    users ||--o{ builder_subscriptions : "builder_id"
    subscription_payments ||--o| builder_subscriptions : "payment_id"
    users |o--o{ subscription_coupons : "created_by_user_id"
    users |o--o{ subscription_coupons : "updated_by_user_id"
    users ||--o{ subscription_coupon_redemptions : "builder_id"
    subscription_coupons ||--o{ subscription_coupon_redemptions : "coupon_id"
    subscription_payments ||--o| subscription_coupon_redemptions : "payment_id"
    users ||--o{ booking_payment_orders : "customer_user_id"
    booking_payment_orders ||--o{ booking_payment_transactions : "booking_payment_order_id"
    booking_payment_orders ||--o| booking_payment_receipts : "booking_payment_order_id"
    booking_payment_transactions ||--o| booking_payment_receipts : "booking_payment_transaction_id"
    subscription_plan_prices {
        uuid id PK
    }
    subscription_payments {
        uuid id PK
        varchar status
    }
    builder_subscriptions {
        uuid id PK
        varchar status
    }
    payment_webhook_events {
        uuid id PK
    }
    subscription_coupons {
        uuid id PK
    }
    subscription_coupon_redemptions {
        uuid id PK
        varchar status
    }
    booking_payment_orders {
        uuid id PK
        varchar status
    }
    booking_payment_transactions {
        uuid id PK
        varchar status
    }
    booking_payment_receipts {
        uuid id PK
        varchar status
    }
```

### 6.2 Partner service

```mermaid
erDiagram
    technicians ||--o| technician_profiles : "technician_id"
    technicians ||--o| technician_identity_verifications : "technician_id"
    catalog_services ||--o{ technician_services : "catalog_service_id"
    technicians ||--o{ technician_services : "technician_id"
    technicians ||--o{ technician_working_hours : "technician_id"
    technicians ||--o| technician_locations : "technician_id"
    bookings |o--o| technician_earnings : "booking_id"
    technicians ||--o{ technician_earnings : "technician_id"
    technicians ||--o| technician_payout_accounts : "technician_id"
    catalog_services |o--o{ bookings : "catalog_service_id"
    technicians |o--o{ bookings : "technician_id"
    bookings ||--o{ booking_offers : "booking_id"
    technicians ||--o{ booking_offers : "technician_id"
    bookings ||--o| booking_destinations : "booking_id"
    bookings ||--o{ booking_checklist_steps : "booking_id"
    catalog_service_checklist_steps |o--o{ booking_checklist_steps : "template_id"
    booking_work_bill_items |o--o{ booking_media : "bill_item_id"
    bookings ||--o{ booking_media : "booking_id"
    technicians |o--o{ booking_media : "uploaded_by_technician_id"
    bookings ||--o{ booking_start_codes : "booking_id"
    technicians |o--o{ booking_start_codes : "consumed_by_technician_id"
    bookings ||--o| booking_work_bills : "booking_id"
    booking_work_bills ||--o{ booking_work_bill_items : "bill_id"
    bookings ||--o| booking_ratings : "booking_id"
    technicians ||--o{ booking_ratings : "technician_id"
    booking_ratings ||--o{ booking_rating_tags : "rating_id"
    catalog_services ||--o{ catalog_service_checklist_steps : "catalog_service_id"
    technicians {
        uuid id PK
        varchar status
    }
    sessions {
        uuid id PK
    }
    email_otp_codes {
        uuid id PK
    }
    technician_profiles {
        uuid id PK
    }
    technician_identity_verifications {
        uuid id PK
    }
    technician_services {
        uuid technician_id PK
        uuid catalog_service_id PK
    }
    technician_working_hours {
        uuid technician_id PK
        smallint weekday PK
    }
    technician_locations {
        uuid technician_id PK
    }
    technician_earnings {
        uuid id PK
        varchar status
    }
    technician_payout_accounts {
        uuid id PK
    }
    bookings {
        uuid id PK
        varchar status
    }
    booking_offers {
        uuid id PK
        varchar status
    }
    booking_destinations {
        uuid booking_id PK
    }
    booking_checklist_steps {
        uuid id PK
    }
    booking_media {
        uuid id PK
    }
    booking_start_codes {
        uuid id PK
        varchar status
    }
    booking_work_bills {
        uuid id PK
        varchar status
    }
    booking_work_bill_items {
        uuid id PK
    }
    booking_ratings {
        uuid id PK
    }
    booking_rating_tags {
        uuid rating_id PK
        varchar tag PK
    }
    catalog_services {
        uuid id PK
    }
    catalog_service_checklist_steps {
        uuid id PK
    }
    rate_limit_events {
        uuid id PK
    }
    weather_forecasts {
        numeric latitude PK
        numeric longitude PK
    }
```

### 6.3 Cross-service links

```mermaid
erDiagram
    professional_users ||--o{ partner_bookings : "requested_by_user_id (FK RESTRICT)"
    professional_users ||..o{ partner_sessions : "user_id, requester (no FK)"
    professional_users |o..o{ partner_booking_media : "uploaded_by_requester_id (no FK)"
    professional_users |o..o{ partner_booking_start_codes : "requested_by_user_id (no FK)"
    partner_bookings ||--o{ professional_booking_payment_orders : "booking_id (FK RESTRICT, unused)"
    partner_bookings ||..o{ professional_booking_payment_transactions : "booking_id (no FK, unused)"
    partner_bookings ||..o| professional_booking_payment_receipts : "booking_id (no FK, unused)"
    partner_technicians |o--o{ partner_bookings : "technician_id"
    professional_users ||..|| v_partner_requesters : "read by Partner"
    partner_bookings ||..|| v_professional_bookings : "read by Professional"
    professional_users {
        uuid id PK
        varchar role
    }
    partner_bookings {
        uuid id PK
        uuid requested_by_user_id FK
        varchar requested_by_role
        uuid technician_id FK
        varchar status
    }
    partner_technicians {
        uuid id PK
    }
```

---

## 7. Observations

These are findings, not facts about intended behaviour. Nothing was fixed. "Confirmed" means the code shows it directly. "Risk" means the code allows it but it was not reproduced.

### 7.1 Likely sources of bugs

| # | Finding | Evidence | Level |
|---|---|---|---|
| 1 | `scripts/seed.py` runs `app.seeds.seed_subscription_plan_prices`, which commit `2757a97` deleted. The run stops there, so Partner's service catalog and checklists are never loaded by this script | `scripts/seed.py:21`; `run_module` in `scripts/migrate.py` exits on failure | Confirmed (not run) |
| 2 | Camera discovery results are kept in process memory (`_discoveries`), while `cctv_discovery_results` (made to share them between workers) has no reader or writer. With several workers, saving discovered channels can reach a worker that never saw them | `P/cctv/services/connectivity.py:348`; `P/cctv/models.py` `CctvDiscoveryResult` docstring | Confirmed |
| 3 | Nothing ever changes `projects.status` from "active", and `completion_percentage` cannot be set. Every check for "completed" projects is unreachable; an engineer is freed only by removal or the end date | `P/projects/access.py` `_working_assignment_filters`; no assignment found in `app/` | Confirmed |
| 4 | Fulfilling an order writes `legacy_material_logs.material_name` (80 characters) from a 160-character name, so a long name fails with a 500 | `P/marketplace/order_service.py:370`; known as `docs/porting-todo.md` #59 | Confirmed, documented |
| 5 | That log's cost uses the listing's **current** base price, not the agreed line price (tier price) | `order_service.py:375` | Confirmed |
| 6 | Fulfilment reads and adds to `project_material_stock.current_stock` without locking the row; Store and daily-record usage do lock it. A simultaneous delivery and usage can lose an update | `fulfil_line`, `find_stock_for_line` | Risk |
| 7 | `save_cost_material_usage` has no stock check, so stock can go negative. It also leaves `project_id`, `engineer_id` and `work_on` NULL. `get_or_create_inventory` overwrites the row's unit and low-stock level | `P/site_operations/service.py:732`, `:199` | Confirmed |
| 8 | A supplier can FULFIL a line that is still PENDING, skipping the acceptance stock check (the delivery stock check still runs) | `respond_supplier_material_request` | Confirmed; intent unclear |
| 9 | Deleting a project deletes its purchase orders whatever their status, including fulfilled ones, which are the supplier's history. Supplier account deletion protects the same history | `purge_project`, `P/marketplace/project_links.py`; `P/accounts/deletion_blockers.py` | Confirmed |
| 10 | Unassigning a Site Engineer, or releasing a builder, leaves `project_supplier_assignments` ACTIVE. Material ordering checks only project and ACTIVE, so a later engineer inherits them, and a new builder's project keeps the old builder's suppliers | `unassign_engineer_from_project`, `release_award`, `P/marketplace/cart.py` `engineer_supplier_ids` | Confirmed |
| 11 | Labour and equipment requests need a supplier assignment made by the project's builder, so they are impossible on self-construction projects | `P/labour_supply/service.py` `active_labor_assignment`; `P/projects/supplier_service.py` | Confirmed; intent unclear |
| 12 | Anonymising a deleted account leaves `company_name`, `store_name`, `about`, `website`, portfolio and service areas. Company and store names default to the person's name. Partner bookings also keep the copied address | `P/accounts/account_deletion_service.py` `anonymise`; `P/identity/service.py` `add_role_profile` | Confirmed |
| 13 | A House Owner can delete their account while a Site Engineer works on their self-construction project: the shared-project check needs a builder | `P/projects/deletion_history.py` `shared_project_titles` | Confirmed |
| 14 | An engineer's application to an opportunity is stored only as a notification; duplicates are found by searching the notification text, so similar names or project titles can clash | `P/projects/team_repository.py:238` | Confirmed |
| 15 | Invitation codes are not tied to the phone or e-mail they were made for; any engineer with the code can join | `join_engineer_team` | Confirmed; intent unclear |
| 16 | A request can be sent to a suspended account, and nearby-project notices include suspended accounts: neither checks status | `send_project_request`; `P/projects/project_repository.py:90` | Risk |
| 17 | A builder's quotation may have no amount and still be accepted. The award amount is then 0, which `exact_amount` refuses to confirm, so the award waits until someone makes an offer | `send_project_request`, `award_agreed_amount`, `exact_amount` | Risk |
| 18 | Editing a project's requirement can change `construction_type` after a builder is assigned. Editing the budget does not re-split the escrow stages | `update_project_requirement` | Confirmed |
| 19 | If the requester is suspended, deleted or stops being a Site Engineer mid-job, they cannot open the Start Work code, so an ARRIVED booking cannot start, and ARRIVED cannot be cancelled or handed back | `partner/backend/app/auth/dependencies.py:139`; `ALLOWED_TRANSITIONS` | Risk |
| 20 | One open booking per requester and trade is checked only in code; two requests at once can both pass | `open_booking_for` (`R/bookings/repository.py:82`) | Risk |
| 21 | Moving the job pin updates `booking_destinations` only. Dispatch, retries and technician ranking keep using the original `bookings.service_latitude/longitude` | `R/tracking/repository.py:41`; `dispatch_service._ranked_candidates` | Confirmed; effect depends on when a move is allowed |

### 7.2 Unused, orphan or drifted

1. **No code uses:** `purchase_payments`, `purchase_gateway_events`, `purchase_payment_attempts`, `subscription_plan_prices`, `subscription_payments`, `builder_subscriptions`, `payment_webhook_events`, `subscription_coupons`, `subscription_coupon_redemptions`, `booking_payment_orders`, `booking_payment_transactions`, `booking_payment_receipts`, `cost_estimates`, `cctv_discovery_results`. The README describes the planned drop of the payment tables.
2. **Read but never written:** `project_reviews`. `users.rating` is also never written, yet builder and supplier ordering uses it.
3. **Never set:** `technicians.deleted_at` and status SUSPENDED; payout account statuses other than UNVERIFIED; `users.role = PROFESSIONAL`; `builder_profiles.signup_*`; most `account_deletion_requests` workflow columns (only DELETED / IN_APP is written). Partner has no admin API; `scripts/identity_review.py` is the only review tool.
4. **Drift:** `assistant_conversations.id` and `assistant_messages.id` have `server_default uuidv7()` in the models but not in migration 0011. The ORM sets the id, so only raw SQL inserts are affected.
5. **"Legacy" tables still in use:** `legacy_material_logs` is written on every fulfilment. `legacy_labour_logs` still blocks project deletion.
6. **Backup tables** `migration_0004_*` and `migration_0005_*` stay in the schema; the first holds personal names.
7. **Stale documents:** `docs/technical-architecture.md` and `README.md` step 5 still mention subscription seeds and payment jobs. `P/cctv/models.py` and `P/cctv/services/access.py` comments say there are no foreign keys to `projects` and `users`, but there are.

### 7.3 Missing constraints and indexes

| Where | Missing |
|---|---|
| `project_engineer_assignments` | No partial unique index for one ACTIVE engineer per project or per engineer (code uses row locks) |
| `site_daily_records` | No unique (project, engineer, day), though code treats it as unique |
| `project_requests` | No CHECK on status or type; no unique guard against duplicates (only owner-builder uses an advisory lock) |
| `bookings` | No unique index for one open booking per requester and trade |
| `project_reviews` | No unique (project, reviewer, reviewee); no CHECK on rating |
| `user_verification_reviews` | No partial unique index for one current decision per user |
| `projects`, `site_daily_records`, `project_*_assignments`, `team_*`, `messages`, `notifications`, `ads`, `weather_alerts`, `project_escrow_milestones` | Status or type columns have no CHECK |
| `purchase_orders.project_id` | Nullable, though every order needs a project in current code |
| `site_material_usages` | Nothing requires either a daily record or a project |
| `partner.sessions` | `replaced_by_session_id` has no FK (Professional's equivalent does) |
| `booking_payment_transactions`, `booking_payment_receipts` | `booking_id` has no FK |
| `technicians.phone` | Not unique |
| `uq_technicians__email` | Does not leave out deleted rows (Professional's does) |
| `cctv_discovery_results.project_id`, `booking_start_codes.consumed_by_technician_id` | FK without an index |
| Old rows | The scheduler jobs do not purge `user_sessions`, `partner.sessions`, verification codes or `notifications` |

### 7.4 Naming and duplication

- `contractor_id` in code and API is column `builder_id`. In the site-operations tables `builder_id` **holds the House Owner** on self-construction projects. Joining it as a builder is wrong for those rows.
- `labor` (code, API, stored text) against `labour` (tables).
- `users.country_code` stores a country name; catalog `country_code` stores "IN".
- Account columns vary: `user_id`, `*_user_id`, `builder_id`, `engineer_id`, `sender_id`.
- Status casing differs: lower case in requests, awards and projects; upper case elsewhere.
- Stored twice: listing and material names, project address on bookings, `project_supplier_assignments.builder_id`, `labour_requests` and `equipment_requests` party ids, `booking_destinations` and `bookings.service_latitude/longitude` (see 7.1 item 21).
- Lists kept as text: `permissions`, `documents`, `gallery`, `categories`, `service_locations`, `placements`.
- Stock balances: `supplier_listings` uses numeric(14,3) read as float; `project_material_stock` and usages use float.
- `handoff:create` exists in `permissions.py`, but the hand-off route checks `can_create_partner_handoff` instead: one rule in two places. No route uses `require_permission`.
- Carpenter, Electrician, Plumber and Painter appear twice: as Partner trades and as labour trades in `LABOR_TRADES`. They are unrelated.

### 7.5 Open questions

1. Do the live databases match these models and revisions? Not checked; no database was contacted.
2. The brief calls Partner a separate microservice. In code it shares one PostgreSQL database with cross-schema foreign keys. Is that the intended end state?
3. When will the payment tables be dropped, and are they empty in every environment?
4. Who is meant to write `project_reviews` and `users.rating`?
5. How should a project be marked completed?
6. How should a technician be suspended or deleted, and how do payouts work? No code path exists.
7. Should builders be able to book technicians, and should a booking belong to a project? Today neither is possible.
8. Items marked "intent unclear" in 7.1: may a supplier fulfil a pending line, should invitation codes be bound, and should self-construction projects have labour and equipment?
9. Is escrow meant to hold money? Today it is a split of the budget.
10. Not traced line by line: weather, camera recordings, messaging internals, assistant tools, support, content, and the frontends. Their tables are in the catalogue; their journeys are only summarised.
