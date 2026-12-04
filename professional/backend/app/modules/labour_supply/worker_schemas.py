"""Request bodies of the Worker Register, named allocation, worker-wise attendance,
disputes and overtime decisions. Trades use the one LABOR_TRADES list (canonical_trade)."""

import uuid
from datetime import time
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.modules.labour_supply.models import ACTIVITY_STATUSES, ATTENDANCE_STATUSES
from app.modules.labour_supply.schemas import MAX_WORKERS, OptionalText, Trade

Hours = Annotated[Decimal, Field(ge=0, le=24, max_digits=5, decimal_places=2)]
Quantity = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=3)]
FileAddress = Annotated[str, Field(min_length=1, max_length=500)]
# A day's supporting photographs: a handful, not an album.
MAX_PHOTOS = 6


def upper_choice(value: str | None, allowed: tuple[str, ...], field: str) -> str | None:
    if value is None:
        return None
    wanted = value.strip().upper().replace("-", "_").replace(" ", "_")
    if wanted not in allowed:
        raise ValueError(f"{field} must be one of {', '.join(allowed)}.")
    return wanted


class WorkerCreate(BaseModel):
    full_name: Annotated[str, Field(min_length=1, max_length=120)]
    trade: Trade
    phone: Annotated[str, Field(max_length=20)] | None = None
    photo_url: Annotated[str, Field(max_length=500)] | None = None
    skill_level: OptionalText = Field(default=None, max_length=20)
    experience_years: int | None = Field(default=None, ge=0, le=80)
    skills_note: OptionalText = Field(default=None, max_length=1000)

    @field_validator("full_name")
    @classmethod
    def _name(cls, value: str) -> str:
        cleaned = " ".join(value.split())
        if not cleaned:
            raise ValueError("Full name is required.")
        return cleaned


class WorkerUpdate(BaseModel):
    """Every field optional; `is_active` activates or deactivates the worker."""

    full_name: Annotated[str, Field(min_length=1, max_length=120)] | None = None
    trade: Trade | None = None
    phone: Annotated[str, Field(max_length=20)] | None = None
    photo_url: Annotated[str, Field(max_length=500)] | None = None
    skill_level: OptionalText = Field(default=None, max_length=20)
    experience_years: int | None = Field(default=None, ge=0, le=80)
    skills_note: OptionalText = Field(default=None, max_length=1000)
    is_active: bool | None = None


class WorkerAllocate(BaseModel):
    worker_ids: list[uuid.UUID] = Field(min_length=1, max_length=MAX_WORKERS)


class WorkerAttendanceEntry(BaseModel):
    worker_id: uuid.UUID
    status: str
    check_in: time | None = None
    check_out: time | None = None
    regular_hours: Hours = Decimal("0")
    overtime_hours: Hours = Decimal("0")
    activity: OptionalText = Field(default=None, max_length=1000)
    work_location: OptionalText = Field(default=None, max_length=160)
    planned_quantity: Quantity | None = None
    completed_quantity: Quantity | None = None
    activity_status: str | None = None
    photo_urls: list[FileAddress] = Field(default_factory=list, max_length=MAX_PHOTOS)

    @field_validator("status")
    @classmethod
    def _status(cls, value: str) -> str:
        return upper_choice(value, ATTENDANCE_STATUSES, "status") or ""

    @field_validator("activity_status")
    @classmethod
    def _activity_status(cls, value: str | None) -> str | None:
        return upper_choice(value, ACTIVITY_STATUSES, "activity_status")

    @model_validator(mode="after")
    def _a_day_that_adds_up(self) -> "WorkerAttendanceEntry":
        working = self.status in ("PRESENT", "HALF_DAY")
        if not working and (self.regular_hours or self.overtime_hours or self.check_in or self.check_out):
            raise ValueError("An absent worker or one on leave has no hours, times or overtime.")
        if self.check_in and self.check_out and self.check_out <= self.check_in:
            raise ValueError("Check-out must be after check-in.")
        if self.regular_hours + self.overtime_hours > 24:
            raise ValueError("Regular and overtime hours cannot exceed 24 in one day.")
        return self


class WorkerAttendancePut(BaseModel):
    """One date's sheet for an accepted request: one entry per worker."""

    entries: list[WorkerAttendanceEntry] = Field(min_length=1, max_length=MAX_WORKERS)

    @model_validator(mode="after")
    def _each_worker_once(self) -> "WorkerAttendancePut":
        ids = [entry.worker_id for entry in self.entries]
        if len(ids) != len(set(ids)):
            raise ValueError("Each worker can appear only once on a day's sheet.")
        return self


class DisputeCreate(BaseModel):
    reason: Annotated[str, Field(min_length=3, max_length=2000)]
    proposed_status: str | None = None
    proposed_overtime_hours: Hours | None = None

    @field_validator("proposed_status")
    @classmethod
    def _proposed_status(cls, value: str | None) -> str | None:
        return upper_choice(value, ATTENDANCE_STATUSES, "proposed_status")


class DisputeResolve(BaseModel):
    decision: Literal["ACCEPT", "REJECT"]
    note: OptionalText = Field(default=None, max_length=2000)


class OvertimeDecision(BaseModel):
    decision: Literal["APPROVE", "REJECT"]
    note: OptionalText = Field(default=None, max_length=2000)
