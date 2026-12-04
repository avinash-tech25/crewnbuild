"""Labour supply tables (technical-architecture.md section 10, domain Labour supply).

    labour_services             was labor_services (spelling); one trade a Labour Supplier
                                offers, with its worker capacity
    labour_requests             was labor_requests; contractor_id -> builder_id
    labour_attendance_records   was labor_daily_records
    labour_workers              a Labour Supplier's named workers (the Worker Register)
    labour_worker_allocations   which named workers serve an accepted request
    labour_worker_attendance    one worker's day on a project, kept by the Site Engineer
    labour_attendance_disputes  a supplier's dispute of one worker-day, with the original
    labour_attendance_audit     every change to a worker-day, who made it, before and after

Every key is a UUID. The Python attribute names stay the old ones (supplier_id,
contractor_id, labor_request_id, start_date, work_date ...) so the ported service and
the API keys are unchanged; the column names follow section 9 (*_user_id for accounts,
*_on for dates). Times are timestamptz read as naive UTC (NaiveUtcTimestamp).

Delete rules (9.3): a supplier's services go with the supplier account (CASCADE, as
before; accounts are soft-deleted); a request goes with its project and with the
supplier assignment it was made under (CASCADE, as the old tables had it: the project
delete is refused while a Site Engineer is assigned); a request keeps its supplier,
engineer and builder (RESTRICT: accounts are soft-deleted); attendance goes with its
request (CASCADE) and keeps who recorded it (RESTRICT).
"""

import uuid
from datetime import date, datetime, time
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    Time,
    UniqueConstraint,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database.base import Base, UuidPrimaryKeyMixin
from app.database.types import NaiveUtcTimestamp, naive_utc_now

LABOR_SUPPLIER_CATEGORY = "Labor Supplier"

# Stored as text so the list can grow without a migration.
LABOR_TRADES = (
    "Mason",
    "Carpenter",
    "Electrician",
    "Plumber",
    "Painter",
    "Welder",
    "Tile Worker",
    "Steel Fixer",
    "Shuttering",
    "HVAC",
    "Helper",
    "General Labour",
)

STATUS_PENDING = "PENDING"
STATUS_ACCEPTED = "ACCEPTED"
STATUS_REJECTED = "REJECTED"
STATUS_CANCELLED = "CANCELLED"
STATUS_COMPLETED = "COMPLETED"
LABOR_REQUEST_STATUSES = (STATUS_PENDING, STATUS_ACCEPTED, STATUS_REJECTED, STATUS_CANCELLED, STATUS_COMPLETED)

# A worker's day, as the Site Engineer records it.
ATTENDANCE_PRESENT = "PRESENT"
ATTENDANCE_ABSENT = "ABSENT"
ATTENDANCE_HALF_DAY = "HALF_DAY"
ATTENDANCE_LEAVE = "LEAVE"
ATTENDANCE_STATUSES = (ATTENDANCE_PRESENT, ATTENDANCE_ABSENT, ATTENDANCE_HALF_DAY, ATTENDANCE_LEAVE)
# The day's work item, as the Site Activity record names its statuses.
ACTIVITY_STATUSES = ("NOT_STARTED", "IN_PROGRESS", "COMPLETED", "ON_HOLD")
# Overtime is never approved by being recorded: NONE (no overtime), PENDING, then the
# project's builder APPROVES or REJECTS it.
OVERTIME_NONE = "NONE"
OVERTIME_PENDING = "PENDING"
OVERTIME_APPROVED = "APPROVED"
OVERTIME_REJECTED = "REJECTED"
OVERTIME_STATUSES = (OVERTIME_NONE, OVERTIME_PENDING, OVERTIME_APPROVED, OVERTIME_REJECTED)
DISPUTE_OPEN = "OPEN"
DISPUTE_ACCEPTED = "ACCEPTED"
DISPUTE_REJECTED = "REJECTED"
DISPUTE_STATUSES = (DISPUTE_OPEN, DISPUTE_ACCEPTED, DISPUTE_REJECTED)


