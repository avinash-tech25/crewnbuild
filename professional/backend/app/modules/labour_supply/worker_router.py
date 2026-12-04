"""Worker Register, named allocation, worker-wise attendance, disputes and overtime under
/api/v1 (every route needs a session; the rules are in worker_service.py and
attendance_service.py).

    /labor/workers...                               the supplier's Worker Register
    /labor/requests/{id}/workers...                 the supplier names / releases workers
    /labor/attendance..., /labor/disputes           the supplier's read-only monitoring,
                                                    summaries, monthly report, disputes
    /labor-requests/{id}/workers                    named workers (engineer, supplier, builder)
    /labor-requests/{id}/worker-attendance...       the Site Engineer's worker-wise sheet
    /labor-requests/{id}/disputes, /labor-disputes/{id}/resolve
    /projects/{id}/labor-overtime, /labor-attendance/{id}/overtime   the builder's decision
    /labor-attendance/{id}/audit                    the record's history
"""

import uuid
from datetime import date
from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.auth.dependencies import current_user
from app.core.local_time import local_today
from app.database.session import get_db
from app.modules.identity.models import User
from app.modules.labour_supply.attendance_service import AttendanceService
from app.modules.labour_supply.worker_schemas import (
    DisputeCreate,
    DisputeResolve,
    OvertimeDecision,
    WorkerAllocate,
    WorkerAttendancePut,
    WorkerCreate,
    WorkerUpdate,
)
from app.modules.labour_supply.worker_service import WorkerRegisterService

router = APIRouter(tags=["Labor"])


def get_worker_service(database: Session = Depends(get_db)) -> WorkerRegisterService:
    return WorkerRegisterService(database)


def get_attendance_service(database: Session = Depends(get_db)) -> AttendanceService:
    return AttendanceService(database)


# ---- Labour Supplier: Worker Register ----


@router.get("/labor/workers")
def list_workers(
    q: str | None = Query(default=None, max_length=120),
    trade: str | None = Query(default=None, max_length=60),
    status: str | None = Query(default=None, max_length=10),
    user: User = Depends(current_user),
    service: WorkerRegisterService = Depends(get_worker_service),
) -> dict[str, Any]:
    """The supplier's own workers (search by name, Worker ID or mobile; trade; active or
    inactive) and the register's counts."""
    return service.list_workers(user=user, text=q, trade=trade, status=status)


@router.post("/labor/workers")
def create_worker(
    payload: WorkerCreate,
    user: User = Depends(current_user),
    service: WorkerRegisterService = Depends(get_worker_service),
) -> dict[str, Any]:
    return service.create_worker(payload=payload, user=user)


@router.get("/labor/workers/{worker_id}")
def get_worker(
    worker_id: uuid.UUID,
    user: User = Depends(current_user),
    service: WorkerRegisterService = Depends(get_worker_service),
) -> dict[str, Any]:
    """The worker's profile, allocations and recent attendance."""
    return service.get_worker(worker_id=worker_id, user=user)


@router.patch("/labor/workers/{worker_id}")
def update_worker(
    worker_id: uuid.UUID,
    payload: WorkerUpdate,
    user: User = Depends(current_user),
    service: WorkerRegisterService = Depends(get_worker_service),
) -> dict[str, Any]:
    """Edit details, or activate / deactivate (`is_active`)."""
    return service.update_worker(worker_id=worker_id, payload=payload, user=user)


@router.post("/labor/requests/{request_id}/workers")
def allocate_workers(
    request_id: uuid.UUID,
    payload: WorkerAllocate,
    user: User = Depends(current_user),
    service: WorkerRegisterService = Depends(get_worker_service),
) -> list[dict[str, Any]]:
    """Name workers on one of the supplier's accepted requests."""
    return service.allocate_workers(request_id=request_id, payload=payload, user=user)


@router.delete("/labor/requests/{request_id}/workers/{worker_id}")
def release_worker(
    request_id: uuid.UUID,
    worker_id: uuid.UUID,
    user: User = Depends(current_user),
    service: WorkerRegisterService = Depends(get_worker_service),
) -> list[dict[str, Any]]:
    return service.release_worker(request_id=request_id, worker_id=worker_id, user=user)


# ---- Labour Supplier: attendance monitoring (read-only) and disputes ----


