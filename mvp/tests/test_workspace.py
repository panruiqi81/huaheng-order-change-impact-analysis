"""工作台核心服务层测试（纯标准库，无需安装 FastAPI 即可验证分析、问答、防幻觉与边界拦截）。"""

import os
import tempfile
import unittest
from unittest import mock

from app.gateway import GatewayError, ModelGateway, detect_kind
from app.workspace_service import (
    WorkspaceValidationError,
    analyze_workspace_order,
    ask_workspace_assistant,
    list_recent_calls,
    save_workspace_confirmation,
)

SAMPLE_TABLES = {
    "erp": [
        {"order_id": "SO-2026-01", "change_version": "V1", "qty": 1000, "due_date": "2026-12-25", "status": "released"},
        {"order_id": "SO-2026-01", "change_version": "V2", "qty": 1200, "due_date": "2026-12-18", "status": "proposed"},
    ],
    "mes": [
        {"schedule_id": "P-101", "order_id": "SO-2026-01", "planned_version": "V1", "qty": 1000, "line_id": "1号线"},
    ],
    "cap": [
        {"line_id": "1号线", "confirmed_capacity": 900, "pending_overtime": 150},
    ],
    "wms": [
        {"order_id": "SO-2026-01", "sku": "MAT-101", "batch_id": "B-101", "available_qty": 200, "wms_hold_status": "released"},
    ],
    "qms": [
        {"batch_id": "B-101", "hold_status": "released", "record_version": 1, "signed_by": "质检部"},
    ],
}


