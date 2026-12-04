"""Worker-wise attendance, the supplier's read-only monitoring, disputes, overtime
approval and the attendance audit.

Who may do what (the existing roles; nothing new in the permission map):
  * the request's Site Engineer records each named worker's day (one row per worker,
    project and date: there are no shifts) on an ACCEPTED request, inside its period,
    never in the future and never after the worker's release. The worker-wise rows are
    the source of the day's totals (daily_totals.py); saving refreshes the cached copy in
    labour_attendance_records, where Leave is kept with the absent (no Leave column);
  * the Labour Supplier reads its own workers' days, summaries and monthly reports, and
    may raise a dispute; it can never write a day or decide overtime;
  * a dispute keeps the record as it was raised; the request's Site Engineer or the
    project's builder accepts it (applying what the supplier proposed) or rejects it;
  * overtime is PENDING once recorded and only the project's builder approves or
    rejects it; a later change to the overtime hours puts it back to PENDING;
  * every change to a worker-day is written to the audit trail, before and after.
"""

import calendar
import uuid
from datetime import date
from decimal import Decimal
from typing import Any

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.local_time import local_iso, local_today
from app.database.types import naive_utc_now
from app.modules.files.file_ownership import own_file_url
from app.modules.identity.models import ROLE_BUILDER, ROLE_ENGINEER, User
from app.modules.labour_supply.daily_totals import load_request_days, released_on, serves_on
from app.modules.labour_supply.models import (
    ATTENDANCE_ABSENT,
    ATTENDANCE_LEAVE,
    ATTENDANCE_STATUSES,
    DISPUTE_ACCEPTED,
    DISPUTE_OPEN,
    DISPUTE_REJECTED,
    DISPUTE_STATUSES,
    LABOR_TRADES,
    OVERTIME_APPROVED,
    OVERTIME_NONE,
    OVERTIME_PENDING,
    OVERTIME_REJECTED,
    OVERTIME_STATUSES,
    STATUS_ACCEPTED,
    LaborRequest,
    LabourAttendanceAudit,
    LabourAttendanceDispute,
    LabourWorkerAttendance,
)
from app.modules.labour_supply.repository import LaborSupplyRepository
from app.modules.labour_supply.service import LaborSupplyService, ensure_labor_supplier
from app.modules.labour_supply.worker_repository import WorkerRepository
from app.modules.labour_supply.worker_schemas import (
    DisputeCreate,
    DisputeResolve,
    OvertimeDecision,
    WorkerAttendanceEntry,
    WorkerAttendancePut,
)
from app.modules.marketplace.order_service import supplier_store_name
from app.modules.messaging.live_events import queue_live_hint
from app.modules.projects.access import engineer_has_project_access, ensure_contractor_project_access, ensure_role
from app.modules.projects.notices import create_request_notification

ATTENDANCE_NOT_FOUND = "Attendance record not found"
DISPUTE_NOT_FOUND = "Dispute not found"
NOT_WORKING = (ATTENDANCE_ABSENT, ATTENDANCE_LEAVE)
# The fields of a worker-day a change, a dispute or the audit compares.
RECORD_FIELDS = (
    "status",
    "check_in",
    "check_out",
    "regular_hours",
    "overtime_hours",
    "overtime_status",
    "activity",
    "work_location",
    "planned_quantity",
    "completed_quantity",
    "activity_status",
    "photo_urls",
)


def plain(value: Any) -> Any:
    """A value as JSON keeps it (times, dates and decimals as text)."""
    if value is None or isinstance(value, (str, int, bool, list)):
        return value
    if isinstance(value, Decimal):
        return format(value.normalize(), "f")
    return value.isoformat()


def snapshot(record: LabourWorkerAttendance) -> dict[str, Any]:
    return {field: plain(getattr(record, field)) for field in RECORD_FIELDS}


