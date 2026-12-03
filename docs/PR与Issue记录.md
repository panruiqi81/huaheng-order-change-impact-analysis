# PR 与 Issue 记录

本仓库的缺陷与改进通过真实 Issue / PR 流程管理。以下记录含 GitHub API 原始证据（`docs/evidence/`），所有链接可在能访问 github.com 的网络下点开核验。

> 取证方式说明：本机网络对 github.com 网页直连受限（API 通道 api.github.com 正常），因此证据以 **GitHub REST API 原始 JSON 落盘** 为主（`issue-1.json`、`pull-2.json`、`pull-2-merge.json`），而非网页截图。JSON 中含事件时间戳、状态、提交 SHA 与操作者，可交叉验证。

## Issue #1：Harness 通道多行提示词截断（bug，已关闭）

- 链接：<https://github.com/panruiqi81/huaheng-order-change-impact-analysis/issues/1>
- 创建：2026-12-03T06:18:07Z · 关闭：2026-12-03T06:19:44Z（由提交 `cc2aa16` 的 `fixes #1` 自动关闭）
- 现象：经 `dsh.cmd` 批处理 shim 传参时，含换行的提示词被 cmd.exe 截断到第一行；模型按 Agent 惯性探索目录，输出触发 RL-6/RL-8 大面积误报；stdout 混入 crashpad 噪声。
- 根因与修复：见 Issue 正文与 `mvp/app/gateway.py`（直调 Electron 运行时 + 中性工作目录 + 噪声过滤）。
- 回归：`mvp/tests/test_gateway.py::TestHarnessChannel`（mock 子进程，CI 可跑）；修复前失败证据 `mvp/eval/live-logs/pre-fix/`。
- API 证据：[`evidence/issue-1.json`](evidence/issue-1.json)

## PR #2：JS 红线回归脚本并入 CI（已合并）

- 链接：<https://github.com/panruiqi81/huaheng-order-change-impact-analysis/pull/2>
- 分支：`test/js-redline-regression` → `main`
- 变更：新增 `demo/verify_redlines.mjs`（13 用例，与 Python 测试同源，含两条真实模型输出回归）；CI 增加对应步骤。
- 分支提交：`e5a7d3a`（test(demo): JS 红线回归脚本并入 CI）+ 本文档与证据文件。
- 验证：本地 13/13 通过；`verify_engine.mjs` 17/17；MVP 50 项测试全绿。
- 合并：2026-12-03T06:26:40Z，merge commit `efc87abb26a8674d504df88df5f37fdc98ee2eea`（merge_method=merge），原始响应见 [`evidence/pull-2-merge.json`](evidence/pull-2-merge.json)。
- API 证据：[`evidence/pull-2.json`](evidence/pull-2.json)

## 与测试报告的对应关系

Issue #1 及修复过程中发现的 5 个缺陷（BUG-1…5）的完整"发现→修复→回归"链路见 [`测试工具使用报告.md`](测试工具使用报告.md) 第 3 节；其中 BUG-4/5 由真实模型评估发现，回归用例直接采用真实模型原文。

## 提交时间线（迭代过程证据）

| 时间（UTC） | 提交 | 内容 |
|---|---|---|
| 2026-11-05 | `85928fa`…`c46ae07` | 阶段 01–02 成果（业务挖掘/现场调研） |
| 2026-11-26 | `ff8dfc4` | 阶段 03–09 文档与原型、评估集 |
| 2026-11-26 | `ebcd74`、`bfe2187` | 企业报价包（成本/人天/Token/ROI） |
| 2026-12-03 | `454d4fb` | 系统架构设计文档 |
| 2026-12-03 | `cc2aa16` | 事实索引 + 四通道模型网关（fixes #1） |
| 2026-12-03 | `3d60fe8` | Agent 工作流 + 红线 + 人工闸门 + API + 工作台 |
| 2026-12-03 | `b965ff2` | 50 项测试 + CI |
| 2026-12-03 | `0c011de` | 真实模型评估 6/6 + 测试工具使用报告 |
| 2026-12-03 | `325f2dd` | Pages 演示（JS 引擎交叉验证 + 实录 + BYOK） |
| 2026-12-03 | `2f433aa` | README 六项 + MIT LICENSE |
| 2026-12-03 | `efc87ab`（PR #2 合并） | JS 红线回归并入 CI + 本记录 |