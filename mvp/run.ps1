# 启动订单变更协同系统（Windows PowerShell）
# 用法：.\run.ps1 [-Port 8000] [-Gateway modelscope|deepseek|harness|ollama|fake]
param(
    [int]$Port = 8000,
    [string]$Gateway = ""
)
Set-Location $PSScriptRoot
if ($Gateway) { $env:OC_MODEL_GATEWAY = $Gateway }
Write-Host "正在启动订单变更协同系统 -> http://127.0.0.1:$Port/"
python -c "import uvicorn, fastapi" 2>$null
if ($LASTEXITCODE -eq 0) {
    python -m uvicorn app.main:app --host 127.0.0.1 --port $Port
} else {
    Write-Host "未检测到 uvicorn，已自动切换至标准库内置服务模式启动..."
    python standalone_server.py --host 127.0.0.1 --port $Port
}
