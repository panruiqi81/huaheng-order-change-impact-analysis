"""模型网关测试：噪声过滤、Issue #1 回归（多行提示词直传）、失败重试、JSONL 审计。

harness 通道用 mock 子进程测试，不依赖本机安装 DeepSeek Harness，可在 CI 运行。
"""

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from app import gateway as gwmod
from app.gateway import GatewayError, ModelGateway, strip_cli_noise

MULTILINE_PROMPT = "第一行：系统设定。\n第二行：LINE2_MARKER 必须完整送达。\n第三行：输出要求。"


class TestNoiseStrip(unittest.TestCase):
    def test_crashpad_and_plugin_noise_removed(self):
        raw = ("[1203/133426.159:ERROR:crashpad_client_win.cc(183)] TransactNamedPipe failed\n"
               "[llm-deepseek-account] model listing: 1 entries\n"
               "收到\n")
        self.assertEqual(strip_cli_noise(raw), "收到")

    def test_content_preserved(self):
        raw = "【草稿·待确认】正文第一行\n正文第二行"
        self.assertEqual(strip_cli_noise(raw), raw)


class TestFakeChannel(unittest.TestCase):
    def test_deterministic(self):
        with tempfile.TemporaryDirectory() as td:
            gw = ModelGateway("fake", log_dir=td)
            a = gw.complete("explanation", "系统", "用户提示词", task_id="T1")
            b = gw.complete("explanation", "系统", "用户提示词", task_id="T1")
            self.assertEqual(a["text"], b["text"])

    def test_jsonl_audit_full_prompt_and_hash(self):
        with tempfile.TemporaryDirectory() as td:
            gw = ModelGateway("fake", log_dir=td)
            rec = gw.complete("explanation", "系统设定", "用户材料", task_id="HH-TEST-0001")
            files = list(Path(td).glob("*.jsonl"))
            self.assertEqual(len(files), 1)
            logged = json.loads(files[0].read_text(encoding="utf-8").splitlines()[0])
            self.assertEqual(logged["task_id"], "HH-TEST-0001")
            self.assertIn("系统设定", logged["prompt"])
            self.assertIn("用户材料", logged["prompt"])
            self.assertEqual(logged["prompt_sha256"], gwmod.sha256_text(logged["prompt"]))
            self.assertEqual(logged["response_sha256"], gwmod.sha256_text(rec["text"]))
            self.assertTrue(logged["ok"])


