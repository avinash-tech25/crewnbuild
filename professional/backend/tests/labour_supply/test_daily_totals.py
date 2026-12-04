"""Worker-wise attendance is the single source of a labour request's daily totals: one
calculation for the Site Engineer, the builder and the Labour Supplier; the count form
cannot overwrite it; count-only history stays as recorded; released workers stop
counting after their release; an accepted dispute follows the sheet's rules. Every
account and record is synthetic and lives only in crewnbuild_test."""

import uuid
from datetime import timedelta
from decimal import Decimal
from typing import Any

import pytest
from conftest import ClientFactory
from fastapi.testclient import TestClient
from files.test_files import FakeStorage
from identity.helpers import FakeEmailSender
from projects.helpers import Person
from projects.test_projects import detail
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from support.test_support import build

from app.database.types import naive_utc_now
from app.modules.labour_supply.models import (
    LaborDailyRecord,
    LaborRequest,
    LabourWorkerAllocation,
    LabourWorkerAttendance,
)
from labour_supply.helpers import Site, assign, make_site, put
from labour_supply.test_worker_register import (
    TODAY,
    accepted_request,
    add_worker,
    crew_on_site,
    labour_supplier,
    present,
    sheet,
)

YESTERDAY = TODAY - timedelta(days=1)
DAY_FIELDS = (
    "present_count", "half_day_count", "absent_count", "leave_count", "labour_days",
    "workers_marked", "workers_on_day", "overtime_workers", "overtime_hours", "counts_source",
)  # fmt: skip


@pytest.fixture
def client(make_client: ClientFactory) -> TestClient:
    return build(make_client, FakeEmailSender(), FakeStorage())


@pytest.fixture
def site(client: TestClient, database: Session) -> Site:
    return make_site(client, database)


def start_yesterday(database: Session, request: dict[str, Any]) -> None:
    database.get(LaborRequest, uuid.UUID(request["id"])).start_date = YESTERDAY
    database.commit()


