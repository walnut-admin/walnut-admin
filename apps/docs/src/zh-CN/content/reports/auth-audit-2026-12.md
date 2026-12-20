# Auth 权限模块审计：收口报告（2026-12-15 → 2026-12-20）

> **as-of**：2026-12-20，分支 `feat/round12-v3-full-flow` 工作区；本文是 Round13 文档清理时对 Auth 审计六件套（约 324K 字）的**唯一收口摘要**。
> **范围**：Auth 权限模块四路只读审计 → Round 1 / Round 2 实施 → P0–P3 加固 → 2026-12-17 最终收口与独立复审 → 后续轮次的 SDK / 签名 / 设备演进（只给指针，不复述）。
> **证据口径**：原台账、决策记录、总计划、实施报告、评审快照与夜间留痕的正文已退役，**Git 历史可查**；本地证据目录 `verification-artifacts/2026-12-15..20-*` 为 gitignored，不随仓库发布。本文的结论只写最终态，不复抄各轮读数。

## 结论

1. **工程侧收口**：审计登记的 `D-01..D-13`、`O-01..O-26`、`AU-01..AU-33` 全部关闭（实现 / 已取代 / 正式 won't-do）。最终自动化验证与三端闭环留证完成；复审发现的问题已修并复验。
2. **业务侧收口**：Realm 隔离与能力矩阵统一、统一 OPAQUE 与严格 `opaque-v1`、Policy Center（observe / enforce + fail-closed + Admin UI）、TOTP 恢复与防重放、app realm 账号互联 / MFA、桌面 loopback 渐进增强、多实例工程前置、统一 env 治理均已落地。
3. **未闭环的是外部发布 / 人工门禁**：30 天生产观察、多副本实际部署演练、真机 / OS 级 / LNA / SmartScreen / 微信真机兼容性等属于外部发布门禁，**未执行、不得写成已通过**。清单见 [Auth 多实例就绪评估](/content/plans/auth-multi-instance-readiness)、[移动端真机验收清单](/content/plans/mobile-app-real-device-acceptance-checklist) 与 [架构待办](/content/monorepo/architecture-todo)。

## 关键决策（归宿）

| 决策族              | 内容                                                                                                                                                       | 现行入口                                                                                                                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `D-01..D-13`        | OTP 注册域、身份不变量、目标保护、生产禁 observe、入口 fail-closed、Refresh 三态、seed 最小权限、Admin UI 范围、契约常量、事务 advisory 锁、延后项触发条件 | [ADR 0043](/content/adr/0043-auth-realm-capability-unification-and-unified-opaque) 起；[权限与安全](/content/backend/permissions/)                                                                                        |
| `O-01..O-13`        | Realm 隔离 + 能力矩阵、统一 OPAQUE / app-password 硬切、CAP 策略、设备 `active=false`、多实例边界、移动端验收、Policy Center v1、env 治理                  | [ADR 0043](/content/adr/0043-auth-realm-capability-unification-and-unified-opaque) – [0046](/content/adr/0046-backend-env-config-governance)                                                                              |
| `O-14..O-26`        | 架构收敛、TOTP hygiene、app realm 互联 / MFA、多实例工程收口、桌面 loopback D4b、Q4/Q5 won't-do、人工门禁、观察指标、测试语义、fresh-seed 默认值           | [ADR 0047](/content/adr/0047-auth-multi-instance-readiness-shared-state) – [0049](/content/adr/0049-desktop-loopback-progressive-enhancement-diagnostics)、[0057](/content/adr/0057-realm-permission-convergence)         |
| Round5–Round12 演进 | 四个客户端 SDK、业务请求层、会话密钥 / P-256 v3、请求签名 v2/v3、响应签名、设备身份 SDK                                                                    | [签名与加密体系](/content/shared/sign)、[客户端 JSSDK 路线图](/content/roadmap/client-sdk)、[ADR 0051](/content/adr/0051-client-sdk-auth-and-logging-boundaries) – [0057](/content/adr/0057-realm-permission-convergence) |

完整决策条目、失败教训与 O-xx 摘要见 [Auth 审计归档摘要](/content/archive/auth-audit-2026-12-summary)；审计当期的评审证据见 [评审快照](/content/reports/review/backend/auth-module-audit-2026-12-15)。

## 未验 / 边界

- **生产部署未做**：未触碰生产环境；未用真实微信 / OAuth 供应商凭证；真实链路的自动化以隔离测试库 / Redis 前缀 + 真实 NestJS 子进程与 HTTP 为边界。
- **人工门禁未执行**：多副本拓扑、LB `real_ip`、30 天墙钟观察、iOS / Android 真机、LNA / SmartScreen / 安装升级等，见上文外部发布门禁指针。
- **后续轮次的事实不在本文范围**：设备 SDK、v3 / pre-auth、响应签 v3、错误码三套端行为等以现行页与 ADR 为准；冲突时以代码为准。

## 本次文档清理（Round13）

- **保留**：本报告（结论 / 决策归宿 / 未验边界 / 证据指针）、[归档摘要](/content/archive/auth-audit-2026-12-summary)、[评审快照](/content/reports/review/backend/auth-module-audit-2026-12-15)。
- **退役**：`plans/auth-module-audit-plan`、`plans/auth-module-audit-2026-12-15-ledger`、`plans/auth-module-audit-2026-12-15-decisions`、`plans/auth-permission-audit-final-closure-plan`、`reports/auth-module-audit-2026-12-15-implementation` 的正文；旧 URL 保留指针页，登记在 [已退役计划](/content/archive/round13-retired-plans)。
- **未删证据**：逐条 `AU-*` / `O-*` 的原始处置表与逐轮读数在 Git 历史（及 gitignored 证据目录）中可查；本报告只承接结论与归宿。
