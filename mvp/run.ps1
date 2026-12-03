# 启动华衡订单变更 Agent 工作台（Windows PowerShell）
# 用法：.\run.ps1 [-Port 8000] [-Gateway harness|deepseek|ollama|fake]
param(
    [int]$Port = 8000,
    [string]$Gateway = ""
)
Set-Location $PSScriptRoot
if ($Gateway) { $env:OC_MODEL_GATEWAY = $Gateway }
Write-Host "模型通道：$(if ($env:OC_MODEL_GATEWAY) { $env:OC_MODEL_GATEWAY } else { '自动检测（DEEPSEEK_API_KEY > Harness 客户端 > Ollama）' })"
Write-Host "工作台：http://127.0.0.1:$Port/  接口文档：http://127.0.0.1:$Port/docs"
python -m uvicorn app.main:app --host 127.0.0.1 --port $Port