def days(who: Person, request: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """The daily records as this reader gets them, by date."""
    path = (
        f"/labor/requests/{request['id']}/daily-records"
        if who.user.role == "SUPPLIER"
        else f"/labor-requests/{request['id']}/daily-records"
    )
    answer = who.get(path)
    assert answer.status_code == 200, answer.text
    return {row["work_date"]: row for row in answer.json()}


def totals(row: dict[str, Any]) -> tuple[Any, ...]:
    return tuple(row[name] for name in DAY_FIELDS)


def record_counts(site: Site, request: dict[str, Any], day: Any, body: dict[str, Any]) -> Any:
    return put(site.engineer, f"/labor-requests/{request['id']}/daily-records/{day.isoformat()}", body)


def test_one_calculation_for_every_reader_and_the_count_form_cannot_overwrite_it(
    client: TestClient, database: Session, site: Site
) -> None:
    crew, request, (ravi, suresh) = crew_on_site(client, database, site)
    saved = sheet(site, request, [present(ravi, overtime_hours=2), present(suresh, status="half_day", regular_hours=4)])
    assert saved.status_code == 200, saved.text

    # PRESENT 1 + HALF_DAY 0.5: 1.5 labour days; the status counts stay separate.
    expected = (1, 1, 0, 0, 1.5, 2, 2, 1, 2.0, "WORKERS")
    readers = (site.engineer, site.builder, crew)
    assert [totals(days(who, request)[TODAY.isoformat()]) for who in readers] == [expected] * 3
    listed = site.engineer.get(f"/projects/{site.project_id}/labor-requests").json()
    assert [(row["worker_managed"], row["workers_named"]) for row in listed] == [(True, 2)]

    # The count form cannot change the day; counts equal to the shown ones are accepted.
    refused = record_counts(site, request, TODAY, {"present_count": 5, "absent_count": 0})
    assert refused.status_code == 409 and "worker-wise" in detail(refused)
    same = record_counts(site, request, TODAY, {"present_count": 1, "half_day_count": 1, "activity": "Plaster"})
    assert same.status_code == 200, same.text
    notes = record_counts(site, request, TODAY, {"activity": "Brickwork", "notes": "Rain at 3 pm"})
    assert notes.status_code == 200, notes.text
    assert (notes.json()["activity"], notes.json()["notes"], totals(notes.json())) == (
        "Brickwork", "Rain at 3 pm", expected,
    )  # fmt: skip

    # The stored record is a cache: tampering with it changes nothing anyone reads.
    stored = database.scalars(select(LaborDailyRecord)).one()
    stored.present_count, stored.half_day_count = 9, 0
    database.commit()
    assert [totals(days(who, request)[TODAY.isoformat()]) for who in readers] == [expected] * 3

    # Recalculated whenever a day changes.
    changed = sheet(site, request, [present(suresh, status="leave", regular_hours=0, check_in=None, check_out=None)])
    assert changed.status_code == 200, changed.text
    today = days(crew, request)[TODAY.isoformat()]
    assert (today["present_count"], today["half_day_count"], today["leave_count"], today["labour_days"]) == (
        1, 0, 1, 1.0,
    )  # fmt: skip
    # The cache follows too (Leave kept with the absent: the table has no Leave column).
    database.expire_all()
    cached = database.scalars(select(LaborDailyRecord)).one()
    assert (cached.present_count, cached.absent_count, cached.half_day_count) == (1, 1, 0)


def test_a_partly_marked_day_and_a_day_with_nothing_recorded(client: TestClient, database: Session, site: Site) -> None:
    _crew, request, (ravi, _suresh) = crew_on_site(client, database, site)
    # Only a note: no totals, not zeros.
    note = record_counts(site, request, TODAY, {"notes": "Crew arriving at noon"})
    assert (note.json()["counts_source"], note.json()["workers_on_day"], note.json()["notes"]) == (
        None, 2, "Crew arriving at noon",
    )  # fmt: skip
    # One of two marked: the other is not counted as absent.
    sheet(site, request, [present(ravi)])
    day = days(site.builder, request)[TODAY.isoformat()]
    assert (day["workers_marked"], day["workers_on_day"], day["absent_count"], day["labour_days"]) == (1, 2, 0, 1.0)
    assert day["notes"] == "Crew arriving at noon"


def test_count_only_history_is_kept_and_back_filled_worker_rows_decide_the_day(
    client: TestClient, database: Session, site: Site
) -> None:
    crew = labour_supplier(client, database)
    assign(database, site, crew)
    request = accepted_request(site, crew, workers=3)
    start_yesterday(database, request)
    # No worker named yet: the count form works as before (2 present, 1 half day).
    counted = record_counts(site, request, YESTERDAY, {"present_count": 2, "half_day_count": 1, "notes": "Gate log"})
    assert counted.status_code == 200, counted.text
    history = (2, 1, 0, None, 2.5, 3, None, 0, 0.0, "COUNTS")
    assert totals(counted.json()) == history
    assert site.engineer.get(f"/projects/{site.project_id}/labor-requests").json()[0]["worker_managed"] is False

    ravi, suresh = add_worker(crew, "Ravi Kumar"), add_worker(crew, "Suresh Babu")
    named = crew.post(f"/labor/requests/{request['id']}/workers", json={"worker_ids": [ravi["id"], suresh["id"]]})
    assert named.status_code == 200, named.text
    # Named now: until worker-wise rows exist for that date, the history is what everyone reads.
    for who in (site.engineer, site.builder, crew):
        assert totals(days(who, request)[YESTERDAY.isoformat()]) == history
    assert record_counts(site, request, YESTERDAY, {"present_count": 1}).status_code == 409
    kept = record_counts(site, request, YESTERDAY, {"notes": "Gate log checked"})
    assert (totals(kept.json()), kept.json()["notes"]) == (history, "Gate log checked")

    # Back-filling the same date worker by worker (a date before the workers were named).
    back_filled = sheet(site, request, [present(ravi), present(suresh, status="half_day", regular_hours=4)], YESTERDAY)
    assert back_filled.status_code == 200, back_filled.text
    # The worker-wise rows now decide the day, for every reader; the old counts are shown apart.
    worker_day = (1, 1, 0, 0, 1.5, 2, 2, 0, 0.0, "WORKERS")
    original = {"present_count": 2, "absent_count": 0, "half_day_count": 1, "overtime_workers": 0,
                "overtime_hours": 0.0,
                "labour_days": 2.5}  # fmt: skip
    for who in (site.engineer, site.builder, crew):
        day = days(who, request)[YESTERDAY.isoformat()]
        assert (totals(day), day["count_history"], day["notes"]) == (worker_day, original, "Gate log checked")

    # The historical record itself is untouched, through another sheet save and a note.
    assert sheet(site, request, [present(ravi, overtime_hours=1)], YESTERDAY).status_code == 200
    assert record_counts(site, request, YESTERDAY, {"activity": "Back-filled from the gate log"}).status_code == 200
    database.expire_all()
    stored = database.scalars(select(LaborDailyRecord).where(LaborDailyRecord.work_date == YESTERDAY)).one()
    assert (stored.present_count, stored.absent_count, stored.half_day_count, stored.overtime_workers) == (2, 0, 1, 0)
    assert database.scalar(select(func.count()).select_from(LaborDailyRecord)) == 1
    # Worker-wise rows carry their own audit history.
    ravi_day = next(row for row in back_filled.json() if row["worker_code"] == "LW-0001")["id"]
    audit = [entry["action"] for entry in site.engineer.get(f"/labor-attendance/{ravi_day}/audit").json()]
    assert audit == ["CREATED", "UPDATED"]
    assert days(site.engineer, request)[YESTERDAY.isoformat()]["overtime_hours"] == 1.0

    # The rules still hold: inside the request period, not in the future, not after a release.
    assert sheet(site, request, [present(ravi)], YESTERDAY - timedelta(days=1)).status_code == 400
    assert sheet(site, request, [present(ravi)], TODAY + timedelta(days=1)).status_code == 400
    allocation = database.scalars(
        select(LabourWorkerAllocation).where(LabourWorkerAllocation.worker_id == uuid.UUID(suresh["id"]))
    ).one()
    allocation.released_at = naive_utc_now() - timedelta(days=2)
    database.commit()
    released = sheet(site, request, [present(suresh)], YESTERDAY)
    assert released.status_code == 409 and "was released from this request" in detail(released)
    # Today is worker-wise, with no history.
    assert sheet(site, request, [present(ravi)]).status_code == 200
    today = days(site.engineer, request)[TODAY.isoformat()]
    assert (today["counts_source"], today["count_history"]) == ("WORKERS", None)


def test_released_workers_stop_counting_after_their_release(client: TestClient, database: Session, site: Site) -> None:
    crew, request, (ravi, suresh) = crew_on_site(client, database, site)
    start_yesterday(database, request)
    # Back-filling: named today, recorded for yesterday, inside the request period.
    assert sheet(site, request, [present(ravi), present(suresh)], YESTERDAY).status_code == 200
    # Recorded today, then released today: today still counts (the release date).
    assert sheet(site, request, [present(ravi), present(suresh)]).status_code == 200
    assert crew.delete(f"/labor/requests/{request['id']}/workers/{suresh['id']}").status_code == 200
    assert days(site.engineer, request)[TODAY.isoformat()]["present_count"] == 2

    # Released yesterday instead: nothing after yesterday counts or can be recorded.
    allocation = database.scalars(
        select(LabourWorkerAllocation).where(LabourWorkerAllocation.worker_id == uuid.UUID(suresh["id"]))
    ).one()
    allocation.released_at = naive_utc_now() - timedelta(days=1)
    database.commit()
    refused = sheet(site, request, [present(suresh, overtime_hours=1)])
    assert refused.status_code == 409 and "was released from this request" in detail(refused)
    assert sheet(site, request, [present(suresh, activity="Curing")], YESTERDAY).status_code == 200
    for who in (site.engineer, site.builder, crew):
        by_date = days(who, request)
        assert (by_date[TODAY.isoformat()]["present_count"], by_date[TODAY.isoformat()]["workers_on_day"]) == (1, 1)
        assert by_date[YESTERDAY.isoformat()]["present_count"] == 2
    # Today's row stays (history), it only no longer counts.
    rows = database.scalars(
        select(LabourWorkerAttendance).where(
            LabourWorkerAttendance.worker_id == uuid.UUID(suresh["id"]), LabourWorkerAttendance.work_date == TODAY
        )
    ).all()
    assert len(rows) == 1


def test_an_accepted_dispute_follows_the_sheet_rules(client: TestClient, database: Session, site: Site) -> None:
    crew, request, (ravi, suresh) = crew_on_site(client, database, site)
    recorded = {
        row["worker_code"]: row["id"]
        for row in sheet(site, request, [present(ravi), {"worker_id": suresh["id"], "status": "absent"}]).json()
    }
    ravi_day, suresh_day = recorded["LW-0001"], recorded["LW-0002"]
    # Refused when raised: more than 24 hours, or overtime on an absent day.
    too_long = crew.post(
        f"/labor/attendance/{ravi_day}/disputes", json={"reason": "Night pour", "proposed_overtime_hours": 20}
    )
    assert (too_long.status_code, detail(too_long)) == (400, "Regular and overtime hours cannot exceed 24 in one day.")
    absent = crew.post(
        f"/labor/attendance/{suresh_day}/disputes", json={"reason": "He stayed", "proposed_overtime_hours": 2}
    )
    assert (absent.status_code, detail(absent)) == (400, "An absent worker or one on leave has no overtime.")

    # While the dispute is open the day is held: the engineer cannot change it, but the
    # sheet still saves the other workers (and an unchanged copy of the disputed day).
    dispute = crew.post(
        f"/labor/attendance/{ravi_day}/disputes", json={"reason": "Overtime", "proposed_overtime_hours": 4}
    )
    assert dispute.status_code == 200, dispute.text
    held = sheet(site, request, [present(ravi, regular_hours=10)])
    assert held.status_code == 409 and "has an open dispute" in detail(held)
    others = sheet(site, request, [present(ravi), {"worker_id": suresh["id"], "status": "absent", "activity": "Sick"}])
    assert others.status_code == 200, others.text
    ravi_now = next(row for row in others.json() if row["worker_code"] == "LW-0001")
    assert (ravi_now["regular_hours"], ravi_now["overtime_hours"]) == (8.0, 0.0)

    # Valid when raised, invalid by the time it is accepted (released meanwhile): refused, still open.
    allocation = database.scalars(
        select(LabourWorkerAllocation).where(LabourWorkerAllocation.worker_id == uuid.UUID(ravi["id"]))
    ).one()
    allocation.released_at = naive_utc_now() - timedelta(days=1)
    database.commit()
    resolve = f"/labor-disputes/{dispute.json()['id']}/resolve"
    late = site.builder.post(resolve, json={"decision": "ACCEPT"})
    assert late.status_code == 409 and "released" in detail(late)
    still = site.engineer.get(f"/labor-requests/{request['id']}/disputes").json()
    assert [row["status"] for row in still] == ["OPEN"]
    allocation.released_at = None
    database.commit()
    accepted = site.builder.post(resolve, json={"decision": "ACCEPT"})
    assert accepted.status_code == 200, accepted.text
    assert days(crew, request)[TODAY.isoformat()]["overtime_hours"] == 4.0

    # A valid acceptance is recalculated for every reader.
    half = crew.post(
        f"/labor/attendance/{suresh_day}/disputes", json={"reason": "Came at 1 pm", "proposed_status": "half_day"}
    )
    assert (
        site.engineer.post(f"/labor-disputes/{half.json()['id']}/resolve", json={"decision": "ACCEPT"}).status_code
        == 200
    )
    for who in (site.engineer, site.builder, crew):
        day = days(who, request)[TODAY.isoformat()]
        assert (day["present_count"], day["half_day_count"], day["absent_count"], day["labour_days"]) == (1, 1, 0, 1.5)


def worker_days(site: Site, request: dict[str, Any]) -> list[dict[str, Any]]:
    return site.engineer.get(f"/labor-requests/{request['id']}/worker-attendance").json()


def test_a_changed_day_is_never_overwritten_by_a_stale_dispute(
    client: TestClient, database: Session, site: Site
) -> None:
    crew, request, (ravi, suresh) = crew_on_site(client, database, site)
    recorded = {
        row["worker_code"]: row["id"]
        for row in sheet(site, request, [present(ravi, overtime_hours=2), present(suresh)]).json()
    }
    ravi_day, suresh_day = recorded["LW-0001"], recorded["LW-0002"]
    # The builder deciding overtime meanwhile does not make a dispute stale.
    dispute = crew.post(f"/labor/attendance/{ravi_day}/disputes", json={"reason": "3 h", "proposed_overtime_hours": 3})
    assert site.builder.post(f"/labor-attendance/{ravi_day}/overtime", json={"decision": "APPROVE"}).status_code == 200
    accepted = site.engineer.post(f"/labor-disputes/{dispute.json()['id']}/resolve", json={"decision": "ACCEPT"})
    assert accepted.status_code == 200, accepted.text
    current = accepted.json()["current_record"]
    assert (current["overtime_hours"], current["overtime_status"]) == ("3", "PENDING")

    # A day changed after its dispute was raised (an edit made before days were held)
    # is not overwritten: accepting is refused and the dispute stays open.
    stale = crew.post(f"/labor/attendance/{suresh_day}/disputes", json={"reason": "Leave", "proposed_status": "leave"})
    record = database.get(LabourWorkerAttendance, uuid.UUID(suresh_day))
    record.regular_hours = Decimal("6")
    database.commit()
    resolve = f"/labor-disputes/{stale.json()['id']}/resolve"
    refused = site.builder.post(resolve, json={"decision": "ACCEPT"})
    assert refused.status_code == 409 and "changed after the dispute was raised" in detail(refused)
    suresh_now = next(row for row in worker_days(site, request) if row["worker_code"] == "LW-0002")
    assert (suresh_now["status"], suresh_now["regular_hours"], suresh_now["open_dispute_id"]) == (
        "PRESENT", 6.0, stale.json()["id"],
    )  # fmt: skip
    # It can still be rejected; the history keeps every step.
    assert site.builder.post(resolve, json={"decision": "REJECT", "note": "Stale"}).json()["status"] == "REJECTED"
    trail = [entry["action"] for entry in site.engineer.get(f"/labor-attendance/{suresh_day}/audit").json()]
    assert trail == ["CREATED", "DISPUTE_RAISED", "DISPUTE_REJECTED"]
    ravi_trail = [entry["action"] for entry in site.engineer.get(f"/labor-attendance/{ravi_day}/audit").json()]
    assert ravi_trail == ["CREATED", "DISPUTE_RAISED", "OVERTIME_APPROVED", "DISPUTE_ACCEPTED"]
