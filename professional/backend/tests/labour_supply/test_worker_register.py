"""The Labour Supplier's Worker Register, named allocation, the Site Engineer's
worker-wise attendance, the supplier's read-only monitoring and reports, disputes and
overtime approval, and the audit trail; who may reach each. Every account and record is
synthetic and lives only in crewnbuild_test."""

import uuid
from datetime import date, timedelta
from typing import Any

import pytest
from conftest import ClientFactory, app_routes
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from files.test_files import PNG, FakeStorage
from identity.helpers import FakeEmailSender
from projects.helpers import Person, builder, owner
from projects.test_projects import detail
from sqlalchemy import select
from sqlalchemy.orm import Session
from support.test_support import build

from app.modules.labour_supply import worker_router
from app.modules.labour_supply.models import LaborDailyRecord, LaborRequest, LabourWorker
from labour_supply.helpers import Site, assign, category_supplier, make_site, put

TODAY = date.today()


@pytest.fixture
def client(make_client: ClientFactory) -> TestClient:
    return build(make_client, FakeEmailSender(), FakeStorage())


@pytest.fixture
def site(client: TestClient, database: Session) -> Site:
    return make_site(client, database)


def labour_supplier(
    client: TestClient, database: Session, email: str = "crew@example.in", phone: str = "9876500006"
) -> Person:
    return category_supplier(client, database, "Labor Supplier", email, phone)


def add_worker(supplier: Person, name: str = "Ravi Kumar", trade: str = "Mason", **extra: Any) -> dict[str, Any]:
    answer = supplier.post("/labor/workers", json={"full_name": name, "trade": trade, **extra})
    assert answer.status_code == 200, answer.text
    return answer.json()


def accepted_request(site: Site, supplier: Person, trade: str = "Mason", workers: int = 2) -> dict[str, Any]:
    """An accepted request of `workers` of this trade, from this assigned supplier, starting today."""
    supplier.post("/labor/services", json={"trade": trade, "worker_capacity": 20})
    created = site.engineer.post(
        f"/projects/{site.project_id}/labor-requests",
        json={"supplier_id": str(supplier.user.id), "trade": trade, "workers_required": workers,
              "start_date": TODAY.isoformat()},
    )  # fmt: skip
    assert created.status_code == 200, created.text
    accepted = supplier.post(f"/labor/requests/{created.json()['id']}/accept", json={"workers_allocated": workers})
    assert accepted.json()["status"] == "ACCEPTED", accepted.text
    return accepted.json()


def crew_on_site(
    client: TestClient, database: Session, site: Site
) -> tuple[Person, dict[str, Any], list[dict[str, Any]]]:
    """An assigned Labour Supplier with two Masons named on an accepted request."""
    crew = labour_supplier(client, database)
    assign(database, site, crew)
    request = accepted_request(site, crew)
    workers = [add_worker(crew, "Ravi Kumar"), add_worker(crew, "Suresh Babu")]
    named = crew.post(f"/labor/requests/{request['id']}/workers", json={"worker_ids": [w["id"] for w in workers]})
    assert named.status_code == 200, named.text
    return crew, request, workers


def sheet(site: Site, request: dict[str, Any], entries: list[dict[str, Any]], day: date = TODAY) -> Any:
    return put(
        site.engineer, f"/labor-requests/{request['id']}/worker-attendance/{day.isoformat()}", {"entries": entries}
    )


def present(worker: dict[str, Any], **changes: Any) -> dict[str, Any]:
    return {"worker_id": worker["id"], "status": "present", "check_in": "08:00", "check_out": "17:00",
            "regular_hours": 8, "overtime_hours": 0, "activity": "Brickwork, east wall", "work_location": "Block A",
            "planned_quantity": 100, "completed_quantity": 80, "activity_status": "in progress", **changes}  # fmt: skip


