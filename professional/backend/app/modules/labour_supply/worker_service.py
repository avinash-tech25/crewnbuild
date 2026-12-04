"""The Labour Supplier's Worker Register and named allocation.

* Only a Labour Supplier (category "Labor Supplier") keeps a register, and only of its
  own workers: another supplier's worker answers 404, so ids cannot be probed.
* A worker's trade is one of LABOR_TRADES; the Worker ID (LW-0001 ...) is issued here,
  unique within the supplier, and never changes.
* A worker is deactivated, never deleted, so their attendance history stays whole; a
  worker serving an accepted request is released before being deactivated.
* Named allocation puts the supplier's own active workers of the request's trade on
  one of its ACCEPTED requests, at most `workers_allocated` of them, and each worker on
  at most one accepted request at a time. Releasing keeps the allocation row.
"""

import uuid
from typing import Any

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.local_time import local_iso, local_today
from app.database.types import naive_utc_now
from app.modules.files.file_ownership import own_file_url
from app.modules.identity.models import User
from app.modules.identity.phone_verification_service import india_mobile
from app.modules.labour_supply.attendance_service import attendance_payloads
from app.modules.labour_supply.models import (
    LABOR_TRADES,
    STATUS_ACCEPTED,
    LabourWorker,
    LabourWorkerAllocation,
)
from app.modules.labour_supply.repository import LaborSupplyRepository
from app.modules.labour_supply.service import LaborSupplyService, ensure_labor_supplier
from app.modules.labour_supply.worker_repository import WORKER_CODE_PREFIX, WorkerRepository
from app.modules.labour_supply.worker_schemas import WorkerAllocate, WorkerCreate, WorkerUpdate

WORKER_NOT_FOUND = "Worker not found"
STATUS_FILTERS = {"active": True, "inactive": False}


def worker_status(worker: LabourWorker) -> str:
    return "ACTIVE" if worker.is_active else "INACTIVE"


def clean_phone(value: str | None) -> str | None:
    """A worker's mobile, as the account numbers are kept (10 digits); blank is none."""
    if value is None or not value.strip():
        return None
    return india_mobile(value)