class TestHarnessChannel(unittest.TestCase):
    """Issue #1 回归：必须绕过 dsh.cmd 直传完整多行提示词。"""

    def _make_gw(self, td):
        # 跨平台（BUG-6）：必须用正斜杠。Windows 反斜杠路径在 Linux runner 上被
        # PosixPath 视为单段文件名，gateway 的 parents[4] 会越界导致 CI 失败。
        fake_cli = "X:/FakeHarness/resources/runtime/cli/bin/dsh.cmd"
        with mock.patch.object(gwmod, "find_dsh_cli", return_value=fake_cli), \
             mock.patch.object(Path, "is_file", return_value=True), \
             mock.patch.object(Path, "exists", return_value=True):
            return ModelGateway("harness", log_dir=td)

    def test_multiline_prompt_passed_intact(self):
        with tempfile.TemporaryDirectory() as td:
            gw = self._make_gw(td)
            captured = {}

            def fake_run(args, **kw):
                captured["args"] = args
                captured["kw"] = kw
                return subprocess.CompletedProcess(args, 0, stdout="收到\n", stderr="")

            with mock.patch.object(gwmod.subprocess, "run", side_effect=fake_run):
                out = gw.complete("smoke", "系统", MULTILINE_PROMPT, task_id="T2")
            args = captured["args"]
            # 直接调用 Electron exe，而不是 dsh.cmd 批处理 shim
            self.assertTrue(args[0].endswith("DeepSeek Harness.exe"))
            self.assertIn("--expose-internals", args)
            # 多行提示词完整出现在最后一个参数中（cmd.exe 截断回归）
            self.assertIn("LINE2_MARKER", args[-1])
            self.assertIn("第三行", args[-1])
            self.assertEqual(captured["kw"]["env"]["ELECTRON_RUN_AS_NODE"], "1")
            # 中性工作目录，不是仓库目录
            self.assertNotIn("huaheng", captured["kw"]["cwd"])
            self.assertEqual(out["text"], "收到")

    def test_failure_retries_once_then_raises(self):
        with tempfile.TemporaryDirectory() as td:
            gw = self._make_gw(td)
            calls = []

            def fake_run(args, **kw):
                calls.append(1)
                return subprocess.CompletedProcess(args, 1, stdout="", stderr="boom")

            with mock.patch.object(gwmod.subprocess, "run", side_effect=fake_run):
                with self.assertRaises(GatewayError):
                    gw.complete("smoke", "系统", "材料", task_id="T3")
            self.assertEqual(len(calls), 2)  # 重试一次（f32）
            logfile = next(Path(td).glob("*.jsonl"))
            logged = [json.loads(l) for l in logfile.read_text(encoding="utf-8").splitlines()]
            self.assertEqual(len(logged), 2)
            self.assertFalse(any(r["ok"] for r in logged))

    def test_noise_in_stdout_filtered(self):
        with tempfile.TemporaryDirectory() as td:
            gw = self._make_gw(td)
            noisy = "[1203/133426.159:ERROR:x] TransactNamedPipe\n[llm-deepseek-account] model listing\n最终答案"

            def fake_run(args, **kw):
                return subprocess.CompletedProcess(args, 0, stdout=noisy, stderr="")

            with mock.patch.object(gwmod.subprocess, "run", side_effect=fake_run):
                out = gw.complete("smoke", "系统", "材料", task_id="T4")
            self.assertEqual(out["text"], "最终答案")


class TestChannelSelection(unittest.TestCase):
    def test_invalid_kind_raises(self):
        with self.assertRaises(GatewayError):
            ModelGateway("not-a-channel")

    def test_explicit_env_wins(self):
        with mock.patch.dict(os.environ, {"OC_MODEL_GATEWAY": "fake"}):
            self.assertEqual(gwmod.detect_kind(), "fake")


    def test_log_redaction_and_retention_pruning(self):
        with tempfile.TemporaryDirectory() as td:
            old_file = Path(td) / "20200101.jsonl"
            old_file.write_text("{}\n", encoding="utf-8")
            old_ts = 1577836800  # 2020-01-01
            os.utime(old_file, (old_ts, old_ts))
            gwmod._last_log_prune_day = ""
            with mock.patch.dict(os.environ, {"OC_LOG_REDACT_BODY": "1", "OC_LOG_RETENTION_DAYS": "30"}):
                gw = ModelGateway("fake", log_dir=Path(td))
                rec = gw.complete("redact_test", "秘密系统提示", "敏感订单台账", task_id="T-REDACT")
            self.assertFalse(old_file.exists())
            logfile = next(Path(td).glob("*.jsonl"))
            entry = json.loads(logfile.read_text(encoding="utf-8").splitlines()[-1])
            self.assertEqual(entry["prompt"], "[REDACTED]")
            self.assertEqual(entry["response_raw"], "[REDACTED]")
            self.assertEqual(len(rec["prompt_sha256"]), 64)

    def test_cloud_circuit_breaker_recovers_after_cooldown(self):
        gwmod._cloud_403_tripped_until = 0.0
        self.assertFalse(gwmod._is_cloud_tripped())
        gwmod._cloud_403_tripped_until = gwmod.time.monotonic() + 60.0
        self.assertTrue(gwmod._is_cloud_tripped())
        gwmod._cloud_403_tripped_until = gwmod.time.monotonic() - 1.0
        self.assertFalse(gwmod._is_cloud_tripped())


if __name__ == "__main__":
    unittest.main()