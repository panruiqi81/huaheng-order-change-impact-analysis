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


if __name__ == "__main__":
    unittest.main()
