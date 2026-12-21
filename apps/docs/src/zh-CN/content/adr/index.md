# 架构决策记录 (ADR)

> ADR 只记录**决策当时**：为什么这样定、否掉了什么、后果是什么。`Status` 表示决策是否生效，**不表示实现进度**；某条实现到哪一步，看现行页与代码。
> 现行事实入口：[签名与加密体系](/content/shared/sign) ｜ [Auth 审计收口报告](/content/reports/auth-audit-2026-12) ｜ [架构待办](/content/monorepo/architecture-todo) ｜ [路线图](/content/roadmap/)。

## 形态约定（由 `pnpm walnut lint:adr` 机械强制）

```md
# ADR-NNNN: <标题>

**Date:** YYYY-MM-DD
**Status:** Accepted

## Context ← 必需

## Decision … ← 必需，至少一个（多决策写成 `## Decision 1: …`）

## Alternatives considered ← 必需，恰好一个，排在第一个 `## Decision` 之后

## Consequences ← 必需

## Related ← 可选
```

### `**Status:**` 只有四种取值

| 取值                     | 含义                                                            |
| ------------------------ | --------------------------------------------------------------- |
| `Proposed`               | 提出来了，还没定                                                |
| `Accepted`               | 决策**在生效**（不是「代码写完了」—— 实现进度属于正文或现行页） |
| `Rejected`               | 讨论过、明确否决了。否决也要留痕                                |
| `Superseded by ADR-NNNN` | 被后来的某篇取代；`NNNN` 必须真实存在                           |

`Implemented` / `In Progress` 不是合法状态：它们把「决策算不算数」与「代码写完没有」混为一谈。实现进度写进 `## Implementation Progress`、`## Consequences`，或直接写现行页。

### `## Alternatives considered` 写什么

只写本篇真正记过的备选方案：篇内已有的取舍论述，或把决策取反得到的显然备选（理由只能来自本篇）。不许编造历史。门禁只查形态，内容质量是评审的活。

### 加一篇新 ADR 时

1. 文件名 `NNNN-<kebab-slug>.md`，编号从 0001 起连续（不跳号、不重号）；
2. 照上面的形状写全各部分；
3. 在下面的表格里加一行，状态列写 `**Status:**` 的原文（门禁要求两处逐字一致）。

漏掉第 3 步、写错编号、状态不在枚举内、少了任何小节 —— `pnpm walnut lint:adr`（pre-push、CI quality job、发版电池）会直接红。

### 后事怎么记

- 决策变了 → 新写一篇 ADR；被取代的那篇只改头部 `Status: Superseded by ADR-NNNN`（或加一行 `**Partially superseded by:** ADR-NNNN`），**不改 Decision / Alternatives**。
- 实现进度 / 当前状态 → 写现行页；不要再往 ADR 末尾追加轮次记录。
- 本索引只做登记表：形态约定 + ADR 表 + 部分取代备注，不写轮次编年史。

## ADR 列表

