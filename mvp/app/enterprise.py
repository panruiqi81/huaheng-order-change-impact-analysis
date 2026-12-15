"""One installation per company. Serialize edits, retain historical snapshots."""

from contextlib import contextmanager
import hashlib
import os
import secrets
import threading
from datetime import datetime, timezone
from io import BytesIO
from zipfile import ZipFile

import psycopg
from psycopg.types.json import Jsonb
from fastapi import HTTPException, Request, Response
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

try:
    from psycopg_pool import ConnectionPool
except ImportError:  # pragma: no cover - fallback when psycopg_pool is absent
    ConnectionPool = None

from .workspace_service import build_snapshot_from_tables, oc_evaluate

ROLES = ("admin", "sales", "plan", "quality", "viewer")
STEPS = ("sales", "plan", "quality")
LABEL = dict(zip(ROLES, ("管理员", "销售", "计划", "质检", "只读")))
EMPTY = dict(
    tables={k: [] for k in ("erp", "mes", "cap", "wms", "qms")},
    orderMeta={},
    versions={},
)

_pool_lock = threading.Lock()
_pool = None
_pool_dsn = None


def _get_pool():
    global _pool, _pool_dsn
    if ConnectionPool is None:
        return None
    dsn = os.environ["DATABASE_URL"]
    with _pool_lock:
        if _pool is not None and _pool_dsn != dsn:
            try:
                _pool.close()
            except Exception:
                pass
            _pool = None
        if _pool is None:
            min_size = max(1, int(os.environ.get("OC_DB_POOL_MIN", "1")))
            max_size = max(min_size, int(os.environ.get("OC_DB_POOL_MAX", "10")))
            _pool = ConnectionPool(
                dsn,
                min_size=min_size,
                max_size=max_size,
                timeout=10,
                kwargs={"connect_timeout": 5},
                open=True,
            )
            _pool_dsn = dsn
        return _pool


def close_pool():
    global _pool, _pool_dsn
    with _pool_lock:
        if _pool is not None:
            try:
                _pool.close()
            finally:
                _pool = None
                _pool_dsn = None


@contextmanager
def db():
    pool = _get_pool()
    if pool is not None:
        with pool.connection() as c:
            with c.transaction():
                yield c
    else:
        with psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=5) as c:
            yield c


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def password_hash(password, salt):
    return hashlib.scrypt(
        password.encode(), salt=salt.encode(), n=32768, r=8, p=1, maxmem=67108864
    ).hex()


def _validate_password(password):
    if not isinstance(password, str) or not 12 <= len(password) <= 256:
        raise HTTPException(422, "密码须为 12 至 256 个字符")


def _client_ip(request: Request) -> str:
    if os.getenv("OC_TRUST_PROXY") == "1":
        xff = request.headers.get("x-forwarded-for", "").strip()
        if xff:
            return xff.split(",")[0].strip()[:64]
    return (request.client.host if request.client else "unknown")[:64]


def audit(c, actor, action, detail):
    c.execute(
        "INSERT INTO journal(actor,action,detail) VALUES(%s,%s,%s)",
        (actor, action, detail),
    )


def account(c, name, role, password):
    if (
        role not in ROLES
        or not 1 <= len(name.strip()) <= 60
        or not 12 <= len(password) <= 256
    ):
        raise HTTPException(422, "请检查用户名和角色，密码须为 12 至 256 个字符")
    salt = secrets.token_hex(16)
    c.execute(
        "INSERT INTO staff VALUES (%s,%s,%s,%s,true)",
        (name.strip(), role, salt, password_hash(password, salt)),
    )