def test_every_new_route_needs_a_session(client: TestClient) -> None:
    routes = [
        route
        for route in app_routes(client.app)
        if isinstance(route, APIRoute) and route.endpoint.__module__ == worker_router.__name__
    ]
    assert len(routes) == 19
    for route in routes:
        path = route.path
        for name in route.param_convertors:
            path = path.replace("{" + name + "}", TODAY.isoformat() if name == "work_date" else str(uuid.uuid4()))
        for method in route.methods:
            assert client.request(method, path).status_code == 401, f"{method} {path}"


def test_the_worker_register(client: TestClient, database: Session) -> None:
    crew = labour_supplier(client, database)
    photo = crew.post("/files/upload", files={"file": ("ravi.png", PNG, "image/png")}).json()["url"]
    ravi = add_worker(
        crew, "  Ravi   Kumar ", "tile worker", phone="98765 43210", photo_url=photo, skill_level="Skilled",
        experience_years=6, skills_note="Vitrified tiles",
    )  # fmt: skip
    assert (ravi["worker_code"], ravi["full_name"], ravi["trade"], ravi["phone"], ravi["status"]) == (
        "LW-0001", "Ravi Kumar", "Tile Worker", "9876543210", "ACTIVE",
    )  # fmt: skip
    assert ravi["photo_url"] == photo and ravi["registered_on"] == TODAY.isoformat()
    suresh = add_worker(crew, "Suresh Babu", "Electrician")
    assert suresh["worker_code"] == "LW-0002"
    # Only the 12 trades, a real mobile, and the supplier's own upload.
    assert crew.post("/labor/workers", json={"full_name": "X", "trade": "Astronaut"}).status_code == 422
    assert crew.post("/labor/workers", json={"full_name": "X", "trade": "Mason", "phone": "12345"}).status_code == 422
    rival = labour_supplier(client, database, "rival.crew@example.in", "9876500007")
    rival_photo = rival.post("/files/upload", files={"file": ("r.png", PNG, "image/png")}).json()["url"]
    stolen = crew.post("/labor/workers", json={"full_name": "X", "trade": "Mason", "photo_url": rival_photo})
    assert (stolen.status_code, detail(stolen)) == (422, "photo_url must be a file you uploaded.")

    # Search, filters and counts.
    assert [w["worker_code"] for w in crew.get("/labor/workers", params={"q": "sur"}).json()["workers"]] == ["LW-0002"]
    assert [w["worker_code"] for w in crew.get("/labor/workers", params={"q": "LW-0001"}).json()["workers"]] == [
        "LW-0001"
    ]
    assert [w["full_name"] for w in crew.get("/labor/workers", params={"trade": "electrician"}).json()["workers"]] == [
        "Suresh Babu"
    ]
    deactivated = crew.patch(f"/labor/workers/{suresh['id']}", json={"is_active": False}).json()
    assert deactivated["status"] == "INACTIVE"
    listing = crew.get("/labor/workers", params={"status": "inactive"}).json()
    assert [w["full_name"] for w in listing["workers"]] == ["Suresh Babu"]
    summary = listing["summary"]  # the whole register, whatever the filter
    assert (summary["total"], summary["active"], summary["inactive"]) == (2, 1, 1)
    assert {row["trade"]: (row["total"], row["active"]) for row in summary["by_trade"]} == {
        "Electrician": (1, 0), "Tile Worker": (1, 1),
    }  # fmt: skip
    assert crew.get("/labor/workers", params={"trade": "Astronaut"}).status_code == 400
    assert crew.get("/labor/workers", params={"status": "sleeping"}).status_code == 400

    # Edit, and the profile.
    edited = crew.patch(f"/labor/workers/{ravi['id']}", json={"experience_years": 7, "phone": ""}).json()
    assert (edited["experience_years"], edited["phone"]) == (7, None)
    profile = crew.get(f"/labor/workers/{ravi['id']}").json()
    assert profile["allocations"] == [] and profile["recent_attendance"] == []
    assert detail(crew.patch(f"/labor/workers/{ravi['id']}", json={"full_name": None})) == "full_name cannot be empty."

    # Isolation: another supplier never sees or touches these workers.
    for answer in (rival.get(f"/labor/workers/{ravi['id']}"), rival.patch(f"/labor/workers/{ravi['id']}", json={})):
        assert (answer.status_code, detail(answer)) == (404, "Worker not found")
    assert rival.get("/labor/workers").json()["workers"] == []
    material = category_supplier(client, database, "Material Supplier", "stores@example.in", "9876500008")
    assert detail(material.get("/labor/workers")) == "Only a Labor Supplier can use labor endpoints."
    assert owner(client, database).get("/labor/workers").status_code == 403


