"""模型网关：统一调用入口，支持 modelscope / deepseek / harness / ollama / fake 五通道。

每次调用（含失败）写入 JSONL 审计日志：提示词全文、原始回复、SHA-256 哈希与耗时。
超时或通道异常自动重试一次，仍失败抛出 GatewayError，绝不返回历史缓存充当当次结果。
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

MODELSCOPE_BASE_URL = os.environ.get(
    "OC_MODELSCOPE_BASE_URL",
    "https://api-inference.modelscope.cn/v1/chat/completions",
)
MODELSCOPE_DEFAULT_MODEL = os.environ.get(
    "OC_MODELSCOPE_MODEL",
    "Qwen/Qwen2.5-72B-Instruct",
)
MODELSCOPE_FALLBACK_MODELS = [
    "Qwen/Qwen2.5-32B-Instruct",
    "Qwen/Qwen2.5-7B-Instruct",
]

# DeepSeek Harness 客户端 CLI 的常见安装位置；可用 DSH_CLI_PATH 覆盖
DSH_CANDIDATES = [
    os.environ.get("DSH_CLI_PATH", ""),
    r"D:\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd",
    r"C:\Program Files\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd",
    str(Path.home() / "AppData/Local/Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd"),
]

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

HARNESS_FRAMING = (
    "【通道约束】本消息是纯文本生成任务：不要调用任何工具，不要读写文件，不要探索目录，"
    "仅根据本消息给出的材料直接输出最终答案。\n\n"
)

NOISE_PATTERNS = [
    re.compile(r"^\[\d{4}/\d{6}\."),
    re.compile(r"^\[llm-deepseek-account\]"),
    re.compile(r"^dsh: warning"),
    re.compile(r"^\S+ \(@deepseek-ai/"),
    re.compile(r"TransactNamedPipe"),
]


class GatewayError(Exception):
    """模型通道不可用或调用失败；编排层据此回退或转人工。"""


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


def _get_modelscope_token() -> str:
    return (
        os.environ.get("MODELSCOPE_SDK_TOKEN", "").strip()
        or os.environ.get("MODELSCOPE_API_KEY", "").strip()
    )


def detect_kind() -> str | None:
    """通道自动选择：显式指定 > DeepSeek 密钥 > ModelScope 令牌 > Harness 客户端 > 本地 Ollama。"""
    explicit = os.environ.get("OC_MODEL_GATEWAY", "").strip().lower()
    if explicit:
        return explicit
    if os.environ.get("DEEPSEEK_API_KEY", "").strip():
        return "deepseek"
    if _get_modelscope_token():
        return "modelscope"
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
        if self.kind not in ("harness", "deepseek", "modelscope", "ollama", "fake"):
            raise GatewayError(
                f"模型通道不可用（kind={self.kind!r}）。可选：设置 DEEPSEEK_API_KEY（deepseek）、"
                "设置 MODELSCOPE_SDK_TOKEN（modelscope）、安装并登录 DeepSeek Harness（harness）、"
                "启动本地 Ollama（ollama），或显式 OC_MODEL_GATEWAY=fake 仅跑测试。"
            )
        self.timeout = timeout
        self.log_dir = Path(log_dir) if log_dir else MVP_ROOT / "out" / "logs"
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self.model = {
            "harness": "deepseek-flash",
            "deepseek": os.environ.get("OC_DEEPSEEK_MODEL", "deepseek-chat"),
            "modelscope": MODELSCOPE_DEFAULT_MODEL,
            "ollama": os.environ.get("OC_OLLAMA_MODEL", "qwen2.5:0.5b"),
            "fake": "fake-deterministic",
        }[self.kind]
        self._patch_path: Path | None = None
        self._workdir: Path | None = None
        if self.kind == "modelscope" and not _get_modelscope_token():
            raise GatewayError("未配置 MODELSCOPE_SDK_TOKEN 环境变量。")
        if self.kind == "deepseek" and not os.environ.get("DEEPSEEK_API_KEY", "").strip():
            raise GatewayError("未配置 DEEPSEEK_API_KEY 环境变量。")
        if self.kind == "harness":
            self.cli = find_dsh_cli()
            if not self.cli:
                raise GatewayError("未找到 DeepSeek Harness CLI（dsh.cmd），请设置 DSH_CLI_PATH。")
            install = Path(self.cli).parents[4]
            self.exe = install / "DeepSeek Harness.exe"
            self.cli_js = install / "resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"
            if not self.exe.is_file() or not (install / "resources/app.asar").exists():
                raise GatewayError(f"DeepSeek Harness 运行时不完整：{self.exe}")
            fd, name = tempfile.mkstemp(suffix=".yml", prefix="oc_harness_")
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(HARNESS_PATCH)
            self._patch_path = Path(name)
            self._workdir = Path(tempfile.mkdtemp(prefix="oc_harness_cwd_"))

    # ---- 对外统一入口 -------------------------------------------------
    def complete(self, purpose: str, system: str, user: str, task_id: str = "") -> dict:
        prompt = f"{system}\n\n{user}"
        last_err = None
        for attempt in (1, 2):
            call_id = uuid.uuid4().hex[:12]
            started = datetime.now(timezone.utc)
            t0 = time.monotonic()
            try:
                text = self._dispatch(system, user, prompt)
                duration = int((time.monotonic() - t0) * 1000)
                rec = self._log(call_id, task_id, purpose, prompt, text, started, duration, True, None, attempt)
                return {"text": text, **rec}
            except Exception as exc:  # noqa: BLE001
                duration = int((time.monotonic() - t0) * 1000)
                last_err = f"{type(exc).__name__}: {exc}"
                self._log(call_id, task_id, purpose, prompt, None, started, duration, False, last_err, attempt)
        raise GatewayError(f"模型调用失败（已重试）：{last_err}")

    # ---- 通道实现 -----------------------------------------------------
    def _dispatch(self, system: str, user: str, combined_prompt: str) -> str:
        if self.kind == "fake":
            return self._fake(combined_prompt)
        if self.kind == "harness":
            return self._harness(combined_prompt)
        if self.kind == "deepseek":
            return self._openai_compatible(
                "https://api.deepseek.com/chat/completions",
                os.environ["DEEPSEEK_API_KEY"].strip(),
                self.model,
                system,
                user,
            )
        if self.kind == "modelscope":
            token = _get_modelscope_token()
            models_to_try = [self.model] + [m for m in MODELSCOPE_FALLBACK_MODELS if m != self.model]
            last_exc = None
            for candidate in models_to_try:
                try:
                    out = self._openai_compatible(MODELSCOPE_BASE_URL, token, candidate, system, user)
                    self.model = candidate
                    return out
                except urllib.error.HTTPError as exc:
                    last_exc = exc
                    if exc.code in (400, 404, 429, 502, 503):
                        continue
                    raise
            raise last_exc or GatewayError("ModelScope 推理接口调用失败")
        return self._ollama(combined_prompt)

    def _harness(self, prompt: str) -> str:
        framed = HARNESS_FRAMING + prompt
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

    def _openai_compatible(self, url: str, key: str, model: str, system: str, user: str) -> str:
        messages = []
        if system.strip():
            messages.append({"role": "system", "content": system})
        messages.append({"role": "user", "content": user})
        body = json.dumps({
            "model": model,
            "messages": messages,
            "stream": False,
            "temperature": 0.2,
        }).encode("utf-8")
        req = urllib.request.Request(url, data=body, headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {key}",
            "User-Agent": "OrderChangeWorkspace/2.0",
        })
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            data = json.loads(r.read().decode("utf-8"))
        content = data["choices"][0]["message"].get("content") or ""
        # 若使用带 <think> 的推理模型，剥离思考过程只保留正文
        content = re.sub(r"<think>[\s\S]*?</think>", "", content).strip()
        if not content:
            raise GatewayError("模型返回内容为空")
        return content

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
