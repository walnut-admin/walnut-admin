# 评审总览

> 本区收两类**工程评审产物**，都是「某个时点的快照」，不追改正文：
> `review/backend/` 是 2026-11 的后端系统性 review 与后续 Auth 审计快照；`reports/` 是 2026-11 架构收尾的结论索引与 2026-12-15 Auth 审计实施报告。
> 现状判断以 [架构地图](/content/monorepo/architecture) 与 [ADR 索引](/content/adr/) 为准。

## 后端系统性 Review（`review/backend/`）

入口：[后端系统性 Review 汇总报告（FINDINGS）](./backend/index.md)

| 文档                                                                                        | 内容                                               |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| [评审汇总（FINDINGS）](./backend/index.md)                                                  | 去重合并后的统一问题清单、分批实施计划、待裁决事项 |
| [接口清单（API Catalog）](./backend/api-catalog.md)                                         | `apps/server` 全量接口盘点                         |
| [接口文档注解审查（DOC）](./backend/api-docs-findings.md)                                   | OpenAPI / 注解口径的缺口                           |
| [架构与模块构成（ARCH）](./backend/architecture.md)                                         | 分层、模块注册面与边界                             |
| [代码质量（CQ）](./backend/code-quality.md)                                                 | 代码质量与一致性                                   |
| [安全审查（SEC）](./backend/security.md)                                                    | 安全面发现                                         |
| [认证与权限专项（AUTHZ）](./backend/auth-permission-audit.md)                               | 认证 / 权限专项审计                                |
| [认证与权限复审（2026-12-11 快照）](./backend/auth-audit-2026-12-11.md)                     | 复审结果                                           |
| [Auth 判定点架构测绘（2026-12-12）](./backend/auth-enforcement-architecture-review.md)      | 判定点架构测绘                                     |
| [Auth 权限模块全量审计与复审（2026-12-15 快照）](./backend/auth-module-audit-2026-12-15.md) | 四路审计 + 独立复审 findings 处置与已验证安全项    |
| [认证权限反复 review 的根因](./backend/auth-repeated-findings-root-cause.md)                | 为什么同类问题反复出现                             |

## 工程记录（`reports/`）

入口：[工程记录总览](../reports/index.md)

| 文档                                                                                                 | 回答什么                                                  |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| [工程记录总览](../reports/index.md)                                                                  | 四个原始问题各自的答案落在哪一篇                          |
| [需要拍板的](../reports/decisions.md)                                                                | 只有所有者能定的条目：背景 / 选项 / 推荐 / 现在按哪个做的 |
| [批次执行记录](../reports/batches.md)                                                                | 每批目标与读数，以及复查轮挡下了什么                      |
| [Auth 权限模块审计实施报告（2026-12-15）](../reports/auth-module-audit-2026-12-15-implementation.md) | 本轮夜间 Auth 审计的批次、finding 处置与验证读数          |

## 怎么读

- 想找**具体问题与修复批次**：从 [FINDINGS](./backend/index.md) 进。
- 想找**架构收尾的结论与待拍板**：从 [工程记录总览](../reports/index.md) 进。
- 想找**当前设计为什么这样**：不要停在这两区，转到 [ADR](/content/adr/) 与 [架构地图](/content/monorepo/architecture)。
- 两区里的路径、行号、计数都是当时工作区的口径；引用前先核对当前代码。
