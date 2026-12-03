"""模型网关：统一调用入口，harness / deepseek / ollama / fake 四通道。

红线（case-huaheng-f32）：超时或故障重试一次，仍失败抛 GatewayError，
由 Agent 层整次转人工；本模块不做任何缓存兜底。
每次调用（含失败）写 JSONL 日志：提示词全文、原始回复、哈希、耗时。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

from . import MVP_ROOT

DEFAULT_TIMEOUT = int(os.environ.get("OC_MODEL_TIMEOUT", "120"))

# DeepSeek Harness 客户端 CLI 的常见安装位置；可用 DSH_CLI_PATH 覆盖
DSH_CANDIDATES = [
    os.environ.get("DSH_CLI_PATH", ""),
    r"D:\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd",
    r"C:\Program Files\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd",
    str(Path.home() / "AppData/Local/Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd"),
]

# headless profile 默认走官方 API 路由；此补丁把模型提供方切到客户端账号通道，
# 并启用账号插件、本地凭证与授权服务（与桌面客户端同一登录态，不含任何密钥）。
HARNESS_PATCH = """\
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: deepseek-account
    model: deepseek-flash
    reasoningEffort: low
- id: deepseek-account
  name: "@deepseek-ai/dsh-deepseek-account"
  disabled: false
  config:
    desktopPlatform: win32
- id: credentials
  name: "@deepseek-ai/dsh-credentials-local"
  disabled: false
- id: authorization
  name: "@deepseek-ai/dsh-authorization"
  disabled: false
