# PR #2 页面内容快照（服务端抓取）

- 抓取时间：2026-12-03（UTC）
- 抓取方式：服务端 HTTP 抓取 github.com 页面正文（本机网页直连受限，API 通道正常；本文件为页面文本快照，非截图）
- 页面标题：`test(demo): JS 红线回归脚本并入 CI(13 用例，含真实模型输出回归) by panruiqi81 · Pull Request #2 · panruiqi81/huaheng-order-change-impact-analysis · GitHub`
- 页面状态（抓取时）：Open · `panruiqi81 wants to merge 1 commit into main from test/js-redline-regression`
- 提交：`e5a7d3a` — test(demo): JS 红线回归脚本（13 用例，含真实模型输出回归）并入 CI
- 参与者：1（panruiqi81，Owner）

## PR 正文（页面原文摘录）

> ## 背景
> Issue #1（Harness 多行提示词截断）修复过程中，真实模型评估先后暴露了 5 个红线误报/通道缺陷（详见 docs/测试工具使用报告.md 第 3 节）。Python 侧已有 50 项测试覆盖；本 PR 把 **演示页 JS 红线移植** 的回归测试固化为脚本并入 CI，保证 Pages 演示的 BYOK 模式与后端执行同一套红线语义。
>
> ## 变更
> - 新增 `demo/verify_redlines.mjs`：13 个用例，与 `mvp/tests/test_redlines.py` 关键用例同源，含两条真实模型输出回归（"不要据此对外承诺交期"、"不得把待定加班算作可用产能"）。
> - CI 增加 `Demo JS redlines regression` 步骤（node demo/verify_redlines.mjs）。
>
> ## 验证
> - 本地 `node demo/verify_redlines.mjs`：13/13 通过；
> - `node demo/verify_engine.mjs`：17/17 场景与 Python 引擎一致；
> - `mvp` 50 项测试全绿（fake 通道）。
>
> refs #1

合并后的状态与 merge commit 见 `pull-2-merge.json`（GitHub API 原始响应）。