def test_naming_workers_on_an_accepted_request(client: TestClient, database: Session, site: Site) -> None:
    crew = labour_supplier(client, database)
    assign(database, site, crew)
    request = accepted_request(site, crew, workers=2)
    path = f"/labor/requests/{request['id']}/workers"
    ravi, suresh, mohan = (add_worker(crew, name) for name in ("Ravi", "Suresh", "Mohan"))
    painter = add_worker(crew, "Paul", "Painter")
    asleep = add_worker(crew, "Idle")
    crew.patch(f"/labor/workers/{asleep['id']}", json={"is_active": False})

    for body, expected in (
        ({"worker_ids": [painter["id"]]}, "Paul is a Painter; this request is for Mason."),
        ({"worker_ids": [asleep["id"]]}, "Idle is inactive."),
        (
            {"worker_ids": [ravi["id"], suresh["id"], mohan["id"]]},
            "This request has 2 workers allocated; name at most that many.",
        ),
    ):  # fmt: skip
        refused = crew.post(path, json=body)
        assert (refused.status_code, detail(refused)) == (409, expected)
    named = crew.post(path, json={"worker_ids": [ravi["id"], suresh["id"]]})
    assert [w["full_name"] for w in named.json()] == ["Ravi", "Suresh"]
    # The engineer and the builder see who is coming; the profile shows where they are.
    for reader in (site.engineer, site.builder):
        assert [w["worker_code"] for w in reader.get(f"/labor-requests/{request['id']}/workers").json()] == [
            "LW-0001", "LW-0002",
        ]  # fmt: skip
    assert crew.get(f"/labor/workers/{ravi['id']}").json()["current_allocation"]["project_id"] == site.project_id
    summary = crew.get("/labor/workers").json()["summary"]
    assert (summary["allocated"], summary["available"]) == (2, 2)
    # On one accepted request at a time; released before deactivating or changing trade.
    second = accepted_request(site, crew, workers=1)
    busy = crew.post(f"/labor/requests/{second['id']}/workers", json={"worker_ids": [ravi["id"]]})
    assert (busy.status_code, detail(busy)) == (409, "Ravi is already on another accepted request.")
    refused = crew.patch(f"/labor/workers/{ravi['id']}", json={"is_active": False})
    assert refused.status_code == 409 and "Release them before deactivating" in detail(refused)
    released = crew.delete(f"{path}/{ravi['id']}")
    assert [w["full_name"] for w in released.json()] == ["Suresh"]
    assert crew.post(f"/labor/requests/{second['id']}/workers", json={"worker_ids": [ravi["id"]]}).status_code == 200
    # Another supplier's request or worker is refused.
    rival = labour_supplier(client, database, "rival.crew@example.in", "9876500007")
    assert rival.post(path, json={"worker_ids": [mohan["id"]]}).status_code == 403
    rival_worker = add_worker(rival, "Rival")
    assert crew.post(path, json={"worker_ids": [rival_worker["id"]]}).status_code == 404