def in_list(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(value) for value in values)})"


def created_at_column() -> Mapped[datetime]:
    return mapped_column(
        "created_at", NaiveUtcTimestamp, nullable=False, default=naive_utc_now, server_default=text("now()")
    )


def updated_at_column() -> Mapped[datetime]:
    return mapped_column(
        "updated_at",
        NaiveUtcTimestamp,
        nullable=False,
        default=naive_utc_now,
        onupdate=naive_utc_now,
        server_default=text("now()"),
    )


def account_fk(column: str, ondelete: str = "RESTRICT") -> Mapped[uuid.UUID]:
    return mapped_column(column, ForeignKey("users.id", ondelete=ondelete), nullable=False, index=True)


class LaborService(UuidPrimaryKeyMixin, Base):
    """One trade a Labour Supplier offers."""

    __tablename__ = "labour_services"
    __table_args__ = (
        UniqueConstraint("supplier_user_id", "trade"),
        CheckConstraint("worker_capacity >= 0", name="worker_capacity"),
    )

    supplier_id: Mapped[uuid.UUID] = account_fk("supplier_user_id", ondelete="CASCADE")
    trade: Mapped[str] = mapped_column(String(60), nullable=False)
    skill_level: Mapped[str | None] = mapped_column(String(20))
    worker_capacity: Mapped[int] = mapped_column(Integer, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created_at_column()
    updated_at: Mapped[datetime] = updated_at_column()


class LaborRequest(UuidPrimaryKeyMixin, Base):
    """A Site Engineer's request for workers of one trade; once ACCEPTED it is the
    project's labour assignment until COMPLETED."""

    __tablename__ = "labour_requests"
    __table_args__ = (
        CheckConstraint("status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED', 'COMPLETED')", name="status"),
        CheckConstraint("workers_required > 0", name="workers_required"),
        CheckConstraint(
            "workers_allocated IS NULL OR (workers_allocated > 0 AND workers_allocated <= workers_required)",
            name="workers_allocated",
        ),
        CheckConstraint(
            "status NOT IN ('ACCEPTED', 'COMPLETED') OR workers_allocated IS NOT NULL",
            name="allocated_when_accepted",
        ),
        CheckConstraint("ends_on IS NULL OR ends_on >= starts_on", name="dates"),
    )

    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    supplier_assignment_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("project_supplier_assignments.id", ondelete="CASCADE"), nullable=False, index=True
    )
    supplier_id: Mapped[uuid.UUID] = account_fk("supplier_user_id")
    engineer_id: Mapped[uuid.UUID] = account_fk("engineer_user_id")
    contractor_id: Mapped[uuid.UUID] = account_fk("builder_id")
    trade: Mapped[str] = mapped_column(String(60), nullable=False)
    workers_required: Mapped[int] = mapped_column(Integer, nullable=False)
    workers_allocated: Mapped[int | None] = mapped_column(Integer)
    start_date: Mapped[date] = mapped_column("starts_on", Date, nullable=False)
    end_date: Mapped[date | None] = mapped_column("ends_on", Date)
    work_description: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default=STATUS_PENDING, index=True)
    decision_note: Mapped[str | None] = mapped_column(Text)
    decided_at: Mapped[datetime | None] = mapped_column(NaiveUtcTimestamp)
    completed_at: Mapped[datetime | None] = mapped_column(NaiveUtcTimestamp)
    created_at: Mapped[datetime] = created_at_column()
    updated_at: Mapped[datetime] = updated_at_column()


