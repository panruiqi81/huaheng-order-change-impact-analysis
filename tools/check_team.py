"""Run only against a disposable empty database using OC_TEST_DSN."""

import os, secrets, sys, io
from pathlib import Path
import psycopg
from fastapi.testclient import TestClient
from openpyxl import Workbook

pw = secrets.token_hex(16)
os.environ.update(
    OC_ENTERPRISE="1",
    OC_TRUST_PROXY="1",
    DATABASE_URL=os.environ["OC_TEST_DSN"],
    OC_ADMIN_PASSWORD=pw,
    OC_MODEL_GATEWAY="fake",
)
with psycopg.connect(os.environ["DATABASE_URL"]) as c:
    assert not c.execute("SELECT to_regclass('public.staff')").fetchone()[0]
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "mvp"))
from app.main import app
from app.enterprise import db, close_pool


def client(name, password=pw, ip="10.0.0.1"):
    a = TestClient(
        app,
        base_url="https://testserver",
        headers={"X-OC": "1", "X-Forwarded-For": ip},
    )
    assert a.get("/api/team/state").status_code == 401
    a.post("/api/login", json=dict(name=name, password=password)).raise_for_status()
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

# 账号停用、重新启用、管理员重置密码、员工自助改密
admin.post("/api/team/staff", json=dict(name="sales", disable=True)).raise_for_status()
assert members["sales"].get("/api/team/state").status_code == 401
admin.post("/api/team/staff", json=dict(name="sales", enable=True)).raise_for_status()
sales_pw2 = secrets.token_hex(16)
admin.post(
    "/api/team/staff",
    json=dict(name="sales", reset_password=True, password=sales_pw2),
).raise_for_status()
members["sales"] = client("sales", password=sales_pw2)
sales_pw3 = secrets.token_hex(16)
members["sales"].post(
    "/api/team/password", json=dict(old_password=sales_pw2, new_password=sales_pw3)
).raise_for_status()
assert members["sales"].get("/api/team/state").status_code == 200
client("sales", password=sales_pw3).post("/api/logout").raise_for_status()

# 分页查询 state 与 decisions
full_state = admin.get("/api/team/state").json()
assert len(full_state["records"]) == 5 and full_state["has_more_records"] is False
page1 = admin.get("/api/team/state?records_limit=2").json()
assert len(page1["records"]) == 2 and page1["has_more_records"] is True and page1["next_before_seq"]
dec_page = admin.get(f"/api/team/decisions?order_id={oid}&limit=2").json()
assert len(dec_page["records"]) == 2 and dec_page["has_more"] is True

# IP + 用户名复合防爆破：攻击者 IP 连续失败 8 次触发 429，但不锁死另一正常 IP 的登录
attacker = TestClient(
    app, base_url="https://testserver", headers={"X-OC": "1", "X-Forwarded-For": "198.51.100.9"}
)
for _ in range(8):
    assert attacker.post("/api/login", json=dict(name="admin", password="wrong-password-123")).status_code == 401
assert attacker.post("/api/login", json=dict(name="admin", password="wrong-password-123")).status_code == 429
legit = client("admin", ip="10.0.0.2")
legit.post("/api/logout").raise_for_status()

# Excel 导入
book = Workbook()
book.active.append(["order_id", "qty"])
book.active.append([oid, 25])
f = io.BytesIO()
book.save(f)
assert admin.post("/api/team/excel", content=f.getvalue()).json()[1] == [oid, "25"]

# 防篡改触发器与高频索引校验
with db() as c:
    idx_names = {
        r[0]
        for r in c.execute(
            "SELECT indexname FROM pg_indexes WHERE schemaname='public'"
        ).fetchall()
    }
    for expected in (
        "idx_journal_actor_action_at",
        "idx_journal_action_detail_at",
        "idx_sessions_expires",
        "idx_decisions_oid_seq",
    ):
        assert expected in idx_names, f"missing index {expected}"

try:
    with db() as c:
        c.execute("DELETE FROM journal WHERE false")
except psycopg.errors.RaiseException:
    pass
else:
    raise AssertionError("append only")

admin.post("/api/logout").raise_for_status()
assert admin.get("/api/team/state").status_code == 401
close_pool()
print(
    "PASS: login, IP rate-limit, role checks, signing order, revisions, reject, resubmit, "
    "disable/enable/reset/change-password, pagination, indexes, audit, XLSX, logout"
)
