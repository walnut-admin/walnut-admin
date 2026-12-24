---
name: postgres-best-practices
description: >
  PostgreSQL 实战最佳实践（上游 neondatabase/postgres-skills，Apache-2.0，供应商中立；覆盖 schema、索引、
  EXPLAIN、事务隔离、RLS、连接池）。在写 SQL、设计或修改表与索引、改 TypeORM migration、审查查询、
  排查慢查询 / 锁、写 RLS 或调连接池时使用；先读本仓规则，再按索引只加载相关 reference。
when_to_use: 写 SQL、改表、加索引、迁移、慢查询、EXPLAIN、连接池、锁、事务隔离、RLS、Postgres 性能、PostgreSQL
paths:
  - apps/server/**
  - tooling/scripts/src/db/**
---

# PostgreSQL 最佳实践（postgres-best-practices）

收录 [neondatabase/postgres-skills](https://github.com/neondatabase/postgres-skills) 的
`postgres-best-practices`（Apache-2.0，供应商中立 —— 全文不绑定 Neon）。上游 13 篇 reference
覆盖 SQL 设计、索引、EXPLAIN、事务隔离、RLS、连接池与运维；本仓只保留与日常应用开发相关的 8 篇，
补齐本仓现有文档（偏运行 / 数据平面）缺的 SQL 性能规范。来源与裁剪见 [UPSTREAM.md](UPSTREAM.md)。

## 先读本仓规则（优先级高于本 skill）

- **版本**：dev / CI 用 `postgres:19-alpine`（PG 19.0，2026-12-19 起），生产用 `postgres:18-alpine`；
  口径见 `apps/docs/src/zh-CN/content/backend/postgresql.md`。**上游内容声明覆盖 PG 14–18**，
  不含 PG 19；版本相关语法以本仓文档与目标版本 PG 官方文档为准。`uuidv7()` 是 PG18+ 内建，
  本仓追加型表已用，实体表仍用 `gen_random_uuid()` —— 不要批量改主键策略。
- **结构真源**：migration + entity。改表前读 `apps/docs/src/zh-CN/content/backend/schema.md`；
  文档只是摘要，逐列以 migration / entity 为准（`apps/server/apps/api/migrations/`）。
- **迁移纪律**：TypeORM migration，在 `apps/server` 下跑 `pnpm migration:run` / `pnpm migration:revert`；
  应用启动不自动跑迁移。历史 migration 冻结，新文件按日期命名，**只做结构、不做数据回填**
  （`pnpm walnut lint:db-migrations`）。不要 `synchronize:true`、不要直接在环境库执行 DDL、
  不要连生产库做实验。
- **数据访问**：必须走 Repository / SharedService，controller 级 service 不直接访问数据库
  （见 [apps/server/AGENTS.md](../../../apps/server/AGENTS.md)）；事务用 `@WalnutTxSession()` 逐层透传，
  口径见 `apps/docs/src/zh-CN/content/backend/transactions.md`。
- **RLS**：本仓是 `app.data_scope.mode` / `user_id` / `dept_ids` / `user_dept_id` GUC 与
  `walnut_app`（NOBYPASSRLS）角色，配合 `ENABLE + FORCE ROW LEVEL SECURITY`，缺省 `anonymous` fail-closed；
  见 [ADR 0027](../../../apps/docs/src/zh-CN/content/adr/0027-data-scope-row-level-six-tier-and-rls.md)
  与 `apps/server/libs/db/src/data-scope-rls.ts`。上游 `security-roles.md` 的 RLS 示例用
  `app.current_user_id` / `app.current_tenant` 等 GUC，那是通用演示，**不要照抄命名**；本仓统一用
  `app.data_scope.*` 与既有 STABLE 策略函数；应用代码不得用管理角色或 `BYPASSRLS` 绕过 RLS。
- **连接池**：本仓当前没有 PgBouncer（单节点 compose + `pg` 驱动），上游 `connection-pooling.md`
  的 PgBouncer 段只作未来评估；应用侧池参数落点是 `apps/server/libs/db/src/pg.service.ts`
  （当前未显式设 pool / statement_timeout），先测量再提改动。不要改 `DATABASE_PG_*` 角色或连接串。
- **分页**：后台列表契约是 `page` / `pageSize` offset + `total`
  （`apps/server/libs/list/src/list.dto.ts` 与 `@walnut/contract`）；不要按上游的 keyset 建议改现有
  列表端点。只对**新**的大表 / 流式 / 导出端点考虑 keyset，并走契约评审。
- **枚举列**：本仓**禁止 PG 原生 enum**，统一 `smallint` / `varchar` + migration `CHECK`，DTO 用
  `WalnutAdminDecoratorFieldEnum`（见 `apps/docs/src/zh-CN/content/backend/schema.md` §3.9）；上游
  `schema-design.md` 的 “CHECK or ENUM” 中 ENUM 选项不适用于本仓。
- **范围**：本 skill 只做应用开发 / 评审参考，不替代运维 runbook。未收录的运维类（主备、逻辑复制、
  大版本升级、备份恢复、批量导入）不在本 skill 里；不要据此发起 `pg_upgrade` / `pg_dump` /
  `ALTER SYSTEM` / `pg_hba.conf` 改动。任何破坏性 SQL（`DROP` / `TRUNCATE` / 批量 `DELETE`）先说明影响、
  限定隔离库并让用户明确知情；生产库不自动执行。
- **实现型 skill 优先**：加字段 / 建模块 / 加端点先读 `apps/server/AGENTS.md` 与对应的 `be-*`
  skill；本 skill 只补 PostgreSQL 层的判断与优化。
- **验证**：不确定的 SQL 先用 `EXPLAIN (ANALYZE, BUFFERS)` 在本地 / 测试库验证；上游示例里的数字是
  说明，不是本仓承诺。DB 相关改动按 `apps/server/AGENTS.md` 的隔离约定补测试（独立 PG 库；清理只用
  `SCAN` / `UNLINK`，禁止 `FLUSHDB`）。

## 使用方式

1. 先判断任务属于哪一类，只读对应的 reference（每篇 7–18 KB），不要全量加载。
2. 应用前对照上面的本仓规则；冲突时以本仓规则为准。
3. 写 SQL / migration 后按本仓命令验证：`pnpm lint`、`pnpm types:check`、`pnpm test`
   （按 `apps/server/AGENTS.md` 的 DB 测试隔离约定），以及 `pnpm walnut lint:db-migrations`。

## 参考索引

| 主题                    | 何时读                                         | 文件                                                                           |
| ----------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------ |
| Schema Design           | 建表 / 选类型 / 主键 / 约束 / 分区 / 迁移安全  | [references/schema-design.md](references/schema-design.md)                     |
| Indexing                | 选索引类型、复合 / 部分 / 覆盖索引             | [references/indexing.md](references/indexing.md)                               |
| Query Optimization      | 读 EXPLAIN ANALYZE、修瓶颈、planner 调优       | [references/query-optimization.md](references/query-optimization.md)           |
| Query Patterns          | CTE、窗口函数、LATERAL、UPSERT、JSONB、反模式  | [references/query-patterns.md](references/query-patterns.md)                   |
| Performance Diagnostics | pg_stat 视图、锁分析、VACUUM、连接管理         | [references/performance-diagnostics.md](references/performance-diagnostics.md) |
| Transaction Isolation   | 隔离级别、丢失更新、序列化失败与重试           | [references/transaction-isolation.md](references/transaction-isolation.md)     |
| Connection Pooling      | PgBouncer、池模式、prepared statements、连接数 | [references/connection-pooling.md](references/connection-pooling.md)           |
| Security & Roles        | 权限、RLS、pg_hba、认证、SSL                   | [references/security-roles.md](references/security-roles.md)                   |

## 上游来源

- 仓库：<https://github.com/neondatabase/postgres-skills>（Apache-2.0，见 [LICENSE](LICENSE)）
- 上游 skill 路径：`skills/postgres-best-practices/`；pin commit：`63c9c429b5363ab9328bf881b37012fa6ca833b1`
- 上游覆盖：PostgreSQL 14–18；本仓的 PG 19 口径见上
