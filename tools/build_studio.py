"""Build the ModelScope demo without accounts, runtime data, logs or credentials."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import shutil

root = Path(__file__).resolve().parents[1]
out = root / "dist/studio"
out.mkdir(exist_ok=True, parents=True)
shutil.copyfile(root / "app.py", out / "app.py")
with ZipFile(out / "app_bundle.zip", "w", ZIP_DEFLATED) as z:
    for pattern in (
        "mvp/app/*.py",
        "mvp/data/facts.json",
        "mvp/static/*.html",
        "mvp/static/*.js",
        "mvp/static/*.css",
        "prototype/oc_checker/*.py",
        "prototype/eval/*.py",
    ):
        for path in sorted(root.glob(pattern)):
            if path.name != "enterprise.py":
                z.write(path, path.relative_to(root))
print(out)
