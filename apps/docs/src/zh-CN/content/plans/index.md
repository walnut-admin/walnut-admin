# 计划总览

> 本页是 `content/plans/` 的入口与状态地图，**不复制各计划正文**。分组按各页篇头当前状态整理；
> 执行进度、批次表与验收口径一律以链接页为准。状态是「计划本身的收口情况」，不等于代码已全部落地。

## 活跃（当前执行 / 仍是设计真源）

| 计划                                                                          | 状态                                                     | 备注                                      |
| ----------------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------- |
| [Auth 全链路交付路线图](./auth-full-chain-delivery-roadmap.md)                | 当前执行路线图                                           | 2026-12-12 按所有者口径重排；管顺序与依赖 |
| [Auth 全链路执行清单](./auth-full-chain-execution-plan.md)                    | 进行中                                                   | 可逐项勾选；不替代路线图                  |
| [后端多端认证与权限升级计划](./auth-multi-client-upgrade-plan.md)             | P0–P2 完成；P3 进行中；P5 未启动                         | 批次拆分与已拍板决策的真源                |
| [App realm 登录：账号密码 + 手机/邮箱验证码](./auth-app-realm-otp-plan.md)    | B2–B4 完成（自动化）；B5 未开始                          | 真机 / runtime 人工证据待补               |
| [账号定 realm（K7）](./auth-realm-from-account-plan.md)                       | K7a / K7b / K7c 已完成（自动化；真机/DevTools 证据待补） | K7 的设计真源                             |
| [Auth R3：运维、观测与多实例](./auth-r3-multi-instance-observability-plan.md) | B0–B2 完成；B3–B4 未开始                                 | 多实例与观测批次                          |
| [小程序（miniapp）路线图](./miniapp-roadmap.md)                               | 进行中                                                   | 框架迁移已收口，L1 联调已打通             |
| [mobile-app / miniapp 新端实施计划](./mobile-miniapp-plan.md)                 | 进行中                                                   | 批次执行与决策真源                        |
| [自建扫码 + 本机桌面端一键登录计划](./self-built-qr-device-login-plan.md)     | 主路径完成；Q-App / M3 未做                              | 真机 / 扫码人工证据待补                   |
| [依赖安全长期治理计划](./dependency-security-longterm-plan.md)                | 已批准，分批实施中                                       | D1–D8                                     |
| [E2E 沙盒测试工程](./e2e-sandbox-plan.md)                                     | Phase 3 进行中                                           | Phase 2 收尾、Phase 3 分项推进            |
| [apps/e2e 改造优化方案](./e2e-optimization-plan.md)                           | 草案                                                     | E2E 计划的 Phase 2 / 3 工程细化           |
| [数据权限（Data Scope）设计方案](./data-scope-design.md)                      | 活跃                                                     | 行级数据权限的设计真源                    |
| [libs 解耦：终审残留事项](./libs-decoupling-residuals.md)                     | 活跃                                                     | 只保留仍未修条目与决策记录                |
| [现代化路线图（迁移后时代）](./modernization-roadmap.md)                      | 活跃                                                     | PostgreSQL 迁移后的调研结论与排期         |
| [测试基建 Rust 化](./testing-infrastructure-rust-plan.md)                     | P0–P2 已执行；P3 起待拍板 / 前置条件                     | 阶段标记见篇内                            |

## 已完结（计划已收口，结论仍可引用）

