# 行业调研

## 概述

本目录收集了大型 TypeScript monorepo 项目的主流架构实践，作为 Walnut Admin 架构设计和决策的参考资料。

每篇调研文档覆盖一个主题，包含：业界共识（主流做法）、Walnut Admin 的做法对比、差异分析。

## 调研文档

| 文档                                                                        | 主题                                                                                                                                                 |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| [TypeScript 配置策略](./01-typescript-configuration.md)                     | tsconfig 分层、Project References 决策、异构工具链                                                                                                   |
| [ESLint 与代码质量](./02-eslint-configuration.md)                           | Flat config、共享 config 包、oxlint/biome、Git Hooks                                                                                                 |
| [CI/CD 流水线设计](./03-ci-cd-pipeline.md)                                  | GitHub Actions、Turbo 远程缓存、affected-only、Docker                                                                                                |
| [测试体系](./04-testing-strategy.md)                                        | Vitest 统一、分层策略、覆盖率、E2E                                                                                                                   |
| [Package Scripts 与 Turbo](./05-package-scripts.md)                         | 标准 scripts 约定、turbo.json 编排、缓存优化                                                                                                         |
| [版本管理与发布日志](./06-versioning-and-changelog.md)                      | Changesets 工作流、fixed vs independent、CI 自动化                                                                                                   |
| [Vue3 + NestJS 全栈架构](./07-fullstack-architecture.md)                    | 共享类型、Zod 验证、API 通信、安全                                                                                                                   |
| [E2E 测试与沙盒环境设计](./08-e2e-and-sandbox-testing.md)                   | 测试配比、六种沙盒粒度、数据隔离、执行架构、CI 分层、契约与度量                                                                                      |
| [Rust 化工具链迁移评估](./rust-toolchain-migration-assessment.md)           | oxlint / oxfmt / TS7 / tsrs / tsdown 的成熟度判定、差距分析与分轨道风险评估                                                                          |
| [测试基建 Rust 化评估](./testing-infrastructure-rust-assessment.md)         | vitest / playwright / node:test 的 Rust 替代面判定、官方与本机 bench、装饰器元数据硬约束                                                             |
| [前后端契约方案评估](./frontend-backend-contract-assessment.md)             | 路由地址 / 模型与数据库 / 接口出入参三问的路线全景（OpenAPI 中枢、端到端 RPC、Schema 单真源、GraphQL）、开源项目契约实践与本仓残差定位               |
| [Package 抽离调研](./package-extraction-research.md)                        | 历史文档考古、仓内前后端与 packages 现状盘点、13 个业界 monorepo 与 Turborepo/Nx 方法论的 package 设计参照、抽包判据合成                             |
| [mobile-app / miniapp 跨端选型调研](./mobile-miniapp-selection-research.md) | uni-app x（含 Vapor）与 Capacitor + Taro 双轨对照、端支持矩阵、性能声明与第三方验证缺口、工程化与长期维护判据                                        |
| [i18n 跨端拆包调研](./i18n-cross-end-research.md)                           | 后端驱动语言包链路、vue-i18n 进微信小程序的四个硬性条件、方案 A/B/C 对比与 @walnut/i18n-core 目标架构草案                                            |
| [桌面端壳选型调研](./desktop-shell-research.md)                             | Electron 与 Tauri 对照、AI 桌面客户端案例、套壳形态（远程站点 vs 本地 dist）、签名 / 更新工程门槛与 platform 轴落位                                  |
| [依赖安全治理调研](./dependency-security-governance-research.md)            | Dependabot auto-triage 表达力与坑位、Renovate 大仓实践、patch / dlx / 多锁隔离 / dedupe / OSV / 可达性六类根因杠杆与本仓适用性                       |
| [小程序账号登录方案调研](./miniapp-login-research.md)                       | WXWebAssembly 承载 OPAQUE 的可行性实测、安全随机源补救、后端 device / CAP / sign 适配面，与微信一键 / 手机号 / H5 / 安全键盘四类路线的工作量排序     |
| [小程序动态菜单与路由构建调研](./miniapp-dynamic-menu-research.md)          | app.json pages / tabBar 的构建期硬约束、custom-tab-bar 与 switchTab 能力边界、web 菜单投影到 page registry 的三方案对比与 R1/R2 落地顺序             |
| [Sa-Token 与多端认证权限体系调研](./sa-token-auth-system-research.md)       | Sa-Token 源码级拆解（认证引擎而非 RBAC、无表、多端三维模型、注解/插件）、本仓差距与 P0、Casbin/OpenFGA/Keycloak 等横向对比、借概念不借框架的选型结论 |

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