| ADR                                                                    | 决策                                                                                                                                                                        | 状态     |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| [0001](./0001-package-naming.md)                                       | 包命名——诚实命名，不用 "shared" / "core"                                                                                                                                    | Accepted |
| [0002](./0002-dual-mode-consumption.md)                                | 双模式消费——`"source"` 给 Vite，双格式 dist（ESM 主线 + CJS 兼容面）给 Node                                                                                                 | Accepted |
| [0003](./0003-no-env-defaults.md)                                      | 共享包不做环境变量默认值                                                                                                                                                    | Accepted |
| [0004](./0004-direct-contract-consumption.md)                          | 直接 import `@walnut/contract`，不加包装层                                                                                                                                  | Accepted |
| [0005](./0005-jit-vs-build.md)                                         | 前端 only 包 JIT（源码），共享包构建 CJS                                                                                                                                    | Accepted |
| [0006](./0006-runtime-api-separation.md)                               | 按运行时 API 依赖分层                                                                                                                                                       | Accepted |
| [0007](./0007-backend-libs-not-workspace.md)                           | 后端 libs 保留为 NestJS CLI 内部 monorepo                                                                                                                                   | Accepted |
| [0008](./0008-unified-versioning-separate-deploy.md)                   | 统一版本号，独立部署                                                                                                                                                        | Accepted |
| [0009](./0009-ci-quality-gates.md)                                     | 三级质量门禁：commit → push → CI                                                                                                                                            | Accepted |
| [0010](./0010-no-ts-project-references.md)                             | 不用 TypeScript Project References                                                                                                                                          | Accepted |
| [0011](./0011-dependency-governance-release.md)                        | `catalogMode: strict`、pnpm 原生发版（单一 fixed 组）+ git-cliff                                                                                                            | Accepted |
| [0012](./0012-toolchain-divergence.md)                                 | 前后端工具链分歧（tsconfig 独立、env 加载、hoisting、边界）                                                                                                                 | Accepted |
| [0013](./0013-barrel-exports-policy.md)                                | Barrel export 策略——桶由「有没有真实消费者」决定，不用 `export *`                                                                                                           | Accepted |
| [0014](./0014-eslint-config-strategy.md)                               | ESLint 配置策略——共享 config 包 + 三预设                                                                                                                                    | Accepted |
| [0015](./0015-testing-strategy.md)                                     | 测试策略——Vitest 统一、co-located、分层覆盖率                                                                                                                               | Accepted |
| [0016](./0016-validation-strategy.md)                                  | 验证策略——保持 class-validator，暂不迁移 Zod                                                                                                                                | Accepted |
| [0017](./0017-package-reorganization.md)                               | Package 重组——多维标签 + 目录分组 + 新增包规划                                                                                                                              | Accepted |
| [0018](./0018-git-hooks-lefthook.md)                                   | Git Hooks——lefthook 取代 simple-git-hooks                                                                                                                                   | Accepted |
| [0019](./0019-tsconfig-presets-and-no-mjs.md)                          | 共享 tsconfig 预设包与「无 `.mjs`」约束                                                                                                                                     | Accepted |
| [0020](./0020-remove-unplugin-auto-import.md)                          | 移除 `unplugin-auto-import`，隐式全局改显式 import                                                                                                                          | Accepted |
| [0021](./0021-postgresql-migration.md)                                 | 数据库从 MongoDB 整体迁移到 PostgreSQL                                                                                                                                      | Accepted |
| [0022](./0022-backend-lib-layering-and-composition-roots.md)           | 后端领域 lib 分层与组合根形态                                                                                                                                               | Accepted |
| [0023](./0023-contract-uplift-and-route-parity-gates.md)               | 契约上收与路由常量 parity 门禁                                                                                                                                              | Accepted |
| [0024](./0024-health-probes-liveness-readiness-separation.md)          | 健康探针 liveness / readiness 分离                                                                                                                                          | Accepted |
| [0025](./0025-cron-single-instance-lock-and-bootstrap-ownership.md)    | 定时任务单实例锁与 bootstrap 归属                                                                                                                                           | Accepted |
| [0026](./0026-shared-sign-raw-across-frontend-and-backend.md)          | 请求签名原文跨端统一                                                                                                                                                        | Accepted |
| [0027](./0027-data-scope-row-level-six-tier-and-rls.md)                | 数据权限行级设计（六档 + PG RLS 双保险）                                                                                                                                    | Accepted |
| [0028](./0028-top-level-tooling-directory.md)                          | tooling 提升为顶层目录组                                                                                                                                                    | Accepted |
| [0029](./0029-command-table-and-entry.md)                              | 命令表与统一入口                                                                                                                                                            | Accepted |
| [0030](./0030-admin-build-config-as-tooling-package.md)                | admin 构建配置抽出为 tooling 包                                                                                                                                             | Accepted |
| [0031](./0031-rust-toolchain-migration.md)                             | 前端工具链 Rust 化：oxfmt / oxlint / tsdown / tsrs / TNB                                                                                                                    | Accepted |
| [0032](./0032-backend-tsconfig-single-source-and-build-assertions.md)  | 后端 tsconfig 单真源与产物断言                                                                                                                                              | Accepted |
| [0033](./0033-server-esm-migration.md)                                 | server 全面 ESM 迁移                                                                                                                                                        | Accepted |
| [0034](./0034-ui-package-phased-rebuild.md)                            | `@walnut/ui` 分批重建：源码直消费 + 纯净度硬约束                                                                                                                            | Accepted |
| [0035](./0035-platform-any-purity-admission.md)                        | platform-any 纯度准入判据                                                                                                                                                   | Accepted |
| [0036](./0036-contract-uplift-cipher-uuid-separator.md)                | 契约上收 C1 / C2 / C4：加密信封、UUID 判据与批量 id 分隔符                                                                                                                  | Accepted |
| [0037](./0037-component-sinking-criteria.md)                           | 组件下沉判据与业务组件留置原则                                                                                                                                              | Accepted |
| [0038](./0038-value-conversion-in-component-boundary.md)               | 值转换下沉组件边界（WithValue 退役）                                                                                                                                        | Accepted |
| [0039](./0039-multi-end-client-selection.md)                           | 多端客户端选型——Electron / Capacitor / Taro（小程序端 起迁 weapp-vite），uni-app 出局                                                                                       | Accepted |
| [0040](./0040-desktop-shell-loopback-integration.md)                   | 桌面壳 loopback 集成——本地 dist 服务 + `/api` / `/socket` 反代                                                                                                              | Accepted |
| [0041](./0041-http-uplift-to-platform-any.md)                          | `@walnut/http` 上收 platform-any——三端共用 HTTP 机制层，miniapp 复用实例与拦截器接缝                                                                                        | Accepted |
| [0042](./0042-desktop-quick-login-fixed-port-device-key.md)            | 桌面快捷登录——固定 loopback 端口 `47821/47822/47823`、Ed25519 设备密钥与服务端签名 summary                                                                                  | Accepted |
| [0043](./0043-auth-realm-capability-unification-and-unified-opaque.md) | Auth realm 隔离与能力矩阵统一——统一 OPAQUE（仅 `opaque-v1`）、双域、中立 QR 与强类型声明解析                                                                                | Accepted |
| [0044](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)   | 原生 / 桌面端 CAP 策略——标准 cap.js、`X-Cap-Token` 与小程序 WXWebAssembly（`cap-wx`）全量接入                                                                               | Accepted |
| [0045](./0045-internal-typed-policy-center-evolution.md)               | Auth 策略中心演进——内部有类型策略 / 能力中心（Policy Center v1 后端 + Admin UI），外部 PDP 按触发条件后置                                                                   | Accepted |
| [0046](./0046-backend-env-config-governance.md)                        | 后端 env / config 治理——单一注册表、四类分类、模板对账与禁止裸读 `process.env`                                                                                              | Accepted |
| [0047](./0047-auth-multi-instance-readiness-shared-state.md)           | Auth 多实例就绪工程边界——共享 CAP 存储、跨实例失效、实例身份与发布运维边界                                                                                                  | Accepted |
| [0048](./0048-totp-recovery-replay-and-app-realm-linking-mfa.md)       | TOTP 恢复 / 防重放与 app realm 账号互联 / MFA 边界——永不重显 secret、原子时间步 CAS、不自动合并与策略驱动 MFA                                                               | Accepted |
| [0049](./0049-desktop-loopback-progressive-enhancement-diagnostics.md) | 桌面 loopback 渐进增强、LNA 降级与只读诊断面——显式点击探测、白名单状态、兜底页修复与人工门禁                                                                                | Accepted |
| [0050](./0050-database-data-planes-demo-prod-sync.md)                  | 数据库数据平面——Demo ↔ Prod 受控双向同步、可加性 schema、Prod 真实数据回灌与日期化 migration                                                                                | Accepted |
| [0051](./0051-client-sdk-auth-and-logging-boundaries.md)               | 客户端 SDK 的下沉边界——认证编排与日志可观测的纯内核 + 端适配                                                                                                                | Proposed |
| [0052](./0052-client-business-request-layer-and-business-group.md)     | 客户端业务请求层——`business` 目录组、`@walnut/request` 三层与端口边界                                                                                                       | Accepted |
| [0053](./0053-client-sdk-four-packages-and-session-key-policies.md)    | 客户端 SDK 四包落地——四包分层、40122 / 同端替换与会话 / 密钥策略                                                                                                            | Accepted |
| [0054](./0054-request-signing-hardening-v2-and-device-proof.md)        | 请求签名 v2 与设备证明方向——分层加固、80% 简化目标与「不做白盒」                                                                                                            | Accepted |
| [0055](./0055-session-p256-v3-request-signing.md)                      | 每会话 P-256 请求签名与 v3 / pre-auth 协议——`@walnut/session-key-sdk`、sid / pk1 绑定、MFA-pending 走 pk1 v3-pre、40125–40129（40129 reserved）、v3-only 当前状态见顶部注记 | Accepted |
| [0056](./0056-device-identity-sdk.md)                                  | 设备身份 SDK——`@walnut/device-identity-sdk`、Device ID / 设备 RSA / PoP / R2-B 收编（已三端收编；核心包 80 tests）                                                          | Accepted |
| [0057](./0057-realm-permission-convergence.md)                         | Realm × 权限体系收敛——保留账号域、clientType 管端、RBAC 管功能；shared / STS 开放边界（设计提案）                                                                           | Proposed |

