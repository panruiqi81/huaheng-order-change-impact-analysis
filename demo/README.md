# 在线演示（GitHub Pages）

地址：<https://panruiqi81.github.io/huaheng-order-change-impact-analysis/>

自包含静态页，无构建步骤、无外部依赖，由 `gh-pages` 分支发布。四个页签：

1. **规则核对演示**：`engine.js` 是 `prototype/oc_checker/rules.py` 的 JavaScript 移植，17 个评估场景在浏览器内**实时计算**（非预置结果）。
2. **真实调用实录**：2026-12-03 真实模型评估（deepseek-flash，Harness 账号通道）的落盘输出——影响解读、分对象草稿、自查与调用审计。证据源文件在 `mvp/eval/live-logs/`。
3. **在线生成（BYOK）**：填入自己的 DeepSeek API Key 后，浏览器直连 `api.deepseek.com` 跑完整 Agent 闭环（规则 → 检索 → 解读 → 草稿 → `redlines.js` 确定性校验 → 自查）。密钥只存浏览器内存，本页无服务器。
4. **事实库**：32 条访谈事实索引（RAG-lite 检索源）。

## 文件

| 文件 | 说明 |
|---|---|
| `index.html` | 演示页（UI + BYOK 工作流） |
| `engine.js` | 规则引擎 JS 移植（与 Python 逐字段一致） |
| `redlines.js` | 红线校验 JS 移植（BYOK 模式用；后端以 Python 版为准） |
| `data.js` | 由 `mvp/tools/make_demo_data.py` 生成：17 场景快照 + Python 引擎预期结果 + 真实实录 + 事实 + 提示词模板 |
| `verify_engine.mjs` | **交叉验证**：JS 引擎对 17 场景的计算结果与 Python 引擎深比对（CI 每次 push 运行） |
| `check_page.mjs` | 页面完整性检查：内联脚本语法、DOM 引用、脚本文件存在性 |

## 本地验证

```bash
node demo/verify_engine.mjs   # 17/17 场景与 Python 引擎完全一致
node demo/check_page.mjs      # 页面完整性
```

重新生成数据（修改规则或提示词后）：

```powershell
cd mvp
python tools/make_demo_data.py
```

> 演示页不含人工复核闸门与运行记录存储（静态页无后端）；完整能力见 `mvp/`（本地部署）。