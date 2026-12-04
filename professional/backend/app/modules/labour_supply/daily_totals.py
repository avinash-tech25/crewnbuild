"""A labour request's daily totals: the one calculation every daily-attendance answer
uses (the request's Site Engineer, the project's builder and the Labour Supplier).

* Once a request has a named worker (an allocation, released or not) or a worker-wise
  day, it is worker-managed: a day's totals come from its worker-wise rows only. The
  stored day record (labour_attendance_records) keeps the activity and notes and a cached
  copy of the counts; that copy is never read back for a worker-wise day.
* A day recorded as counts before any worker was named (a count-only day) is answered as
  it was stored, and is never turned into worker-wise rows. If the engineer later records
  worker-wise rows for that date (back-filling), those rows decide its totals; the stored
  counts stay as recorded and are answered apart, as `count_history`.
* Effective labour days: PRESENT 1, HALF_DAY 0.5, ABSENT 0, LEAVE 0. The status counts
  stay separate: workers marked present are not labour days.
* A worker-wise row counts only while the worker serves the request on that date: named
  on it (before or after the date: back-filling inside the request period is allowed)
  and not released before the date. An unmarked worker is never counted as absent.
"""

import uuid
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy.orm import Session

from app.core.local_time import local_iso
from app.modules.labour_supply.models import (
    ATTENDANCE_ABSENT,
    ATTENDANCE_HALF_DAY,
    ATTENDANCE_LEAVE,
    ATTENDANCE_PRESENT,
    LaborDailyRecord,
    LaborRequest,
    LabourWorkerAllocation,
    LabourWorkerAttendance,
)
from app.modules.labour_supply.repository import LaborSupplyRepository
from app.modules.labour_supply.worker_repository import WorkerRepository

SOURCE_WORKERS = "WORKERS"
SOURCE_COUNTS = "COUNTS"
LABOUR_DAY_WEIGHTS = {
    ATTENDANCE_PRESENT: Decimal("1"),
    ATTENDANCE_HALF_DAY: Decimal("0.5"),
    ATTENDANCE_ABSENT: Decimal("0"),
    ATTENDANCE_LEAVE: Decimal("0"),
}
COUNT_FIELDS = ("present_count", "absent_count", "half_day_count", "overtime_workers", "overtime_hours")


def released_on(allocation: LabourWorkerAllocation) -> date | None:
    """The local date the worker was released from the request (None while serving)."""
    if allocation.released_at is None:
        return None
    return date.fromisoformat((local_iso(allocation.released_at) or "")[:10])


def serves_on(allocation: LabourWorkerAllocation, work_date: date) -> bool:
    """Released workers serve up to and including their release date, not after it."""
    released = released_on(allocation)
    return released is None or work_date <= released


def labour_days(present: int, half_day: int) -> float:
    return float(LABOUR_DAY_WEIGHTS[ATTENDANCE_PRESENT] * present + LABOUR_DAY_WEIGHTS[ATTENDANCE_HALF_DAY] * half_day)


def has_counts(record: LaborDailyRecord | None) -> bool:
    """Whether a stored day record holds counts (not only activity or notes)."""
    if record is None:
        return False
    counts = (record.present_count, record.absent_count, record.half_day_count, record.overtime_workers)
    return any(counts) or bool(record.overtime_hours)