def setup():
    with db() as c:
        c.execute("""
        SELECT pg_advisory_xact_lock(584119);
        CREATE TABLE IF NOT EXISTS staff(
          name text PRIMARY KEY, role text, salt text, verifier text, active boolean);
        CREATE TABLE IF NOT EXISTS sessions(
          token text PRIMARY KEY, name text REFERENCES staff, expires timestamptz);
        CREATE TABLE IF NOT EXISTS versions(
          rev bigint PRIMARY KEY, data jsonb, actor text, at timestamptz DEFAULT now());
        CREATE TABLE IF NOT EXISTS decisions(
          seq bigserial PRIMARY KEY, oid text, version bigint, stage text, data jsonb,
          UNIQUE (oid,version,stage));
        CREATE TABLE IF NOT EXISTS journal(
          seq bigserial PRIMARY KEY, actor text, action text, detail text, at timestamptz DEFAULT now());
        CREATE INDEX IF NOT EXISTS idx_journal_actor_action_at
          ON journal(actor, action, at DESC);
        CREATE INDEX IF NOT EXISTS idx_journal_action_detail_at
          ON journal(action, detail, at DESC);
        CREATE INDEX IF NOT EXISTS idx_sessions_expires
          ON sessions(expires);
        CREATE INDEX IF NOT EXISTS idx_decisions_oid_seq
          ON decisions(oid, seq DESC);
        CREATE OR REPLACE FUNCTION deny_change() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'append only'; END; $$;
        """)
        for table in ("journal", "decisions", "versions"):
            c.execute(
                f"""CREATE OR REPLACE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE
                       ON {table} FOR EACH STATEMENT EXECUTE FUNCTION deny_change()"""
            )
        if not c.execute("SELECT 1 FROM staff LIMIT 1").fetchone():
            account(c, "admin", "admin", os.environ["OC_ADMIN_PASSWORD"])
        c.execute(
            "INSERT INTO versions VALUES (0,%s,'system',now()) ON CONFLICT DO NOTHING",
            (Jsonb(EMPTY),),
        )


def identify(token):
    with db() as c:
        return c.execute(
            """SELECT name,role FROM sessions JOIN staff USING(name)
              WHERE token=%s AND expires>now() AND active""",
            (digest(token),),
        ).fetchone()


def latest(c, lock=False):
    if lock:
        c.execute("SELECT pg_advisory_xact_lock(584119)")
    return c.execute(
        "SELECT rev,data FROM versions ORDER BY rev DESC LIMIT 1"
    ).fetchone()


def relevant(tables, metadata, oid):
    rows = {
        k: [r for r in tables[k] if r.get("order_id") == oid]
        for k in ("erp", "mes", "wms")
    }
    lines = {r.get("line_id") for r in rows["mes"]}
    batches = {r.get("batch_id") for r in rows["wms"]}
    rows["cap"] = [r for r in tables["cap"] if r.get("line_id") in lines]
    rows["qms"] = [r for r in tables["qms"] if r.get("batch_id") in batches]
    return rows, metadata.get(oid)


def edit(c, actor, role, body):
    if role not in ("sales", "plan", "admin"):
        raise HTTPException(403, "当前角色不能修改台账")
    rev, old = latest(c, True)
    if body.get("rev") != rev:
        raise HTTPException(409, "台账已更新，请刷新后重新核对")
    t, m = body.get("tables"), body.get("orderMeta")
    if (
        not isinstance(m, dict)
        or not all(isinstance(v, dict) for v in m.values())
        or not isinstance(t, dict)
        or set(t) != set(EMPTY["tables"])
    ):
        raise HTTPException(422, "台账结构错误")
    ids = set()
    for k, rows in t.items():
        if (
            not isinstance(rows, list)
            or len(rows) > 10000
            or any(not isinstance(r, dict) for r in rows)
        ):
            raise HTTPException(422, "每张表最多 10000 条有效记录")
        if k in ("erp", "mes", "wms"):
            for row in rows:
                oid = row.get("order_id")
                if not isinstance(oid, str) or not oid.strip() or len(oid) > 100:
                    raise HTTPException(422, "订单编号无效")
                ids.add(oid)
    if role != "admin" and old["versions"] and not ids:
        raise HTTPException(403, "仅管理员可清空台账")
    versions = {}
    changed = set(old["versions"]) - ids
    for oid in ids:
        if relevant(t, m, oid) != relevant(old["tables"], old["orderMeta"], oid):
            changed.add(oid)
        versions[oid] = rev + 1 if oid in changed else old["versions"][oid]
    data = dict(tables=t, orderMeta=m, versions=versions)
    c.execute(
        "INSERT INTO versions(rev,data,actor) VALUES(%s,%s,%s)",
        (rev + 1, Jsonb(data), actor),
    )
    audit(c, actor, "更新台账", f"R{rev+1} " + ", ".join(sorted(changed)))
    return dict(rev=rev + 1, versions=versions)