def without_decision(record: dict[str, Any] | None) -> dict[str, Any]:
    """A snapshot without the builder's overtime decision, which a dispute does not
    contest: deciding overtime meanwhile does not make the proposal stale."""
    return {field: value for field, value in (record or {}).items() if field != "overtime_status"}


def number(value: Decimal | None) -> float | None:
    return None if value is None else float(value)


def attendance_payloads(database: Session, rows: list[LabourWorkerAttendance]) -> list[dict[str, Any]]:
    """Worker-days as the API returns them, with names read once for the whole list."""
    if not rows:
        return []
    workers = WorkerRepository(database)
    labour = LaborSupplyRepository(database)
    worker_rows = workers.workers_by_id(list({row.worker_id for row in rows}))
    requests: dict[uuid.UUID, LaborRequest | None] = {}
    titles: dict[uuid.UUID, str | None] = {}
    people: dict[uuid.UUID, User | None] = {}
    open_disputes = {
        dispute.attendance_id: dispute
        for dispute in workers.disputes_for([row.id for row in rows])
        if dispute.status == DISPUTE_OPEN
    }

    def person(user_id: uuid.UUID | None) -> User | None:
        if user_id is None:
            return None
        if user_id not in people:
            people[user_id] = labour.get_user(user_id)
        return people[user_id]

    payloads = []
    for row in rows:
        if row.labor_request_id not in requests:
            requests[row.labor_request_id] = labour.get(row.labor_request_id)
        request = requests[row.labor_request_id]
        if row.project_id not in titles:
            project = labour.get_project(row.project_id)
            titles[row.project_id] = project.title if project else None
        worker = worker_rows.get(row.worker_id)
        supplier = person(worker.supplier_id) if worker else None
        recorder = person(row.recorded_by_id)
        decider = person(row.overtime_decided_by_id)
        dispute = open_disputes.get(row.id)
        payloads.append(
            {
                "id": row.id,
                "labor_request_id": row.labor_request_id,
                "project_id": row.project_id,
                "project_title": titles[row.project_id],
                "work_date": row.work_date,
                "worker_id": row.worker_id,
                "worker_code": worker.worker_code if worker else None,
                "worker_name": worker.full_name if worker else None,
                "worker_active": worker.is_active if worker else None,
                "trade": worker.trade if worker else (request.trade if request else None),
                "supplier_id": worker.supplier_id if worker else None,
                "supplier_name": supplier_store_name(supplier) if supplier else None,
                "status": row.status,
                "check_in": plain(row.check_in),
                "check_out": plain(row.check_out),
                "regular_hours": float(row.regular_hours or 0),
                "overtime_hours": float(row.overtime_hours or 0),
                "overtime_status": row.overtime_status,
                "overtime_decided_by_name": decider.name if decider else None,
                "overtime_decided_at": local_iso(row.overtime_decided_at),
                "overtime_note": row.overtime_note,
                "activity": row.activity,
                "work_location": row.work_location,
                "planned_quantity": number(row.planned_quantity),
                "completed_quantity": number(row.completed_quantity),
                "activity_status": row.activity_status,
                "photo_urls": list(row.photo_urls or []),
                "recorded_by_id": row.recorded_by_id,
                "recorded_by_name": recorder.name if recorder else None,
                "open_dispute_id": dispute.id if dispute else None,
                "created_at": local_iso(row.created_at),
                "updated_at": local_iso(row.updated_at),
            }
        )
    return payloads


