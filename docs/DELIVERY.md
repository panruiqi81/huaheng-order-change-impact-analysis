# 订单变更协同系统 · 演示与部署

## 课堂演示（免费）
打开 [演示入口](https://panruiqi81.github.io/huaheng-order-change-impact-analysis/)，选择「进入示例沙盒」。示例数据只存在于当前页面，退出沙盒后恢复原工作区。浏览器本机记录没有企业签名效力。两个域名不共享浏览器数据。演示只使用虚构或脱敏数据。

1. SO-2026-01 的新申请为 1200 件。已确认产能 900 件、合格库存 200 件，缺口 100 件。待批加班 150 件不能直接计入。打开智能问答，询问产能缺口。
2. 切到 SO-2026-02，检查冻结批次与禁用的通过按钮。退回时填写原因。
3. 切到 SO-2026-03，在人工确认页依次演示销售、计划、质检。修改相关台账后，新版本应重新会签。确认记录保留原版本。
4. 在数据台账下载 CSV 模板，查看导入行数和前两条预览。确认后将整张对应表替换，先导出备份。筛选订单后可以批量导出摘要。
5. 今日录入按 entered_at 统计，缺少录入日期的行不计。最高单笔负荷是扣除可用库存后的单笔净需求与确认产能之比。缺口合计只汇总已知值，不代表多单共享产能的全局排产结果。

[魔搭](https://panruiqi81-huaheng-order-system.ms.show/index.html) 可能冷启动。Pages 可独立运行。服务不可用时，使用标准草稿和本单规则问答，恢复后点击顶部重试。在线模型会收到当前订单与相关台账。回答经原服务校验后分段发送，不直出未检查的模型 token。系统只供辅助沟通，不会发送消息或下发排产指令。

## 本机企业版
每家单位独立部署一个实例和数据库。需要 Python 3、Docker Compose v2。仓库根目录运行以下命令。

```sh
python tools/init_env.py
docker compose up -d --build
docker compose ps
```

访问 http://localhost:7860/ ，使用 admin 和本机 .env 中 OC_ADMIN_PASSWORD 登录。仅首次建库时创建管理员。请使用 localhost，安全 Cookie 在非本机域名需 HTTPS。默认只绑定本机。请勿提交 .env、运行日志或备份。未设置模型令牌也可使用规则核算。打开系统设置，创建独立销售、计划、质检及只读账号。管理员处理账号、台账与审计，不能代签。销售和计划可编辑台账。质检和只读不能修改台账。账号支持停用，停用时注销现有会话。

企业版支持 CSV 和 XLSX 活动工作表（5 MB，最多 10000 条，60 列）。编号列使用文本格式。台账变更使用版本检查，冲突时刷新页面重新核对。销售、计划、质检按顺序会签，退回必须填原因。只有相关订单内容变化才重置签字。归档表示确认影响分析，不代表交期承诺、质检放行或正式签发。原浏览器数据需先导出再人工导入，不会自动作为正式记录迁入。

## 备份和恢复
数据库使用独立卷。备份容器启动时和每 24 小时生成一次自定义格式备份，保留约 14 天，排除登录会话。备份含业务信息和密码散列，在受控设备另存加密副本。以下为 POSIX 终端的恢复演练，替换文件名，使用全新的验证库。

```sh
docker compose exec -T db createdb -U postgres verify_restore
docker compose exec -T db pg_restore --exit-on-error -U postgres -d verify_restore < backups/文件名.dump
docker compose exec -T db psql -U postgres -d verify_restore -c 'select count(*) from decisions'
```

查看 /readyz、docker compose ps 和 docker compose logs --tail 100 web backup。异常退出会重启；健康检查异常时核对磁盘、数据库和日志再执行 docker compose restart web。恢复切换前暂停写入并保留原库。不要执行 down -v。上线到真实企业前还应配独立低权限运行账号、HTTPS、受控备份、告警、压测和客户验收。数据库触发器约束普通写入，不防数据库所有者修改。当前采用全量台账快照，适合课程与小规模使用。

## 测试及发布
- 先运行原测试。另设 OC_TEST_DSN 指向空白、可丢弃的 PostgreSQL 16 测试库，运行 python tools/check_team.py。不要指向业务库。
- 只编辑 mvp/static。运行 python tools/sync_frontend.py 生成 demo 镜像，以 --check 检查。运行 node demo/check_page.mjs、node demo/verify_engine.mjs、node demo/verify_redlines.mjs。
- main 测试通过后，把 demo 的 index.html、app.js、engine.js、styles.css 同步到 gh-pages 根目录，核实部署记录与页面。回退时恢复上一提交的四个文件。
- 运行 python tools/build_studio.py，在魔搭创空间根目录同时更新 dist/studio 内的 app.py 和 app_bundle.zip，保留平台原有 requirements.txt 及配置。等待 Running 后检查 /api/mode、/index.html 和问答。若启动失败，恢复前一版同一对文件。魔搭只运行公开演示，不使用企业数据库。