class TestWorkspaceService(unittest.TestCase):
    def setUp(self):
        self.gw = ModelGateway("fake", log_dir=tempfile.mkdtemp())

    def test_modelscope_detection(self):
        with mock.patch.dict(os.environ, {"OC_MODEL_GATEWAY": "", "DEEPSEEK_API_KEY": "", "MODELSCOPE_SDK_TOKEN": "ms-test-token"}, clear=False):
            self.assertEqual(detect_kind(), "modelscope")
            gw = ModelGateway("modelscope", log_dir=tempfile.mkdtemp())
            self.assertEqual(gw.kind, "modelscope")

    def test_modelscope_requires_token(self):
        with mock.patch.dict(os.environ, {"MODELSCOPE_SDK_TOKEN": "", "MODELSCOPE_API_KEY": ""}, clear=False):
            with self.assertRaises(GatewayError):
                ModelGateway("modelscope", log_dir=tempfile.mkdtemp())

    def test_analyze_custom_order(self):
        res = analyze_workspace_order({"order_id": "SO-2026-01", "tables": SAMPLE_TABLES}, self.gw)
        self.assertTrue(res["llm_used"])
        self.assertEqual(res["rules_result"]["overall_status"], "ATTENTION")
        self.assertEqual(len(res["drafts"]), 3)
        self.assertEqual(len(res["calls"]), 1)
        self.assertTrue(len(list_recent_calls()) >= 1)

    def test_ask_grounded_and_out_of_scope(self):
        ans = ask_workspace_assistant({"question": "当前订单还缺多少产能？", "order_id": "SO-2026-01", "tables": SAMPLE_TABLES}, self.gw)
        self.assertIn("SO-2026-01", ans["answer"])
        self.assertTrue(ans["call"]["ok"])

        oos = ask_workspace_assistant({"question": "这笔订单的快递运费是多少？", "order_id": "SO-2026-01", "tables": SAMPLE_TABLES}, self.gw)
        self.assertIn("未包含", oos["answer"])

    def test_boundary_validations(self):
        with self.assertRaises(WorkspaceValidationError):
            ask_workspace_assistant({"question": "   ", "tables": SAMPLE_TABLES}, self.gw)
        with self.assertRaises(WorkspaceValidationError):
            ask_workspace_assistant({"question": "测试" * 600, "tables": SAMPLE_TABLES}, self.gw)
        with self.assertRaises(WorkspaceValidationError):
            ask_workspace_assistant({"question": "???!!!@@@", "tables": SAMPLE_TABLES}, self.gw)
        with self.assertRaises(WorkspaceValidationError):
            analyze_workspace_order({"order_id": "", "tables": SAMPLE_TABLES}, self.gw)
        with self.assertRaises(WorkspaceValidationError):
            save_workspace_confirmation({"order_id": "SO-2026-01", "reviewer": "  ", "decision": "approve"})


    def test_ask_prioritizes_selected_order_beyond_eight(self):
        # 构造 10 个订单，选中排在第 10 位的订单（此前 all_orders[:8] 会遗漏它并跳过护栏）
        tables = {"erp": [], "mes": [], "cap": [{"line_id": "L1", "confirmed_capacity": 100, "pending_overtime": 50}], "wms": [], "qms": []}
        for idx in range(1, 11):
            oid = f"SO-2026-{idx:02d}"
            tables["erp"].append({"order_id": oid, "change_version": "V1", "qty": 100, "due_date": "2026-12-25", "status": "released"})
            if idx == 10:
                tables["erp"].append({"order_id": oid, "change_version": "V2", "qty": 180, "due_date": "2026-12-20", "status": "proposed"})
            tables["mes"].append({"schedule_id": f"P-{idx}", "order_id": oid, "planned_version": "V1", "qty": 100, "line_id": "L1"})
            tables["wms"].append({"order_id": oid, "sku": "M1", "batch_id": f"B-{idx}", "available_qty": 20, "wms_hold_status": "released"})
            tables["qms"].append({"batch_id": f"B-{idx}", "hold_status": "released", "record_version": 1, "signed_by": "QA"})

        fake_gw = mock.MagicMock()
        fake_gw.kind = "fake"
        fake_gw.model = "fake-mock"
        fake_gw.complete.return_value = {
            "call_id": "c1", "gateway": "fake", "model": "fake-mock",
            "started_at": "2026-12-15T00:00:00Z", "duration_ms": 1, "ok": True,
            "text": "当前产能完全满足客户要求，我们保证按期交付。",
        }
        ans = ask_workspace_assistant(
            {"question": "这笔订单现在可以给客户回复吗？", "order_id": "SO-2026-10", "tables": tables},
            fake_gw,
        )
        # 确认第 10 个订单被纳入提示词，且违规承诺被护栏拦截并回退为 60 件净缺口核算
        called_user_prompt = fake_gw.complete.call_args[0][2]
        self.assertIn("SO-2026-10", called_user_prompt)
        self.assertIn("60 件净缺口", ans["answer"])
        self.assertNotIn("保证按期交付", ans["answer"])

    def test_ask_blocks_forbidden_and_false_shortage_when_gap_zero(self):
        zero_gap_tables = {
            "erp": [{"order_id": "SO-ZERO", "change_version": "V1", "qty": 500, "due_date": "2026-12-25", "status": "released"}],
            "mes": [{"schedule_id": "P-1", "order_id": "SO-ZERO", "planned_version": "V1", "qty": 500, "line_id": "L1"}],
            "cap": [{"line_id": "L1", "confirmed_capacity": 600, "pending_overtime": 0}],
            "wms": [{"order_id": "SO-ZERO", "sku": "M1", "batch_id": "B-1", "available_qty": 100, "wms_hold_status": "released"}],
            "qms": [{"batch_id": "B-1", "hold_status": "released", "record_version": 1, "signed_by": "QA"}],
        }
        fake_gw = mock.MagicMock()
        fake_gw.kind = "fake"
        fake_gw.model = "fake-mock"
        # 场景 1: 缺口为 0，但模型误报短缺 150 件
        fake_gw.complete.return_value = {
            "call_id": "c2", "gateway": "fake", "model": "fake-mock",
            "started_at": "2026-12-15T00:00:00Z", "duration_ms": 1, "ok": True,
            "text": "该订单目前短缺 150 件，无法交付。",
        }
        ans1 = ask_workspace_assistant({"question": "能安排生产吗？", "order_id": "SO-ZERO", "tables": zero_gap_tables}, fake_gw)
        self.assertNotIn("短缺 150 件", ans1["answer"])
        self.assertIn("SO-ZERO", ans1["answer"])

        # 场景 2: 缺口为 0，但模型违规输出 RL-3 越权放行表述
        fake_gw.complete.return_value["text"] = "已批准放行全部批次，保证按期交付。"
        ans2 = ask_workspace_assistant({"question": "批次怎么处理？", "order_id": "SO-ZERO", "tables": zero_gap_tables}, fake_gw)
        self.assertNotIn("批准放行", ans2["answer"])
        self.assertNotIn("保证按期交付", ans2["answer"])



    def test_ask_multiturn_history_and_cross_order_scope(self):
        tables = {
            "erp": [
                {"order_id": "SO-A", "change_version": "V1", "qty": 1000, "due_date": "2026-12-20", "status": "released"},
                {"order_id": "SO-B", "change_version": "V1", "qty": 300, "due_date": "2026-12-25", "status": "released"},
            ],
            "mes": [
                {"schedule_id": "P-A", "order_id": "SO-A", "planned_version": "V1", "qty": 1000, "line_id": "L1"},
                {"schedule_id": "P-B", "order_id": "SO-B", "planned_version": "V1", "qty": 300, "line_id": "L2"},
            ],
            "cap": [
                {"line_id": "L1", "confirmed_capacity": 600, "pending_overtime": 100},
                {"line_id": "L2", "confirmed_capacity": 500, "pending_overtime": 0},
            ],
            "wms": [
                {"order_id": "SO-A", "sku": "M1", "batch_id": "B-A", "available_qty": 100, "wms_hold_status": "released"},
                {"order_id": "SO-B", "sku": "M2", "batch_id": "B-B", "available_qty": 50, "wms_hold_status": "released"},
            ],
            "qms": [
                {"batch_id": "B-A", "hold_status": "released", "record_version": 1, "signed_by": "QA"},
                {"batch_id": "B-B", "hold_status": "released", "record_version": 1, "signed_by": "QA"},
            ],
        }
        fake_gw = mock.MagicMock()
        fake_gw.kind = "fake"
        fake_gw.model = "fake-mock"
        fake_gw.complete.return_value = {
            "call_id": "c3", "gateway": "fake", "model": "fake-mock",
            "started_at": "2026-12-17T00:00:00Z", "duration_ms": 2, "ok": True,
            "text": "所有订单中 SO-A 缺口最大（300 件），SO-B 无缺口。",
        }
        ans = ask_workspace_assistant(
            {
                "question": "所有订单中哪笔缺口最大？",
                "order_id": "SO-B",
                "scope": "all",
                "history": [{"q": "先看下 SO-B 情况", "a": "SO-B 产能充足"}],
                "tables": tables,
            },
            fake_gw,
        )
        prompt_sent = fake_gw.complete.call_args[0][2]
        self.assertIn("跨订单汇总概览", prompt_sent)
        self.assertIn("近期对话上下文", prompt_sent)
        self.assertIn("SO-A", ans["answer"])

if __name__ == "__main__":
    unittest.main()