def decide(c, actor, role, body):
    if role not in STEPS:
        raise HTTPException(403, "请使用销售、计划或质检账号会签")
    rev, d = latest(c, True)
    oid = body.get("order_id")
    v = d["versions"].get(oid)
    if not v or v != body.get("version") or rev != body.get("rev"):
        raise HTTPException(409, "订单或台账已变更，请刷新核对")
    choice, note = body.get("decision"), str(body.get("note", "")).strip()
    if choice not in ("approve", "reject") or (choice == "reject" and not note):
        raise HTTPException(422, "退回请填写原因")
    prev = [
        r[0]
        for r in c.execute(
            "SELECT data FROM decisions WHERE oid=%s AND version=%s ORDER BY seq",
            (oid, v),
        )
    ]
    if (
        len(prev) >= len(STEPS)
        or any(p["decision"] == "reject" for p in prev)
        or STEPS[len(prev)] != role
    ):
        raise HTTPException(409, "会签顺序为销售、计划、质检。退回后须修改订单再提交")
    rr = oc_evaluate(build_snapshot_from_tables(d["tables"]), oid)
    status = rr["overall_status"]
    if choice == "approve" and status in ("MANUAL_REVIEW", "HARD_STOP"):
        raise HTTPException(409, "请先补齐数据或处理冻结批次")
    meta = d["orderMeta"].get(oid, {})
    rec = dict(
        order_id=oid,
        version=v,
        rev=rev,
        stage=role,
        dept=LABEL[role],
        reviewer=actor,
        decision=choice,
        note=note,
        overall_status=status,
        customer=meta.get("customer", ""),
        product=meta.get("product", ""),
        final=choice == "reject" or role == STEPS[-1],
        confirmed_at=datetime.now(timezone.utc).isoformat(timespec="seconds"),
    )
    c.execute(
        "INSERT INTO decisions(oid,version,stage,data) VALUES(%s,%s,%s,%s)",
        (oid, v, role, Jsonb(rec)),
    )
    audit(
        c, actor, "会签" if choice == "approve" else "退回", f"{oid} R{v} {LABEL[role]}"
    )
    return rec