def test_the_site_engineer_records_each_worker_and_the_aggregate_follows(
    client: TestClient, database: Session, site: Site
) -> None:
    crew, request, (ravi, suresh) = crew_on_site(client, database, site)
    saved = sheet(site, request, [present(ravi, overtime_hours=2), {"worker_id": suresh["id"], "status": "absent"}])
    assert saved.status_code == 200, saved.text
    days = {row["worker_name"]: row for row in saved.json()}
    assert (days["Ravi Kumar"]["status"], days["Ravi Kumar"]["check_in"], days["Ravi Kumar"]["overtime_status"]) == (
        "PRESENT", "08:00:00", "PENDING",
    )  # fmt: skip
    assert (days["Ravi Kumar"]["completed_quantity"], days["Ravi Kumar"]["activity_status"]) == (80.0, "IN_PROGRESS")
    assert (days["Suresh Babu"]["status"], days["Suresh Babu"]["overtime_status"]) == ("ABSENT", "NONE")
    # The aggregate record follows the sheet.
    aggregate = database.scalars(select(LaborDailyRecord)).one()
    assert (aggregate.present_count, aggregate.absent_count, aggregate.half_day_count) == (1, 1, 0)
    assert (aggregate.overtime_workers, float(aggregate.overtime_hours)) == (1, 2.0)
    # Saving again changes the same rows (no duplicates) and is audited.
    sheet(site, request, [present(ravi, overtime_hours=2, status="half_day", regular_hours=4)])
    assert len(site.engineer.get(f"/labor-requests/{request['id']}/worker-attendance").json()) == 2
    audit = site.engineer.get(f"/labor-attendance/{days['Ravi Kumar']['id']}/audit").json()
    assert [entry["action"] for entry in audit] == ["CREATED", "UPDATED"]
    assert audit[1]["before"]["status"] == "PRESENT" and audit[1]["after"]["status"] == "HALF_DAY"

    # The rules of a day.
    for entries, expected in (
        ([{"worker_id": suresh["id"], "status": "leave", "regular_hours": 3}], 422),
        ([present(ravi, check_in="18:00", check_out="09:00")], 422),
        ([present(ravi, regular_hours=20, overtime_hours=6)], 422),
        ([present(ravi), present(ravi)], 422),
        ([{"worker_id": str(uuid.uuid4()), "status": "present"}], 409),
    ):
        assert sheet(site, request, entries).status_code == expected, entries
    assert sheet(site, request, [present(ravi)], TODAY + timedelta(days=1)).status_code == 400
    # Only the request's Site Engineer writes: never the supplier or the builder.
    path = f"/labor-requests/{request['id']}/worker-attendance/{TODAY.isoformat()}"
    for writer in (crew, site.builder, site.owner):
        assert put(writer, path, {"entries": [present(ravi)]}).status_code == 403
    # A photo must be the engineer's own upload.
    photo = site.engineer.post("/files/upload", files={"file": ("wall.png", PNG, "image/png")}).json()["url"]
    with_photo = sheet(site, request, [present(ravi, photo_urls=[photo])]).json()
    assert next(row for row in with_photo if row["worker_code"] == "LW-0001")["photo_urls"] == [photo]
    crew_photo = crew.post("/files/upload", files={"file": ("x.png", PNG, "image/png")}).json()["url"]
    assert sheet(site, request, [present(ravi, photo_urls=[crew_photo])]).status_code == 422

    # History stays when the worker leaves the register.
    crew.delete(f"/labor/requests/{request['id']}/workers/{suresh['id']}")
    crew.patch(f"/labor/workers/{suresh['id']}", json={"is_active": False})
    kept = crew.get("/labor/attendance", params={"worker_id": suresh["id"]}).json()
    assert [(row["status"], row["worker_active"]) for row in kept] == [("ABSENT", False)]
    assert database.get(LabourWorker, uuid.UUID(suresh["id"])) is not None


