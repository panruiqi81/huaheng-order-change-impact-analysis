"""MVP 应用包：订单变更影响分析与待确认沟通智能体。

引入仓库内阶段05原型（prototype/）作为规则内核，保证"测的和跑的是同一套规则"。
"""

from __future__ import annotations

import sys
from pathlib import Path

MVP_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = MVP_ROOT.parent
PROTO_ROOT = REPO_ROOT / "prototype"

if str(PROTO_ROOT) not in sys.path:
    sys.path.insert(0, str(PROTO_ROOT))

MVP_VERSION = "mvp-1.0.0"
PROMPT_VERSION = "prompts-huaheng-1.0.0"