## 部分取代 / 推进关系

- [0014](./0014-eslint-config-strategy) 的 Decision 2 / 3（不引入 oxlint、格式化交给 ESLint stylistic）被 [0031](./0031-rust-toolchain-migration) 部分取代。
- [0032](./0032-backend-tsconfig-single-source-and-build-assertions) 的 Decision 5（`module: nodenext` 暂不采用）由 [0033](./0033-server-esm-migration) 推进：方向不变，落地形态改为 `esnext` / `bundler` + SWC。
- [0040](./0040-desktop-shell-loopback-integration) 的 Decision 1 随机端口部分与 Alternatives 里对固定端口的否决，被 [0042](./0042-desktop-quick-login-fixed-port-device-key) 部分取代（本地 dist、反代与安全基线继续有效）。
- [0051](./0051-client-sdk-auth-and-logging-boundaries) 的落地方案被 [0052](./0052-client-business-request-layer-and-business-group)（请求层）与 [0053](./0053-client-sdk-four-packages-and-session-key-policies)（四包）部分取代；0051 的 `Status` 保持 `Proposed`。
- [0054](./0054-request-signing-hardening-v2-and-device-proof) 的 per-session 非对称方向由 [0055](./0055-session-p256-v3-request-signing) 落地；两篇的 `Status` 均为 `Accepted`。

## 补充文档

- [Zod vs class-validator 评估](./zod-evaluation) —— 技术对比评估，记录为何暂不迁移 Zod；结论已固化进 [ADR 0016](./0016-validation-strategy)。
