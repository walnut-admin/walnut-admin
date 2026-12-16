# 行业调研

> **2026-12-12 方向变更**：不再依赖微信外部登录。`微信小程序快捷登录` / `Web-PC 微信快捷登录`
> 两篇仅作历史调研与失败记录保留；当前方向是**账号密码 + 手机/邮箱验证码 + 自建扫码 +
> Web 发现本机桌面端**，新调研见后续 `self-built-qr-login-research` /
> `nearby-device-one-click-login-research` / `miniapp-password-login-without-wasm-research`。
>
> **2026-12-16 现状追记**：账号密码最终统一为 OPAQUE（仅 `opaque-v1`）；WXWebAssembly 承载标准 CAP
> （`cap-wx`）与 OPAQUE 已在 miniapp **全量上线**（迁移 179360，CAP 等价例外 / 2027 门禁移除；
> DevTools 闭环通过，iOS / Android 真机兼容性待人工）；Policy Center v1 后端与 `app_setting` 迁移、
> 后端 env / config 治理已落地工作区；调研结论以 ADR 0043—0046 与对应计划为准。
> **2026-12-17 收口追记**：TOTP 恢复 / 防重放、app realm 账号互联 / MFA、多实例工程边界与桌面 loopback
> 辅助决策的调研见 [Auth 收口决策调研（2026-12-17）](./auth-closure-decisions-research-2026-12-17.md)；
> 决策以 ADR 0047–0049 与 [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md) 为准。

## 概述

本目录收集了大型 TypeScript monorepo 项目的主流架构实践，作为 Walnut Admin 架构设计和决策的参考资料。

每篇调研文档覆盖一个主题，包含：业界共识（主流做法）、Walnut Admin 的做法对比、差异分析。

## 调研文档