class LaborDailyRecord(UuidPrimaryKeyMixin, Base):
    """One day's attendance (counts, not named workers) on an accepted request."""

    __tablename__ = "labour_attendance_records"
    __table_args__ = (
        UniqueConstraint("labour_request_id", "work_on"),
        CheckConstraint(
            "present_count >= 0 AND absent_count >= 0 AND half_day_count >= 0 AND overtime_workers >= 0",
            name="counts",
        ),
        CheckConstraint("overtime_hours >= 0", name="overtime_hours"),
    )

    labor_request_id: Mapped[uuid.UUID] = mapped_column(
        "labour_request_id", ForeignKey("labour_requests.id", ondelete="CASCADE"), nullable=False, index=True
    )
    work_date: Mapped[date] = mapped_column("work_on", Date, nullable=False)
    present_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    absent_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    half_day_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    overtime_workers: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    overtime_hours: Mapped[Decimal] = mapped_column(Numeric(6, 2), nullable=False, default=0)
    activity: Mapped[str | None] = mapped_column(String(255))
    notes: Mapped[str | None] = mapped_column(Text)
    recorded_by_id: Mapped[uuid.UUID] = account_fk("recorded_by_user_id")
    created_at: Mapped[datetime] = created_at_column()
    updated_at: Mapped[datetime] = updated_at_column()


class LabourWorker(UuidPrimaryKeyMixin, Base):
    """One named worker in a Labour Supplier's Worker Register. Deactivated, never
    deleted, so the attendance that names them stays whole."""

    __tablename__ = "labour_workers"
    __table_args__ = (
        UniqueConstraint("supplier_user_id", "worker_code"),
        CheckConstraint("experience_years IS NULL OR experience_years >= 0", name="experience_years"),
    )

    supplier_id: Mapped[uuid.UUID] = account_fk("supplier_user_id")
    # The Worker ID the supplier reads (LW-0001 ...), unique within the supplier.
    worker_code: Mapped[str] = mapped_column(String(20), nullable=False)
    full_name: Mapped[str] = mapped_column(String(120), nullable=False)
    phone: Mapped[str | None] = mapped_column(String(15))
    photo_url: Mapped[str | None] = mapped_column(String(500))
    # One of LABOR_TRADES.
    trade: Mapped[str] = mapped_column(String(60), nullable=False)
    skill_level: Mapped[str | None] = mapped_column(String(20))
    experience_years: Mapped[int | None] = mapped_column(Integer)
    skills_note: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    registered_on: Mapped[date] = mapped_column(Date, nullable=False)
    created_at: Mapped[datetime] = created_at_column()
    updated_at: Mapped[datetime] = updated_at_column()


class LabourWorkerAllocation(UuidPrimaryKeyMixin, Base):
    """A named worker serving one accepted request; released when taken off it."""

    __tablename__ = "labour_worker_allocations"
    __table_args__ = (UniqueConstraint("labour_request_id", "worker_id"),)

    labor_request_id: Mapped[uuid.UUID] = mapped_column(
        "labour_request_id", ForeignKey("labour_requests.id", ondelete="CASCADE"), nullable=False, index=True
    )
    worker_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("labour_workers.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    released_at: Mapped[datetime | None] = mapped_column(NaiveUtcTimestamp)
    created_at: Mapped[datetime] = created_at_column()


class LabourWorkerAttendance(UuidPrimaryKeyMixin, Base):
    """One worker's day on one project, recorded by the request's Site Engineer. One row
    per worker, project and date (no shifts). Overtime waits for the builder."""

    __tablename__ = "labour_worker_attendance"
    __table_args__ = (
        UniqueConstraint("worker_id", "project_id", "work_on"),
        CheckConstraint(in_list("status", ATTENDANCE_STATUSES), name="status"),
        CheckConstraint(in_list("overtime_status", OVERTIME_STATUSES), name="overtime_status"),
        CheckConstraint(
            f"activity_status IS NULL OR {in_list('activity_status', ACTIVITY_STATUSES)}", name="activity_status"
        ),
        CheckConstraint(
            "regular_hours >= 0 AND regular_hours <= 24 AND overtime_hours >= 0 AND overtime_hours <= 24",
            name="hours",
        ),
        CheckConstraint(
            "(planned_quantity IS NULL OR planned_quantity >= 0) "
            "AND (completed_quantity IS NULL OR completed_quantity >= 0)",
            name="quantities",
        ),
    )

    labor_request_id: Mapped[uuid.UUID] = mapped_column(
        "labour_request_id", ForeignKey("labour_requests.id", ondelete="CASCADE"), nullable=False, index=True
    )
    project_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    worker_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("labour_workers.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    work_date: Mapped[date] = mapped_column("work_on", Date, nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False)
    check_in: Mapped[time | None] = mapped_column(Time)
    check_out: Mapped[time | None] = mapped_column(Time)
    regular_hours: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False, default=0, server_default="0")
    overtime_hours: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False, default=0, server_default="0")
    overtime_status: Mapped[str] = mapped_column(
        String(10), nullable=False, default=OVERTIME_NONE, server_default=OVERTIME_NONE
    )
    overtime_decided_by_id: Mapped[uuid.UUID | None] = mapped_column(
        "overtime_decided_by_user_id", ForeignKey("users.id", ondelete="SET NULL")
    )
    overtime_decided_at: Mapped[datetime | None] = mapped_column(NaiveUtcTimestamp)
    overtime_note: Mapped[str | None] = mapped_column(Text)
    activity: Mapped[str | None] = mapped_column(Text)
    work_location: Mapped[str | None] = mapped_column(String(160))
    planned_quantity: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    completed_quantity: Mapped[Decimal | None] = mapped_column(Numeric(12, 3))
    activity_status: Mapped[str | None] = mapped_column(String(20))
    # Addresses /files/upload returned (the engineer's own uploads), in order.
    photo_urls: Mapped[list[str] | None] = mapped_column(JSONB)
    recorded_by_id: Mapped[uuid.UUID] = account_fk("recorded_by_user_id")
    created_at: Mapped[datetime] = created_at_column()
    updated_at: Mapped[datetime] = updated_at_column()