def install(app):
    enabled = os.getenv("OC_ENTERPRISE") == "1"
    if enabled:
        setup()

    @app.on_event("shutdown")
    def _shutdown_pool():
        close_pool()

    @app.get("/api/mode")
    def mode():
        return {"enterprise": enabled}

    @app.get("/readyz")
    def ready():
        if enabled:
            with db() as c:
                c.execute("SELECT rev FROM versions ORDER BY rev DESC LIMIT 1")
        return {"status": "ready", "enterprise": enabled}

    if not enabled:
        return

    @app.middleware("http")
    async def require_session(request: Request, call_next):
        path = request.url.path
        if request.method != "GET" and request.headers.get("x-oc") != "1":
            return JSONResponse({"detail": "请求来源无效"}, 403)
        if path.startswith("/api/") and path not in ("/api/mode", "/api/login"):
            user = await run_in_threadpool(identify, request.cookies.get("oc", ""))
            if not user:
                return JSONResponse({"detail": "请登录或重新登录"}, 401)
            request.state.user = user
            if not path.startswith("/api/team/") and path not in (
                "/api/health",
                "/api/logout",
                "/api/workspace/ask",
                "/api/workspace/ask-stream",
                "/api/workspace/analyze",
            ):
                return JSONResponse({"detail": "企业模式不提供旧版接口"}, 403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.post("/api/login")
    def login(request: Request, body: dict, response: Response):
        name = str(body.get("name", "")).strip()[:60]
        ip = _client_ip(request)
        token = secrets.token_urlsafe(32)
        with db() as c:
            pair_count = c.execute(
                """SELECT count(*) FROM journal WHERE actor=%s AND action='登录失败'
                                 AND detail=%s AND at>now()-interval '5 minutes'""",
                (name, ip),
            ).fetchone()[0]
            ip_count = c.execute(
                """SELECT count(*) FROM journal WHERE action='登录失败'
                                 AND detail=%s AND at>now()-interval '5 minutes'""",
                (ip,),
            ).fetchone()[0]
            if pair_count >= 8 or ip_count >= 20:
                raise HTTPException(429, "请稍后再试")
            row = c.execute(
                "SELECT salt,verifier FROM staff WHERE name=%s AND active", (name,)
            ).fetchone()
            check = password_hash(
                str(body.get("password", ""))[:257], row[0] if row else "missing"
            )
            if not row or not secrets.compare_digest(check, row[1]):
                audit(c, name, "登录失败", ip)
                return JSONResponse({"detail": "登录失败"}, 401)
            c.execute("DELETE FROM sessions WHERE expires<=now()")
            c.execute(
                "INSERT INTO sessions VALUES (%s,%s,now()+interval '8 hours')",
                (digest(token), name),
            )
            audit(c, name, "登录", ip)
        response.set_cookie(
            "oc", token, max_age=28800, httponly=True, secure=True, samesite="strict"
        )
        return {"ok": True}

    @app.post("/api/logout")
    def logout(request: Request, response: Response):
        tok = request.cookies.get("oc", "")
        with db() as c:
            if tok:
                c.execute("DELETE FROM sessions WHERE token=%s", (digest(tok),))
            audit(c, request.state.user[0], "退出", "")
        response.delete_cookie("oc")
        return {"ok": True}

    @app.get("/api/team/state")
    def state(
        request: Request,
        records_limit: int = 500,
        records_before_seq: int | None = None,
    ):
        actor, role = request.state.user
        limit = max(1, min(int(records_limit), 2000))
        with db() as c:
            c.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            rev, data = latest(c)
            if records_before_seq is not None:
                rows = c.execute(
                    "SELECT seq,data FROM decisions WHERE seq<%s ORDER BY seq DESC LIMIT %s",
                    (records_before_seq, limit + 1),
                ).fetchall()
            else:
                rows = c.execute(
                    "SELECT seq,data FROM decisions ORDER BY seq DESC LIMIT %s",
                    (limit + 1,),
                ).fetchall()
            has_more = len(rows) > limit
            rows = rows[:limit]
            out = dict(
                **data,
                rev=rev,
                actor=actor,
                role=role,
                dept=LABEL[role],
                records=[r[1] for r in rows],
                has_more_records=has_more,
                next_before_seq=rows[-1][0] if (has_more and rows) else None,
            )
            if role == "admin":
                out["staff"] = c.execute(
                    "SELECT name,role,active FROM staff ORDER BY name"
                ).fetchall()
                out["journal"] = c.execute(
                    "SELECT at,actor,action,detail FROM journal ORDER BY seq DESC LIMIT 200"
                ).fetchall()
            return out

    @app.get("/api/team/decisions")
    def list_decisions(
        order_id: str | None = None,
        limit: int = 100,
        before_seq: int | None = None,
    ):
        lim = max(1, min(int(limit), 500))
        with db() as c:
            clauses, params = [], []
            if order_id:
                clauses.append("oid=%s")
                params.append(order_id.strip())
            if before_seq is not None:
                clauses.append("seq<%s")
                params.append(before_seq)
            where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
            params.append(lim + 1)
            rows = c.execute(
                f"SELECT seq,data FROM decisions {where} ORDER BY seq DESC LIMIT %s",
                tuple(params),
            ).fetchall()
            has_more = len(rows) > lim
            rows = rows[:lim]
            return {
                "records": [r[1] for r in rows],
                "has_more": has_more,
                "next_before_seq": rows[-1][0] if (has_more and rows) else None,
            }

    @app.post("/api/team/staff")
    def manage(request: Request, body: dict):
        actor, role = request.state.user
        if role != "admin":
            raise HTTPException(403, "需要管理员权限")
        name = str(body.get("name", "")).strip()
        with db() as c:
            if body.get("disable"):
                if name == actor:
                    raise HTTPException(409, "不能停用本账号")
                if not c.execute(
                    "UPDATE staff SET active=false WHERE name=%s", (name,)
                ).rowcount:
                    raise HTTPException(404, "账号不存在")
                c.execute("DELETE FROM sessions WHERE name=%s", (name,))
                audit(c, actor, "停用账号", name)
            elif body.get("enable"):
                if not c.execute(
                    "UPDATE staff SET active=true WHERE name=%s", (name,)
                ).rowcount:
                    raise HTTPException(404, "账号不存在")
                audit(c, actor, "启用账号", name)
            elif body.get("reset_password"):
                new_pw = str(body.get("password", ""))
                _validate_password(new_pw)
                salt = secrets.token_hex(16)
                if not c.execute(
                    "UPDATE staff SET salt=%s, verifier=%s WHERE name=%s",
                    (salt, password_hash(new_pw, salt), name),
                ).rowcount:
                    raise HTTPException(404, "账号不存在")
                c.execute("DELETE FROM sessions WHERE name=%s", (name,))
                audit(c, actor, "重置密码", name)
            else:
                if name == actor:
                    raise HTTPException(409, "账号已存在")
                try:
                    account(c, name, body.get("role"), str(body.get("password", "")))
                except psycopg.errors.UniqueViolation:
                    raise HTTPException(409, "账号已存在")
                audit(c, actor, "创建账号", name + " " + body["role"])
        return {"ok": True}

    @app.post("/api/team/password")
    def change_password(request: Request, body: dict):
        actor, _ = request.state.user
        old_pw = str(body.get("old_password", ""))
        new_pw = str(body.get("new_password", ""))
        _validate_password(new_pw)
        if old_pw == new_pw:
            raise HTTPException(422, "新密码不能与原密码相同")
        cur_tok = digest(request.cookies.get("oc", ""))
        with db() as c:
            row = c.execute(
                "SELECT salt,verifier FROM staff WHERE name=%s AND active", (actor,)
            ).fetchone()
            if not row or not secrets.compare_digest(
                password_hash(old_pw[:257], row[0]), row[1]
            ):
                raise HTTPException(401, "原密码不正确")
            salt = secrets.token_hex(16)
            c.execute(
                "UPDATE staff SET salt=%s, verifier=%s WHERE name=%s",
                (salt, password_hash(new_pw, salt), actor),
            )
            c.execute(
                "DELETE FROM sessions WHERE name=%s AND token<>%s", (actor, cur_tok)
            )
            audit(c, actor, "修改密码", "")
        return {"ok": True}

    @app.post("/api/team/save")
    def save(request: Request, body: dict):
        with db() as c:
            return edit(c, *request.state.user, body)

    @app.post("/api/team/confirm")
    def confirm(request: Request, body: dict):
        with db() as c:
            return decide(c, *request.state.user, body)

    @app.post("/api/team/excel")
    async def excel(request: Request):
        if request.state.user[1] not in ("admin", "sales", "plan"):
            raise HTTPException(403, "当前角色不能导入")
        buf = await request.body()
        return await run_in_threadpool(read_excel, buf)


def read_excel(buf):
    from openpyxl import load_workbook

    try:
        with ZipFile(BytesIO(buf)) as z:
            if len(buf) > 5000000 or sum(f.file_size for f in z.infolist()) > 30000000:
                raise ValueError()
        book = load_workbook(
            BytesIO(buf), read_only=True, data_only=True, keep_links=False
        )
        try:
            sheet = book.active
            if (
                not sheet
                or not sheet.max_row
                or sheet.max_row > 10001
                or sheet.max_column > 60
            ):
                raise ValueError()
            return [
                [
                    (
                        v.strftime("%Y-%m-%d")
                        if isinstance(v, datetime)
                        and not v.time().isoformat().strip("0:")
                        else str(v if v is not None else "")
                    )
                    for v in row
                ]
                for row in sheet.iter_rows(values_only=True)
            ]
        finally:
            book.close()
    except Exception:
        raise HTTPException(422, "请检查 Excel 活动工作表，最多 10000 行、60 列、5 MB")