def test_the_supplier_monitors_but_never_writes(client: TestClient, database: Session, site: Site) -> None:
    crew, request, (ravi, suresh) = crew_on_site(client, database, site)
    yesterday = TODAY - timedelta(days=1)
    # Recorded yesterday and today (the request is moved to start yesterday for this).
    database.get(LaborRequest, uuid.UUID(request["id"])).start_date = yesterday
    database.commit()
    sheet(site, request, [present(ravi), {"worker_id": suresh["id"], "status": "leave"}], yesterday)
    sheet(site, request, [present(ravi, overtime_hours=1.5), present(suresh, status="half_day", regular_hours=4)])

    today = crew.get("/labor/attendance", params={"date": TODAY.isoformat()}).json()
    assert sorted((row["worker_code"], row["status"]) for row in today) == [
        ("LW-0001", "PRESENT"),
        ("LW-0002", "HALF_DAY"),
    ]
    assert all(row["project_title"] and row["recorded_by_name"] for row in today)
    history = crew.get("/labor/attendance", params={"worker_id": ravi["id"]}).json()
    assert [row["work_date"] for row in history] == [TODAY.isoformat(), yesterday.isoformat()]
    assert [r["status"] for r in crew.get("/labor/attendance", params={"status": "leave"}).json()] == ["LEAVE"]

    summary = crew.get(
        "/labor/attendance/summary", params={"date_from": yesterday.isoformat(), "date_to": TODAY.isoformat()}
    ).json()
    assert (summary["present"], summary["half_day"], summary["leave"], summary["absent"]) == (2, 1, 1, 0)
    assert summary["overtime_hours"] == 1.5 and summary["overtime_hours_by_status"]["pending"] == 1.5
    assert [(row["trade"], row["present"]) for row in summary["by_trade"]] == [("Mason", 2)]
    assert [
        (row["trade"], row["workers_named"], row["workers_allocated"]) for row in summary["project_allocation"]
    ] == [("Mason", 2, 2)]
    month = TODAY.strftime("%Y-%m")
    report = crew.get("/labor/attendance/monthly", params={"month": month}).json()
    lines = {line["worker_code"]: line for line in report["workers"]}
    if yesterday.month == TODAY.month:
        assert (lines["LW-0001"]["present"], lines["LW-0002"]["leave"], lines["LW-0002"]["half_day"]) == (2, 1, 1)
    assert report["totals"]["days_recorded"] == sum(line["days_recorded"] for line in report["workers"])
    assert crew.get("/labor/attendance/monthly", params={"month": "2026-13"}).status_code == 400

    # Read-only: the supplier writes no day and decides no overtime.
    day_id = next(row["id"] for row in today if row["worker_code"] == "LW-0001")
    path = f"/labor-requests/{request['id']}/worker-attendance/{TODAY.isoformat()}"
    assert put(crew, path, {"entries": [present(ravi)]}).status_code == 403
    refused = crew.post(f"/labor-attendance/{day_id}/overtime", json={"decision": "APPROVE"})
    assert (refused.status_code, detail(refused)) == (403, "Only the project's builder can approve or reject overtime.")
    # Another supplier sees none of it.
    rival = labour_supplier(client, database, "rival.crew@example.in", "9876500007")
    assert rival.get("/labor/attendance").json() == []
    assert rival.get(f"/labor-attendance/{day_id}/audit").status_code == 404


