"""ModelScope 创空间全栈启动入口：挂载 Gradio 6 根路由消除白屏，并直通完整企业工作台与真实 Qwen 推理接口。"""
import hashlib
import inspect
import os
from pathlib import Path
import shutil
import sys
import zipfile

ROOT = Path(__file__).resolve().parent
BUNDLE = ROOT / "app_bundle.zip"
STAMP = ROOT / ".bundle_sha256"


def _ensure_bundle_extracted() -> None:
    """按压缩包 SHA-256 自动解压或更新，避免创空间持久目录残留旧代码。"""
    if not BUNDLE.is_file():
        return
    h = hashlib.sha256()
    with BUNDLE.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    digest = h.hexdigest()
    prev = STAMP.read_text(encoding="utf-8").strip() if STAMP.is_file() else ""
    main_py = ROOT / "mvp" / "app" / "main.py"
    if prev == digest and main_py.is_file():
        return
    with zipfile.ZipFile(BUNDLE, "r") as zf:
        for rel_dir in ("mvp/app", "mvp/static", "prototype/oc_checker", "prototype/eval"):
            target = ROOT / rel_dir
            if target.is_dir():
                shutil.rmtree(target, ignore_errors=True)
        zf.extractall(ROOT)
    STAMP.write_text(digest, encoding="utf-8")


_ensure_bundle_extracted()

MVP_DIR = ROOT / "mvp"
os.chdir(MVP_DIR)
if str(MVP_DIR) not in sys.path:
    sys.path.insert(0, str(MVP_DIR))

# 启用 Gradio 根挂载兼容模式，由显式路由提供 /index.html 等静态文件，根路径 "/" 交由 Gradio 6 处理
os.environ["OC_MOUNT_GRADIO"] = "1"
os.environ["OC_PUBLIC_DEMO"] = "1"

import uvicorn
from app.main import app as fastapi_app
from app.gateway import prewarm_local_qwen_async


@fastapi_app.post("/invoke", include_in_schema=False)
def fc_invoke_warmup():
    return {"status": "ok"}


FULLSCREEN_HTML = (
    '<div style="position:fixed;top:0;left:0;right:0;bottom:0;width:100vw;height:100vh;'
    'margin:0;padding:0;overflow:hidden;z-index:2147483647;background:#f5f7fa;">'
    '<iframe src="./index.html" '
    'style="width:100%;height:100%;border:0;margin:0;padding:0;display:block;" '
    'allow="clipboard-read; clipboard-write"></iframe>'
    '</div>'
)


def mount_gradio_shell(target_app):
    try:
        import gradio as gr
    except ImportError:
        return target_app

    html_sig = inspect.signature(gr.HTML.__init__).parameters
    html_kwargs = {}
    if "sanitize" in html_sig:
        html_kwargs["sanitize"] = False
    if "sanitize_html" in html_sig:
        html_kwargs["sanitize_html"] = False
    if "js_on_load" in html_sig:
        html_kwargs["js_on_load"] = "window.location.replace('./index.html');"

    with gr.Blocks(title="订单变更协同系统") as demo:
        box = gr.HTML(value=FULLSCREEN_HTML, **html_kwargs)
        load_sig = inspect.signature(demo.load).parameters
        if "js" in load_sig:
            demo.load(
                fn=lambda: FULLSCREEN_HTML,
                inputs=None,
                outputs=[box],
                js="() => { window.location.replace('./index.html'); }",
            )

    return gr.mount_gradio_app(target_app, demo, path="/")


mounted_app = mount_gradio_shell(fastapi_app)
prewarm_local_qwen_async()

PORT = int(os.environ.get("GRADIO_SERVER_PORT", os.environ.get("PORT", "7860")))
HOST = os.environ.get("GRADIO_SERVER_NAME", "0.0.0.0")

if __name__ == "__main__":
    uvicorn.run(mounted_app, host=HOST, port=PORT)
