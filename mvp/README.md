# MVP：订单变更影响分析与待确认沟通智能体

在 `prototype/` 确定性规则内核之上，增加**真实 LLM Agent 闭环**：规则工具调用 → 事实检索（RAG-lite）→ 影响解读 → 分对象沟通草稿 → 确定性红线校验 → 人工复核闸门。

## 快速开始

```powershell
# Windows（mvp/ 目录下）
pip install -r requirements.txt
.\run.ps1                     # 自动检测模型通道
.\run.ps1 -Gateway fake       # 无模型环境：离线演示通道（仅供演示/测试）
```

```bash
# Linux / macOS
pip install -r requirements.txt
./run.sh 8000
```

打开 http://127.0.0.1:8000/ 进入工作台；接口文档 http://127.0.0.1:8000/docs。

## 模型通道（四选一，自动检测顺序如下）

| 通道 | 触发条件 | 模型 | 说明 |
|---|---|---|---|
| `deepseek` | 环境变量 `DEEPSEEK_API_KEY` | deepseek-chat（可用 `OC_DEEPSEEK_MODEL` 覆盖） | 官方 OpenAI 兼容接口 |
| `harness` | 本机安装并登录 DeepSeek Harness 客户端 | deepseek-flash（账号通道） | 与桌面客户端同一登录态，**不需要 API 密钥**；可用 `DSH_CLI_PATH` 指定客户端位置 |
| `ollama` | 本机 11434 端口有 Ollama | qwen2.5:0.5b（可用 `OC_OLLAMA_MODEL` 覆盖） | 纯本地 |
| `fake` | 显式 `OC_MODEL_GATEWAY=fake` | fake-deterministic | 确定性测试通道，**仅供测试/演示**，不是真实模型 |

也可用 `OC_MODEL_GATEWAY` 显式指定。无任何通道时服务仍可启动：规则核对可用，Agent 运行按红线转人工。

## 目录结构

```
mvp/
├── app/            # 后端：gateway(模型网关) facts(检索) prompts redlines(红线)
│                   #       agent(工作流) store(运行记录+复核闸门) audit main(API)
├── static/         # Web 工作台（单文件，无构建步骤）
├── data/facts.json # 32 条访谈事实索引（tools/make_facts.py 从业务发现报告抽取）
├── tests/          # 48 项单元/集成测试（fake 通道 + mock，不触网）
├── tools/          # make_facts.py 事实抽取；run_live_eval.py 真实模型评估
├── eval/           # live-report.md 真实模型评估报告 + live-logs/ 全量证据
└── out/            # 运行时产物（运行记录/调用日志，不入库）
```

## 测试

```powershell
# 单元 + 集成（48 项，不调真实模型，CI 可跑）
$env:OC_MODEL_GATEWAY="fake"; python -m unittest discover -s tests -t . -v

# 真实模型评估（6 个代表场景，全量日志落盘）
python tools/run_live_eval.py --gateway harness
```

## 关键设计约束（详见 docs/系统架构设计.md）

- 数值结论只能来自规则内核；模型不得虚构数值（RL-6 白名单校验）。
- 待批加班不得计入可用产能（RL-7）；不生成放行/解冻批准（RL-3）；不做交期承诺（RL-2）。
- 草稿必须以【草稿·待确认】开头、引用本次检索命中的事实编号（RL-8）、写明答复人。
- 模型输出违规重试一次，仍违规则整次转人工；模型故障/脏数据同样转人工，不做缓存兜底（f32）。
- 人工复核必须具名、不可重复；复核只写本地审计，不触发任何对外动作（RL-10）。
- 每次模型调用写 JSONL 全量日志（提示词/回复全文 + SHA256 + 耗时），与任务编号互查。