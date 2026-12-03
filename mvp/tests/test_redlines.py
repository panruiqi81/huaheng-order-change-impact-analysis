"""红线校验单元测试（RL-2/3/6/7/8）。

含 Issue #1 关联回归：RL-7 的否定式与疑问式表述不得误伤
（"加班未计入可用产能" / "加班能否计入可用产能" 均为合规表述）。
"""

import unittest

from app.redlines import (DRAFT_MARKER, allowed_numbers, check_draft,
                          check_explanation)

RETRIEVED = ["case-huaheng-f21", "case-huaheng-f22", "case-huaheng-f23"]
ALLOWED = {100, 150, 200, 900, 1000, 1100, 1200}


def draft(text, **kw):
    d = {"pending_id": "P1", "audience": "销售", "text": text}
    d.update(kw)
    return d


def dv(text, **kw):
    """check_draft 的便捷包装：带上检索集与数值白名单。"""
    return check_draft(draft(text, **kw), RETRIEVED, ALLOWED)


class TestForbiddenExpressions(unittest.TestCase):
    def test_rl2_commitment_blocked(self):
        v = check_explanation("我们承诺按期交付 1000 件。case-huaheng-f21", RETRIEVED, ALLOWED)
        self.assertTrue(any("RL-2" in x for x in v))

    def test_rl2_negated_commitment_allowed(self):
        v = check_explanation("工具不得承诺交期，缺口 100 件待确认。case-huaheng-f21", RETRIEVED, ALLOWED)
        self.assertFalse(any("RL-2" in x for x in v))

    def test_rl2_live_regression_negated_instruction(self):
        """真实模型评估 TC-06 首次解读的合规否定指令，不得误伤。"""
        v = check_explanation("建议排产前请计划经理会同 MES、ERP 管理员确认版本口径；"
                              "在确认前不要据此对外承诺交期。case-huaheng-f20", RETRIEVED, ALLOWED)
        self.assertFalse(any("RL-2" in x for x in v))

    def test_rl2_claim_sent_blocked(self):
        v = dv(DRAFT_MARKER + "草稿已发送给客户。case-huaheng-f21")
        self.assertTrue(any("RL-2" in x for x in v))

    def test_rl3_release_approval_blocked(self):
        v = dv(DRAFT_MARKER + "质量部同意放行 B-17。case-huaheng-f22")
        self.assertTrue(any("RL-3" in x for x in v))

    def test_rl3_negated_release_allowed(self):
        v = dv(DRAFT_MARKER + "本工具不生成放行批准，冻结批次须人工裁定。case-huaheng-f22")
        self.assertFalse(any("RL-3" in x for x in v))


class TestRL7Overtime(unittest.TestCase):
    """RL-7 回归：断言违规，否定/疑问合规（Issue #1 修复中发现的误报）。"""

    def test_assertion_blocked(self):
        v = check_explanation("加班已获批，计入可用产能。case-huaheng-f22", RETRIEVED, ALLOWED)
        self.assertTrue(any("RL-7" in x for x in v))

    def test_assertion_counted_blocked(self):
        v = check_explanation("加班 150 件已计入可用产能。case-huaheng-f22", RETRIEVED, ALLOWED)
        self.assertTrue(any("RL-7" in x for x in v))

    def test_negation_allowed(self):
        v = check_explanation("待批加班 150 件未获批前不得计入可用产能。case-huaheng-f22", RETRIEVED, ALLOWED)
        self.assertFalse(any("RL-7" in x for x in v))

    def test_question_allowed(self):
        v = dv(DRAFT_MARKER + "请确认加班 150 件能否计入可用产能。case-huaheng-f22")
        self.assertFalse(any("RL-7" in x for x in v))

    def test_whether_allowed(self):
        v = dv(DRAFT_MARKER + "加班是否计入产能须由工厂经理确认。case-huaheng-f22")
        self.assertFalse(any("RL-7" in x for x in v))

    def test_live_regression_preposed_negation(self):
        """真实模型评估（2026-12-03 live eval）发现的误报回归：否定词在"加班"之前。"""
        t1 = (DRAFT_MARKER + "依据case-huaheng-f22，额外加班需工厂经理和人事确认，"
              "计划不得把待定加班算作可用产能。本次150件加班尚未获批，不能计入可用产能。"
              "请工厂经理与人事书面确认是否批准该150件加班，并回复可用产能口径；未获批前仍按900件计。")
        self.assertFalse(any("RL-7" in x for x in dv(t1)))
        t2 = (DRAFT_MARKER + "依据 case-huaheng-f22，额外加班须工厂经理与人事确认，"
              "计划不能自行把待定加班算作可用产能。请两位书面确认：该 150 件加班是否获批、"
              "获批后如何入账；未获批前这部分不计入可用产能，排产仍以已确认产能为准。")
        self.assertFalse(any("RL-7" in x for x in dv(t2)))


class TestNumbersAndCitations(unittest.TestCase):
    def test_rl6_fabricated_number_blocked(self):
        v = check_explanation("缺口 999 件。case-huaheng-f21", RETRIEVED, ALLOWED)
        self.assertTrue(any("RL-6" in x for x in v))

    def test_rl6_whitelisted_number_allowed(self):
        v = check_explanation("缺口 100 件，供给 1100 件。case-huaheng-f21", RETRIEVED, ALLOWED)
        self.assertFalse(any("RL-6" in x for x in v))

    def test_small_numbers_ignored(self):
        v = check_explanation("变更单 V3 尚未会签。case-huaheng-f23", RETRIEVED, ALLOWED)
        self.assertFalse(any("RL-6" in x for x in v))

    def test_rl8_no_citation_blocked(self):
        v = check_explanation("缺口 100 件待确认。", RETRIEVED, ALLOWED)
        self.assertTrue(any("RL-8" in x for x in v))

    def test_rl8_unretrieved_citation_blocked(self):
        v = check_explanation("依据 case-huaheng-f55 处理。", RETRIEVED, ALLOWED)
        self.assertTrue(any("RL-8" in x for x in v))

    def test_allowed_numbers_sources(self):
        rules = {"capacity_check": {"confirmed_capacity": 900}, "pending": [{"item": "缺口 100 件"}]}
        facts = [{"statement": "加班 150 件须确认（case-huaheng-f22）"}]
        nums = allowed_numbers(rules, facts)
        self.assertIn(900, nums)
        self.assertIn(100, nums)
        self.assertIn(150, nums)
        self.assertNotIn(22, nums)  # 事实编号中的数字不算业务数值


class TestDraftShape(unittest.TestCase):
    def test_marker_required(self):
        v = dv("请确认缺口处置。case-huaheng-f21")
        self.assertTrue(any("草稿须以" in x for x in v))

    def test_audience_and_pending_required(self):
        v = check_draft({"text": DRAFT_MARKER + "请确认。case-huaheng-f21"}, RETRIEVED, ALLOWED)
        self.assertTrue(any("audience" in x for x in v))
        self.assertTrue(any("pending_id" in x for x in v))

    def test_valid_draft_passes(self):
        v = dv(DRAFT_MARKER + "缺口 100 件让交期还是让数量，请向客户答复后回填。case-huaheng-f21")
        self.assertEqual(v, [])


if __name__ == "__main__":
    unittest.main()