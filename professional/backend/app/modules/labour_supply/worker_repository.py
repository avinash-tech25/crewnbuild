"""Queries of the Worker Register, named allocation, worker-wise attendance, disputes and
the attendance audit. Rules live in worker_service.py and attendance_service.py."""

import uuid
from datetime import date
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.modules.labour_supply.models import (
    DISPUTE_OPEN,
    STATUS_ACCEPTED,
    LaborRequest,
    LabourAttendanceAudit,
    LabourAttendanceDispute,
    LabourWorker,
    LabourWorkerAllocation,
    LabourWorkerAttendance,
)

WORKER_CODE_PREFIX = "LW-"


def like_pattern(text: str) -> str:
    """`%text%` with % and _ taken literally."""
    escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


class WorkerRepository:
    def __init__(self, database: Session) -> None:
        self.database = database

    # ---- workers ----

    def get_worker(self, worker_id: uuid.UUID) -> LabourWorker | None:
        return self.database.get(LabourWorker, worker_id)

    def lock_worker(self, worker_id: uuid.UUID) -> LabourWorker | None:
        return self.database.scalars(
            select(LabourWorker)
            .where(LabourWorker.id == worker_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).first()

    def list_workers(
        self, supplier_id: uuid.UUID, text: str | None, trade: str | None, active: bool | None
    ) -> list[LabourWorker]:
        query = select(LabourWorker).where(LabourWorker.supplier_id == supplier_id)
        if text:
            pattern = like_pattern(text)
            query = query.where(
                or_(
                    LabourWorker.full_name.ilike(pattern, escape="\\"),
                    LabourWorker.worker_code.ilike(pattern, escape="\\"),
                    LabourWorker.phone.ilike(pattern, escape="\\"),
                )
            )
        if trade:
            query = query.where(LabourWorker.trade == trade)
        if active is not None:
            query = query.where(LabourWorker.is_active.is_(active))
        return list(self.database.scalars(query.order_by(LabourWorker.worker_code)))

    def workers_by_id(self, worker_ids: list[uuid.UUID]) -> dict[uuid.UUID, LabourWorker]:
        if not worker_ids:
            return {}
        rows = self.database.scalars(select(LabourWorker).where(LabourWorker.id.in_(worker_ids)))
        return {row.id: row for row in rows}

    def highest_worker_number(self, supplier_id: uuid.UUID) -> int:
        """The largest N of the supplier's LW-N codes (0 when none)."""
        codes = self.database.scalars(
            select(LabourWorker.worker_code).where(LabourWorker.supplier_id == supplier_id)
        ).all()
        numbers = [int(code[len(WORKER_CODE_PREFIX) :]) for code in codes if code[len(WORKER_CODE_PREFIX) :].isdigit()]
        return max(numbers, default=0)

    # ---- allocations ----

    def current_allocations(self, worker_ids: list[uuid.UUID]) -> dict[uuid.UUID, LabourWorkerAllocation]:
        """Each worker's allocation that is in force: not released, on an ACCEPTED request."""
        if not worker_ids:
            return {}
        rows = self.database.scalars(
            select(LabourWorkerAllocation)
            .join(LaborRequest, LaborRequest.id == LabourWorkerAllocation.labor_request_id)
            .where(
                LabourWorkerAllocation.worker_id.in_(worker_ids),
                LabourWorkerAllocation.released_at.is_(None),
                LaborRequest.status == STATUS_ACCEPTED,
            )
        )
        return {row.worker_id: row for row in rows}

    def request_allocations(
        self, request_id: uuid.UUID, include_released: bool = False
    ) -> list[LabourWorkerAllocation]:
        query = select(LabourWorkerAllocation).where(LabourWorkerAllocation.labor_request_id == request_id)
        if not include_released:
            query = query.where(LabourWorkerAllocation.released_at.is_(None))
        return list(self.database.scalars(query.order_by(LabourWorkerAllocation.created_at)))

    def allocation(self, request_id: uuid.UUID, worker_id: uuid.UUID) -> LabourWorkerAllocation | None:
        return self.database.scalars(
            select(LabourWorkerAllocation).where(
                LabourWorkerAllocation.labor_request_id == request_id, LabourWorkerAllocation.worker_id == worker_id
            )
        ).first()

    def worker_allocations(self, worker_id: uuid.UUID) -> list[LabourWorkerAllocation]:
        return list(
            self.database.scalars(
                select(LabourWorkerAllocation)
                .where(LabourWorkerAllocation.worker_id == worker_id)
                .order_by(LabourWorkerAllocation.created_at.desc())
            )
        )

    def supplier_current_allocations(self, supplier_id: uuid.UUID) -> list[tuple[LabourWorkerAllocation, LaborRequest]]:
        """Every allocation in force for this supplier's workers, with its request."""
        rows = self.database.execute(
            select(LabourWorkerAllocation, LaborRequest)
            .join(LaborRequest, LaborRequest.id == LabourWorkerAllocation.labor_request_id)
            .join(LabourWorker, LabourWorker.id == LabourWorkerAllocation.worker_id)
            .where(
                LabourWorker.supplier_id == supplier_id,
                LabourWorkerAllocation.released_at.is_(None),
                LaborRequest.status == STATUS_ACCEPTED,
            )
        ).all()
        return [(allocation, request) for allocation, request in rows]

    # ---- attendance ----

    def get_attendance(self, attendance_id: uuid.UUID) -> LabourWorkerAttendance | None:
        return self.database.get(LabourWorkerAttendance, attendance_id)

    def lock_attendance(self, attendance_id: uuid.UUID) -> LabourWorkerAttendance | None:
        return self.database.scalars(
            select(LabourWorkerAttendance)
            .where(LabourWorkerAttendance.id == attendance_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).first()

    def attendance_for_day(
        self, worker_id: uuid.UUID, project_id: uuid.UUID, work_date: date
    ) -> LabourWorkerAttendance | None:
        return self.database.scalars(
            select(LabourWorkerAttendance)
            .where(
                LabourWorkerAttendance.worker_id == worker_id,
                LabourWorkerAttendance.project_id == project_id,
                LabourWorkerAttendance.work_date == work_date,
            )
            .with_for_update()
        ).first()

    def request_attendance(self, request_id: uuid.UUID, work_date: date | None) -> list[LabourWorkerAttendance]:
        query = select(LabourWorkerAttendance).where(LabourWorkerAttendance.labor_request_id == request_id)
        if work_date is not None:
            query = query.where(LabourWorkerAttendance.work_date == work_date)
        return list(
            self.database.scalars(query.order_by(LabourWorkerAttendance.work_date.desc(), LabourWorkerAttendance.id))
        )

    def has_attendance(self, request_id: uuid.UUID) -> bool:
        return (
            self.database.scalar(
                select(LabourWorkerAttendance.id).where(LabourWorkerAttendance.labor_request_id == request_id).limit(1)
            )
            is not None
        )

    def supplier_attendance(self, supplier_id: uuid.UUID, filters: dict[str, Any]) -> list[LabourWorkerAttendance]:
        """The supplier's workers' days, newest first, narrowed by the given filters."""
        query = (
            select(LabourWorkerAttendance)
            .join(LabourWorker, LabourWorker.id == LabourWorkerAttendance.worker_id)
            .where(LabourWorker.supplier_id == supplier_id)
        )
        if filters.get("date_from"):
            query = query.where(LabourWorkerAttendance.work_date >= filters["date_from"])
        if filters.get("date_to"):
            query = query.where(LabourWorkerAttendance.work_date <= filters["date_to"])
        if filters.get("project_id"):
            query = query.where(LabourWorkerAttendance.project_id == filters["project_id"])
        if filters.get("worker_id"):
            query = query.where(LabourWorkerAttendance.worker_id == filters["worker_id"])
        if filters.get("trade"):
            query = query.where(LabourWorker.trade == filters["trade"])
        if filters.get("status"):
            query = query.where(LabourWorkerAttendance.status == filters["status"])
        return list(
            self.database.scalars(
                query.order_by(LabourWorkerAttendance.work_date.desc(), LabourWorker.worker_code).limit(
                    filters.get("limit", 2000)
                )
            )
        )

    def project_overtime(self, project_id: uuid.UUID, status: str | None) -> list[LabourWorkerAttendance]:
        query = select(LabourWorkerAttendance).where(
            LabourWorkerAttendance.project_id == project_id, LabourWorkerAttendance.overtime_hours > 0
        )
        if status:
            query = query.where(LabourWorkerAttendance.overtime_status == status)
        return list(self.database.scalars(query.order_by(LabourWorkerAttendance.work_date.desc())))

    # ---- disputes and audit ----

    def get_dispute(self, dispute_id: uuid.UUID) -> LabourAttendanceDispute | None:
        return self.database.get(LabourAttendanceDispute, dispute_id)

    def lock_dispute(self, dispute_id: uuid.UUID) -> LabourAttendanceDispute | None:
        return self.database.scalars(
            select(LabourAttendanceDispute)
            .where(LabourAttendanceDispute.id == dispute_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).first()

    def open_dispute(self, attendance_id: uuid.UUID) -> LabourAttendanceDispute | None:
        return self.database.scalars(
            select(LabourAttendanceDispute).where(
                LabourAttendanceDispute.attendance_id == attendance_id, LabourAttendanceDispute.status == DISPUTE_OPEN
            )
        ).first()

    def disputes_for(self, attendance_ids: list[uuid.UUID]) -> list[LabourAttendanceDispute]:
        if not attendance_ids:
            return []
        return list(
            self.database.scalars(
                select(LabourAttendanceDispute)
                .where(LabourAttendanceDispute.attendance_id.in_(attendance_ids))
                .order_by(LabourAttendanceDispute.created_at.desc())
            )
        )

    def supplier_disputes(self, supplier_id: uuid.UUID, status: str | None) -> list[LabourAttendanceDispute]:
        query = (
            select(LabourAttendanceDispute)
            .join(LabourWorkerAttendance, LabourWorkerAttendance.id == LabourAttendanceDispute.attendance_id)
            .join(LabourWorker, LabourWorker.id == LabourWorkerAttendance.worker_id)
            .where(LabourWorker.supplier_id == supplier_id)
        )
        if status:
            query = query.where(LabourAttendanceDispute.status == status)
        return list(self.database.scalars(query.order_by(LabourAttendanceDispute.created_at.desc())))

    def request_disputes(self, request_id: uuid.UUID, status: str | None) -> list[LabourAttendanceDispute]:
        query = (
            select(LabourAttendanceDispute)
            .join(LabourWorkerAttendance, LabourWorkerAttendance.id == LabourAttendanceDispute.attendance_id)
            .where(LabourWorkerAttendance.labor_request_id == request_id)
        )
        if status:
            query = query.where(LabourAttendanceDispute.status == status)
        return list(self.database.scalars(query.order_by(LabourAttendanceDispute.created_at.desc())))

    def audit_trail(self, attendance_id: uuid.UUID) -> list[LabourAttendanceAudit]:
        return list(
            self.database.scalars(
                select(LabourAttendanceAudit)
                .where(LabourAttendanceAudit.attendance_id == attendance_id)
                .order_by(LabourAttendanceAudit.created_at, LabourAttendanceAudit.id)
            )
        )
