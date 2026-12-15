"""Generate local secrets once. Never print credentials to logs."""
import os
import secrets
from pathlib import Path

path = Path(__file__).resolve().parents[1] / ".env"
with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as f:
    for key in ("DB_PASSWORD", "OC_ADMIN_PASSWORD"):
        print(f"{key}={secrets.token_hex(24)}", file=f)
print("已生成本机 .env。请在本机查看管理员密码，勿上传此文件。")
