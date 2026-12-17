"""REST API 集成测试（FastAPI TestClient + fake 通道，不触网、不调真实模型）。"""

import os
import tempfile
import unittest

os.environ["OC_MODEL_GATEWAY"] = "fake"  # 必须在导入 app.main 前设置

from fastapi.testclient import TestClient  # noqa: E402

from app import main  # noqa: E402
from app.store import RunStore  # noqa: E402


class TestAPI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        main._gateway = None
        main._gateway_error = None
        main._store = RunStore(tempfile.mkdtemp())  # 隔离运行记录，不污染 out/runs
        cls.client = TestClient(main.app)

    def test_health(self):
        r = self.client.get("/api/health")
        self.assertEqual(r.status_code, 200)
        j = r.json()
        self.assertEqual(j["gateway"], "fake")
        self.assertEqual(j["mvp_version"], "mvp-1.0.0")
        self.assertEqual(j["prompt_version"], "prompts-huaheng-1.0.0")

    def test_scenarios_and_facts(self):
        self.assertEqual(len(self.client.get("/api/scenarios").json()), 17)
        self.assertEqual(len(self.client.get("/api/facts").json()), 32)

    def test_static_workbench(self):
        r = self.client.get("/")
        self.assertEqual(r.status_code, 200)
        self.assertIn("订单变更协同系统", r.text)

    def test_workspace_analyze_ask_and_confirm(self):
        tables = {
            "erp": [
                {"order_id": "SO-101", "change_version": "V1", "qty": 1000, "due_date": "2026-12-20", "status": "released"},
                {"order_id": "SO-101", "change_version": "V2", "qty": 1200, "due_date": "2026-12-15", "status": "proposed"},
            ],
            "mes": [{"schedule_id": "P-01", "order_id": "SO-101", "planned_version": "V1", "qty": 1000, "line_id": "L1"}],
            "cap": [{"line_id": "L1", "confirmed_capacity": 900, "pending_overtime": 150}],
            "wms": [{"order_id": "SO-101", "sku": "MAT-01", "batch_id": "B-01", "available_qty": 200, "wms_hold_status": "released"}],
            "qms": [{"batch_id": "B-01", "hold_status": "released", "record_version": 1, "signed_by": "质检部"}],
        }
        ar = self.client.post("/api/workspace/analyze", json={"order_id": "SO-101", "tables": tables})
        self.assertEqual(ar.status_code, 200)
        self.assertTrue(ar.json()["llm_used"])
        self.assertEqual(len(ar.json()["drafts"]), 3)

        qr = self.client.post("/api/workspace/ask", json={"question": "当前订单还差多少产能？", "order_id": "SO-101", "tables": tables})
        self.assertEqual(qr.status_code, 200)
        self.assertIn("SO-101", qr.json()["answer"])

        oos = self.client.post("/api/workspace/ask", json={"question": "明天天气怎么样？", "order_id": "SO-101", "tables": tables})
        self.assertEqual(oos.status_code, 200)
        self.assertIn("未包含", oos.json()["answer"])

        # 边界测试：空问题、超长问题、无意义符号
        self.assertEqual(self.client.post("/api/workspace/ask", json={"question": "   "}).status_code, 422)
        self.assertEqual(self.client.post("/api/workspace/ask", json={"question": "甲" * 1005}).status_code, 422)
        self.assertEqual(self.client.post("/api/workspace/ask", json={"question": "@#$%^&*"}).status_code, 422)

        cf = self.client.post("/api/workspace/confirm", json={
            "order_id": "SO-101", "reviewer": "张计划", "dept": "计划部", "decision": "approve", "note": "核对无误"
        })
        self.assertEqual(cf.status_code, 200)
        self.assertEqual(cf.json()["reviewer"], "张计划")

    def test_check_rules_only(self):
        r = self.client.post("/api/check", json={"order_id": "O-202610-001", "scenario": "TC-01"})
        self.assertEqual(r.status_code, 200)
        j = r.json()
        self.assertEqual(j["overall_status"], "ATTENTION")
        self.assertEqual(len(j["pending"]), 3)

    def test_check_unknown_scenario_422(self):
        r = self.client.post("/api/check", json={"scenario": "NOPE"})
        self.assertEqual(r.status_code, 422)

    def test_agent_run_and_review_flow(self):
        r = self.client.post("/api/agent/run", json={"order_id": "O-202610-001", "scenario": "TC-01"})
        self.assertEqual(r.status_code, 200)
        run = r.json()
        self.assertEqual(run["status"], "待人工复核")
        self.assertEqual(len(run["drafts"]), 3)
        tid = run["task"]["task_id"]

        got = self.client.get(f"/api/agent/runs/{tid}")
        self.assertEqual(got.status_code, 200)
        self.assertEqual(got.json()["task"]["task_id"], tid)

        listed = self.client.get("/api/agent/runs").json()
        self.assertIn(tid, [x["task_id"] for x in listed])

        rv = self.client.post("/api/review", json={
            "task_id": tid, "reviewer": "王建国", "decision": "approve", "note": "API 测试复核"})
        self.assertEqual(rv.status_code, 200)
        self.assertEqual(rv.json()["status"], "已复核")

        dup = self.client.post("/api/review", json={
            "task_id": tid, "reviewer": "王建国", "decision": "approve"})
        self.assertEqual(dup.status_code, 409)

    def test_dirty_snapshot_returns_200_manual(self):
        r = self.client.post("/api/agent/run", json={"order_id": "O-202610-001", "scenario": "TC-14"})
        self.assertEqual(r.status_code, 200)  # 模型故障/脏数据不是 HTTP 错误
        j = r.json()
        self.assertEqual(j["status"], "转人工")
        self.assertEqual(j["calls"], [])

    def test_review_unknown_task_409(self):
        r = self.client.post("/api/review", json={
            "task_id": "HH-00000000-deadbeef", "reviewer": "王建国", "decision": "approve"})
        self.assertEqual(r.status_code, 409)

    def test_get_unknown_run_404(self):
        self.assertEqual(self.client.get("/api/agent/runs/HH-00000000-deadbeef").status_code, 404)

    def test_review_requires_name(self):
        r = self.client.post("/api/agent/run", json={"scenario": "TC-06"})
        tid = r.json()["task"]["task_id"]
        bad = self.client.post("/api/review", json={"task_id": tid, "reviewer": " ", "decision": "approve"})
        self.assertIn(bad.status_code, (409, 422))



    def test_workspace_ask_stream_stages(self):
        tables = {
            "erp": [{"order_id": "SO-S1", "change_version": "V1", "qty": 500, "due_date": "2026-12-20", "status": "released"}],
            "mes": [{"schedule_id": "P-S1", "order_id": "SO-S1", "planned_version": "V1", "qty": 500, "line_id": "L1"}],
            "cap": [{"line_id": "L1", "confirmed_capacity": 400, "pending_overtime": 50}],
            "wms": [{"order_id": "SO-S1", "sku": "M1", "batch_id": "B-S1", "available_qty": 50, "wms_hold_status": "released"}],
            "qms": [{"batch_id": "B-S1", "hold_status": "released", "record_version": 1, "signed_by": "QA"}],
        }
        r = self.client.post("/api/workspace/ask-stream", json={
            "question": "还缺多少件？", "order_id": "SO-S1", "tables": tables, "scope": "single", "history": []
        })
        self.assertEqual(r.status_code, 200)
        import json as _json
        events = [_json.loads(line) for line in r.text.splitlines() if line.strip()]
        self.assertTrue(any("stage" in e for e in events))
        self.assertTrue(any("part" in e for e in events))
        self.assertTrue(any("done" in e for e in events))
        bad = self.client.post("/api/workspace/ask-stream", json={"question": "   "})
        self.assertEqual(bad.status_code, 422)

if __name__ == "__main__":
    unittest.main()