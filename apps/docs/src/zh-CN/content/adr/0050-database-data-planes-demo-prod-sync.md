# ADR-0050: 数据库数据平面——Demo ↔ Prod 受控同步、可加性 schema 与日期化 migration

**Date:** 2026-12-18
**Status:** Accepted

## Context

本仓此前在 [数据库与初始化数据](../backend/postgresql.md) 中写的是「环境之间不做库对库的双向同步」：
参考数据从仓库流向各环境，线上排障用脱敏快照回本地，运行态数据「各环境各活各的」。这条口径建立在
「线上是真实生产、开发数据不能碰生产」的前提上。

2026-12-18 用户重新界定了当前现实：部署的「生产环境」实际是对外演示环境，真实用户会登录并产生
用户、设备、用户关联、日志等数据；同时另有一个基本封板的 Demo 库（演示模板与默认数据的权威）
和随时演进的 Dev 开发库。由此产生四项主需求：

1. **Demo → Prod**：每次发版把 Demo 的新表、默认初始数据与演示模板数据同步到 Prod，同时保护 Prod
   上真实用户新增/修改的运行态数据；
2. **Prod → Demo**：把 Prod 上真实的用户、设备、用户关联与运行日志回灌 Demo，让演示数据保持真实、
   完整、可关联；
3. **Dev → Prod schema**：开发过程中新增表、列、索引等结构变更必须能可靠到达 Prod；破坏性变更仍需
   显式 migration 与人工评审；
4. **真实感模板数据**：本地确定性造出漂亮、真实、覆盖多角色/多端/成功与失败场景的模板数据，再随
   Demo 数据平面同步上线。

同一轮用户还明确：migration 仍然重要但优先级低于 Demo ↔ Prod 数据同步；不要把一次性数据回填继续
塞进「一长串 epoch 时间戳开头」的 migration 文件；今后 migration 命名用日期（至少年月日，必要时
加时分秒）。本轮不实际写线上，只实现工具并用本地隔离库验证。

## Decision 1: 三个库各有单一职责；同步是「按表/按行单一权威的离线批处理」，不是实时双向复制

- **Dev**：schema 演进沙盒，可随时改表、造数；不作为 Prod 运行态数据的来源。
- **Demo**：封板的演示基线。系统参考与演示模板数据以版本化 manifest/bundle（`apps/server/db/demo/`）
  为发布真源；本地 Demo 库额外承载从 Prod 回灌的运行态镜像。Demo 不直接对公网提供服务。
- **Prod**：对外演示环境的运行态权威——真实用户档案、设备、用户-设备关系、登录/操作日志、错误监控
  以 Prod 为准。

判断一行数据归谁，先看「该不该跨环境」，再看「谁写」：

- **仓库 / Demo 权威**：菜单、字典、语言包、应用设置、内置角色、演示组织/演示账号/演示设备/演示
  业务数据/演示日志；Demo → Prod 按固定 ID 幂等 upsert 或只插缺失。
- **Prod 权威**：Prod 真实用户、设备、用户关联、登录/操作日志、错误监控。只允许 Prod → Demo 回灌，
  Demo → Prod 不覆盖 Prod 未知行；同一张表可以同时有 Demo 固定 ID 行与 Prod 随机 ID 行，二者都不触碰
  对方 ID。
- **环境私有 / 凭据 / 密钥 / 会话**：`app_key`、`sys_user_identity`、`sys_user_mfa`、
  `sys_user_oauth`、`sys_user_wechat`、`auth_refresh_token`、`auth_device_key`、`sys_user_lock`、
  `sys_policy_*`、`auth_client_policy`、`sys_deleted` 等**永不跨环境**；任何 `--only`、隐私参数或
  manifest 都不能覆盖。

不采用逻辑复制、CDC、触发器队列、云厂商 DTS 等实时双向方案：当前没有秒级一致性需求，而这类方案
会引入冲突解决、删除语义、复制槽/WAL、断点续传、延迟告警与防回环的长期运维成本。离线批处理配合
固定 ID 命名空间、表级写入模式、显式 dry-run、事务与备份，足以覆盖演示环境需求且可审计、可回滚。

## Decision 2: 数据平面按表/行分类，默认只增不删，并显式保护真实用户数据

- 表级策略集中维护在数据平面 catalog，未知新表默认拒绝；增加表必须走一次显式评审登记。
- 写入模式只有 `upsert`、`insert`（只补缺）、`append`（事件日志只插缺失）三档，实际模式取 catalog 与
  manifest 中更严格者。
- **不做物理删除、不传播 tombstone**。Demo 下架的旧模板行在 Prod 保留，Prod 删除的真实行也不回删
  Demo；清理走单独评审过的 runbook。