class LabourAttendanceDispute(UuidPrimaryKeyMixin, Base):
    """A supplier's dispute of one worker-day. `original_record` keeps the record as it
    was when the dispute was raised; at most one dispute per record is open."""

    __tablename__ = "labour_attendance_disputes"
    __table_args__ = (
        CheckConstraint(in_list("status", DISPUTE_STATUSES), name="status"),
        CheckConstraint(
            f"proposed_status IS NULL OR {in_list('proposed_status', ATTENDANCE_STATUSES)}", name="proposed_status"
        ),
        CheckConstraint(
            "proposed_overtime_hours IS NULL OR (proposed_overtime_hours >= 0 AND proposed_overtime_hours <= 24)",
            name="proposed_overtime_hours",
        ),
        Index(
            "uq_labour_attendance_disputes__open_attendance_id",
            "attendance_id",
            unique=True,
            postgresql_where=text("status = 'OPEN'"),
        ),
    )

    attendance_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("labour_worker_attendance.id", ondelete="CASCADE"), nullable=False, index=True
    )
    raised_by_id: Mapped[uuid.UUID] = account_fk("raised_by_user_id")
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    proposed_status: Mapped[str | None] = mapped_column(String(10))
    proposed_overtime_hours: Mapped[Decimal | None] = mapped_column(Numeric(5, 2))
    original_record: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default=DISPUTE_OPEN, server_default=DISPUTE_OPEN)
    resolution_note: Mapped[str | None] = mapped_column(Text)
    resolved_by_id: Mapped[uuid.UUID | None] = mapped_column(
        "resolved_by_user_id", ForeignKey("users.id", ondelete="SET NULL")
    )
    resolved_at: Mapped[datetime | None] = mapped_column(NaiveUtcTimestamp)
    created_at: Mapped[datetime] = created_at_column()


class LabourAttendanceAudit(UuidPrimaryKeyMixin, Base):
    """Every change to a worker-day: recorded, changed, disputed, dispute decided,
    overtime decided; the record before and after, and who did it."""

    __tablename__ = "labour_attendance_audit"

    attendance_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("labour_worker_attendance.id", ondelete="CASCADE"), nullable=False, index=True
    )
    action: Mapped[str] = mapped_column(String(30), nullable=False)
    actor_id: Mapped[uuid.UUID | None] = mapped_column("actor_user_id", ForeignKey("users.id", ondelete="SET NULL"))
    before: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    after: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = created_at_column()
