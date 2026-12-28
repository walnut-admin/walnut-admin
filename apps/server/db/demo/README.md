# Demo 模板数据 bundle（`apps/server/db/demo/`）

> 本目录是 **Demo 模板数据**的发布真源，由确定性生成器产出、可在 PR 中逐字节 review。
> 它**不是**运行态备份，也不承载从 Prod 回灌的真实用户/设备/日志数据（那些只留在 gitignored 的本地 Demo 库与
> `apps/server/.tmp/db-data-plane/` 运行产物里；不要复制进本目录，也不要提交）。

## 内容

- 每个表一个 `<table>.json`（PostgreSQL 行数组，snake_case 列名、ISO 时间、jsonb 为 JSON 值）。
- `manifest.json`：manifest v1 —— 表清单、列集、主键、写入模式（`upsert` / `insert` / `append`）、行数、文件 sha256、
  datasetVersion 与时间窗口。**表与行数以 manifest 为准**，不要在本文件里抄会腐烂的计数。
- `schema.json`：`schema-snapshot` 产物（**optional**，独立于生成器）。用于 Demo → Prod 目标缺少新表时的可加性建表；
  由隔离库跑完当时全部 migration 后生成（`capturedAt` / `database` 为生成时的库信息，仅审计用，不含任何行数据）。
  schema 结构变化（新增/修改表、列、约束、索引或 migration）后需重新生成；它不参与 `db:demo:seed --check` 的字节比对。
- 不包含：`app_key`、`sys_user_identity`、`sys_user_mfa`、`sys_user_oauth`、`sys_user_wechat`、`auth_refresh_token`、
  `auth_device_key`、`sys_user_lock`、`sys_deleted`、`sys_policy_*`、`auth_client_policy`、`shared_area`、`migrations`。
  基线参考表（`app_setting` / `sys_dict_*` / `sys_lang` / `sys_locale` / `sys_menu` 等）由 `apps/server/db/seed/` 与
  `db:seed:pg` 负责，demo bundle 不重复。
- 演示数据是**合成数据**：邮箱只用 `@demo.example.com`、手机只用 `1380000xxxx` 占位、IP 只用 RFC 5737 文档地址段；
  用户无登录凭证（无 `sys_user_identity`、`mfa_setup=false`、`avatar=null`），日志 raw 字段/凭据均为 null 或 `[MASKED]`/`[FILTERED]`。
  登录日志的 `identifier` 一律脱敏，不因账号分类回退明文：OPAQUE/密码/OAuth 为 `len=N,sha256:…`、OTP 为
  `otp:<email|sms>:<12hex>`、微信为 `wechat-miniapp`、扫码/设备登录为 `qr:`/`device:` 不透明引用。

## 常用命令

```bash
# 离线校验（16 表 / 556 行，sha256、行数、主键/自然键、场景与安全扫描）
pnpm walnut db:demo:seed --check

# 数据平面离线校验（同时加载 bundle 内 schema.json）
pnpm walnut db:data-plane --direction check-bundle --source-dir apps/server/db/demo

# 重新生成（确定性；默认写本目录，先与 --check 对齐再提交）
pnpm walnut db:demo:seed --out apps/server/db/demo

# 重新生成 schema 快照（对已跑完 migration 的源库；默认输出就是本目录 schema.json）
pnpm walnut db:data-plane --direction schema-snapshot --source-env-file <env-file> \
  --schema-out apps/server/db/demo/schema.json

# 隔离库实测（只允许 walnut_demo_*；绝不写 dev/prod）
pnpm walnut db:demo:seed --apply --db walnut_demo_verify --yes
pnpm walnut db:demo:seed --verify-db --db walnut_demo_verify
```

## 发布与安全边界

- 发版 Demo → Prod 用 **bundle 源**：
  `pnpm walnut db:data-plane --direction demo-to-prod --source-dir apps/server/db/demo --target-env-file <prod-env> --apply`。
  默认 dry-run；`--apply` 才写；缺表/缺列走可加性 DDL（bundle 内 `schema.json` 或 `--schema-file` 提供），破坏性变更拒绝。
- **不要**用 `--source-env` 直接以回灌过的 Demo 库做 Demo → Prod：DB 源没有来源标记，共享表会整表读取，可能把
  Prod → Demo 的真实运行态行反射回去；发版固定走本目录 bundle。
- 生成器、数据平面协议与实测证据见 gitignored 的
  `verification-artifacts/2026-12-18-overnight/plans/demo-template-data-plan.md`、`plans/db-data-planes-plan.md` 与
  `reports/db-data-planes-and-demo-report.md`；决策见 ADR-0050。