- 主键是写入判据；每个表的自然键（如 `user_name`、`device_name`、`dept_code`）做冲突保护：目标库已有
  同自然键不同 PK 的行时，跳过该 Demo 行并报告，绝不覆盖真实用户数据。`--strict` 可把冲突升级为失败。
- 写入按 PostgreSQL 元数据的 FK 拓扑序进行；缺父行的行级跳过并级联报告。所有 apply 单事务执行，
  写前对受影响行做行级备份，支持 `restore`；写后重读校验；失败整笔回滚。

## Decision 3: Demo → Prod 同时同步「可加性 schema」与模板/默认数据

每次发版，Demo → Prod 分两段完成：

1. **可加性 schema**：从 Demo/Dev 的 schema 快照对比目标库，只允许新增表、列、索引、约束等可加性变更，
   以及对新表的新增默认数据。类型/可空/默认值/PK/同名对象定义不一致等破坏性或冲突变更一律拒绝，
   必须落显式 migration 与人工评审。
2. **数据**：先写 Demo 权威的参考/模板数据（upsert），再写只插入/追加的事件与关联；新表的默认初始
   数据来自 bundle 或既有 seed 通道。全程不删 Prod 行、不覆盖 Prod 真实用户/设备的未知 ID 行。

发版链路顺序固定为：`migration:run` → 既有 `db:seed:pg`（系统参考 + 每环境现造 `app_key`）→
`db:data-plane demo-to-prod` 的 dry-run → apply。数据平面不接管 `app_key` 与环境私有配置；新表的
结构迁移仍优先由 migration 提供，bundle 的 schema 快照用于从 Demo 直接补齐缺失的新表及其默认数据。
部署日志与 `report.json` 保留逐表计数、跳过原因、摘要与备份位置作为复核证据。

## Decision 4: Prod → Demo 回灌真实业务值，但凭据永不跨环境；报告与导出脱敏、永不回环

- Prod → Demo 是**手动/运维触发**，不在每次发版中自动执行；默认全量实体表（用户、偏好、设备、
  用户-设备关系、用户关联、组织/角色运行扩展）与事件表增量/追加，保留 Prod UUID 以维持 FK 与日志
  关联，保证关系与时间线仍然真实可查。
- **Demo 本地库保留真实业务值**（用户昵称、设备、日志、位置等演示所需的真实形态），符合「把 Prod
  真实用户/设备同步下来」的目标；但口令、身份凭据、MFA/OAuth/微信绑定、refresh/device key、会话、
  锁定哈希、环境私有策略与密钥**任何模式都禁止复制**。
- 真实回灌数据只存在 gitignored 的本地 Demo 库与 gitignored 运行产物/备份里；不回写 `apps/server/db/demo/`、
  不进 git、不进 Release，也**不会被 Demo → Prod 再反射回 Prod**（固定 ID 命名空间隔离 + 发版固定走
  `--source-dir` bundle；**当前无来源标记**，用 `--source-env` 直接把 Demo 库当源时共享表会整表 upsert，
  代码仅告警、不保证防回环）。
- 报告 / 审计日志只含计数、哈希、UUID 代理 ID 与跳过原因，不含姓名/邮箱/手机/IP 等行值（skip 明细含自然键 /
  FK 列名）；`backup.json` 含目标行原值，属 gitignored 本地敏感文件、不得上传；需要可分享的脱敏副本时显式
  使用 `--privacy redact`（引用保持的确定性假名化/掩码），而不是默认把本地回灌变假。`--privacy redact`
  在 2026-12-18 夜间只有 dry-run 证据；**2026-12-19 Round2 已在隔离库真实 `--apply` 验证**（见 Implementation Progress）。

## Decision 5: migration 只做结构，历史冻结；今后按日期命名

- 历史 `179...` 开头 migration 与 `migrations` 账本**不改名、不重写、不删除**：TypeORM 用已执行的
  migration name/timestamp 记账，重命名会让既有 Dev/Prod 重复执行历史迁移并造成分叉。历史含 DML 的
  数据回填文件冻结为 legacy baseline（记录 content sha256），禁止再改。
- 今后 migration 只做结构（DDL 及其正确性必需的最小就地归一）；新的业务数据/模板/回填走 Demo 数据
  平面 bundle 或 seed，不再新增数据 migration。边界由 `lint:db-migrations` 对 DML 做门禁并给出走数据
  平面的提示。
- 今后 migration 文件名用 `YYYYMMDD-Name.ts` 或 `YYYYMMDDHHmmss-Name.ts`；类名后缀必须由日期前缀
  确定性派生为 TypeORM 要求的 13 位数字（`YYYYMMDD` 补零到 13 位；`YYYYMMDDHHmmss` 截到 13 位），
  避免 epoch 毫秒命名同时满足 TypeORM 的 `slice(-13)` 解析与 `migration:revert` 排序约束。