class WorkerRegisterService:
    def __init__(self, database: Session) -> None:
        self.database = database
        self.workers = WorkerRepository(database)
        self.labour = LaborSupplyRepository(database)

    # ---- payloads ----

    def allocation_payload(self, allocation: LabourWorkerAllocation) -> dict[str, Any]:
        request = self.labour.get(allocation.labor_request_id)
        project = self.labour.get_project(request.project_id) if request else None
        return {
            "id": allocation.id,
            "labor_request_id": allocation.labor_request_id,
            "project_id": request.project_id if request else None,
            "project_title": project.title if project else None,
            "trade": request.trade if request else None,
            "request_status": request.status if request else None,
            "start_date": request.start_date if request else None,
            "end_date": request.end_date if request else None,
            "allocated_at": local_iso(allocation.created_at),
            "released_at": local_iso(allocation.released_at),
        }

    def worker_payload(self, worker: LabourWorker, current: LabourWorkerAllocation | None = None) -> dict[str, Any]:
        supplier = self.labour.get_user(worker.supplier_id)
        return {
            "id": worker.id,
            "worker_code": worker.worker_code,
            "full_name": worker.full_name,
            "phone": worker.phone,
            "photo_url": worker.photo_url,
            "trade": worker.trade,
            "skill_level": worker.skill_level,
            "experience_years": worker.experience_years,
            "skills_note": worker.skills_note,
            "is_active": worker.is_active,
            "status": worker_status(worker),
            "supplier_id": worker.supplier_id,
            "supplier_name": supplier.supplier_profile.store_name if supplier and supplier.supplier_profile else None,
            "registered_on": worker.registered_on,
            "current_allocation": self.allocation_payload(current) if current else None,
            "created_at": local_iso(worker.created_at),
            "updated_at": local_iso(worker.updated_at),
        }

    # ---- access ----

    def owned_worker(self, worker_id: uuid.UUID, user: User, lock: bool = False) -> LabourWorker:
        ensure_labor_supplier(user)
        worker = self.workers.lock_worker(worker_id) if lock else self.workers.get_worker(worker_id)
        if not worker or worker.supplier_id != user.id:
            raise HTTPException(status_code=404, detail=WORKER_NOT_FOUND)
        return worker

    # ---- the register ----

    def list_workers(self, user: User, text: str | None, trade: str | None, status: str | None) -> dict[str, Any]:
        ensure_labor_supplier(user)
        wanted_trade = None
        if trade:
            wanted_trade = next((item for item in LABOR_TRADES if item.casefold() == trade.strip().casefold()), None)
            if wanted_trade is None:
                raise HTTPException(status_code=400, detail=f"Unknown trade. Choose one of: {', '.join(LABOR_TRADES)}.")
        active = None
        if status:
            if status.strip().lower() not in STATUS_FILTERS:
                raise HTTPException(status_code=400, detail="status must be active or inactive.")
            active = STATUS_FILTERS[status.strip().lower()]
        rows = self.workers.list_workers(user.id, (text or "").strip() or None, wanted_trade, active)
        current = self.workers.current_allocations([row.id for row in rows])
        return {
            "workers": [self.worker_payload(row, current.get(row.id)) for row in rows],
            "summary": self.summary(user),
        }

    def summary(self, user: User) -> dict[str, Any]:
        """Totals and trade-wise counts over the whole register (filters do not narrow it)."""
        everyone = self.workers.list_workers(user.id, None, None, None)
        current = self.workers.current_allocations([row.id for row in everyone])
        # The trades in their LABOR_TRADES order, then any older trade a worker still holds.
        trades = list(LABOR_TRADES) + sorted({worker.trade for worker in everyone} - set(LABOR_TRADES))
        counts: dict[str, dict[str, int]] = {
            trade: {"total": 0, "active": 0, "inactive": 0, "allocated": 0} for trade in trades
        }
        for worker in everyone:
            counts[worker.trade]["total"] += 1
            counts[worker.trade]["active" if worker.is_active else "inactive"] += 1
            counts[worker.trade]["allocated"] += 1 if worker.id in current else 0
        active = sum(1 for worker in everyone if worker.is_active)
        return {
            "total": len(everyone),
            "active": active,
            "inactive": len(everyone) - active,
            "allocated": len(current),
            "available": sum(1 for worker in everyone if worker.is_active and worker.id not in current),
            "by_trade": [{"trade": trade, **counts[trade]} for trade in trades if counts[trade]["total"]],
        }

    def get_worker(self, worker_id: uuid.UUID, user: User) -> dict[str, Any]:
        """The profile: the worker, every allocation (newest first), and the recent days."""
        worker = self.owned_worker(worker_id, user)
        current = self.workers.current_allocations([worker.id]).get(worker.id)
        days = self.workers.supplier_attendance(user.id, {"worker_id": worker.id, "limit": 60})
        return {
            **self.worker_payload(worker, current),
            "allocations": [self.allocation_payload(row) for row in self.workers.worker_allocations(worker.id)],
            "recent_attendance": attendance_payloads(self.database, days),
        }

    def create_worker(self, payload: WorkerCreate, user: User) -> dict[str, Any]:
        ensure_labor_supplier(user)
        values = payload.model_dump()
        values["phone"] = clean_phone(payload.phone)
        values["photo_url"] = own_file_url(self.database, user, payload.photo_url, field="photo_url") or None
        # The next LW-N for this supplier; a simultaneous add of the same number is retried.
        for _attempt in range(3):
            code = f"{WORKER_CODE_PREFIX}{self.workers.highest_worker_number(user.id) + 1:04d}"
            worker = LabourWorker(supplier_id=user.id, worker_code=code, registered_on=local_today(), **values)
            self.database.add(worker)
            try:
                self.database.commit()
            except IntegrityError:
                self.database.rollback()
                continue
            self.database.refresh(worker)
            return self.worker_payload(worker)
        raise HTTPException(status_code=409, detail="Could not issue a Worker ID; please try again.")

    def update_worker(self, worker_id: uuid.UUID, payload: WorkerUpdate, user: User) -> dict[str, Any]:
        worker = self.owned_worker(worker_id, user, lock=True)
        changes = payload.model_dump(exclude_unset=True)
        for field in ("full_name", "trade", "is_active"):
            if field in changes and changes[field] is None:
                raise HTTPException(status_code=400, detail=f"{field} cannot be empty.")
        if "full_name" in changes:
            changes["full_name"] = " ".join(changes["full_name"].split())
        if "phone" in changes:
            changes["phone"] = clean_phone(changes["phone"])
        if "photo_url" in changes:
            changes["photo_url"] = own_file_url(self.database, user, changes["photo_url"], field="photo_url") or None
        current = self.workers.current_allocations([worker.id]).get(worker.id)
        if current and changes.get("is_active") is False:
            raise HTTPException(
                status_code=409,
                detail="This worker is on an accepted labour request. Release them before deactivating.",
            )
        if current and "trade" in changes and changes["trade"] != worker.trade:
            raise HTTPException(
                status_code=409, detail="This worker is on an accepted labour request; their trade cannot change now."
            )
        for field, value in changes.items():
            setattr(worker, field, value)
        worker.updated_at = naive_utc_now()
        self.database.commit()
        self.database.refresh(worker)
        return self.worker_payload(worker, current)

    # ---- named allocation ----

    def request_workers(
        self, request_id: uuid.UUID, user: User, include_released: bool = False
    ) -> list[dict[str, Any]]:
        """The named workers on a request: its engineer, its supplier or the project's builder."""
        row = LaborSupplyService(self.database).readable_request(request_id, user)
        allocations = self.workers.request_allocations(row.id, include_released)
        workers = self.workers.workers_by_id([allocation.worker_id for allocation in allocations])
        return [
            {**self.worker_payload(workers[allocation.worker_id]), "allocation": self.allocation_payload(allocation)}
            for allocation in allocations
        ]

    def allocate_workers(self, request_id: uuid.UUID, payload: WorkerAllocate, user: User) -> list[dict[str, Any]]:
        row = LaborSupplyService(self.database).supplier_request(request_id, user, lock=True)
        if row.status != STATUS_ACCEPTED:
            raise HTTPException(status_code=409, detail="Workers can only be named on an accepted labour request.")
        wanted = list(dict.fromkeys(payload.worker_ids))
        workers = self.workers.workers_by_id(wanted)
        current = self.workers.current_allocations(wanted)
        for worker_id in wanted:
            worker = workers.get(worker_id)
            if not worker or worker.supplier_id != user.id:
                raise HTTPException(status_code=404, detail=WORKER_NOT_FOUND)
            if not worker.is_active:
                raise HTTPException(status_code=409, detail=f"{worker.full_name} is inactive.")
            if worker.trade != row.trade:
                raise HTTPException(
                    status_code=409, detail=f"{worker.full_name} is a {worker.trade}; this request is for {row.trade}."
                )
            elsewhere = current.get(worker_id)
            if elsewhere and elsewhere.labor_request_id != row.id:
                raise HTTPException(
                    status_code=409, detail=f"{worker.full_name} is already on another accepted request."
                )
        on_request = {allocation.worker_id for allocation in self.workers.request_allocations(row.id)}
        if len(on_request | set(wanted)) > (row.workers_allocated or 0):
            raise HTTPException(
                status_code=409,
                detail=f"This request has {row.workers_allocated} workers allocated; name at most that many.",
            )
        for worker_id in wanted:
            existing = self.workers.allocation(row.id, worker_id)
            if existing is None:
                self.database.add(LabourWorkerAllocation(labor_request_id=row.id, worker_id=worker_id))
            elif existing.released_at is not None:
                existing.released_at = None
        self.database.commit()
        return self.request_workers(row.id, user)

    def release_worker(self, request_id: uuid.UUID, worker_id: uuid.UUID, user: User) -> list[dict[str, Any]]:
        row = LaborSupplyService(self.database).supplier_request(request_id, user, lock=True)
        allocation = self.workers.allocation(row.id, worker_id)
        if allocation is None or allocation.released_at is not None:
            raise HTTPException(status_code=404, detail="This worker is not on this request.")
        # Released, not removed: the attendance recorded while they served stays linked.
        allocation.released_at = naive_utc_now()
        self.database.commit()
        return self.request_workers(row.id, user)