def test_disputes_keep_the_original_and_are_decided_by_the_engineer_or_builder(
    client: TestClient, database: Session, site: Site
) -> None:
    crew, request, (ravi, suresh) = crew_on_site(client, database, site)
    days = {
        row["worker_code"]: row
        for row in sheet(site, request, [present(ravi, overtime_hours=2), present(suresh)]).json()
    }
    ravi_day = days["LW-0001"]["id"]

    raised = crew.post(
        f"/labor/attendance/{ravi_day}/disputes",
        json={"reason": "Ravi was on approved leave", "proposed_status": "leave"},
    )
    assert raised.status_code == 200, raised.text
    dispute = raised.json()
    assert (dispute["status"], dispute["proposed_status"]) == ("OPEN", "LEAVE")
    assert dispute["original_record"]["status"] == "PRESENT" and dispute["original_record"]["overtime_hours"] == "2"
    again = crew.post(f"/labor/attendance/{ravi_day}/disputes", json={"reason": "Twice"})
    assert (again.status_code, detail(again)) == (409, "This day already has an open dispute.")
    assert crew.get("/labor/attendance", params={"worker_id": ravi["id"]}).json()[0]["open_dispute_id"] == dispute["id"]
    # Not the supplier, not another supplier: only the engineer or the builder decides.
    resolve = f"/labor-disputes/{dispute['id']}/resolve"
    assert crew.post(resolve, json={"decision": "ACCEPT"}).status_code == 404
    rival = labour_supplier(client, database, "rival.crew@example.in", "9876500007")
    assert rival.post(f"/labor/attendance/{ravi_day}/disputes", json={"reason": "Not mine"}).status_code == 404

    accepted = site.engineer.post(resolve, json={"decision": "ACCEPT", "note": "Leave confirmed"})
    assert accepted.status_code == 200, accepted.text
    assert (accepted.json()["status"], accepted.json()["current_record"]["status"]) == ("ACCEPTED", "LEAVE")
    assert accepted.json()["original_record"]["status"] == "PRESENT"  # the original is kept
    after = site.engineer.get(f"/labor-requests/{request['id']}/worker-attendance").json()
    ravi_now = next(row for row in after if row["worker_code"] == "LW-0001")
    assert (ravi_now["status"], ravi_now["regular_hours"], ravi_now["overtime_hours"], ravi_now["overtime_status"]) == (
        "LEAVE", 0.0, 0.0, "NONE",
    )  # fmt: skip
    aggregate = database.scalars(select(LaborDailyRecord)).one()
    assert (aggregate.present_count, aggregate.absent_count, aggregate.overtime_workers) == (1, 1, 0)
    assert detail(site.engineer.post(resolve, json={"decision": "REJECT"})) == "This dispute is already accepted."

    # A rejected dispute leaves the record as it was; the builder may decide too.
    suresh_day = days["LW-0002"]["id"]
    overtime_claim = {"reason": "He worked 2h overtime", "proposed_overtime_hours": 2}
    second = crew.post(f"/labor/attendance/{suresh_day}/disputes", json=overtime_claim).json()
    rejected = site.builder.post(f"/labor-disputes/{second['id']}/resolve", json={"decision": "REJECT", "note": "No"})
    assert rejected.json()["status"] == "REJECTED"
    assert rejected.json()["current_record"] == rejected.json()["original_record"]
    assert [row["status"] for row in crew.get("/labor/disputes").json()] == ["REJECTED", "ACCEPTED"]
    assert [row["status"] for row in site.engineer.get(f"/labor-requests/{request['id']}/disputes").json()] == [
        "REJECTED", "ACCEPTED",
    ]  # fmt: skip
    trail = [entry["action"] for entry in crew.get(f"/labor-attendance/{ravi_day}/audit").json()]
    assert trail == ["CREATED", "DISPUTE_RAISED", "DISPUTE_ACCEPTED"]


def test_overtime_waits_for_the_builder(client: TestClient, database: Session, site: Site) -> None:
    _crew, request, (ravi, suresh) = crew_on_site(client, database, site)
    days = {
        row["worker_code"]: row
        for row in sheet(site, request, [present(ravi, overtime_hours=3), present(suresh)]).json()
    }
    day = days["LW-0001"]["id"]
    assert (days["LW-0001"]["overtime_status"], days["LW-0002"]["overtime_status"]) == ("PENDING", "NONE")
    pending = site.builder.get(f"/projects/{site.project_id}/labor-overtime", params={"status": "pending"}).json()
    assert [row["id"] for row in pending] == [day]
    assert [row["id"] for row in site.engineer.get(f"/projects/{site.project_id}/labor-overtime").json()] == [day]

    decide = f"/labor-attendance/{day}/overtime"
    # Not the engineer who recorded it, not the owner.
    for who in (site.engineer, site.owner):
        assert who.post(decide, json={"decision": "APPROVE"}).status_code == 403
    approved = site.builder.post(decide, json={"decision": "APPROVE", "note": "Slab pour"})
    assert (approved.json()["overtime_status"], approved.json()["overtime_note"]) == ("APPROVED", "Slab pour")
    assert approved.json()["overtime_decided_by_name"]
    assert detail(site.builder.post(decide, json={"decision": "REJECT"})) == (
        "This day has no overtime waiting for a decision."
    )
    # Changing the hours sends it back for a decision; unchanged hours keep the decision.
    kept = sheet(site, request, [present(ravi, overtime_hours=3, activity="Plastering")]).json()
    assert next(r for r in kept if r["id"] == day)["overtime_status"] == "APPROVED"
    changed = sheet(site, request, [present(ravi, overtime_hours=4)]).json()
    assert next(r for r in changed if r["id"] == day)["overtime_status"] == "PENDING"
    rejected = site.builder.post(decide, json={"decision": "REJECT"})
    assert rejected.json()["overtime_status"] == "REJECTED"
    actions = [entry["action"] for entry in site.builder.get(f"/labor-attendance/{day}/audit").json()]
    assert actions == ["CREATED", "OVERTIME_APPROVED", "UPDATED", "UPDATED", "OVERTIME_REJECTED"]