"""

# headless 是带文件工具的 Agent 运行时：明确要求它只做文本生成，不探索环境
HARNESS_FRAMING = (
    "【通道约束】本消息是纯文本生成任务：不要调用任何工具，不要读写文件，不要探索目录，"
    "仅根据本消息给出的材料直接输出最终答案。\n\n"
)

# CLI stdout 中混入的崩溃上报/插件噪声行（见 Issue #1），解析时必须过滤
NOISE_PATTERNS = [
    re.compile(r"^\[\d{4}/\d{6}\."),            # crashpad 时间戳行
    re.compile(r"^\[llm-deepseek-account\]"),    # 模型清单加载提示
    re.compile(r"^dsh: warning"),
    re.compile(r"^\S+ \(@deepseek-ai/"),         # 插件 pending 提示
    re.compile(r"TransactNamedPipe"),
]


class GatewayError(Exception):
    """模型通道不可用或调用失败；Agent 层据此转人工。"""


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def strip_cli_noise(stdout: str) -> str:
    lines = []
    for line in stdout.splitlines():
        if any(p.search(line) for p in NOISE_PATTERNS):
            continue
        lines.append(line)
    return "\n".join(lines).strip()


def find_dsh_cli() -> str | None:
    for cand in DSH_CANDIDATES:
        if cand and Path(cand).is_file():
            return cand
    return None


def detect_kind() -> str | None:
    """通道自动选择：显式指定 > 官方密钥 > Harness 客户端 > 本地 Ollama。"""
    explicit = os.environ.get("OC_MODEL_GATEWAY", "").strip().lower()
    if explicit:
        return explicit
    if os.environ.get("DEEPSEEK_API_KEY"):
        return "deepseek"
    if find_dsh_cli():
        return "harness"
    try:
        with urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=2) as r:
            if r.status == 200:
                return "ollama"
    except (OSError, urllib.error.URLError):
        pass
    return None


class ModelGateway:
    def __init__(self, kind: str | None = None, log_dir: Path | None = None,
                 timeout: int = DEFAULT_TIMEOUT):
        self.kind = (kind or detect_kind() or "").lower()
        if self.kind not in ("harness", "deepseek", "ollama", "fake"):
            raise GatewayError(
                f"模型通道不可用（kind={self.kind!r}）。可选：设置 DEEPSEEK_API_KEY（deepseek）、"
                "安装并登录 DeepSeek Harness 客户端（harness）、启动 Ollama（ollama），"
                "或显式 OC_MODEL_GATEWAY=fake 仅跑测试。"
            )
        self.timeout = timeout
        self.log_dir = Path(log_dir) if log_dir else MVP_ROOT / "out" / "logs"
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self.model = {
            "harness": "deepseek-flash",
            "deepseek": os.environ.get("OC_DEEPSEEK_MODEL", "deepseek-chat"),
            "ollama": os.environ.get("OC_OLLAMA_MODEL", "qwen2.5:0.5b"),
            "fake": "fake-deterministic",
        }[self.kind]
        self._patch_path: Path | None = None
        self._workdir: Path | None = None
        if self.kind == "harness":
            self.cli = find_dsh_cli()
            if not self.cli:
                raise GatewayError("未找到 DeepSeek Harness CLI（dsh.cmd），请设置 DSH_CLI_PATH。")
            # 直接调用 Electron 的 node 运行时，绕过 dsh.cmd 批处理 shim：
            # cmd.exe 会把含换行的参数截断到第一行（Issue #1），多行提示词必须走 CreateProcess 直传。
            # 启动方式与 dsh.cmd 完全一致：--expose-internals + asar 内 cli.js 入口（启用 asar 解析）。
            install = Path(self.cli).parents[4]
            self.exe = install / "DeepSeek Harness.exe"
            self.cli_js = install / "resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"
            # app.asar 是 Electron 虚拟归档，Python 无法 stat 其内部文件，只校验归档与 exe 存在
            if not self.exe.is_file() or not (install / "resources/app.asar").exists():
                raise GatewayError(f"DeepSeek Harness 运行时不完整：{self.exe}")
            fd, name = tempfile.mkstemp(suffix=".yml", prefix="oc_harness_")
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(HARNESS_PATCH)
            self._patch_path = Path(name)
            # 中性空工作目录：headless 是带文件工具的 Agent，避免它探索仓库目录
            self._workdir = Path(tempfile.mkdtemp(prefix="oc_harness_cwd_"))

    # ---- 对外统一入口 -------------------------------------------------
    def complete(self, purpose: str, system: str, user: str, task_id: str = "") -> dict:
        prompt = f"{system}\n\n{user}"
        last_err = None
        for attempt in (1, 2):  # 失败重试一次（f32：仍失败即转人工，不做缓存兜底）
            call_id = uuid.uuid4().hex[:12]
            started = datetime.now(timezone.utc)
            t0 = time.monotonic()
            try:
                text = self._dispatch(prompt)
                duration = int((time.monotonic() - t0) * 1000)
                rec = self._log(call_id, task_id, purpose, prompt, text, started, duration, True, None, attempt)
                return {"text": text, **rec}
            except Exception as exc:  # noqa: BLE001 —— 任何通道异常都按故障处理
                duration = int((time.monotonic() - t0) * 1000)
                last_err = f"{type(exc).__name__}: {exc}"
                self._log(call_id, task_id, purpose, prompt, None, started, duration, False, last_err, attempt)
        raise GatewayError(f"模型调用失败（已重试）：{last_err}")

    # ---- 通道实现 -----------------------------------------------------
    def _dispatch(self, prompt: str) -> str:
        if self.kind == "fake":
            return self._fake(prompt)
        if self.kind == "harness":
            return self._harness(prompt)
        if self.kind == "deepseek":
            return self._openai_compatible(
                "https://api.deepseek.com/chat/completions",
                os.environ["DEEPSEEK_API_KEY"], self.model, prompt)
        return self._ollama(prompt)

    def _harness(self, prompt: str) -> str:
        framed = (HARNESS_FRAMING + prompt)
        env = {**os.environ, "ELECTRON_RUN_AS_NODE": "1"}
        proc = subprocess.run(
            [str(self.exe), "--expose-internals", str(self.cli_js),
             "--profile", "headless", "--patch", str(self._patch_path), framed],
            capture_output=True, timeout=self.timeout, encoding="utf-8", errors="replace",
            env=env, cwd=str(self._workdir),
        )
        text = strip_cli_noise(proc.stdout or "")
        if proc.returncode != 0:
            raise GatewayError(f"dsh CLI 退出码 {proc.returncode}：{strip_cli_noise(proc.stderr or '')[:300]}")
        if not text:
            raise GatewayError("dsh CLI 返回为空")
        return text

    def _openai_compatible(self, url: str, key: str, model: str, prompt: str) -> str:
        body = json.dumps({
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "stream": False,
            "temperature": 0.2,
        }).encode("utf-8")
        req = urllib.request.Request(url, data=body, headers={
            "Content-Type": "application/json", "Authorization": f"Bearer {key}",
        })
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            data = json.loads(r.read().decode("utf-8"))
        return data["choices"][0]["message"]["content"].strip()

    def _ollama(self, prompt: str) -> str:
        body = json.dumps({
            "model": self.model,
            "messages": [{"role": "user", "content": prompt}],
            "stream": False,
            "options": {"temperature": 0.2},
        }).encode("utf-8")
        req = urllib.request.Request("http://127.0.0.1:11434/api/chat", data=body,
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            data = json.loads(r.read().decode("utf-8"))
        return data["message"]["content"].strip()

    def _fake(self, prompt: str) -> str:
        """确定性测试通道：从提示词中提取事实编号与待确认项，生成合规输出。"""
        from . import fake_responder
        return fake_responder.respond(prompt)

    # ---- 调用日志 -----------------------------------------------------
    def _log(self, call_id, task_id, purpose, prompt, response, started, duration, ok, error, attempt) -> dict:
        rec = {
            "call_id": call_id, "task_id": task_id, "purpose": purpose,
            "gateway": self.kind, "model": self.model, "attempt": attempt,
            "started_at": started.isoformat(timespec="milliseconds"),
            "duration_ms": duration, "ok": ok, "error": error,
            "prompt_sha256": sha256_text(prompt),
            "response_sha256": sha256_text(response) if response else None,
            "prompt": prompt, "response_raw": response,
        }
        day = started.strftime("%Y%m%d")
        with (self.log_dir / f"{day}.jsonl").open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
        return {k: rec[k] for k in ("call_id", "gateway", "model", "started_at",
                                    "duration_ms", "ok", "prompt_sha256", "response_sha256")}