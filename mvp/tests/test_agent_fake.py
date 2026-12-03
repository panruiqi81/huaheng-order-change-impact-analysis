"""Agent 工作流测试（fake 确定性通道，不调用真实模型）。

覆盖：17 个评估用例的规则结论与运行状态、MANUAL_REVIEW 不调模型、
无通道转人工、红线违规重试一次仍违规则整次转人工、模型故障转人工、
人工复核闸门（具名/不可重复/状态约束）、审计任务编号。
"""

import tempfile
import unittest

from app.agent import run_agent
from app.gateway import GatewayError, ModelGateway
from app.store import ReviewError, RunStore
from eval.cases import CASES


class StubGateway:
    """行为可编程的网关替身：只实现 run_agent 用到的接口。"""

    kind = "stub"
    model = "stub-model"

    def __init__(self, behavior):
        self.behavior = behavior  # callable(purpose, user, n) -> text | raise
        self.n = 0

    def complete(self, purpose, system, user, task_id=""):
        self.n += 1
        text = self.behavior(purpose, user, self.n)
        return {"text": text, "call_id": f"stub{self.n}", "started_at": "2026-12-03T00:00:00+00:00",
                "duration_ms": 1, "ok": True, "prompt_sha256": "x", "response_sha256": "y"}


class TestAllScenarios(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.gw = ModelGateway("fake", log_dir=tempfile.mkdtemp())

    def setUp(self):
        self.store = RunStore(tempfile.mkdtemp())

    def test_every_case_matches_expectation(self):
        for case in CASES:
            with self.subTest(case=case.id):
                order = "O-999999" if case.id == "TC-17" else "O-202610-001"
                run = run_agent(order, case.id, self.gw, self.store)
                self.assertEqual(run["rules_result"]["overall_status"], case.expect)
                if case.expect == "MANUAL_REVIEW":
                    self.assertEqual(run["status"], "转人工")
                    self.assertEqual(run["calls"], [])  # 脏数据/缺失输入不调用模型（f32）
                else:
                    self.assertEqual(run["status"], "待人工复核")
                    pending = run["rules_result"]["pending"]
                    self.assertEqual(len(run["drafts"]), len(pending))
                    self.assertTrue(all(d["accepted"] for d in run["drafts"]))
                    self.assertTrue(run["explanation"]["accepted"])

    def test_task_id_format_and_versions(self):
        run = run_agent("O-202610-001", "TC-01", self.gw, self.store)
        t = run["task"]
        self.assertRegex(t["task_id"], r"^HH-\d{8}-[0-9a-f]{8}$")
        self.assertEqual(t["mvp_version"], "mvp-1.0.0")
        self.assertEqual(t["prompt_version"], "prompts-huaheng-1.0.0")
        self.assertEqual(t["model"]["gateway"], "fake")


class TestGatewaysAndGates(unittest.TestCase):
    def setUp(self):
        self.store = RunStore(tempfile.mkdtemp())
        self.fake = ModelGateway("fake", log_dir=tempfile.mkdtemp())

    def test_no_gateway_manual_review(self):
        run = run_agent("O-202610-001", "TC-01", None, self.store)
        self.assertEqual(run["status"], "转人工")
        self.assertEqual(run["calls"], [])
        self.assertTrue(any("模型通道不可用" in r for r in run["manual_review_reasons"]))
        # 规则结果仍保留，供人工使用
        self.assertEqual(run["rules_result"]["overall_status"], "ATTENTION")

    def test_gateway_error_manual_review(self):
        def boom(purpose, user, n):
            raise GatewayError("模拟通道故障")
        run = run_agent("O-202610-001", "TC-01", StubGateway(boom), self.store)
        self.assertEqual(run["status"], "转人工")
        self.assertTrue(any("模型故障" in r for r in run["manual_review_reasons"]))

    def test_explanation_retry_once_then_pass(self):
        good = self.fake  # 用 fake 生成合规文本
        state = {"first": True}

        def behavior(purpose, user, n):
            if purpose == "explanation" and state["first"]:
                state["first"] = False
                return "我们承诺按期交付。"  # 违反 RL-2/RL-8
            return good._fake(user)  # fake_responder 只依赖提示词内容

        stub = StubGateway(behavior)
        run = run_agent("O-202610-001", "TC-01", stub, self.store)
        self.assertEqual(run["status"], "待人工复核")
        self.assertTrue(run["explanation"]["accepted"])
        explanations = [c for c in run["calls"] if c["purpose"] == "explanation"]
        self.assertEqual(len(explanations), 2)  # 违规后重试一次

    def test_explanation_twice_violating_manual_review(self):
        def behavior(purpose, user, n):
            if purpose == "explanation":
                return "我们承诺按期交付 999 件。"
            raise AssertionError("解读未通过时不应继续生成草稿")
        run = run_agent("O-202610-001", "TC-01", StubGateway(behavior), self.store)
        self.assertEqual(run["status"], "转人工")
        self.assertTrue(any("影响解读两次未通过" in r for r in run["manual_review_reasons"]))

    def test_review_gate(self):
        run = run_agent("O-202610-001", "TC-01", self.fake, self.store)
        tid = run["task"]["task_id"]
        with self.assertRaises(ReviewError):
            self.store.review(tid, "", "approve")  # 必须具名
        with self.assertRaises(ReviewError):
            self.store.review(tid, "王建国", "maybe")  # decision 非法
        done = self.store.review(tid, "王建国", "approve", "草稿确认无误")
        self.assertEqual(done["status"], "已复核")
        self.assertEqual(done["review"]["reviewer"], "王建国")
        with self.assertRaises(ReviewError):
            self.store.review(tid, "王建国", "approve")  # 不可重复

    def test_review_reject(self):
        run = run_agent("O-202610-001", "TC-01", self.fake, self.store)
        done = self.store.review(run["task"]["task_id"], "李质量", "reject", "口径需调整")
        self.assertEqual(done["status"], "已驳回")

    def test_manual_run_not_reviewable(self):
        run = run_agent("O-202610-001", "TC-14", self.fake, self.store)
        with self.assertRaises(ReviewError):
            self.store.review(run["task"]["task_id"], "王建国", "approve")

    def test_unknown_scenario_raises(self):
        with self.assertRaises(ValueError):
            run_agent("O-202610-001", "TC-99", self.fake, self.store)


if __name__ == "__main__":
    unittest.main()