## Decision 6: 迁移与发布安全门禁

- 同步工具默认 dry-run，必须显式给目标（env profile / env 文件 / DSN）；配置里不得存在隐式生产目标。
- 写入前校验 manifest（格式版本、文件 sha256、行数、列集、主键、禁止表、bundle 内自然键唯一），写入
  前做 schema/列兼容性、FK 闭包与冲突预检；源 = 目标库时拒绝运行。
- 生产实例写入只能由明确批准的部署/运维步骤发起；本轮只做工具与本地隔离库验证，不写线上。
- Prod → Demo 目标若被识别为 production 时拒绝；Demo → Prod 的临时回滚仍以数据库备份与 `restore`
  为准，不在工程内自动执行破坏性恢复。
- 密钥、DSN 密码、原始行值不进日志；报告只输出脱敏来源与摘要。备份文件含目标环境行数据，落在
  gitignored 目录并明确标记敏感，不作为 Release/CI artifact 上传。

## Alternatives considered

- **继续整库 dump/restore 或把 Prod 数据覆盖进 Demo**：删除语义与跨环境覆盖不可控，容易丢真实用户
  数据、泄露凭据/密钥，也破坏 Demo 封板基线。不采用。
- **用 PostgreSQL 逻辑复制 / CDC 做秒级双向**：需要解决的冲突、防回环、删除与槽位运维成本远超当前
  需求；当前是演示环境与发版/手动回灌节奏。不采用，保留为未来有实时多写需求时的独立评估项。
- **只做 Demo → Prod，不做 Prod → Demo**：会丢失真实用户、设备与日志，演示环境长期变成空壳；
  不满足用户本轮口径。
- **Prod → Demo 一律脱敏**：默认会把真实昵称/设备名/日志关系替换为假名，演示数据不再「真实」；
  改为本地库保留真实业务值、凭据绝不跨环境、报告/导出脱敏、且永不回环。
- **继续把数据回填放时间戳 migration**：不直观、与结构演化耦合、无法 dry-run/备份/恢复与按表 review；
  且用户明确否定该设计。历史冻结，新增数据走数据平面。
- **立刻重命名全部历史 migration 为日期**：会让 TypeORM 需重新映射已执行账本，风险高而当前 migration
  优先级低；采用「历史冻结、新增按日期」的渐进方案。

## Consequences

- 正面：Demo/Prod/Dev 的责任与写入方向清晰；真实用户数据与 Demo 模板共存但不互相覆盖；模板数据可
  确定性再生、可 review、可 dry-run/回滚；真实回灌数据不污染公开仓库且不产生 PII 回环；结构变更
  与数据变更分离，审计与排障更直接。
- 负面：需要一个受维护的表级 catalog 与 manifest 契约；新增表需登记策略；v1 不处理删除与 tombstones，
  旧模板行可能残留；全量实体表回灌在规模增大后需要增量策略；真实回灌的本地备份仍属敏感数据，需
  按本地敏感文件管理。
- 约束：数据平面**不**替代 `db:seed:pg` / `db:export:pg` 的参考数据回仓通道，也不复制 `app_key`、
  身份凭据与环境私有策略；不把 Prod 真实行写入 git 或 Release；不自动删除任何目标行。

## Implementation Progress

- 2026-12-18 夜间批次（**工作区改动，未提交；未实际写线上**）：落地 `tooling/scripts/src/db/data-planes/**`
  与 `db-data-plane` CLI（catalog、manifest / 校验、planner、apply、行级备份与 restore、审计 / report、
  schema-snapshot / schema-diff、可加性 DDL、privacy keep|redact、迁移边界门禁），命令表注册
  `db:data-plane` / `db:demo:seed` / `lint:db-migrations`；`apps/server/db/demo/**` 由确定性 `db-demo-seed`
  生成器产出（`manifest.json` + `schema.json` 快照 + 16 表明细 + 说明），无真实 PII / 凭据。
- 验证（读数与边界见 gitignored 的 `verification-artifacts/2026-12-18-overnight/reports/db-data-planes-and-demo-report.md`（收口综合）、
  `db-data-planes-report.md`、`deploy-integration-report.md` 与 `apps/server/.tmp/db-data-plane/`）：`tooling/scripts/src/db/__tests__/{data-planes,demo-seed}.test.ts`
  纯单测通过、`types:check` 无错；隔离 PG 手工 CLI 实测覆盖 demo→prod、prod→demo（keep / `--since` /
  `--privacy redact` dry-run）、restore、schema-diff、干净目标首次 apply（新建表 + FK + 索引 + 全量 bundle
  写行）、重跑幂等与 restore 回退，`lint:db-migrations` 通过。**真实 PG 为 CLI 实测产物，不是自动化 PG
  集成测试**；`--allow-new-tables` 对既有未登记表、ADD COLUMN 首次 apply、破坏性 schema-diff 的 exit 1
  仅有纯单测 / 早期产物；`--privacy redact` 的 2026-12-18 证据只有 dry-run（Round2 真实 apply 见下）。