| 文档                                                                                                                 | 主题                                                                                                                                                                                                           |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [TypeScript 配置策略](./01-typescript-configuration.md)                                                              | tsconfig 分层、Project References 决策、异构工具链                                                                                                                                                             |
| [ESLint 与代码质量](./02-eslint-configuration.md)                                                                    | Flat config、共享 config 包、oxlint/biome、Git Hooks                                                                                                                                                           |
| [CI/CD 流水线设计](./03-ci-cd-pipeline.md)                                                                           | GitHub Actions、Turbo 远程缓存、affected-only、Docker                                                                                                                                                          |
| [测试体系](./04-testing-strategy.md)                                                                                 | Vitest 统一、分层策略、覆盖率、E2E                                                                                                                                                                             |
| [Package Scripts 与 Turbo](./05-package-scripts.md)                                                                  | 标准 scripts 约定、turbo.json 编排、缓存优化                                                                                                                                                                   |
| [版本管理与发布日志](./06-versioning-and-changelog.md)                                                               | Changesets 工作流、fixed vs independent、CI 自动化                                                                                                                                                             |
| [Vue3 + NestJS 全栈架构](./07-fullstack-architecture.md)                                                             | 共享类型、Zod 验证、API 通信、安全                                                                                                                                                                             |
| [E2E 测试与沙盒环境设计](./08-e2e-and-sandbox-testing.md)                                                            | 测试配比、六种沙盒粒度、数据隔离、执行架构、CI 分层、契约与度量                                                                                                                                                |
| [Rust 化工具链迁移评估](./rust-toolchain-migration-assessment.md)                                                    | oxlint / oxfmt / TS7 / tsrs / tsdown 的成熟度判定、差距分析与分轨道风险评估                                                                                                                                    |
| [测试基建 Rust 化评估](./testing-infrastructure-rust-assessment.md)                                                  | vitest / playwright / node:test 的 Rust 替代面判定、官方与本机 bench、装饰器元数据硬约束                                                                                                                       |
| [前后端契约方案评估](./frontend-backend-contract-assessment.md)                                                      | 路由地址 / 模型与数据库 / 接口出入参三问的路线全景（OpenAPI 中枢、端到端 RPC、Schema 单真源、GraphQL）、开源项目契约实践与本仓残差定位                                                                         |
| [Package 抽离调研](./package-extraction-research.md)                                                                 | 历史文档考古、仓内前后端与 packages 现状盘点、13 个业界 monorepo 与 Turborepo/Nx 方法论的 package 设计参照、抽包判据合成                                                                                       |
| [mobile-app / miniapp 跨端选型调研](./mobile-miniapp-selection-research.md)                                          | uni-app x（含 Vapor）与 Capacitor + Taro 双轨对照、端支持矩阵、性能声明与第三方验证缺口、工程化与长期维护判据                                                                                                  |
| [i18n 跨端拆包调研](./i18n-cross-end-research.md)                                                                    | 后端驱动语言包链路、vue-i18n 进微信小程序的四个硬性条件、方案 A/B/C 对比与 @walnut/i18n-core 目标架构草案                                                                                                      |
| [桌面端壳选型调研](./desktop-shell-research.md)                                                                      | Electron 与 Tauri 对照、AI 桌面客户端案例、套壳形态（远程站点 vs 本地 dist）、签名 / 更新工程门槛与 platform 轴落位                                                                                            |
| [依赖安全治理调研](./dependency-security-governance-research.md)                                                     | Dependabot auto-triage 表达力与坑位、Renovate 大仓实践、patch / dlx / 多锁隔离 / dedupe / OSV / 可达性六类根因杠杆与本仓适用性                                                                                 |
| [小程序账号登录方案调研](./miniapp-login-research.md)                                                                | WXWebAssembly 承载 OPAQUE 的可行性实测、安全随机源补救、后端 device / CAP / sign 适配面，与微信一键 / 手机号 / H5 / 安全键盘四类路线的工作量排序                                                               |
| [小程序动态菜单与路由构建调研](./miniapp-dynamic-menu-research.md)                                                   | app.json pages / tabBar 的构建期硬约束、custom-tab-bar 与 switchTab 能力边界、web 菜单投影到 page registry 的三方案对比与 R1/R2 落地顺序                                                                       |
| [Sa-Token 与多端认证权限体系调研](./sa-token-auth-system-research.md)                                                | Sa-Token 源码级拆解（认证引擎而非 RBAC、无表、多端三维模型、注解/插件）、本仓差距与 P0、Casbin/OpenFGA/Keycloak 等横向对比、借概念不借框架的选型结论                                                           |
| [多账号域/端类型/会话/授权收口调研](./auth-enforcement-architecture-research.md)                                     | Sa-Token `StpLogic`/`SaTokenContext` 与 NestJS 生命周期/guard 机制、PEP/PDP 与默认拒绝、A/B/C 三方案对比、`AuthContext`/`RealmGuard`/`AuthPolicyService` 目标架构与迁移门禁                                    |
| [自建扫码登录调研](./self-built-qr-login-research.md)                                                                | admin-web 二维码 + admin realm 确认端、ticket/exchange 状态机、QRLJacking 威胁模型、Redis 跨实例与 SSE/轮询、admin-mobile 成本                                                                                 |
| [Web 发现本机桌面端一键登录调研](./nearby-device-one-click-login-research.md)                                        | 同机 loopback 探测 + 桌面端密钥/原生确认 + 后端 ticket + Web verifier、Chrome LNA/深链降级、自签名 TLS 与 DNS rebinding 边界                                                                                   |
| [小程序无 WASM 密码登录调研](./miniapp-password-login-without-wasm-research.md)                                      | 纯 JS OPAQUE 不可互通、传统口令 + Argon2id/scrypt、限流/设备绑定/OTP step-up、与 admin OPAQUE 的账号域边界                                                                                                     |
| [扫码抗截图 / 抗翻拍调研](./qr-screenshot-photo-protection-research.md)                                              | 截图/翻拍/录屏/远程共享/二维码转发与 QRLJacking 威胁模型、动态 QR/一次性 ticket/设备绑定/确认上下文/相机-only/OS 检测/抗翻拍的能力边界与 Walnut 分期                                                           |
| [Auth 权限模块架构与加固行业调研（2026-12-15）](./auth-module-architecture-research-2026-12-15.md)                   | PEP/PDP/PIP、RBAC/ABAC/ReBAC、policy-as-code、RLS、JWT BCP/DPoP/mTLS/RT 轮换、OPAQUE/passkeys/MFA/恢复与 OTP 滥用、Redis 限流/审计/指标基数、NestJS 模块/事务/真实链测试与 Walnut 对账                         |
| [Auth 策略引擎与策略中心调研评估（2026-12-16）](./auth-policy-engine-research-2026-12-16.md)                         | 本仓策略 / 配置层盘点、OPA / Cedar / Cerbos / Casbin / OpenFGA / SpiceDB / Oso / AuthZEN 对照、内部有类型策略中心分阶段建议与外部 PDP 触发条件（决策见 ADR 0045）                                              |
| [客户端「记住我」与口令留存行业调研评估（2026-12-16）](./auth-remember-me-credential-storage-research-2026-12-16.md) | 记住我的语义拆解、应用内保存口令的风险边界、浏览器密码管理器 / 持久会话 / passkey / OPAQUE 对照与分层建议（所有者 2026-12-16 决定保留既有加密保存口令、所有用户一致并接受残余风险，见决策 O-10；调研推荐保留） |
| [Auth 收口决策调研（2026-12-17）](./auth-closure-decisions-research-2026-12-17.md)                                   | TOTP secret / 恢复码 / 时间步防重放、同标识账号互联不自动合并、多实例 CAP / 缓存 / socket 策略、桌面 loopback 渐进增强与浏览器 LNA 的行业对照与本仓取舍（对应 ADR 0047 / 0048 / 0049 与 O-14..O-26）           |
| [微信小程序快捷登录最新调研](./wechat-miniapp-login-latest-research.md)                                              | 微信小程序一键 / 手机号等快捷登录方案的最新现状与可行性（2026-12，历史）                                                                                                                                       |
| [Web/桌面端微信快捷登录与二维码调研](./wechat-web-pc-qr-login-research.md)                                           | Web / PC 微信快捷登录与二维码登录方案（2026-12，历史）                                                                                                                                                         |

## 归档调研

| 文档                                                                                   | 主题                                                                   |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| [packages / server 架构调研汇总（决策已定版）](./backend-architecture-review/index.md) | 2026-11 架构收尾调研：跨批核对、决策记录、推荐方案、调研摘要与实施计划 |

## 主要参考来源

| 来源                                                             | 说明                                        |
| ---------------------------------------------------------------- | ------------------------------------------- |
| [Turborepo 官方文档](https://turbo.build/repo/docs)              | 任务编排、缓存策略、remote cache            |
| [pnpm 官方文档](https://pnpm.io/)                                | workspace 协议、catalog 协议、hoisting 策略 |
| [Changesets 官方文档](https://github.com/changesets/changesets)  | 版本管理、changelog 生成、CI 集成           |
| [ESLint 官方文档](https://eslint.org/docs/latest/use/configure/) | Flat config 迁移、shareable configs         |
| [Vitest 官方文档](https://vitest.dev/)                           | 配置、workspace 模式、覆盖率                |
| [Astro 仓库](https://github.com/withastro/astro)                 | 大型 pnpm monorepo + changesets 实践        |
| [tRPC 仓库](https://github.com/trpc/trpc)                        | 前后端类型共享、vitest 配置                 |