@router.get("/labor/attendance")
def supplier_attendance(
    work_date: date | None = Query(default=None, alias="date"),
    date_from: date | None = Query(default=None),
    date_to: date | None = Query(default=None),
    project_id: uuid.UUID | None = Query(default=None),
    worker_id: uuid.UUID | None = Query(default=None),
    trade: str | None = Query(default=None, max_length=60),
    status: str | None = Query(default=None, max_length=10),
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> list[dict[str, Any]]:
    """The supplier's workers' days as the Site Engineers recorded them."""
    filters = {
        "date_from": work_date or date_from,
        "date_to": work_date or date_to,
        "project_id": project_id,
        "worker_id": worker_id,
        "trade": trade,
        "status": status,
    }
    return service.supplier_attendance(user=user, filters=filters)


@router.get("/labor/attendance/summary")
def supplier_attendance_summary(
    date_from: date | None = Query(default=None),
    date_to: date | None = Query(default=None),
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> dict[str, Any]:
    """Counts by status, overtime, trade-wise and project-wise (this month by default)."""
    today = local_today()
    return service.supplier_summary(user=user, date_from=date_from or today.replace(day=1), date_to=date_to or today)


@router.get("/labor/attendance/monthly")
def supplier_monthly_report(
    month: str | None = Query(default=None, max_length=7),
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> dict[str, Any]:
    """One line per worker for the month (YYYY-MM; this month by default)."""
    return service.supplier_monthly(user=user, month=month or local_today().strftime("%Y-%m"))


@router.post("/labor/attendance/{attendance_id}/disputes")
def raise_dispute(
    attendance_id: uuid.UUID,
    payload: DisputeCreate,
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> dict[str, Any]:
    return service.raise_dispute(attendance_id=attendance_id, payload=payload, user=user)


@router.get("/labor/disputes")
def supplier_disputes(
    status: str | None = Query(default=None, max_length=10),
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> list[dict[str, Any]]:
    return service.supplier_disputes(user=user, status=status)


# ---- one request: named workers, the worker-wise sheet, its disputes ----


@router.get("/labor-requests/{request_id}/workers")
def request_workers(
    request_id: uuid.UUID,
    include_released: bool = Query(default=False),
    user: User = Depends(current_user),
    service: WorkerRegisterService = Depends(get_worker_service),
) -> list[dict[str, Any]]:
    return service.request_workers(request_id=request_id, user=user, include_released=include_released)


@router.get("/labor-requests/{request_id}/worker-attendance")
def request_worker_attendance(
    request_id: uuid.UUID,
    work_date: date | None = Query(default=None, alias="date"),
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> list[dict[str, Any]]:
    return service.sheet(request_id=request_id, work_date=work_date, user=user)


@router.put("/labor-requests/{request_id}/worker-attendance/{work_date}")
def put_worker_attendance(
    request_id: uuid.UUID,
    work_date: date,
    payload: WorkerAttendancePut,
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> list[dict[str, Any]]:
    """The Site Engineer's sheet for one date: create or change each named worker's day."""
    return service.put_sheet(request_id=request_id, work_date=work_date, payload=payload, user=user)


@router.get("/labor-requests/{request_id}/disputes")
def request_disputes(
    request_id: uuid.UUID,
    status: str | None = Query(default=None, max_length=10),
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> list[dict[str, Any]]:
    return service.request_disputes(request_id=request_id, user=user, status=status)


@router.post("/labor-disputes/{dispute_id}/resolve")
def resolve_dispute(
    dispute_id: uuid.UUID,
    payload: DisputeResolve,
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> dict[str, Any]:
    """The request's Site Engineer or the project's builder accepts or rejects it."""
    return service.resolve_dispute(dispute_id=dispute_id, payload=payload, user=user)


# ---- overtime and audit ----


@router.get("/projects/{project_id}/labor-overtime")
def project_overtime(
    project_id: uuid.UUID,
    status: str | None = Query(default=None, max_length=10),
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> list[dict[str, Any]]:
    return service.project_overtime(project_id=project_id, user=user, status=status)


@router.post("/labor-attendance/{attendance_id}/overtime")
def decide_overtime(
    attendance_id: uuid.UUID,
    payload: OvertimeDecision,
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> dict[str, Any]:
    """The project's builder approves or rejects the day's overtime."""
    return service.decide_overtime(attendance_id=attendance_id, payload=payload, user=user)


@router.get("/labor-attendance/{attendance_id}/audit")
def attendance_audit(
    attendance_id: uuid.UUID,
    user: User = Depends(current_user),
    service: AttendanceService = Depends(get_attendance_service),
) -> list[dict[str, Any]]:
    return service.audit_trail(attendance_id=attendance_id, user=user)