def dispute_payload(database: Session, dispute: LabourAttendanceDispute) -> dict[str, Any]:
    workers = WorkerRepository(database)
    labour = LaborSupplyRepository(database)
    record = workers.get_attendance(dispute.attendance_id)
    worker = workers.get_worker(record.worker_id) if record else None
    raiser = labour.get_user(dispute.raised_by_id)
    resolver = labour.get_user(dispute.resolved_by_id) if dispute.resolved_by_id else None
    project = labour.get_project(record.project_id) if record else None
    return {
        "id": dispute.id,
        "attendance_id": dispute.attendance_id,
        "labor_request_id": record.labor_request_id if record else None,
        "project_id": record.project_id if record else None,
        "project_title": project.title if project else None,
        "work_date": record.work_date if record else None,
        "worker_id": worker.id if worker else None,
        "worker_code": worker.worker_code if worker else None,
        "worker_name": worker.full_name if worker else None,
        "reason": dispute.reason,
        "proposed_status": dispute.proposed_status,
        "proposed_overtime_hours": number(dispute.proposed_overtime_hours),
        "original_record": dispute.original_record,
        "current_record": snapshot(record) if record else None,
        "status": dispute.status,
        "raised_by_name": supplier_store_name(raiser) if raiser else None,
        "resolution_note": dispute.resolution_note,
        "resolved_by_name": resolver.name if resolver else None,
        "resolved_at": local_iso(dispute.resolved_at),
        "created_at": local_iso(dispute.created_at),
    }


def month_bounds(month: str) -> tuple[date, date]:
    """'2026-12' -> (2026-12-01, 2026-12-31); a 400 for anything else."""
    try:
        year, number_ = (int(part) for part in month.split("-"))
        first = date(year, number_, 1)
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="month must be YYYY-MM.") from None
    return first, date(year, number_, calendar.monthrange(year, number_)[1])


def status_counts(rows: list[LabourWorkerAttendance]) -> dict[str, Any]:
    counts: dict[str, Any] = {status.lower(): 0 for status in ATTENDANCE_STATUSES}
    overtime = {status.lower(): 0.0 for status in OVERTIME_STATUSES if status != OVERTIME_NONE}
    for row in rows:
        counts[row.status.lower()] += 1
        if row.overtime_hours and row.overtime_status != OVERTIME_NONE:
            overtime[row.overtime_status.lower()] += float(row.overtime_hours)
    counts["days_recorded"] = len(rows)
    counts["overtime_hours"] = round(sum(overtime.values()), 2)
    counts["overtime_hours_by_status"] = {key: round(value, 2) for key, value in overtime.items()}
    return counts


