# 华衡智造 · 订单变更影响分析

[![tests](https://github.com/panruiqi81/huaheng-order-change-impact-analysis/actions/workflows/tests.yml/badge.svg)](https://github.com/panruiqi81/huaheng-order-change-impact-analysis/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Demo](https://img.shields.io/badge/demo-GitHub%20Pages-blue)](https://panruiqi81.github.io/huaheng-order-change-impact-analysis/)

FDE（Forward Deployed Engineer）九阶段训练项目 —— **阶段 01–09 全部完成**，并交付**真实 LLM Agent 闭环 MVP**（规则内核 + 检索增强 + 红线校验 + 人工复核闸门）。

- **在线演示（GitHub Pages）**：<https://panruiqi81.github.io/huaheng-order-change-impact-analysis/>
- **本地工作台**：`mvp/run.ps1` 启动后访问 <http://127.0.0.1:8000/>（真实模型通道，见下文）

## 选题

> **订单变更影响核对助手** —— 面向生产计划的版本一致性与待确认清单生成（只读试点）

| 项 | 内容 |
|---|---|
| 案例 | 华衡智造 · 订单变更协同现场（合成业务现场） |
| 行业 | 制造 · 订单变更与交付协同 |
| 场景主题 | 客户改了订单，现场还在按旧版做 |
| 问题提出人 | 陈思雨（销售总监） |
| 主要用户 | 王建国（生产计划经理） |
| 次要用户 | 李佳宁（客户服务主管） |

## 问题（一句话）

客户在微信群把订单 `O-202610-001` 由 1000 件改为 1200 件并提前交期，销售录入 ERP 平均延迟 35 分钟；变更单 **V3 尚未会签**，而 MES 排产 P17 仍按 **V2** 执行；可用产能 900 件 + 库存 200 件 = **1100 件**，缺口 100 件依赖加班，而加班须工厂经理与人事确认。

## 智能体 MVP（真实 LLM 闭环）

`mvp/` 在确定性规则内核之上构建 Agent 工作流，**不是纸面设计，可运行、有真实模型调用日志**：

```
规则工具调用 → 事实检索(RAG-lite, 32条访谈事实) → LLM①影响解读
→ LLM②分对象沟通草稿 → 确定性红线校验(违规重试一次,仍违规整次转人工)
→ LLM③自查(仅第二意见) → 审计绑定 → 人工复核闸门(具名/不可重复)
```

- 数值结论只能来自规则内核（RL-6 白名单）；草稿必须带【草稿·待确认】标记、引用检索命中的事实编号、写明答复人。
- 模型故障 / 脏数据 / 缺失输入一律转人工，不做缓存兜底（f32）。
- 每次模型调用写 JSONL 全量日志（提示词/回复全文 + SHA256 + 耗时），与任务编号互查。
- 真实模型评估 **6/6 通过**（deepseek-flash，Harness 账号通道），证据见 [`mvp/eval/live-report.md`](mvp/eval/live-report.md) 与 [`mvp/eval/live-logs/`](mvp/eval/live-logs/)。

## 阶段进度

| 阶段 | 三项任务 | 任务评分 | 阶段成果 | 关卡 |
|---|---|---|---|---|
| 01 业务挖掘 | 识别业务机会 / 建立现状基线 / 确认立项与决策链 | 88 / 88 / 78 | 76 | ✅ 通过 |
| 02 现场调研 | 开展角色访谈 / 还原现状流程 / 四来源收敛与材料核对 | 78 / 78 / 78 | 95 | ✅ 通过 |
| 03 需求定义 | 需求规格与追溯矩阵 / 结果与不可逆风险矩阵 / 验收指标、停止条件与试点范围 | — | — | — |
| 04 方案设计与价值测算 | 方案设计与备选比较 / 报价与 ROI 测算 / 技术架构与安全边界 | — | — | — |
| 05 构建集成 | 数据契约与快照接入 / 核心核对规则实现 / 审计留痕与人工关卡集成 | — | — | — |
| 06 测试评估 | 测试用例与评估集设计 / 评估结果与失败分析 / 红线与边界测试 | — | — | — |
| 07 客户试点 | 试点方案与范围 / 试点执行与复盘机制 / 试点结果评估与决策 | — | — | — |
| 08 上线交接 | 上线检查清单与放行门禁 / 运维手册与责任分工 / 培训与交接验收 | — | — | — |
| 09 运营迭代 | 运营监控与指标看板 / 反馈闭环与版本迭代 / 规模化评估与二期路线 | — | — | — |

**实验室访谈：32 / 36 条事实（89%）**，其余 4 项按案例设计为待核实缺口（规则维护、数据质量判断、指标样本、口径差异）。

> 阶段 03–09 成果文档均已在仓库 `docs/` 中；05–06 的可运行实现见 `prototype/` 与 `mvp/`（含真实模型评估证据）。平台评分以课程平台提交记录为准。

## 目录

| 文件 | 内容 |
|---|---|
| [`docs/华衡智造-业务发现报告.md`](docs/华衡智造-业务发现报告.md) | 站点导出报告：32 条访谈事实（H01–H43）、6 组需求、4 项待核实、8 个待确认项 |
| [`docs/系统架构设计.md`](docs/系统架构设计.md) | MVP 分层架构、数据模型、Agent 工作流、REST 契约、红线矩阵 RL-1…10、部署架构与选型 |
| [`docs/测试工具使用报告.md`](docs/测试工具使用报告.md) | 测试工具与方法、分层测试结果、真实模型评估、缺陷发现与修复记录 |
| [`docs/PR与Issue记录.md`](docs/PR与Issue记录.md) | 真实 Issue / PR / merge 记录与 API 证据 |
| [`docs/FDE训练-已完成记录.md`](docs/FDE训练-已完成记录.md) | 九阶段 27 项任务的完成情况总览、01–02 任务正文与关卡结论、03–09 任务索引 |
| [`docs/FDE阶段01-访谈稿与填写底稿.md`](docs/FDE阶段01-访谈稿与填写底稿.md) | 六角色访谈问题稿与任务填写底稿 |
| [`docs/FDE阶段03-需求定义.md`](docs/FDE阶段03-需求定义.md) | 需求规格与追溯矩阵、结果与不可逆风险矩阵、验收指标与停止条件 |
| [`docs/FDE阶段04-方案设计与价值测算.md`](docs/FDE阶段04-方案设计与价值测算.md) | 方案比较、ROI 测算模型与敏感性表、技术架构与安全边界 |
| [`docs/FDE阶段05-构建集成.md`](docs/FDE阶段05-构建集成.md) | 数据契约、核对规则、审计绑定 |
| [`docs/FDE阶段06-测试评估.md`](docs/FDE阶段06-测试评估.md) | 17 个评估用例的设计、结果、失败分析与红线测试 |
| [`docs/FDE阶段07-客户试点.md`](docs/FDE阶段07-客户试点.md) | 试点方案、执行与复盘机制、评估与决策规则 |
| [`docs/FDE阶段08-上线交接.md`](docs/FDE阶段08-上线交接.md) | 三方放行门禁、运维手册、培训与交接验收 |
| [`docs/FDE阶段09-运营迭代.md`](docs/FDE阶段09-运营迭代.md) | 监控指标、反馈闭环与版本管理、扩展路径 |
| [`prototype/`](prototype/) | 只读核对助手原型：合成快照、规则引擎、评估集、单元测试 |
| [`mvp/`](mvp/) | 真实 LLM Agent 闭环：模型网关（四通道）、事实检索、红线校验、人工闸门、Web 工作台、50 项测试、真实模型评估证据 |
| [`demo/`](demo/) | GitHub Pages 在线演示源码（规则引擎 JS 移植 + 真实调用实录 + 可选在线模型模式） |
| [`.github/workflows/tests.yml`](.github/workflows/tests.yml) | CI：每次 push / PR 自动跑原型测试、17 用例评估与 MVP 50 项测试 |
| [`LICENSE`](LICENSE) | MIT 开源许可证 |
| [`pricing/`](pricing/) | 企业报价包（商务与交付模块）：项目一页纸、成本拆解表、人天估算、Token 测算、部署方案、ROI 一页纸、报价汇总表；汇总成稿见 [`pricing/华衡智造-企业报价包.xlsx`](pricing/华衡智造-企业报价包.xlsx) 与 [`pricing/报价包.md`](pricing/报价包.md) |

## 原型（阶段 05–06）

纯标准库 Python，无第三方依赖。读取四系统脱敏快照，核对排产版本、产能缺口与质量冻结，输出“已确认事项 + 待审批事项（待谁批）”。

```bash
cd prototype
python3 -m oc_checker --snapshot data/base --order O-202610-001 --out out/   # 运行一次核对
python3 -m unittest discover -s tests                                        # 7 项单元测试
python3 tools/run_eval.py                                                    # 17 个评估用例
```

基准场景（`data/base/`）的结论为**需关注**：ERP 存在待批准的 V3，MES 排产 P17 与已批准的 V2 一致，按 V3 测算缺口 100 件，列出 3 项待审批。完整报告见 [`prototype/eval/base-report.md`](prototype/eval/base-report.md)，评估结果见 [`prototype/eval/results.md`](prototype/eval/results.md)（17 / 17 通过）。

> 仓库内数据均为按访谈事实构造的合成数据，不含真实客户或业务记录。

## 依赖与运行步骤

**原型**（`prototype/`）：Python ≥ 3.10，**零第三方依赖**（纯标准库）。

**MVP**（`mvp/`）：Python ≥ 3.10；Web/API 层依赖 `fastapi`、`uvicorn`、`httpx`（见 [`mvp/requirements.txt`](mvp/requirements.txt)）；规则内核与单元测试仍零依赖。

```powershell
# 1) 安装依赖
cd mvp
pip install -r requirements.txt

# 2) 启动工作台（自动检测模型通道）
.\run.ps1                # Windows；Linux/macOS 用 ./run.sh
# 打开 http://127.0.0.1:8000/ ；接口文档 /docs

# 3) 无模型环境也能跑（离线演示通道，仅供演示/测试）
.\run.ps1 -Gateway fake
```

**真实模型通道（四选一，自动检测顺序）**：

| 通道 | 条件 | 模型 |
|---|---|---|
| `deepseek` | 设置环境变量 `DEEPSEEK_API_KEY` | deepseek-chat |
| `harness` | 本机安装并登录 DeepSeek Harness 客户端（课程同款） | deepseek-flash（账号通道，无需 API 密钥） |
| `ollama` | 本机运行 Ollama（11434 端口） | qwen2.5:0.5b（可覆盖） |
| `fake` | 显式 `OC_MODEL_GATEWAY=fake` | 确定性测试通道（非真实模型） |

## 部署

- **在线演示（GitHub Pages，当日可打开）**：<https://panruiqi81.github.io/huaheng-order-change-impact-analysis/>
  自包含静态页：规则引擎 JS 移植 + 17 场景交互 + 真实模型调用实录；可选填自己的 DeepSeek API Key 体验在线生成（密钥只存浏览器内存，不上传）。
- **本地/服务器部署**：`mvp/run.ps1` 或 `python -m uvicorn app.main:app --host 0.0.0.0 --port 8000`（服务器无人值守场景用 `deepseek`/`ollama` 通道；`harness` 通道依赖本机客户端登录态）。
- Pages 源码在 [`demo/`](demo/)，由 `gh-pages` 分支发布。

## 测试方法

```powershell
# 原型：7 项单元测试 + 17 用例评估集（纯标准库）
cd prototype
python -m unittest discover -s tests
python tools/run_eval.py

# MVP：50 项单元/集成测试（fake 通道 + mock，不触网，CI 可跑）
cd mvp
$env:OC_MODEL_GATEWAY="fake"; python -m unittest discover -s tests -t . -v

# MVP：真实模型评估（6 代表场景，全量日志落盘，可重复执行）
python tools/run_live_eval.py --gateway harness
```

- CI：GitHub Actions 在每次 push / PR 自动执行上述前三组（见 [`.github/workflows/tests.yml`](.github/workflows/tests.yml)）。
- 测试工具、分层结果、真实模型调用统计与**缺陷发现→修复→回归**记录：[`docs/测试工具使用报告.md`](docs/测试工具使用报告.md)。
- 真实模型评估证据：[`mvp/eval/live-report.md`](mvp/eval/live-report.md)（6/6 通过）+ `mvp/eval/live-logs/`（运行记录与 JSONL 调用日志，含修复前失败证据 `pre-fix/`）。

## 已知局限

1. **合成数据**：全部快照按访谈事实构造，未接入真实 ERP/MES/WMS/QMS；真实数据接入需先关闭阶段 08 的 6 项业务缺口。
2. **模型输出非确定性**：真实通道温度 0.2，个别输出会触发红线重试（评估中 TC-06 首次解读被 RL-2 拦截后重试通过）；重试仍违规则整次转人工，这是设计行为而非缺陷。
3. **事实原文描述基准状态**：派生场景（如 TC-06 已切换 V3）下模型可能指出事实与快照不一致，提示词要求以规则结果为准。
4. **harness 通道依赖本机登录态**：不可在服务器无人值守使用；该场景应切换 deepseek/ollama。
5. **红线校验是正则级**：否定/疑问语境已做回归覆盖，但自然语言变体无穷，生产化需引入更强的语义校验与人工抽检。
6. **在线演示的模型模式为 BYOK**：Pages 静态页不持有密钥；无密钥时展示规则引擎与真实调用实录。
7. **ROI 结论受限于无实测数据**：见报价包敏感性分析，试点期须采集三个业务量。

## 关键结论

**阶段 01–02：问题在哪**

1. **问题成立**：版本不同步（ERP V3 vs MES P17/V2）由销售与生产计划两个角色**独立陈述**，非单一视角。
2. **口径必须先锁定**：86% 交付率存在“按订单行”与“按客户订单”两套口径，不可直接比较，试点验收前须书面确认。
3. **四来源未闭合**：Buyer 与 Operator 有证据，**Brief（书面范围）与 Industry（行业依据）缺失**，按规则保留为待补，不以推断替代。
4. **硬约束**：质量冻结批次 B-17 不因交期压力绕过放行；返工完成 ≠ 检验通过；一次错误放行即暂停试点场景。

**阶段 03–09：做成什么样、值不值**

5. **工具只做三件事**：核对版本、测算缺口、检查冻结。会签、加班审批、质量放行只能由人做；质量放行与对外承诺两处不可逆，工具不出结论性动作。
6. **ROI 按工时口径不成立**：六个输入均无实测值；纯协调工时口径下即使乐观情景也需 43 个月回本，多数情景不回本。价值更可能来自避免版本冲突损失，但单次损失无数据——试点期必须同时采集业务量、每单节省时间、冲突损失三个量。
7. **原型在合成数据上达标**：17 个用例的结论与事先写定的预期全部一致，10 条红线均有用例或测试覆盖且未被突破；未覆盖真实数据、自然语言说明与一线使用。
8. **上线前有 6 项缺口要业务方关闭**，首要的是“批准版本由谁签发、以哪个系统为准”。

**报价包：多少钱、值不值**

9. **62 人天，首年 18.8 万元**：一次性实施费 159,978 元 + 年服务费 28,181 元。模型费可忽略（年约 3.7 元），成本大头在系统集成与规则工程。
10. **首年不回本，第二年起每年净赚约 11.6 万元**：首年 ROI −23.4%，第 16–17 个月回本，三年 ROI 76.9%。年收益 14.4 万元里只有 2.4 万元来自工时节省，其余 12 万元取决于“年避免 12 次版本冲突、单次 2 万元、降低 50%”这一项无数据支撑的假设；只算工时则不回本（需月 311 单才回本）。详见 [`pricing/README.md`](pricing/README.md) 与 [`pricing/报价包.md`](pricing/报价包.md)。

## 边界（明确不做）

- ❌ 不写入生产系统（ERP / MES / WMS / QMS 仅只读快照）
- ❌ 不自动向客户发送交期承诺
- ❌ 不自动解除质量冻结
- ❌ 模型故障时不得以缓存结果冒充本次核对成功，必须转人工

## 人工关卡（只能人做）

会签（生产计划 + 销售）· 加班审批（工厂经理 + 人事）· 质量放行（质量负责人）—— 工具仅提示“待谁批”，不得替代审批。
