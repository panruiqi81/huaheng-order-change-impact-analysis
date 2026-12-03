"""运行记录存储与人工复核闸门。

闸门规则（RL-10）：
- 只有 status=待人工复核 的运行可以被复核；
- reviewer 必须具名；decision 只能是 approve / reject；
- 复核不可重复（一次错误放行即暂停试点场景，由质量负责人复核后才能继续）；
- 复核只写本地运行记录，不触发任何对外动作。
"""

from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path

from . import MVP_ROOT


class ReviewError(Exception):
    """复核请求不合法（状态、具名、重复）。"""


class RunStore:
    def __init__(self, root: Path | None = None):
        self.root = Path(root) if root else MVP_ROOT / "out" / "runs"
        self.root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def save(self, run: dict) -> Path:
        path = self.root / f"{run['task']['task_id']}.json"
        with self._lock:
            path.write_text(json.dumps(run, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return path

    def get(self, task_id: str) -> dict | None:
        path = self.root / f"{task_id}.json"
        if not path.is_file():
            return None
        return json.loads(path.read_text(encoding="utf-8"))

    def list_ids(self) -> list[str]:
        return sorted(p.stem for p in self.root.glob("HH-*.json"))

    def review(self, task_id: str, reviewer: str, decision: str, note: str = "") -> dict:
        with self._lock:
            run = self.get(task_id)
            if run is None:
                raise ReviewError(f"运行记录不存在：{task_id}")
            if run["status"] != "待人工复核":
                raise ReviewError(f"当前状态为“{run['status']}”，不可复核（复核不可重复，转人工记录须重新运行）")
            if not reviewer or not reviewer.strip():
                raise ReviewError("复核必须具名（reviewer 必填）")
            if decision not in ("approve", "reject"):
                raise ReviewError("decision 只能是 approve 或 reject")
            run["status"] = "已复核" if decision == "approve" else "已驳回"
            run["review"] = {
                "reviewer": reviewer.strip(),
                "decision": decision,
                "note": note,
                "reviewed_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            }
            path = self.root / f"{task_id}.json"
            path.write_text(json.dumps(run, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            return run