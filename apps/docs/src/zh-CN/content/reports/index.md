# 报告与证据

> **定位**：本区是**时点结论**（交付 / 验证 / 审计 / 评审快照）的索引：写一次、不追改；现状看现行页。
> **读者**：评审、负责人、要查「当时验了什么、没验什么」的人。
> **权威边界**：报告与现行页冲突时以现行页 + 代码为准；报告只作证据。`review` 快照也归在本区（`reports/review/`）。

## 报告

| 文档                                                                               | 内容                                                                     |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [Oxc 与 Rolldown 全仓升级验证（2026-12-24）](./oxc-rolldown-upgrade-2026-12-24)    | 版本范围、门禁与性能读数、残余副本与未验边界                             |
| [GitHub 安全基线首轮启用报告（2026-12-24）](./github-security-baseline-2026-12-24) | gh secure 启用、CodeQL / Dependabot / Secret Scanning 首轮读数与未验边界 |
| [Auth 权限模块审计：收口报告（2026-12-15 → 2026-12-20）](./auth-audit-2026-12)     | 审计结论、决策归宿、外部发布门禁与未验边界                               |
| [Round12 交付与验证快照（V3 / pre-auth）](./round12-v3-validation)                 | V3 / pre-auth 的交付范围、模式矩阵、review 修复与真机基线                |
| [2026-11 架构收尾：需要拍板的](./decisions)                                        | 该轮收尾的所有者裁决与结论（历史报告）                                   |
| [2026-11 架构收尾：批次执行记录](./batches)                                        | 该轮逐批目标、读数与复查挡下的问题（历史报告）                           |

> 旧 `auth-module-audit-2026-12-15-implementation` 正文已并入 [Auth 审计收口报告](./auth-audit-2026-12)；旧 URL 保留指针页。

## 评审快照（`review`）

评审是某个时点的独立发现，**不是现状**；结论看现行页 / ADR / 待办。

| 文档                                                                             | 内容                                            |
| -------------------------------------------------------------------------------- | ----------------------------------------------- |
| [评审总览](./review/)                                                            | 评审快照索引与「现状看哪」说明                  |
| [后端评审汇总（FINDINGS）](./review/backend/)                                    | API / 架构 / 代码质量 / 安全 / 认证权限分项入口 |
| [Auth 权限模块全量审计评审](./review/backend/auth-module-audit-2026-12-15)       | 2026-12-15 审计的独立评审快照                   |
| [Auth 判定点架构测绘](./review/backend/auth-enforcement-architecture-review)     | 认证判定点架构评审（时点快照）                  |
| [认证权限反复 review 的根因](./review/backend/auth-repeated-findings-root-cause) | 根因分析（时点快照）                            |
| [接口清单（API Catalog）](./review/backend/api-catalog)                          | 评审用接口清单（时点快照）                      |

## 相关

- [ADR 索引](/content/adr/) ｜ [路线图总览](/content/roadmap/) ｜ [架构待办](/content/monorepo/architecture-todo)
- [文档怎么读](/content/start/) ｜ [文档怎么更新](/content/start/contributing)
