# 评审快照总览

> **定位**：本区收**评审快照**（某个时点的独立评审发现），属于报告与证据；不追改正文，不作为现状。
> **读者**：评审、负责人、要查「当时发现了什么」的人。
> **权威边界**：现状以 [架构地图](/content/monorepo/architecture)、[ADR 索引](/content/adr/) 与各专题现行页为准。

## 说明

- 评审在某个时点完成；路径、行号、计数都是当时工作区的口径，引用前先核对当前代码。
- 结论已经落到现行页 / ADR / 待办；这里只保留证据。
- 本区在 Round13 文档清理中由 `content/review/` 并入 `content/reports/review/`，不再单独占主导航。
- 报告与其它时点结论的入口：[报告与证据](/content/reports/)。

## 后端系统性 Review（2026-11）

入口：[后端系统性 Review 汇总报告（FINDINGS）](./backend/index)

| 文档                                                       | 内容                                               |
| ---------------------------------------------------------- | -------------------------------------------------- |
| [评审汇总（FINDINGS）](./backend/index)                    | 去重合并后的统一问题清单、分批实施计划、待裁决事项 |
| [接口清单（API Catalog）](./backend/api-catalog)           | `apps/server` 全量接口盘点                         |
| [接口文档注解审查（DOC）](./backend/api-docs-findings)     | OpenAPI / 注解口径的缺口                           |
| [架构与模块构成（ARCH）](./backend/architecture)           | 分层、模块注册面与边界                             |
| [代码质量（CQ）](./backend/code-quality)                   | 代码质量与一致性                                   |
| [安全审查（SEC）](./backend/security)                      | 安全面发现                                         |
| [认证与权限专项（AUTHZ）](./backend/auth-permission-audit) | 认证 / 权限专项审计                                |

## Auth 审计评审快照（2026-12）

| 文档                                                                                     | 内容                                            |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------- |
| [认证与权限复审（2026-12-11 快照）](./backend/auth-audit-2026-12-11)                     | 复审结果                                        |
| [Auth 判定点架构测绘（2026-12-12）](./backend/auth-enforcement-architecture-review)      | 判定点架构测绘                                  |
| [Auth 权限模块全量审计与复审（2026-12-15 快照）](./backend/auth-module-audit-2026-12-15) | 四路审计 + 独立复审 findings 处置与已验证安全项 |
| [认证权限反复 review 的根因](./backend/auth-repeated-findings-root-cause)                | 为什么同类问题反复出现                          |

Auth 审计的最终结论与归宿：[Auth 审计收口报告](/content/reports/auth-audit-2026-12) ｜ [归档摘要](/content/archive/auth-audit-2026-12-summary)。

## 怎么读

- 想找**具体问题与修复批次**：从 [FINDINGS](./backend/index) 进。
- 想找**当前设计为什么这样**：不要停在评审区，转到 [ADR](/content/adr/) 与 [架构地图](/content/monorepo/architecture)。
