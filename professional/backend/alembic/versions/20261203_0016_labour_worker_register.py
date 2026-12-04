"""Labour Supplier Worker Register and worker-wise attendance
(app/modules/labour_supply/models.py).

    labour_workers              a Labour Supplier's named workers
    labour_worker_allocations   which named workers serve an accepted labour request
    labour_worker_attendance    one worker's day on a project, kept by the Site Engineer
    labour_attendance_disputes  a supplier's dispute of one worker-day, with the original
    labour_attendance_audit     every change to a worker-day: who, before and after

upgrade creates the five new, empty tables; no existing table, column or row is touched
(the aggregate labour_attendance_records stays as it is). downgrade drops them, and with
them every registered worker, named allocation, worker-day, dispute and audit entry;
nothing else is affected.
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

SCHEMA = "professional"
ATTENDANCE_STATUSES = "'PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE'"


def created_at() -> sa.Column:
    return sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)


def updated_at() -> sa.Column:
    return sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False)


def uuid_key() -> sa.Column:
    return sa.Column("id", sa.Uuid(), server_default=sa.text("uuidv7()"), nullable=False)


def user_fk(table: str, column: str, ondelete: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        [column], [f"{SCHEMA}.users.id"], name=op.f(f"fk_{table}__{column}__users"), ondelete=ondelete
    )


def index(table: str, column: str) -> None:
    op.create_index(op.f(f"ix_{table}__{column}"), table, [column], unique=False, schema=SCHEMA)


def upgrade() -> None:
    table = "labour_workers"
    op.create_table(
        table,
        sa.Column("supplier_user_id", sa.Uuid(), nullable=False),
        sa.Column("worker_code", sa.String(length=20), nullable=False),
        sa.Column("full_name", sa.String(length=120), nullable=False),
        sa.Column("phone", sa.String(length=15), nullable=True),
        sa.Column("photo_url", sa.String(length=500), nullable=True),
        sa.Column("trade", sa.String(length=60), nullable=False),
        sa.Column("skill_level", sa.String(length=20), nullable=True),
        sa.Column("experience_years", sa.Integer(), nullable=True),
        sa.Column("skills_note", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), server_default="true", nullable=False),
        sa.Column("registered_on", sa.Date(), nullable=False),
        created_at(),
        updated_at(),
        uuid_key(),
        sa.CheckConstraint(
            "experience_years IS NULL OR experience_years >= 0", name=op.f("ck_labour_workers__experience_years")
        ),
        user_fk(table, "supplier_user_id", "RESTRICT"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_labour_workers")),
        sa.UniqueConstraint(
            "supplier_user_id", "worker_code", name=op.f("uq_labour_workers__supplier_user_id_worker_code")
        ),
        schema=SCHEMA,
    )
    index(table, "supplier_user_id")

    table = "labour_worker_allocations"
    op.create_table(
        table,
        sa.Column("labour_request_id", sa.Uuid(), nullable=False),
        sa.Column("worker_id", sa.Uuid(), nullable=False),
        sa.Column("released_at", sa.DateTime(timezone=True), nullable=True),
        created_at(),
        uuid_key(),
        sa.ForeignKeyConstraint(
            ["labour_request_id"],
            [f"{SCHEMA}.labour_requests.id"],
            name=op.f("fk_labour_worker_allocations__labour_request_id__labour_requests"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["worker_id"],
            [f"{SCHEMA}.labour_workers.id"],
            name=op.f("fk_labour_worker_allocations__worker_id__labour_workers"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_labour_worker_allocations")),
        sa.UniqueConstraint(
            "labour_request_id", "worker_id", name=op.f("uq_labour_worker_allocations__labour_request_id_worker_id")
        ),
        schema=SCHEMA,
    )
    index(table, "labour_request_id")
    index(table, "worker_id")

    table = "labour_worker_attendance"
    op.create_table(
        table,
        sa.Column("labour_request_id", sa.Uuid(), nullable=False),
        sa.Column("project_id", sa.Uuid(), nullable=False),
        sa.Column("worker_id", sa.Uuid(), nullable=False),
        sa.Column("work_on", sa.Date(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("check_in", sa.Time(), nullable=True),
        sa.Column("check_out", sa.Time(), nullable=True),
        sa.Column("regular_hours", sa.Numeric(precision=5, scale=2), server_default="0", nullable=False),
        sa.Column("overtime_hours", sa.Numeric(precision=5, scale=2), server_default="0", nullable=False),
        sa.Column("overtime_status", sa.String(length=10), server_default="NONE", nullable=False),
        sa.Column("overtime_decided_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("overtime_decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("overtime_note", sa.Text(), nullable=True),
        sa.Column("activity", sa.Text(), nullable=True),
        sa.Column("work_location", sa.String(length=160), nullable=True),
        sa.Column("planned_quantity", sa.Numeric(precision=12, scale=3), nullable=True),
        sa.Column("completed_quantity", sa.Numeric(precision=12, scale=3), nullable=True),
        sa.Column("activity_status", sa.String(length=20), nullable=True),
        sa.Column("photo_urls", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("recorded_by_user_id", sa.Uuid(), nullable=False),
        created_at(),
        updated_at(),
        uuid_key(),
        sa.CheckConstraint(f"status IN ({ATTENDANCE_STATUSES})", name=op.f("ck_labour_worker_attendance__status")),
        sa.CheckConstraint(
            "overtime_status IN ('NONE', 'PENDING', 'APPROVED', 'REJECTED')",
            name=op.f("ck_labour_worker_attendance__overtime_status"),
        ),
        sa.CheckConstraint(
            "activity_status IS NULL OR activity_status IN ('NOT_STARTED', 'IN_PROGRESS', 'COMPLETED', 'ON_HOLD')",
            name=op.f("ck_labour_worker_attendance__activity_status"),
        ),
        sa.CheckConstraint(
            "regular_hours >= 0 AND regular_hours <= 24 AND overtime_hours >= 0 AND overtime_hours <= 24",
            name=op.f("ck_labour_worker_attendance__hours"),
        ),
        sa.CheckConstraint(
            "(planned_quantity IS NULL OR planned_quantity >= 0) "
            "AND (completed_quantity IS NULL OR completed_quantity >= 0)",
            name=op.f("ck_labour_worker_attendance__quantities"),
        ),
        sa.ForeignKeyConstraint(
            ["labour_request_id"],
            [f"{SCHEMA}.labour_requests.id"],
            name=op.f("fk_labour_worker_attendance__labour_request_id__labour_requests"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            [f"{SCHEMA}.projects.id"],
            name=op.f("fk_labour_worker_attendance__project_id__projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["worker_id"],
            [f"{SCHEMA}.labour_workers.id"],
            name=op.f("fk_labour_worker_attendance__worker_id__labour_workers"),
            ondelete="RESTRICT",
        ),
        user_fk(table, "overtime_decided_by_user_id", "SET NULL"),
        user_fk(table, "recorded_by_user_id", "RESTRICT"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_labour_worker_attendance")),
        sa.UniqueConstraint(
            "worker_id", "project_id", "work_on", name=op.f("uq_labour_worker_attendance__worker_id_project_id_work_on")
        ),
        schema=SCHEMA,
    )
    for column in ("labour_request_id", "project_id", "worker_id", "work_on", "recorded_by_user_id"):
        index(table, column)

    table = "labour_attendance_disputes"
    op.create_table(
        table,
        sa.Column("attendance_id", sa.Uuid(), nullable=False),
        sa.Column("raised_by_user_id", sa.Uuid(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("proposed_status", sa.String(length=10), nullable=True),
        sa.Column("proposed_overtime_hours", sa.Numeric(precision=5, scale=2), nullable=True),
        sa.Column("original_record", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("status", sa.String(length=10), server_default="OPEN", nullable=False),
        sa.Column("resolution_note", sa.Text(), nullable=True),
        sa.Column("resolved_by_user_id", sa.Uuid(), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        created_at(),
        uuid_key(),
        sa.CheckConstraint(
            "status IN ('OPEN', 'ACCEPTED', 'REJECTED')", name=op.f("ck_labour_attendance_disputes__status")
        ),
        sa.CheckConstraint(
            f"proposed_status IS NULL OR proposed_status IN ({ATTENDANCE_STATUSES})",
            name=op.f("ck_labour_attendance_disputes__proposed_status"),
        ),
        sa.CheckConstraint(
            "proposed_overtime_hours IS NULL OR (proposed_overtime_hours >= 0 AND proposed_overtime_hours <= 24)",
            name=op.f("ck_labour_attendance_disputes__proposed_overtime_hours"),
        ),
        sa.ForeignKeyConstraint(
            ["attendance_id"],
            [f"{SCHEMA}.labour_worker_attendance.id"],
            name=op.f("fk_labour_attendance_disputes__attendance_id__labour_worker_attendance"),
            ondelete="CASCADE",
        ),
        user_fk(table, "raised_by_user_id", "RESTRICT"),
        user_fk(table, "resolved_by_user_id", "SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_labour_attendance_disputes")),
        schema=SCHEMA,
    )
    index(table, "attendance_id")
    index(table, "raised_by_user_id")
    # At most one open dispute per worker-day.
    op.create_index(
        "uq_labour_attendance_disputes__open_attendance_id",
        table,
        ["attendance_id"],
        unique=True,
        schema=SCHEMA,
        postgresql_where=sa.text("status = 'OPEN'"),
    )

    table = "labour_attendance_audit"
    op.create_table(
        table,
        sa.Column("attendance_id", sa.Uuid(), nullable=False),
        sa.Column("action", sa.String(length=30), nullable=False),
        sa.Column("actor_user_id", sa.Uuid(), nullable=True),
        sa.Column("before", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("after", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        created_at(),
        uuid_key(),
        sa.ForeignKeyConstraint(
            ["attendance_id"],
            [f"{SCHEMA}.labour_worker_attendance.id"],
            name=op.f("fk_labour_attendance_audit__attendance_id__labour_worker_attendance"),
            ondelete="CASCADE",
        ),
        user_fk(table, "actor_user_id", "SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_labour_attendance_audit")),
        schema=SCHEMA,
    )
    index(table, "attendance_id")


def downgrade() -> None:
    # Removes every registered worker, named allocation, worker-day, dispute and audit
    # entry; the indexes and constraints go with their tables. Dependants first.
    for table in (
        "labour_attendance_audit",
        "labour_attendance_disputes",
        "labour_worker_attendance",
        "labour_worker_allocations",
        "labour_workers",
    ):
        op.drop_table(table, schema=SCHEMA)
