"""Run only against a disposable empty database using OC_TEST_DSN."""

import os, secrets, sys, io
from pathlib import Path
import psycopg
from fastapi.testclient import TestClient
from openpyxl import Workbook

pw = secrets.token_hex(16)
os.environ.update(
    OC_ENTERPRISE="1",
    DATABASE_URL=os.environ["OC_TEST_DSN"],
    OC_ADMIN_PASSWORD=pw,
    OC_MODEL_GATEWAY="fake",
)
with psycopg.connect(os.environ["DATABASE_URL"]) as c:
    assert not c.execute("SELECT to_regclass('public.staff')").fetchone()[0]
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mvp"))
from app.main import app
from app.enterprise import db


def client(name):
    a = TestClient(app, base_url="https://testserver", headers={"X-OC": "1"})
    assert a.get("/api/team/state").status_code == 401
    a.post("/api/login", json=dict(name=name, password=pw)).raise_for_status()
    return a


admin = client("admin")
members = {}
for name in ("sales", "plan", "quality", "viewer"):
    admin.post(
        "/api/team/staff", json=dict(name=name, role=name, password=pw)
    ).raise_for_status()
    members[name] = client(name)
assert members["viewer"].post("/api/team/save", json={}).status_code == 403
assert admin.post("/api/workspace/confirm", json={}).status_code == 403
oid = "T1"
t = dict(
    erp=[
        dict(
            order_id=oid,
            change_version="V1",
            qty=100,
            status="released",
            due_date="2026-12-28",
        )
    ],
    mes=[
        dict(
            schedule_id="S1", order_id=oid, line_id="L1", planned_version="V1", qty=100
        )
    ],
    cap=[
        dict(
            line_id="L1",
            window_start="2026-12-01",
            window_end="2026-12-28",
            confirmed_capacity=120,
            pending_overtime=0,
        )
    ],
    wms=[
        dict(
            order_id=oid,
            batch_id="B1",
            sku="S1",
            available_qty=10,
            wms_hold_status="released",
        )
    ],
    qms=[dict(batch_id="B1", hold_status="released", record_version=1, signed_by="QA")],
)


def save(rev):
    return members["plan"].post(
        "/api/team/save", json=dict(tables=t, orderMeta={}, rev=rev)
    )


def sign(role, version=1, decision="approve", note=""):
    return members[role].post(
        "/api/team/confirm",
        json=dict(
            order_id=oid, rev=version, version=version, decision=decision, note=note
        ),
    )


assert save(0).status_code == 200
assert save(0).status_code == 409
assert sign("quality").status_code == 409
for name in ("sales", "plan", "quality"):
    res = sign(name)
    assert res.status_code == 200 and res.json()["final"] == (
        name == "quality"
    ), res.text
    assert sign(name).status_code == 409
t["cap"][0]["confirmed_capacity"] = 115
assert save(1).json()["versions"][oid] == 2
assert sign("sales").status_code == 409
assert sign("sales", 2, "reject").status_code == 422
assert sign("sales", 2, "reject", "重新确认").status_code == 200
assert sign("plan", 2).status_code == 409
t["erp"][0]["qty"] = 99
assert save(2).status_code == 200
assert sign("sales", 3).status_code == 200
admin.post("/api/team/staff", json=dict(name="sales", disable=True)).raise_for_status()
assert members["sales"].get("/api/team/state").status_code == 401
assert len(admin.get("/api/team/state").json()["records"]) == 5
book = Workbook()
book.active.append(["order_id", "qty"])
book.active.append([oid, 25])
f = io.BytesIO()
book.save(f)
assert admin.post("/api/team/excel", content=f.getvalue()).json()[1] == [oid, "25"]
try:
    with db() as c:
        c.execute("DELETE FROM journal WHERE false")
except psycopg.errors.RaiseException:
    pass
else:
    raise AssertionError("append only")
admin.post("/api/logout").raise_for_status()
assert admin.get("/api/team/state").status_code == 401
print(
    "PASS: login, role checks, signing order, revisions, reject, resubmit, audit, XLSX, logout"
)