@dataclass
class RequestDays:
    """Everything a request's daily totals are calculated from, read once."""

    request: LaborRequest
    allocations: dict[uuid.UUID, LabourWorkerAllocation]
    rows_by_date: dict[date, list[LabourWorkerAttendance]]
    records_by_date: dict[date, LaborDailyRecord] = field(default_factory=dict)

    @property
    def worker_managed(self) -> bool:
        return bool(self.allocations) or bool(self.rows_by_date)

    def workers_on(self, work_date: date) -> int:
        """Named workers serving the request on that date."""
        return sum(1 for allocation in self.allocations.values() if serves_on(allocation, work_date))

    def counted_rows(self, work_date: date) -> list[LabourWorkerAttendance]:
        return [
            row
            for row in self.rows_by_date.get(work_date, [])
            if row.worker_id in self.allocations and serves_on(self.allocations[row.worker_id], work_date)
        ]

    def worker_counts(self, work_date: date) -> dict[str, Any]:
        """The day's totals from its worker-wise rows."""
        rows = self.counted_rows(work_date)
        by_status = dict.fromkeys(LABOUR_DAY_WEIGHTS, 0)
        overtime_workers = 0
        overtime_hours = Decimal("0")
        for row in rows:
            by_status[row.status] += 1
            if row.overtime_hours and row.overtime_hours > 0:
                overtime_workers += 1
                overtime_hours += row.overtime_hours
        return {
            "present_count": by_status[ATTENDANCE_PRESENT],
            "absent_count": by_status[ATTENDANCE_ABSENT],
            "half_day_count": by_status[ATTENDANCE_HALF_DAY],
            "leave_count": by_status[ATTENDANCE_LEAVE],
            "overtime_workers": overtime_workers,
            "overtime_hours": overtime_hours,
            "workers_marked": len(rows),
        }

    def cached_counts(self, work_date: date) -> dict[str, Any]:
        """The counts the stored day record caches for a worker-wise day (it has no Leave
        column, so leave is kept with the absent)."""
        counts = self.worker_counts(work_date)
        return {
            "present_count": counts["present_count"],
            "absent_count": counts["absent_count"] + counts["leave_count"],
            "half_day_count": counts["half_day_count"],
            "overtime_workers": counts["overtime_workers"],
            "overtime_hours": counts["overtime_hours"],
        }

    def keeps_count_history(self, work_date: date) -> bool:
        """Whether the stored record's counts are a count-only record made before this
        date had any worker-wise row (rather than the cache of those rows). They are
        history: kept as recorded, never overwritten by the cache or the notes form.
        Worker-wise rows recorded for the date later (back-filling) still decide its
        totals. The stored record's created_at never changes once written, and the cache
        record of a worker-wise day is created after that day's first row."""
        record = self.records_by_date.get(work_date)
        if not has_counts(record):
            return False
        rows = self.rows_by_date.get(work_date)
        return not rows or record.created_at < min(row.created_at for row in rows)  # type: ignore[union-attr]

    def stored_counts(self, work_date: date) -> dict[str, Any]:
        record = self.records_by_date.get(work_date)
        if record is None:
            return dict.fromkeys(COUNT_FIELDS, 0)
        return {name: getattr(record, name) for name in COUNT_FIELDS}

    def counts_to_store(self, work_date: date) -> dict[str, Any]:
        """What the stored record's count columns hold after a write for this date: the
        history as recorded, else the cache of the worker-wise rows, else what is stored."""
        if self.keeps_count_history(work_date) or work_date not in self.rows_by_date:
            return self.stored_counts(work_date)
        return self.cached_counts(work_date)

    def payload(self, work_date: date) -> dict[str, Any]:
        record = self.records_by_date.get(work_date)
        base = {
            "id": record.id if record else None,
            "labor_request_id": self.request.id,
            "work_date": work_date,
            "activity": record.activity if record else None,
            "notes": record.notes if record else None,
            "recorded_by_id": record.recorded_by_id if record else None,
            "created_at": local_iso(record.created_at) if record else None,
            "updated_at": local_iso(record.updated_at) if record else None,
            "count_history": None,
        }
        if work_date in self.rows_by_date:
            counts = self.worker_counts(work_date)
            marked = counts["workers_marked"]
            return {
                **base,
                **counts,
                "overtime_hours": float(counts["overtime_hours"]),
                "labour_days": labour_days(counts["present_count"], counts["half_day_count"]),
                "workers_on_day": self.workers_on(work_date),
                "counts_source": SOURCE_WORKERS if marked else None,
                # A count-only record made before the worker-wise rows: kept, shown apart.
                "count_history": (
                    {
                        **{name: getattr(record, name) for name in COUNT_FIELDS},
                        "overtime_hours": float(record.overtime_hours or 0),
                        "labour_days": labour_days(record.present_count, record.half_day_count),
                    }
                    if record is not None and self.keeps_count_history(work_date)
                    else None
                ),
            }
        if record is not None and has_counts(record):
            return {
                **base,
                "present_count": record.present_count,
                "absent_count": record.absent_count,
                "half_day_count": record.half_day_count,
                "leave_count": None,  # a count-only day has no Leave column
                "overtime_workers": record.overtime_workers,
                "overtime_hours": float(record.overtime_hours or 0),
                "labour_days": labour_days(record.present_count, record.half_day_count),
                "workers_marked": record.present_count + record.absent_count + record.half_day_count,
                "workers_on_day": None,
                "counts_source": SOURCE_COUNTS,
            }
        # Nothing recorded (at most an activity or a note): no totals, not zeros.
        return {
            **base,
            "present_count": 0,
            "absent_count": 0,
            "half_day_count": 0,
            "leave_count": 0,
            "overtime_workers": 0,
            "overtime_hours": 0.0,
            "labour_days": 0.0,
            "workers_marked": 0,
            "workers_on_day": self.workers_on(work_date) if self.worker_managed else None,
            "counts_source": None,
        }

    def payloads(self) -> list[dict[str, Any]]:
        """Every day with a stored record or a worker-wise row, newest first."""
        dates = sorted(set(self.records_by_date) | set(self.rows_by_date), reverse=True)
        return [self.payload(work_date) for work_date in dates]


def load_request_days(database: Session, request: LaborRequest) -> RequestDays:
    workers = WorkerRepository(database)
    allocations = {
        allocation.worker_id: allocation
        for allocation in workers.request_allocations(request.id, include_released=True)
    }
    rows_by_date: dict[date, list[LabourWorkerAttendance]] = {}
    for row in workers.request_attendance(request.id, None):
        rows_by_date.setdefault(row.work_date, []).append(row)
    records = {record.work_date: record for record in LaborSupplyRepository(database).list_daily_records(request.id)}
    return RequestDays(request=request, allocations=allocations, rows_by_date=rows_by_date, records_by_date=records)
