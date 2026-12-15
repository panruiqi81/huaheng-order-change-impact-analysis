# 订单变更影响分析与待确认沟通系统

[![tests](https://github.com/panruiqi81/huaheng-order-change-impact-analysis/actions/workflows/tests.yml/badge.svg)](https://github.com/panruiqi81/huaheng-order-change-impact-analysis/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

面向制造企业生产计划、销售与客户服务协同场景的**订单变更影响分析与待确认沟通系统**。当客户提出加量、改期等订单变更时，系统自动对订单变更单、车间排产计划、产线可用产能、在库物料批次与质检状态进行联动核算，调用大模型生成影响解读、分部门沟通草稿及实时业务问答，并通过人工审核确认完成业务闭环。

---

## 版本与入口

**[课堂演示 · GitHub Pages](https://panruiqi81.github.io/huaheng-order-change-impact-analysis/)** ｜ **[本机企业版、备份与验收指南](docs/DELIVERY.md)**

公开站仅用于脱敏演示，支持独立沙盒、本机记录、规则问答和模拟会签。魔搭会休眠。需要真实的角色分离、共享台账、XLSX、版本会签和审计时，请按指南启动 PostgreSQL 企业版。以下常规启动命令默认使用单机模式。

## 一、项目简介

在制造企业的日常接单与排产协同中，客户临时调整数量或交期时，常出现**变更单尚未签发但现场已误排产、销售未核清产能缺口便口头答复交期、待批加班或质检冻结批次被误算入可用库存**等问题。

本系统将**确定性业务核算内核**与**真实大模型智能体服务**相结合，提供开箱即用的 Web 协同工作台：

1. **订单变更四维核对**：自动比对订单生效版本与车间当前排产版本、测算常规产能与合格库存净缺口（单列待审批加班）、剔除质量冻结或返工待复检批次。
2. **智能解读与沟通草稿生成**：调用大模型生成自然流畅的影响摘要、对客标准回复参考及分部门（计划、销售、车间/人事、质检）待确认沟通草稿，并内置业务风险校验（防止未确认前误承诺交期或越权放行冻结批次）。
3. **订单业务智能问答**：基于当前录入的订单与台账数据实时回答业务提问；对台账中未收录的信息（如运费、原材料行情或未录入订单）严格执行防幻觉拒答，不编造事实或数字。
4. **多源表格导入导出与人工确认闭环**：支持在线新建订单、CSV 批量导入（自动识别 Excel GBK 与 UTF-8 编码）、模板下载、人工审核确认（通过/退回）归档与标准 A4 确认单打印。

---

## 二、公网部署地址（中国大陆直连）

- **在线模型演示（魔搭创空间，空闲后可能需要等待唤醒）**：
  - 独立全屏直达：<https://panruiqi81-huaheng-order-system.ms.show/index.html>
  - 创空间全屏页：<https://www.modelscope.cn/studios/panruiqi81/huaheng-order-system?mode=full>
  - 创空间主页：<https://www.modelscope.cn/studios/panruiqi81/huaheng-order-system>
- **首选演示地址（GitHub Pages，支持独立核算）**：
  - <https://panruiqi81.github.io/huaheng-order-change-impact-analysis/>

> 打开任一公网部署地址后，可直接点击页面中的 **「+ 新建订单」** 录入业务数据，或点击 **「进入示例沙盒」** 一键加载测试订单，体验核对详情、智能拟稿、业务问答与人工确认完整流程。（注：若本机开启了全局境外代理导致 `*.ms.show` 国内网关握手被拦截，请将 `*.ms.show` 加入直连规则或直接访问上方双线备用地址。）

---

## 三、依赖清单

- **运行环境**：Python ≥ 3.10（支持 Windows / macOS / Linux）
- **Web 与接口层依赖**（[`mvp/requirements.txt`](mvp/requirements.txt)）：
  - `fastapi>=0.115`
  - `uvicorn>=0.30`
  - `httpx>=0.27`（用于 API 集成测试）
- **零依赖兼容说明**：核心核对引擎（`prototype/oc_checker`）与备用服务启动器（`mvp/standalone_server.py`）仅使用 Python 标准库；即使目标机器未安装第三方包，也可直接启动完整 Web 界面与后端接口。

---

## 四、运行步骤（新环境从零启动）

### 1. 克隆仓库并安装依赖

```bash
git clone https://github.com/panruiqi81/huaheng-order-change-impact-analysis.git
cd huaheng-order-change-impact-analysis

# 安装 Web 服务依赖（国内网络推荐使用阿里云镜像源加速）
pip install -r mvp/requirements.txt -i https://mirrors.aliyun.com/pypi/simple/
```

### 2. 配置真实大模型通道（五选一，自动检测与兜底）

系统网关（[`mvp/app/gateway.py`](mvp/app/gateway.py)）支持以下五种真实模型通道，任选其一配置即可：

| 通道名称 | 配置方式 | 默认模型 |
|---|---|---|
| **魔搭免费推理 API**（推荐） | 设置环境变量 `MODELSCOPE_SDK_TOKEN`（若未绑定云账号触发 401/403，会自动平滑切换至容器内置模型） | `Qwen/Qwen2.5-72B-Instruct` |
| **本地 PyTorch / Transformers** | 安装 `transformers` + `torch`（或设置 `OC_MODEL_GATEWAY=local_qwen`），免外部密钥离线/容器内直跑 | `Qwen/Qwen2.5-0.5B-Instruct` |
| **DeepSeek 官方 API** | 设置环境变量 `DEEPSEEK_API_KEY` | `deepseek-chat` |
| **本地 Ollama** | 本机启动 Ollama 服务（默认监听 `http://127.0.0.1:11434`） | `qwen2.5:0.5b`（可通过 `OC_OLLAMA_MODEL` 指定） |
| **DeepSeek Harness 客户端** | 本机安装并登录客户端，系统自动识别 | `deepseek-flash` |

**Windows PowerShell 启动示例**：

```powershell
cd mvp
# 方式 A：配置魔搭或 DeepSeek 密钥启动（若本机已运行 Ollama 则无需设置密钥，直接执行 .\run.ps1 即可自动连接）
$env:MODELSCOPE_SDK_TOKEN="你的魔搭Token"   # 或 $env:DEEPSEEK_API_KEY="sk-..."
.\run.ps1
```

**macOS / Linux 启动示例**：

```bash
cd mvp
export MODELSCOPE_SDK_TOKEN="你的魔搭Token"   # 或 export DEEPSEEK_API_KEY="sk-..." 或直接使用本地 Ollama
chmod +x run.sh && ./run.sh
```

### 3. 访问主界面

终端提示服务启动后，在浏览器访问：
- **系统工作台**：<http://127.0.0.1:8000/>
- **OpenAPI 接口文档**（FastAPI 模式下）：<http://127.0.0.1:8000/docs>

---

## 五、测试方法

### 1. 自动化单元与集成测试

```powershell
# 1) 核心核对规则单元测试（7 项）与 17 项标准边界工况评估（纯标准库）
cd prototype
python -m unittest discover -s tests -v
python tools/run_eval.py

# 2) 后端服务、网关、合规校验、智能问答与异常边界测试（50+ 项，离线可跑）
cd ../mvp
$env:OC_MODEL_GATEWAY="fake"
python -m unittest discover -s tests -t . -v

# 3) 前端规则引擎交叉验证（需 Node.js 环境）
cd ..
node demo/verify_engine.mjs
node demo/verify_redlines.mjs
node demo/check_page.mjs
```

每次推送代码至 GitHub 时，GitHub Actions（[`.github/workflows/tests.yml`](.github/workflows/tests.yml)）会自动执行全套测试。

### 2. 核心功能与边界手工验证指引

1. **正向与反向业务操作**：在首页点击「+ 新建订单」（或「进入示例沙盒」），分别验证正常订单、产能缺口订单、质量冻结订单的核对结果；在新建弹窗或 CSV 导入时尝试漏填必填项或输入非整数数量，验证系统的友好拦截提示。
2. **真实大模型调用与日志核验**：进入订单详情点击「智能生成解读与沟通草稿」，或切换至「智能问答」页签输入不同问法的问题，展开下方「查看模型服务调用记录」即可同框查看模型名称、请求时间、实际耗时（ms）与回答变化；后台完整 JSONL 日志落盘于 `mvp/out/logs/`。
3. **输出质量与防幻觉验证**：在「智能问答」中既可提问当前台账已有数据（如“按新版本交货还差多少产能？”），也可提问台账未收录信息（如“这笔订单的物流运费是多少？”），验证系统对未知信息明确说明未收录、不编造。
4. **人工确认与异常边界**：在「沟通草稿」中尝试填入违规承诺（如“我们保证按期交货”），观察温和风险提示及对「确认通过」按钮的联动限制；在问答框测试空输入、超长文本（>1000 字）及纯特殊符号，验证界面不报错、不白屏并给出清晰提示。

---

## 六、已知局限

1. **存储模式**：公开演示依赖浏览器存储；本机企业版接入 PostgreSQL，每家企业独立部署。当前不提供多租户共享数据库。
2. **数据接入方式为表格/表单级**：目前通过在线录入或导入导出的标准 CSV 表格完成跨部门数据比对，尚未与商业 ERP / MES / WMS / QMS 系统建立实时 Webhook 或数据库直连同步。
3. **大模型响应耗时与配额受上游接口影响**：云端推理通道单次生成或问答通常需要 1.5～6 秒网络响应时间；当外部免费推理接口达到并发或日调用上限时，智能问答会提示稍后重试，但确定性订单核对与标准沟通草稿仍可正常离线使用。
4. **文本风险提示基于确定性规则匹配**：沟通草稿中的违规承诺与越权放行检测基于正则与否定语境规则，对于极其隐晦的自然语言变体仍需依靠「人工确认」环节由业务人员最终把关。

---

## 仓库目录结构

| 目录 / 文件 | 说明 |
|---|---|
| [`mvp/`](mvp/) | 全栈 Web 应用后端（FastAPI + 多通道大模型网关 + 智能问答服务）与通用企业前端工作台（`mvp/static/`） |
| [`prototype/`](prototype/) | 零依赖确定性订单核对规则内核（`oc_checker`）与 17 项标准边界评估集 |
| [`demo/`](demo/) | 独立静态版前端资源与 JS/Python 双引擎交叉验证脚本 |
| [`Dockerfile`](Dockerfile) | 容器化全栈部署构建文件（默认监听 `7860` 端口） |
| [`docs/`](docs/) | 需求定义、系统架构设计、测试报告与交接运维文档集 |
| [`pricing/`](pricing/) | 企业实施成本拆解与 ROI 测算模型 |
