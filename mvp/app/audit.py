"""审计绑定（MVP 扩展）：在原型任务编号之上绑定模型信息与提示词/输出哈希。

继承 prototype/oc_checker/audit.py 的输入摘要规则：
任务编号 = HH-<日期>-<SHA256(规则版本+订单号+输入文件哈希)前8位>。
MVP 追加：网关通道、模型名、提示词版本、每次调用的提示词/回复哈希（call_id 互查 JSONL 日志）。
"""

from __future__ import annotations

from datetime import datetime

from oc_checker.audit import bind_task as _proto_bind_task  # noqa: E402  (sys.path 由 app/__init__ 设置)

from . import MVP_VERSION, PROMPT_VERSION


def bind_agent_task(snap, order_id: str, generated_at: datetime, gateway_info: dict) -> dict:
    task = _proto_bind_task(snap, order_id, generated_at)
    task["mvp_version"] = MVP_VERSION
    task["prompt_version"] = PROMPT_VERSION
    task["model"] = {
        "gateway": gateway_info.get("gateway"),
        "model": gateway_info.get("model"),
    }
    return task