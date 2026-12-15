"""Generate the static mirrors from the canonical FastAPI UI."""
from pathlib import Path
import sys

root = Path(__file__).resolve().parents[1]
dest = root / "demo"
for name in ("index.html", "app.js", "engine.js", "styles.css"):
    src = (root / "mvp/static" / name).read_bytes()
    if "--check" in sys.argv:
        if (dest / name).read_bytes() != src:
            raise SystemExit(f"Run python tools/sync_frontend.py: stale {name}")
    else:
        (dest / name).write_bytes(src)