def test_the_builder_reviews_disputes_and_reads_the_history_through_the_existing_routes(
    client: TestClient, database: Session, site: Site
) -> None:
    """The routes the builder's Site Activity panel calls, in its order, and who is refused."""
    crew, request, (ravi, _suresh) = crew_on_site(client, database, site)
    day = sheet(site, request, [present(ravi, overtime_hours=2)]).json()[0]["id"]
    dispute = crew.post(
        f"/labor/attendance/{day}/disputes", json={"reason": "No overtime", "proposed_overtime_hours": 0}
    )
    assert dispute.status_code == 200, dispute.text

    # 1. the project's requests, 2. each accepted request's disputes, 3. the decision.
    requests = site.builder.get(f"/projects/{site.project_id}/labor-requests").json()
    assert [row["id"] for row in requests if row["status"] == "ACCEPTED"] == [request["id"]]
    listed = site.builder.get(f"/labor-requests/{request['id']}/disputes", params={"status": "open"}).json()
    assert [row["id"] for row in listed] == [dispute.json()["id"]]
    decided = site.builder.post(
        f"/labor-disputes/{listed[0]['id']}/resolve", json={"decision": "ACCEPT", "note": "Gate register"}
    )
    assert decided.status_code == 200, decided.text
    assert (decided.json()["resolution_note"], decided.json()["current_record"]["overtime_hours"]) == (
        "Gate register",
        "0",
    )

    # The history names who did what, with the before and after and the note.
    trail = site.builder.get(f"/labor-attendance/{day}/audit").json()
    assert [entry["action"] for entry in trail] == ["CREATED", "DISPUTE_RAISED", "DISPUTE_ACCEPTED"]
    assert trail[0]["before"] is None and trail[0]["actor_name"] == site.engineer.user.name
    accepted = trail[-1]
    assert (accepted["actor_name"], accepted["note"]) == (site.builder.user.name, "Gate register")
    assert (accepted["before"]["overtime_hours"], accepted["after"]["overtime_hours"]) == ("2", "0")
    assert all(entry["created_at"] for entry in trail)

    # Another builder, the House Owner and an unrelated Labour Supplier are refused.
    stranger = builder(client, database, "other.builder@example.in", "9876500009")
    assert stranger.get(f"/labor-requests/{request['id']}/disputes").status_code in (403, 404)
    assert stranger.get(f"/labor-attendance/{day}/audit").status_code == 404
    assert stranger.post(f"/labor-disputes/{listed[0]['id']}/resolve", json={"decision": "REJECT"}).status_code == 404
    assert site.owner.get(f"/labor-attendance/{day}/audit").status_code == 404
    rival = labour_supplier(client, database, "rival.crew@example.in", "9876500007")
    assert rival.get(f"/labor-attendance/{day}/audit").status_code == 404


def test_the_count_attendance_still_works_on_its_own(client: TestClient, database: Session, site: Site) -> None:
    """Regression: a day kept only as counts (no worker sheet) is saved and read as before."""
    crew = labour_supplier(client, database)
    assign(database, site, crew)
    request = accepted_request(site, crew, workers=3)
    saved = put(
        site.engineer,
        f"/labor-requests/{request['id']}/daily-records/{TODAY.isoformat()}",
        {"present_count": 2, "absent_count": 1, "overtime_workers": 1, "overtime_hours": 2},
    )
    assert saved.status_code == 200, saved.text
    assert [row["present_count"] for row in crew.get(f"/labor/requests/{request['id']}/daily-records").json()] == [2]
