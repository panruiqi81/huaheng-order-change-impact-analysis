"""Regression for a live model confusing overtime with net shortage."""
import unittest
from app.workspace_service import _capacity_answer, _has_shortfall_contradiction


class CapacityGuard(unittest.TestCase):
    def test_overtime_is_not_supply_or_shortage(self):
        rr = {"capacity_check": {
            "confirmed_capacity": 900, "usable_inventory": 200, "pending_overtime": 150,
            "scenarios": [{"version": "V1", "qty": 1000, "supply": 1100, "gap": 0},
                          {"version": "V2", "qty": 1200, "supply": 1100, "gap": 100}]}}
        self.assertTrue(_has_shortfall_contradiction("实际短缺为150件。", rr)[0])
        self.assertIn("净缺口 100 件", _capacity_answer("按新版本还差多少件？加班能算进去吗？", rr))
        self.assertIn("净缺口 0 件", _capacity_answer("V1的缺口？", rr))
        self.assertIsNone(_capacity_answer("运费还差多少？", rr))
        self.assertIn("不完整", _capacity_answer("缺口？", {}))