- 发版接入（工作区）：`release.yml` 把 `apps/server/db/demo/` 打入 seed 资产的 `staging/demo/`（要求
  `manifest.json`）；`deploy.yml` 在 `db:seed:pg` 后执行 `demo-to-prod` dry-run → `--apply`（bundle 自带
  `schema.json` 时显式 `--schema-file`），失败阻断并回拷 report / audit / backup 到服务器本地
  `deploy/db-data-plane-runs/<时间戳>/`（含行值的 `backup.json` 仅本地、不上传 artifact；保留最近若干份）；
  `deploy/README.md` 记录发版顺序、Prod→Demo 手动回灌（无 workflow）、回滚与清理。**未在线上 / Docker
  实跑**，workflow 只做静态校验。
- **2026-12-19 Round2（持久 Demo 库 + `--privacy redact` 真实 apply；本地隔离环境，未写生产 / dev）**：
  - 持久 Demo 库 **`walnut_demo_20261219`**：空库 → 34 migration → `db:seed:pg`（未传 `--admin`）→
    `db:demo:seed --apply` **556 行 / 55/55 校验**；重跑 0 写入、`--verify-db` 55/55；16 张 demo 表 798 行
    （bundle 556 + base seed 242）；逻辑孤儿 0；库保留本机、未提交任何 DB 文件。
  - **`--privacy redact` 真实 apply**：隔离源 `walnut_admin_manual_20261218_fresh`（只读）→ 目标
    `walnut_demo_redact_20261219`；15 表 / 源 445 行 → insert 201 / update 2 / unchanged 240 / skip 2（写 203 行，
    exit 0）；再跑 dry-run 0/0/443/2（幂等）；写后独立扫描未见源库特定 PII / 凭据，假名与跨表 JOIN 通过。
  - 真实 apply 发现并修复两处隐私 bug（`tooling/scripts/src/db/data-planes/privacy.ts`）：`device_id` 假名由
    `dev_`+16hex 改为 `d1_`+32hex（原值违反 `ck_device_device_id_form`，首次真实 apply 失败并整笔回滚）；
    `SENSITIVE_KEY_PATTERN` 补齐 `x-sign` / `x-fingerprint` / `x-nonce` / `cookie` / `authorization`（原在
    `app_error.headers` 原样残留，其中 `x-fingerprint` 与源 `visitor_id` 同值）；均补单测。
  - **Decision 5 的日期化 migration 落点**：新增结构迁移 `20261219-RefreshTokenActiveExpiredIndex.ts`
    （`idx_rt_active_expired`，无 DML）；历史 34 个 migration 冻结不改，`lint:db-migrations` 口径为
    **历史 34 + 新增 1**；已在隔离库验证全量 migrate / 索引 / 回滚幂等 / EXPLAIN。**持久 Demo 库与 redact 目标
    建于该迁移之前（34 口径），未自动补跑**；继续使用前需 `migration:run`（34 → 35）并复验。
  - 边界：`--privacy keep` 真实 apply 未做；`--target-dsn` 不自动识别 production；无来源标记（防回环靠
    「发版只走 bundle」）；Demo 库没有可登录账号（`sys_user_identity` / `sys_user_mfa` 等为空、`--admin` 未写入）、
    `shared_area=0`、`NODE_ENV=demo` 不是应用 profile；redact 自然键按脱敏后的值比较；默认 pepper 仅适合本地。
    读数与完整边界见 gitignored 的 `verification-artifacts/2026-12-18-overnight/reports/db-demo-finalization-round2.md`。
- 已知边界：发版 Demo→Prod 固定走 `--source-dir` bundle（见 Decision 4）；`--target-dsn` 不做 production
  自动识别（`isProductionSpec` 只认 profile / env 文件名）；`--privacy redact` 已在隔离库真实 apply（Round2），
  `--privacy keep` 真实 apply 未做。线上首次应用前须确认目标、备份、发版窗口与回滚负责人。

## Related

- [数据库与初始化数据](../backend/postgresql.md)
- [部署说明](https://github.com/walnut-admin/walnut-admin/blob/main/deploy/README.md)
- [环境配置治理](./0046-backend-env-config-governance.md)
- [PostgreSQL 迁移](./0021-postgresql-migration.md)
- [Auth 权限模块审计最终收口计划](../plans/auth-permission-audit-final-closure-plan.md)