| 计划                                                                            | 状态                                     | 备注                                  |
| ------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------- |
| [Auth 内核重构（K0–K6）](./auth-kernel-refactor-plan.md)                        | K0–K6 已完成                             | 2026-12-13 收口                       |
| [Auth R1 生产化收口](./auth-r1-production-hardening-plan.md)                    | 已完成                                   | 批次 1–3 的代码 / 测试 / 文档已收口   |
| [Auth R2 授权与策略管理](./auth-r2-policy-management-plan.md)                   | 批次 A / B 完成                          | admin UI 留给后续批次                 |
| [前后端契约收口计划](./contract-completion-plan.md)                             | 已完成（C0–C12）                         | 批次表与提交号见篇内                  |
| [数据权限二期三期实施计划](./data-scope-phase2-3-plan.md)                       | 已完结                                   | 后续演进见整改计划                    |
| [数据权限遗留整改计划（批 4–7）](./data-scope-remediation-plan.md)              | 已完结                                   | 批 4 / 5 / 6 已实施                   |
| [依赖安全整改实施计划](./dependency-security-remediation-plan.md)               | 已实施                                   | 2026-12-04 基线；后续见长期治理       |
| [桌面端壳（desktop app）实施计划](./desktop-app-plan.md)                        | P0–P4 已落地                             | 真实更新链路待首次 tag 验证           |
| [HOC 包实施计划](./hoc-package-plan.md)                                         | HOC 批次已实施                           | 待 M1                                 |
| [中期批次 M3–M7 实施计划](./mid-term-m3-m7-plan.md)                             | M3–M6 已实施；M7 不做                    | 执行级细化                            |
| [Package 抽离实施计划](./package-extraction-plan.md)                            | 短期 / 中期 M1–M2 / UI 下沉 B1–B5 已实施 | 包现状以架构地图为准                  |
| [Phase 2：关系模型设计（MongoDB → PostgreSQL）](./postgres-migration-phase2.md) | 已完成                                   | 2026-10-25 定稿并实施                 |
| [Phase 3 逐模块迁移实施计划（B0–B10）](./postgres-migration-phase3-plan.md)     | 已完成                                   | 终批清理与 Phase 5 合并执行           |
| [Rust 化工具链迁移：阶段性计划](./rust-toolchain-migration-plan.md)             | 主体已执行                               | P0–P4 完成；P5 分条                   |
| [Rust 化工具链迁移：执行计划](./rust-toolchain-migration-execution.md)          | 已执行                                   | 批次 1–8 全部落地                     |
| [tooling 收束与根脚本改造](./tooling-restructure-plan.md)                       | 已完成，已合入仓库                       | 现状真源是 `tooling/` 与命令表        |
| [UI 层级架构计划（M2）](./ui-layer-architecture-plan.md)                        | P0–P5 / B1–B5 / R5 已实施                | 组件归属以各包 `src/components/` 为准 |
| [UI 包 M1：建包 + 批次 1](./ui-package-m1-plan.md)                              | M1 批次 1 已实施                         | 待人工冒烟                            |

## 归档候选（历史快照 / 已被取代 / 过程留痕）

> 这些页面暂不搬动。保留它们是为了留下「当时怎么判断」的证据；**不要把它们当作现行设计真源**。

| 计划                                                                                      | 状态                             | 备注                                                        |
| ----------------------------------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------- |
| [小程序微信 Auth 子模块](./auth-miniapp-wechat-plan.md)                                   | 历史计划                         | 微信链路 legacy、默认关闭；新方向见 App realm 登录计划      |
| [Auth 模块代码组织、错误码与文档体系梳理](./auth-module-organization-docs-plan.md)        | 计划底稿                         | 执行状态未回填；安全语义以后续 Auth 计划为准                |
| [微信生态接入路线图与架构](./wechat-ecosystem-roadmap.md)                                 | 已被方向变更取代                 | 2026-12-12 起不再依赖微信外部登录；仅保留历史调研与失败记录 |
| [微信生态接入现状评估](./wechat-ecosystem-integration-assessment.md)                      | 只读评估快照（2026-12-11）       | 盘点当时的登录与二维码实现                                  |
| [自建扫码与本机桌面端发现：仓库现状评估](./self-built-qr-device-login-repo-assessment.md) | 只读评估快照（2026-12-12）       | 回答「已有什么、缺什么」                                    |
| [package 下沉探索](./package-sinking-proposal.md)                                         | 已被 package-extraction 系列取代 | 实施口径见 Package 抽离实施计划                             |
| [夜间任务留痕（Overnight Worklog）](./overnight-worklog.md)                               | 过程留痕                         | 工作日志，不是设计真源                                      |

## 相关

- [路线图总览](/content/roadmap/) ｜ [ADR 索引](/content/adr/) ｜ [评审总览](/content/review/) ｜ [归档说明](/content/archive/)
