# 上游来源与改动记录

- 上游仓库：<https://github.com/neondatabase/postgres-skills>
- 上游 skill：`skills/postgres-best-practices/`
- pin commit：`63c9c429b5363ab9328bf881b37012fa6ca833b1`（2026-12-15）
- 许可证：Apache-2.0（原文见 [LICENSE](LICENSE)）
- 收录日期：2026-12-23

## 本仓改动

1. `SKILL.md` 重写为中文、约束型：先写本仓的版本、迁移、数据访问、RLS、连接池与分页规则，
   再给 8 篇 reference 的按需索引；上游 reference 正文保留原文（英文）。
2. 上游 13 篇 reference 只收录与日常应用开发相关的 8 篇：`schema-design`、`indexing`、
   `query-optimization`、`query-patterns`、`performance-diagnostics`、`transaction-isolation`、
   `connection-pooling`、`security-roles`。
3. 未收录 5 篇运维向 reference：`hot-standby`、`logical-replication`、`major-version-upgrades`、
   `backup-restore`、`bulk-loading`。原因：本仓是单节点、自管 compose 的应用仓，日常不接主备 /
   CDC / 大版本升级 / 备份恢复；其中 `logical-replication` 还带明文 `password=` 的订阅连接串示例，
   不宜作为触发路径进入 agent 上下文。
4. 新增本仓落地约束：PG 19（dev/CI）/ PG 18（生产）版本口径（上游覆盖 14–18）、TypeORM
   migration 纪律（只新增日期文件、只做结构、历史冻结）、Repository / SharedService 数据访问、
   `app.data_scope.*` GUC + `walnut_app` 的 RLS、无 PgBouncer、分页保持 `page` / `pageSize`。

## 同步上游时

上游 reference 在 `skills/postgres-best-practices/references/`。同步时只更新已保留的 8 篇，
保留本仓 `SKILL.md` 的约束与索引；若上游新增与日常开发相关的 reference，按同样方式补入并更新索引。
`schema-design.md` 的 UUIDv7 建议与本仓「追加型大表用 `uuidv7()`、实体表仍 `gen_random_uuid()`」
一致，但不要据此建议批量改主键。