class AttendanceService:
    def __init__(self, database: Session) -> None:
        self.database = database
        self.workers = WorkerRepository(database)
        self.labour = LaborSupplyRepository(database)
        self.requests = LaborSupplyService(database)

    # ---- helpers ----

    def audit(
        self,
        record: LabourWorkerAttendance,
        action: str,
        user: User,
        before: dict[str, Any] | None,
        after: dict[str, Any] | None,
        note: str | None = None,
    ) -> None:
        self.database.add(
            LabourAttendanceAudit(
                attendance_id=record.id, action=action, actor_id=user.id, before=before, after=after, note=note
            )
        )

    def refresh_aggregate(self, request: LaborRequest, work_date: date, user: User) -> None:
        """The day's stored record caches the worker-wise totals (daily_totals.py, the one
        calculation); its activity and notes, which the sheet does not hold, are kept. The
        cache is never read back for a worker-wise day. A count-only record made before the
        date had worker-wise rows is history and is left exactly as it was recorded."""
        self.database.flush()
        days = load_request_days(self.database, request)
        if days.keeps_count_history(work_date):
            return
        existing = days.records_by_date.get(work_date)
        self.labour.upsert_daily_record(
            request.id,
            work_date,
            user.id,
            {
                **days.counts_to_store(work_date),
                "activity": existing.activity if existing else None,
                "notes": existing.notes if existing else None,
            },
            naive_utc_now(),
        )

    def day_problem(self, record: LabourWorkerAttendance, request: LaborRequest) -> str | None:
        """What the worker-wise sheet would refuse about this day as it now stands: the
        same rules (WorkerAttendanceEntry) and the worker's release date."""
        allocation = self.workers.allocation(request.id, record.worker_id)
        if allocation is None or not serves_on(allocation, record.work_date):
            return "The worker was released from this request before this date."
        try:
            WorkerAttendanceEntry(
                worker_id=record.worker_id,
                status=record.status,
                check_in=record.check_in,
                check_out=record.check_out,
                regular_hours=record.regular_hours,
                overtime_hours=record.overtime_hours,
            )
        except ValidationError as error:
            return "; ".join(str(item["msg"]).removeprefix("Value error, ") for item in error.errors())
        return None

    @staticmethod
    def proposal_problem(record: LabourWorkerAttendance, payload: DisputeCreate) -> str | None:
        """A dispute proposes only a day the sheet itself would accept."""
        status = payload.proposed_status or record.status
        overtime = (
            payload.proposed_overtime_hours if payload.proposed_overtime_hours is not None else record.overtime_hours
        )
        if status in NOT_WORKING:
            if payload.proposed_overtime_hours:
                return "An absent worker or one on leave has no overtime."
            return None
        if Decimal(record.regular_hours or 0) + Decimal(overtime or 0) > 24:
            return "Regular and overtime hours cannot exceed 24 in one day."
        return None

    def record_with_request(self, attendance_id: uuid.UUID, lock: bool) -> tuple[LabourWorkerAttendance, LaborRequest]:
        record = self.workers.lock_attendance(attendance_id) if lock else self.workers.get_attendance(attendance_id)
        request = self.labour.get(record.labor_request_id) if record else None
        if record is None or request is None:
            raise HTTPException(status_code=404, detail=ATTENDANCE_NOT_FOUND)
        return record, request

    def is_request_engineer(self, request: LaborRequest, user: User) -> bool:
        return (
            user.role == ROLE_ENGINEER
            and request.engineer_id == user.id
            and engineer_has_project_access(self.database, request.project_id, user.id)
        )

    def is_project_builder(self, project_id: uuid.UUID, user: User) -> bool:
        if user.role != ROLE_BUILDER:
            return False
        try:
            ensure_contractor_project_access(self.database, project_id, user)
        except HTTPException:
            return False
        return True

    def ensure_may_read(self, record: LabourWorkerAttendance, request: LaborRequest, user: User) -> None:
        """The request's engineer, the project's builder, or the worker's own supplier;
        anyone else is answered as if the record did not exist."""
        if self.is_request_engineer(request, user) or self.is_project_builder(record.project_id, user):
            return
        worker = self.workers.get_worker(record.worker_id)
        if worker and worker.supplier_id == user.id:
            ensure_labor_supplier(user)
            return
        raise HTTPException(status_code=404, detail=ATTENDANCE_NOT_FOUND)

    def apply(self, record: LabourWorkerAttendance, values: dict[str, Any]) -> None:
        """Set the given fields; overtime hours that change go back to PENDING (or NONE)."""
        new_overtime = values.get("overtime_hours", record.overtime_hours)
        overtime_changed = Decimal(new_overtime or 0) != Decimal(record.overtime_hours or 0)
        for field, value in values.items():
            setattr(record, field, value)
        if record.status in NOT_WORKING:
            record.regular_hours = Decimal("0")
            record.overtime_hours = Decimal("0")
            record.check_in = None
            record.check_out = None
            overtime_changed = overtime_changed or record.overtime_status != OVERTIME_NONE
        if overtime_changed or record.overtime_status is None:
            record.overtime_status = OVERTIME_PENDING if record.overtime_hours else OVERTIME_NONE
            record.overtime_decided_by_id = None
            record.overtime_decided_at = None
            record.overtime_note = None
        record.updated_at = naive_utc_now()

    # ---- the Site Engineer's sheet ----

    def sheet(self, request_id: uuid.UUID, work_date: date | None, user: User) -> list[dict[str, Any]]:
        """A request's worker-days (one date, or every date): its engineer, its supplier
        or the project's builder."""
        row = self.requests.readable_request(request_id, user)
        return attendance_payloads(self.database, self.workers.request_attendance(row.id, work_date))

    def put_sheet(
        self, request_id: uuid.UUID, work_date: date, payload: WorkerAttendancePut, user: User
    ) -> list[dict[str, Any]]:
        ensure_role(user, "ENGINEER")
        row = self.requests.engineer_request(request_id, user, lock=True)
        if row.status != STATUS_ACCEPTED:
            raise HTTPException(
                status_code=409, detail="Attendance can only be kept for an accepted, not yet completed labour request."
            )
        if work_date < row.start_date:
            raise HTTPException(status_code=400, detail="This date is before the request's start date.")
        if row.end_date and work_date > row.end_date:
            raise HTTPException(status_code=400, detail="This date is after the request's end date.")
        if work_date > local_today():
            raise HTTPException(status_code=400, detail="Attendance cannot be recorded for a future date.")
        days = load_request_days(self.database, row)
        for entry in payload.entries:
            allocation = days.allocations.get(entry.worker_id)
            if allocation is None:
                raise HTTPException(status_code=409, detail="Every worker on the sheet must be named on this request.")
            # Back-filling inside the request period is allowed; after a release it is not.
            if not serves_on(allocation, work_date):
                worker = self.workers.get_worker(entry.worker_id)
                raise HTTPException(
                    status_code=409,
                    detail=f"{worker.full_name if worker else 'This worker'} was released from this request on "
                    f"{released_on(allocation)}; their attendance cannot be recorded after that date.",
                )
        for entry in payload.entries:
            self.save_entry(row, work_date, entry, user)
        self.refresh_aggregate(row, work_date, user)
        queue_live_hint(self.database, row.supplier_id)
        try:
            self.database.commit()
        except IntegrityError:
            self.database.rollback()
            raise HTTPException(
                status_code=409, detail="This worker's day was just recorded; reload and try again."
            ) from None
        return self.sheet(row.id, work_date, user)

    def save_entry(self, row: LaborRequest, work_date: date, entry: WorkerAttendanceEntry, user: User) -> None:
        photos = [
            own_file_url(self.database, user, url, field="photo_urls", allow_empty=False) for url in entry.photo_urls
        ]
        values = {
            **entry.model_dump(exclude={"worker_id", "photo_urls"}),
            "photo_urls": photos,
            "recorded_by_id": user.id,
        }
        record = self.workers.attendance_for_day(entry.worker_id, row.project_id, work_date)
        if record is not None and record.labor_request_id != row.id:
            raise HTTPException(
                status_code=409, detail="This worker's day on this project is already recorded under another request."
            )
        if record is None:
            record = LabourWorkerAttendance(
                labor_request_id=row.id,
                project_id=row.project_id,
                worker_id=entry.worker_id,
                work_date=work_date,
                overtime_status=OVERTIME_NONE,
                overtime_hours=Decimal("0"),
            )
            self.database.add(record)
            self.apply(record, values)
            self.database.flush()
            self.audit(record, "CREATED", user, None, snapshot(record))
            return
        before = snapshot(record)
        self.apply(record, values)
        after = snapshot(record)
        if after != before:
            # A day under an open dispute stays as the dispute was raised on it until the
            # dispute is decided: accepting it later must not overwrite a newer edit.
            if self.workers.open_dispute(record.id):
                worker = self.workers.get_worker(record.worker_id)
                self.database.rollback()
                raise HTTPException(
                    status_code=409,
                    detail=f"{worker.full_name if worker else 'This worker'}'s attendance on {work_date.isoformat()} "
                    "has an open dispute. Accept or reject the dispute before changing this day.",
                )
            self.audit(record, "UPDATED", user, before, after)

    # ---- the supplier's monitoring (read-only) ----

    def supplier_attendance(self, user: User, filters: dict[str, Any]) -> list[dict[str, Any]]:
        ensure_labor_supplier(user)
        if filters.get("status"):
            wanted = filters["status"].strip().upper()
            if wanted not in ATTENDANCE_STATUSES:
                raise HTTPException(status_code=400, detail=f"status must be one of {', '.join(ATTENDANCE_STATUSES)}.")
            filters["status"] = wanted
        if filters.get("trade"):
            trade = next(
                (item for item in LABOR_TRADES if item.casefold() == filters["trade"].strip().casefold()), None
            )
            if trade is None:
                raise HTTPException(status_code=400, detail="Unknown trade.")
            filters["trade"] = trade
        return attendance_payloads(self.database, self.workers.supplier_attendance(user.id, filters))

    def supplier_summary(self, user: User, date_from: date, date_to: date) -> dict[str, Any]:
        """Status counts, overtime, trade-wise and project-wise figures for a period."""
        ensure_labor_supplier(user)
        if date_to < date_from:
            raise HTTPException(status_code=400, detail="The end date is before the start date.")
        rows = self.workers.supplier_attendance(user.id, {"date_from": date_from, "date_to": date_to, "limit": 100_000})
        workers = self.workers.workers_by_id(list({row.worker_id for row in rows}))
        by_trade: dict[str, list[LabourWorkerAttendance]] = {}
        for row in rows:
            by_trade.setdefault(workers[row.worker_id].trade, []).append(row)
        allocations: dict[uuid.UUID, dict[str, Any]] = {}
        for _allocation, request in self.workers.supplier_current_allocations(user.id):
            entry = allocations.get(request.id)
            if entry is None:
                project = self.labour.get_project(request.project_id)
                entry = allocations[request.id] = {
                    "labor_request_id": request.id,
                    "project_id": request.project_id,
                    "project_title": project.title if project else None,
                    "trade": request.trade,
                    "workers_allocated": request.workers_allocated,
                    "workers_named": 0,
                }
            entry["workers_named"] += 1
        return {
            "date_from": date_from,
            "date_to": date_to,
            **status_counts(rows),
            "by_trade": [{"trade": trade, **status_counts(items)} for trade, items in sorted(by_trade.items())],
            "project_allocation": sorted(
                allocations.values(), key=lambda item: (item["project_title"] or "", item["trade"])
            ),
        }

    def supplier_monthly(self, user: User, month: str) -> dict[str, Any]:
        """One line per worker for the month (every active worker, and anyone recorded)."""
        ensure_labor_supplier(user)
        first, last = month_bounds(month)
        rows = self.workers.supplier_attendance(user.id, {"date_from": first, "date_to": last, "limit": 100_000})
        everyone = self.workers.list_workers(user.id, None, None, None)
        by_worker: dict[uuid.UUID, list[LabourWorkerAttendance]] = {}
        for row in rows:
            by_worker.setdefault(row.worker_id, []).append(row)
        lines = [
            {
                "worker_id": worker.id,
                "worker_code": worker.worker_code,
                "worker_name": worker.full_name,
                "trade": worker.trade,
                "worker_active": worker.is_active,
                **status_counts(by_worker.get(worker.id, [])),
            }
            for worker in everyone
            if worker.is_active or worker.id in by_worker
        ]
        return {
            "month": first.strftime("%Y-%m"),
            "date_from": first,
            "date_to": last,
            "workers": lines,
            "totals": status_counts(rows),
        }

    # ---- disputes ----

    def raise_dispute(self, attendance_id: uuid.UUID, payload: DisputeCreate, user: User) -> dict[str, Any]:
        ensure_labor_supplier(user)
        record, request = self.record_with_request(attendance_id, lock=True)
        worker = self.workers.get_worker(record.worker_id)
        if worker is None or worker.supplier_id != user.id:
            raise HTTPException(status_code=404, detail=ATTENDANCE_NOT_FOUND)
        if self.workers.open_dispute(record.id):
            raise HTTPException(status_code=409, detail="This day already has an open dispute.")
        problem = self.proposal_problem(record, payload)
        if problem:
            raise HTTPException(status_code=400, detail=problem)
        original = snapshot(record)
        dispute = LabourAttendanceDispute(
            attendance_id=record.id,
            raised_by_id=user.id,
            reason=payload.reason.strip(),
            proposed_status=payload.proposed_status,
            proposed_overtime_hours=payload.proposed_overtime_hours,
            original_record=original,
            status=DISPUTE_OPEN,
        )
        self.database.add(dispute)
        self.audit(record, "DISPUTE_RAISED", user, original, None, payload.reason.strip())
        create_request_notification(
            self.database,
            request.engineer_id,
            "Attendance disputed",
            f"{supplier_store_name(user)} disputed {worker.full_name}'s attendance on {record.work_date.isoformat()}.",
            category="LABOR",
        )
        try:
            self.database.commit()
        except IntegrityError:
            self.database.rollback()
            raise HTTPException(status_code=409, detail="This day already has an open dispute.") from None
        self.database.refresh(dispute)
        return dispute_payload(self.database, dispute)

    def supplier_disputes(self, user: User, status: str | None) -> list[dict[str, Any]]:
        ensure_labor_supplier(user)
        rows = self.workers.supplier_disputes(user.id, self.dispute_status(status))
        return [dispute_payload(self.database, row) for row in rows]

    def request_disputes(self, request_id: uuid.UUID, user: User, status: str | None) -> list[dict[str, Any]]:
        row = self.requests.readable_request(request_id, user)
        return [
            dispute_payload(self.database, item)
            for item in self.workers.request_disputes(row.id, self.dispute_status(status))
        ]

    @staticmethod
    def dispute_status(status: str | None) -> str | None:
        if not status:
            return None
        wanted = status.strip().upper()
        if wanted not in DISPUTE_STATUSES:
            raise HTTPException(status_code=400, detail=f"status must be one of {', '.join(DISPUTE_STATUSES)}.")
        return wanted

    def resolve_dispute(self, dispute_id: uuid.UUID, payload: DisputeResolve, user: User) -> dict[str, Any]:
        dispute = self.workers.lock_dispute(dispute_id)
        if dispute is None:
            raise HTTPException(status_code=404, detail=DISPUTE_NOT_FOUND)
        record, request = self.record_with_request(dispute.attendance_id, lock=True)
        if not (self.is_request_engineer(request, user) or self.is_project_builder(record.project_id, user)):
            raise HTTPException(status_code=404, detail=DISPUTE_NOT_FOUND)
        if dispute.status != DISPUTE_OPEN:
            raise HTTPException(status_code=409, detail=f"This dispute is already {dispute.status.lower()}.")
        before = snapshot(record)
        if payload.decision == "ACCEPT":
            # The proposal answers the day as it was raised on; a day that has changed since
            # (an edit made before edits were held, say) is not overwritten: it stays open.
            if without_decision(before) != without_decision(dispute.original_record):
                raise HTTPException(
                    status_code=409,
                    detail="This attendance changed after the dispute was raised, so the proposal no longer "
                    "matches it. Reject the dispute; the supplier can raise a new one.",
                )
            changes: dict[str, Any] = {}
            if dispute.proposed_status:
                changes["status"] = dispute.proposed_status
            if dispute.proposed_overtime_hours is not None:
                changes["overtime_hours"] = dispute.proposed_overtime_hours
            self.apply(record, changes)
            # Accepting records the day: the same rules as the Site Engineer's sheet.
            problem = self.day_problem(record, request)
            if problem:
                self.database.rollback()
                raise HTTPException(status_code=409, detail=f"This dispute cannot be accepted: {problem}")
            dispute.status = DISPUTE_ACCEPTED
            self.audit(record, "DISPUTE_ACCEPTED", user, before, snapshot(record), payload.note)
            self.refresh_aggregate(request, record.work_date, user)
        else:
            dispute.status = DISPUTE_REJECTED
            self.audit(record, "DISPUTE_REJECTED", user, before, before, payload.note)
        dispute.resolution_note = payload.note
        dispute.resolved_by_id = user.id
        dispute.resolved_at = naive_utc_now()
        worker = self.workers.get_worker(record.worker_id)
        if worker is not None:
            create_request_notification(
                self.database,
                worker.supplier_id,
                f"Dispute {dispute.status.lower()}",
                f"Your dispute of {worker.full_name}'s attendance on {record.work_date.isoformat()} was "
                f"{dispute.status.lower()}.",
                category="LABOR",
            )
        self.database.commit()
        self.database.refresh(dispute)
        return dispute_payload(self.database, dispute)

    # ---- overtime ----

    def project_overtime(self, project_id: uuid.UUID, user: User, status: str | None) -> list[dict[str, Any]]:
        """Overtime on a project: its builder (who decides it) or its Site Engineer."""
        if user.role == ROLE_BUILDER:
            ensure_contractor_project_access(self.database, project_id, user)
        else:
            ensure_role(user, "ENGINEER")
            if not engineer_has_project_access(self.database, project_id, user.id):
                raise HTTPException(status_code=403, detail="You are not the Site Engineer of this project.")
        wanted = None
        if status:
            wanted = status.strip().upper()
            if wanted not in OVERTIME_STATUSES:
                raise HTTPException(status_code=400, detail=f"status must be one of {', '.join(OVERTIME_STATUSES)}.")
        return attendance_payloads(self.database, self.workers.project_overtime(project_id, wanted))

    def decide_overtime(self, attendance_id: uuid.UUID, payload: OvertimeDecision, user: User) -> dict[str, Any]:
        record, request = self.record_with_request(attendance_id, lock=True)
        # Only the project's builder: not the engineer who recorded it, not the supplier.
        if not self.is_project_builder(record.project_id, user):
            raise HTTPException(status_code=403, detail="Only the project's builder can approve or reject overtime.")
        if record.overtime_status != OVERTIME_PENDING:
            raise HTTPException(status_code=409, detail="This day has no overtime waiting for a decision.")
        before = snapshot(record)
        record.overtime_status = OVERTIME_APPROVED if payload.decision == "APPROVE" else OVERTIME_REJECTED
        record.overtime_decided_by_id = user.id
        record.overtime_decided_at = naive_utc_now()
        record.overtime_note = payload.note
        record.updated_at = naive_utc_now()
        self.audit(record, f"OVERTIME_{record.overtime_status}", user, before, snapshot(record), payload.note)
        create_request_notification(
            self.database,
            request.engineer_id,
            f"Overtime {record.overtime_status.lower()}",
            f"{user.name} {record.overtime_status.lower()} {float(record.overtime_hours)} overtime hours on "
            f"{record.work_date.isoformat()}.",
            category="LABOR",
        )
        self.database.commit()
        self.database.refresh(record)
        return attendance_payloads(self.database, [record])[0]

    # ---- audit ----

    def audit_trail(self, attendance_id: uuid.UUID, user: User) -> list[dict[str, Any]]:
        record, request = self.record_with_request(attendance_id, lock=False)
        self.ensure_may_read(record, request, user)
        names: dict[uuid.UUID, str | None] = {}
        entries = []
        for entry in self.workers.audit_trail(record.id):
            if entry.actor_id and entry.actor_id not in names:
                actor = self.labour.get_user(entry.actor_id)
                names[entry.actor_id] = actor.name if actor else None
            entries.append(
                {
                    "id": entry.id,
                    "action": entry.action,
                    "actor_name": names.get(entry.actor_id) if entry.actor_id else None,
                    "before": entry.before,
                    "after": entry.after,
                    "note": entry.note,
                    "created_at": local_iso(entry.created_at),
                }
            )
        return entries
