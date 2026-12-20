# 架构决策记录 (ADR)

## 概述

ADR（Architecture Decision Record）记录 Walnut Admin monorepo 项目中的关键架构决策。

当前已登记的 ADR 按编号连续排列，涵盖包命名、TypeScript 配置、依赖治理、发布流水线、测试策略、验证策略、包重组、Git 钩子、数据库选型、后端 lib 分层、契约门禁、健康探针、定时任务、签名与数据权限等领域。

## 形态约定（2026-09-23 起，由 `pnpm lint:adr` 机械强制）

在此之前，19 篇 ADR 的 `**Status:**` 有**三种互不兼容**的取值（`Accepted` ×12 / `Implemented` ×4 /
`In Progress` ×1），「备选方案」则有四种记法（独立小节没有、Context 里的粗体表、Decision 里逐个子决策
各一段、散在正文的「为什么不…」段落）—— 等于没有约定。现在统一成下面这个形状：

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

| 取值                     | 含义                                                           |
| ------------------------ | -------------------------------------------------------------- |
| `Proposed`               | 提出来了，还没定                                               |
| `Accepted`               | 决策**在生效**（不是「代码写完了」—— 实现进度属于正文）        |
| `Rejected`               | 讨论过、明确否决了。**否决也要留痕**，这是本枚举存在的首要理由 |
| `Superseded by ADR-NNNN` | 被后来的某篇取代；`NNNN` 必须真实存在                          |

⚠️ **`Implemented` / `In Progress` 不再合法** —— 它们把「决策算不算数」和「代码写完没有」混为一谈。
真需要表达「部分落地」，写进 `## Implementation Progress` 或 `## Consequences`（[ADR 0017](./0017-package-reorganization.md)
就是这么做的）。

### `## Alternatives considered` 写什么

**只写本篇文档真正记过的备选方案。** 允许两种来源：

1. 篇内已有的取舍论述（`**Alternatives considered:**` 块、表格里 `Rejected` 那一列、正文里的
   「为什么不…」段落）—— 把它们**搬进**这一节，别留两个家；
2. 把决策**取反**得到的那个显然备选（「不引入 X」的备选就是「引入 X」），但**理由只能来自本篇**；
   本篇没给理由就如实写「本文档未展开理由」。

**不许编造历史**：不引入本篇没引用过的来源，不引用更晚的 ADR，不写 `**Date:**` 之后才发生的事。
门禁只查形态（有这一节、有列表项），**内容质量是评审的活** —— 硬拦只会逼出凑格式的空话。

### 加一篇新 ADR 时

1. 文件名 `NNNN-<kebab-slug>.md`，编号**从 0001 起连续**（不许跳号、不许重号）；
2. 照上面的形状写全五个部分；
3. 在下面的表格里**加一行**，状态列写 `**Status:**` 的**原文**（门禁要求两处逐字一致）。

漏掉第 3 步、写错编号、状态不在枚举内、少了任何一个小节 —— `pnpm lint:adr`（在 `prepush`
推送前门禁表里、`ci.yml` 的 quality job、以及发版电池里）都会直接红。

## ADR 列表

| ADR                                                                    | 决策                                                                                                                                                                    | 状态     |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| [0001](./0001-package-naming.md)                                       | 包命名——诚实命名，不用 "shared" / "core"                                                                                                                                | Accepted |
| [0002](./0002-dual-mode-consumption.md)                                | 双模式消费——`"source"` 给 Vite，双格式 dist（ESM 主线 + CJS 兼容面）给 Node                                                                                             | Accepted |
| [0003](./0003-no-env-defaults.md)                                      | 共享包不做环境变量默认值                                                                                                                                                | Accepted |
| [0004](./0004-direct-contract-consumption.md)                          | 直接 import `@walnut/contract`，不加包装层                                                                                                                              | Accepted |
| [0005](./0005-jit-vs-build.md)                                         | 前端 only 包 JIT（源码），共享包构建 CJS                                                                                                                                | Accepted |
| [0006](./0006-runtime-api-separation.md)                               | 按运行时 API 依赖分层                                                                                                                                                   | Accepted |
| [0007](./0007-backend-libs-not-workspace.md)                           | 后端 libs 保留为 NestJS CLI 内部 monorepo                                                                                                                               | Accepted |
| [0008](./0008-unified-versioning-separate-deploy.md)                   | 统一版本号，独立部署                                                                                                                                                    | Accepted |
| [0009](./0009-ci-quality-gates.md)                                     | 三级质量门禁：commit → push → CI                                                                                                                                        | Accepted |
| [0010](./0010-no-ts-project-references.md)                             | 不用 TypeScript Project References                                                                                                                                      | Accepted |
| [0011](./0011-dependency-governance-release.md)                        | `catalogMode: strict`、pnpm 原生发版（单一 fixed 组）+ git-cliff                                                                                                        | Accepted |
| [0012](./0012-toolchain-divergence.md)                                 | 前后端工具链分歧（tsconfig 独立、env 加载、hoisting、边界）                                                                                                             | Accepted |
| [0013](./0013-barrel-exports-policy.md)                                | Barrel export 策略——桶由「有没有真实消费者」决定（2026-11 修订），不用 `export *`                                                                                       | Accepted |
| [0014](./0014-eslint-config-strategy.md)                               | ESLint 配置策略——共享 config 包 + 三预设                                                                                                                                | Accepted |
| [0015](./0015-testing-strategy.md)                                     | 测试策略——Vitest 统一、co-located、分层覆盖率                                                                                                                           | Accepted |
| [0016](./0016-validation-strategy.md)                                  | 验证策略——保持 class-validator，暂不迁移 Zod                                                                                                                            | Accepted |
| [0017](./0017-package-reorganization.md)                               | Package 重组——多维标签 + 目录分组 + 新增包规划                                                                                                                          | Accepted |
| [0018](./0018-git-hooks-lefthook.md)                                   | Git Hooks——lefthook 取代 simple-git-hooks                                                                                                                               | Accepted |
| [0019](./0019-tsconfig-presets-and-no-mjs.md)                          | 共享 tsconfig 预设包与「无 `.mjs`」约束                                                                                                                                 | Accepted |
| [0020](./0020-remove-unplugin-auto-import.md)                          | 移除 `unplugin-auto-import`，隐式全局改显式 import                                                                                                                      | Accepted |
| [0021](./0021-postgresql-migration.md)                                 | 数据库从 MongoDB 整体迁移到 PostgreSQL                                                                                                                                  | Accepted |
| [0022](./0022-backend-lib-layering-and-composition-roots.md)           | 后端领域 lib 分层与组合根形态                                                                                                                                           | Accepted |
| [0023](./0023-contract-uplift-and-route-parity-gates.md)               | 契约上收与路由常量 parity 门禁                                                                                                                                          | Accepted |
| [0024](./0024-health-probes-liveness-readiness-separation.md)          | 健康探针 liveness / readiness 分离                                                                                                                                      | Accepted |
| [0025](./0025-cron-single-instance-lock-and-bootstrap-ownership.md)    | 定时任务单实例锁与 bootstrap 归属                                                                                                                                       | Accepted |
| [0026](./0026-shared-sign-raw-across-frontend-and-backend.md)          | 请求签名原文跨端统一                                                                                                                                                    | Accepted |
| [0027](./0027-data-scope-row-level-six-tier-and-rls.md)                | 数据权限行级设计（六档 + PG RLS 双保险）                                                                                                                                | Accepted |
| [0028](./0028-top-level-tooling-directory.md)                          | tooling 提升为顶层目录组                                                                                                                                                | Accepted |
| [0029](./0029-command-table-and-entry.md)                              | 命令表与统一入口                                                                                                                                                        | Accepted |
| [0030](./0030-admin-build-config-as-tooling-package.md)                | admin 构建配置抽出为 tooling 包                                                                                                                                         | Accepted |
| [0031](./0031-rust-toolchain-migration.md)                             | 前端工具链 Rust 化：oxfmt / oxlint / tsdown / tsrs / TNB                                                                                                                | Accepted |
| [0032](./0032-backend-tsconfig-single-source-and-build-assertions.md)  | 后端 tsconfig 单真源与产物断言                                                                                                                                          | Accepted |
| [0033](./0033-server-esm-migration.md)                                 | server 全面 ESM 迁移                                                                                                                                                    | Accepted |
| [0034](./0034-ui-package-phased-rebuild.md)                            | `@walnut/ui` 分批重建：源码直消费 + 纯净度硬约束                                                                                                                        | Accepted |
| [0035](./0035-platform-any-purity-admission.md)                        | platform-any 纯度准入判据                                                                                                                                               | Accepted |
| [0036](./0036-contract-uplift-cipher-uuid-separator.md)                | 契约上收 C1 / C2 / C4：加密信封、UUID 判据与批量 id 分隔符                                                                                                              | Accepted |
| [0037](./0037-component-sinking-criteria.md)                           | 组件下沉判据与业务组件留置原则                                                                                                                                          | Accepted |
| [0038](./0038-value-conversion-in-component-boundary.md)               | 值转换下沉组件边界（WithValue 退役）                                                                                                                                    | Accepted |
| [0039](./0039-multi-end-client-selection.md)                           | 多端客户端选型——Electron / Capacitor / Taro（小程序端 2026-12-10 起迁 weapp-vite），uni-app 出局                                                                        | Accepted |
| [0040](./0040-desktop-shell-loopback-integration.md)                   | 桌面壳 loopback 集成——本地 dist 服务 + `/api` / `/socket` 反代                                                                                                          | Accepted |
| [0041](./0041-http-uplift-to-platform-any.md)                          | `@walnut/http` 上收 platform-any——三端共用 HTTP 机制层，miniapp 复用实例与拦截器接缝                                                                                    | Accepted |
| [0042](./0042-desktop-quick-login-fixed-port-device-key.md)            | 桌面快捷登录——固定 loopback 端口 `47821/47822/47823`、Ed25519 设备密钥与服务端签名 summary                                                                              | Accepted |
| [0043](./0043-auth-realm-capability-unification-and-unified-opaque.md) | Auth realm 隔离与能力矩阵统一——统一 OPAQUE（仅 `opaque-v1`）、双域、中立 QR 与强类型声明解析                                                                            | Accepted |
| [0044](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)   | 原生 / 桌面端 CAP 策略——标准 cap.js、`X-Cap-Token` 与小程序 WXWebAssembly（`cap-wx`）全量接入                                                                           | Accepted |
| [0045](./0045-internal-typed-policy-center-evolution.md)               | Auth 策略中心演进——内部有类型策略 / 能力中心（Policy Center v1 后端 + Admin UI），外部 PDP 按触发条件后置                                                               | Accepted |
| [0046](./0046-backend-env-config-governance.md)                        | 后端 env / config 治理——单一注册表、四类分类、模板对账与禁止裸读 `process.env`                                                                                          | Accepted |
| [0047](./0047-auth-multi-instance-readiness-shared-state.md)           | Auth 多实例就绪工程边界——共享 CAP 存储、跨实例失效、实例身份与发布运维边界                                                                                              | Accepted |
| [0048](./0048-totp-recovery-replay-and-app-realm-linking-mfa.md)       | TOTP 恢复 / 防重放与 app realm 账号互联 / MFA 边界——永不重显 secret、原子时间步 CAS、不自动合并与策略驱动 MFA                                                           | Accepted |
| [0049](./0049-desktop-loopback-progressive-enhancement-diagnostics.md) | 桌面 loopback 渐进增强、LNA 降级与只读诊断面——显式点击探测、白名单状态、兜底页修复与人工门禁                                                                            | Accepted |
| [0050](./0050-database-data-planes-demo-prod-sync.md)                  | 数据库数据平面——Demo ↔ Prod 受控双向同步、可加性 schema、Prod 真实数据回灌与日期化 migration                                                                            | Accepted |
| [0051](./0051-client-sdk-auth-and-logging-boundaries.md)               | 客户端 SDK 的下沉边界——认证编排与日志可观测的纯内核 + 端适配                                                                                                            | Proposed |
| [0052](./0052-client-business-request-layer-and-business-group.md)     | 客户端业务请求层——`business` 目录组、`@walnut/request` 三层与端口边界                                                                                                   | Accepted |
| [0053](./0053-client-sdk-four-packages-and-session-key-policies.md)    | 客户端 SDK 四包落地——四包分层、40122 / 同端替换与会话 / 密钥策略                                                                                                        | Accepted |
| [0054](./0054-request-signing-hardening-v2-and-device-proof.md)        | 请求签名 v2 与设备证明方向——分层加固、80% 简化目标与「不做白盒」                                                                                                        | Accepted |
| [0055](./0055-session-p256-v3-request-signing.md)                      | 每会话 P-256 请求签名与 v3 / pre-auth 协议——`@walnut/session-key-sdk`、sid / pk1 绑定、MFA-pending 宽限、40125–40129、四端交付（**Implementation Progress，默认 off**） | Accepted |
| [0056](./0056-device-identity-sdk.md)                                  | 设备身份 SDK——`@walnut/device-identity-sdk`、Device ID / 设备 RSA / PoP / R2-B 收编（设计提案）                                                                         | Proposed |
| [0057](./0057-realm-permission-convergence.md)                         | Realm × 权限体系收敛——保留账号域、clientType 管端、RBAC 管功能；shared / STS 开放边界（设计提案）                                                                       | Proposed |

> 已登记的 ADR 除 [0051](./0051-client-sdk-auth-and-logging-boundaries.md)（**2026-12-19 签名 SDK 试点已实现**；认证编排与日志可观测仍按方向 / 未开工）与 [0056](./0056-device-identity-sdk.md) / [0057](./0057-realm-permission-convergence.md) 两个 `Proposed` 外均为 `Accepted`（[0054](./0054-request-signing-hardening-v2-and-device-proof.md) 2026-12-20 随 Round7 落地转 `Accepted`；[0055](./0055-session-p256-v3-request-signing.md) 2026-12-20 Round12 随用户批准与实现落盘转 **`Accepted · Implementation Progress`**，默认 `off`、未合并 / 未发布）。其中 [0014](./0014-eslint-config-strategy.md) 的
> Decision 2 / 3（「不引入 oxlint」「格式化由 ESLint stylistic 承担」）已被
> [0031](./0031-rust-toolchain-migration.md) **部分取代**；[0032](./0032-backend-tsconfig-single-source-and-build-assertions.md)
> 的 Decision 5（`module: nodenext` 本轮不采用）已被 [0033](./0033-server-esm-migration.md)
> **推进**（决策方向不变，落地形态换成 `esnext` / `bundler` + SWC `resolveFully`）；[0040](./0040-desktop-shell-loopback-integration.md)
> 的 Decision 1 随机端口部分与 Alternatives 里对固定端口的否决，已被
> [0042](./0042-desktop-quick-login-fixed-port-device-key.md) **部分取代**（本地 dist、反代与安全基线
> 继续有效）。按 ADR 不回溯的惯例，原文与状态都不改，取代 / 推进关系只在新篇声明。枚举的价值在于：
> 真出现 `Rejected` / `Superseded by ADR-NNNN` 时，有地方放、也有门禁保证它被填对。
>
> **2026-12-16 追记**：[0043](./0043-auth-realm-capability-unification-and-unified-opaque.md)
> 批准 admin-web / admin-desktop 双 realm 与统一 OPAQUE，[0044](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)
> 批准 mobile-app / admin-desktop 标准 CAP 与小程序的 WXWebAssembly 接入（过渡门禁已移除、全量上线）；二者在
> [0039](./0039-multi-end-client-selection.md) / [0040](./0040-desktop-shell-loopback-integration.md) /
> [0042](./0042-desktop-quick-login-fixed-port-device-key.md) 顶部以「2026-12-16 追记」标注影响范围，
> 原文与 `Status` 保持不变；[0045](./0045-internal-typed-policy-center-evolution.md) 记录策略中心演进
> 与 Policy Center v1 后端 + Admin UI / `app_setting` 迁移，[0046](./0046-backend-env-config-governance.md) 记录
> 后端 env / config 治理（单一注册表、`AUTH_CLIENT_*` / 旧开关清理与 Policy Center 边界）。
>
> **2026-12-17 追记**：[0047](./0047-auth-multi-instance-readiness-shared-state.md) 记录多实例工程前置
> （共享 CAP 存储、跨实例失效、实例身份 / 心跳 / nginx / 观测）与发布运维边界；[0048](./0048-totp-recovery-replay-and-app-realm-linking-mfa.md)
> 记录 TOTP 永不重显 / 备用码再生成 / 时间步防重放与 app realm 账号互联 / MFA；[0049](./0049-desktop-loopback-progressive-enhancement-diagnostics.md)
> 记录桌面 loopback 渐进增强与诊断面。0043–0046 的原文与 `Status` 保持 `Accepted`，实施进展见各自正文与
> [最终收口计划](../plans/auth-permission-audit-final-closure-plan.md)。
>
> **2026-12-18 追记**：[0050](./0050-database-data-planes-demo-prod-sync.md)（Accepted）记录数据库数据平面——
> Demo ↔ Prod 受控双向同步、可加性 schema、Prod 真实数据回灌与日期化 migration；[0051](./0051-client-sdk-auth-and-logging-boundaries.md)
> （Proposed）记录客户端 SDK 的下沉边界——认证编排与日志可观测的纯内核 + 端适配。0051 只记录边界与方向，
> A1 / L1 起的实现批次均未开工。
>
> **2026-12-19 追记**：[0051](./0051-client-sdk-auth-and-logging-boundaries.md) 的 **Status 保持 `Proposed`**，
> 但其「请求签名 SDK」试点已实现：新增 `@walnut/sign-sdk`（tsdown + obfuscator 单行 IIFE、mobile / miniapp /
> admin 试点、文档页与 CORS 契约头 `RequestHeaders.SIGN_MODE` / `SIGN_KEY_ID`），是对 Decision 5 的
> **部分修订**；认证编排（A1/A2）与日志可观测（L1+）仍是方向、未开工，`40122` 终态语义已裁决（2026-12-19：admin 对齐 capability-denied，删除 legacy override；见 0052 追记 / 台账 §11）。
> 见 0051 的 `Implementation Progress` 与 [客户端 JSSDK 路线图](../roadmap/client-sdk.md)。[0050](./0050-database-data-planes-demo-prod-sync.md)
> 补记持久 Demo 库与 `--privacy redact` 真实 apply、日期化 migration 的隔离库验证（状态仍 `Accepted`）。
>
> **2026-12-19 Round3 追记**：新增 [0052](./0052-client-business-request-layer-and-business-group.md)（**Accepted**）——客户端业务请求层与 `business` 目录组：`@walnut/http` → `@walnut/request`（`packages/business/request`）→ UI 三层、`packages/business/` 与 platform-any / platform-web 同级、不新增 platform tag、`SessionPort` 归业务层且不 import 认证 / 会话 SDK（Round7 F1 修订：仅 `response-sign.ts` 可 import `@walnut/sign-sdk` 纯 crypto 原语）、40102-rotate / 重放预算 / 陈旧守卫 / 40122 兼容 override 与 `USE_LEGACY_INTERCEPTORS` 回滚；真实 Web 28/28、Desktop 安装版 18/18 + 12/12 验证。它**部分取代** 0051 Decision 1 / 2 的落地路径，0051 的 `Status` 保持 `Proposed`（签名 SDK 试点已实现；认证编排原型已暂停并移出 workspace、未落地；日志 / 存储加密未开工）。存储 / 加密 / 密钥 SDK 的行业调研与分期见 [计划](/content/shared/sign) 与 [行业调研](/content/shared/sign)（均「先调研、未实施」）。**后续裁决**：40122 终态语义已拍板为 capability-denied（admin 已删 legacy override；旧回滚拦截器保留 legacy 终态窗口），详见 0052 Decision 3 追记 / 台账 §11。
>
> **2026-12-19 Round4 追记**：新增 [0053](./0053-client-sdk-four-packages-and-session-key-policies.md)（**Accepted**）——四个 SDK 包已落地（`sign` / `crypto` / `storage` / `auth`）；`@walnut/request` 已接 admin / miniapp / mobile（`./axios` + `./fetch`）；`40122` capability 保留会话、同端新设备默认 `replace`；Web vault 主密钥 non-extractable（Phase A）已启用、设备 RSA 私钥（Phase B）新装默认 + 旧装显式灰度（默认不自动迁移）。它**部分修订** 0051 的「auth-sdk 暂停 / crypto / storage 未创建」与 0052 的「本期仅 admin / `./fetch` 未写」；0051 `Status` 保持 `Proposed`（日志线与通用认证框架未落地），0052 保持 `Accepted`。storage-sdk 的 miniapp / mobile adapter 已并入（`1d90e755`）；**最终 HEAD 真实端 E2E 已补**（miniapp DevTools：auth-wasm 1/1、capture 10/10、v1 12/12、native verified 29、signout 1×200，修 keyring `not found` bug `bfd5b2b0`；mobile AVD：重打 APK 冷设备全链路 + 旧 APK 兼容 PASS；**非真机**）；RSA 默认迁移、旧拦截器退役、真机未做，见 0053 Decision 5 与[台账 §13.6](../plans/auth-module-audit-2026-12-15-ledger.md)。
>
> **2026-12-19 Round6 追记**：新增 [0054](./0054-request-signing-hardening-v2-and-device-proof.md)（**Proposed**，仅调研 / 计划，**未实施**）——请求签名 v2 与设备证明方向：canonical v2 / raw body hash、版本头双读、epoch / purpose HKDF 分域、高风险操作一次性 ticket、成功 JSON 响应签名、灰度 / 回滚；明确不做 1:1 白盒 / VM 复刻与指纹身份。配套[计划](/content/shared/sign)与[行业调研](/content/shared/sign)。Round6 已并入的现状变化（已写进 0051 / 0052 / 0053 / 0054 的 Round6 追记；最终 `main` @ `fa6d86a3`）：R2 PoP `challenge` + `initial`（`8a158302`）已合并、**native browser-only**（`ea4ae5dd` / `674037e5`）、miniapp RSA（`544fd985`）、mobile RSA（`52d2c34f`）已合并、`exportKey` 最终统一为客户端加密根（`48e50c47` 等；旧 `sessionDataKey` / `sessionExportKey` 移除，`sessionKey` 仍为签名根）；四端统一 browser-style、旧 native `signKey` 已退役（40112 / `/sign/miniapp/key` 40122）。总览见 [Round6 实现摘要](/content/shared/sign)。0054 的 `Status` 保持 `Proposed` 直到用户就计划 §7 拍板。
>
> **2026-12-20 Round7 追记**：[0054](./0054-request-signing-hardening-v2-and-device-proof.md) 随 Round7 落地由 `Proposed` 转 **`Accepted`**（用户拍板 P0 全量 + R2-B；实现事实见 [Round7 实现摘要](/content/shared/sign)）。落地的四件：**Sign v2**（`X-Sign-Version: 2` + `X-Sign: v2.<kid>.<hmac>`；canonical 10 字段含 **UA** / `ticketId`；wire body SHA-256；Round7 时点默认 `dual`（Round8 起 `required`）；`kid=e<epoch>`；past 120s / future 60s → 40113；`req.walnutSignV2`；四端全量 + 匿名单因子）、**一次性 step-up ticket**（40119 → `/security/sensitive/verify` → 45s `st_…` → `X-Sign-Ticket` 原子消费；旧 15 分钟 `sensitive_op:*` 下线）、**响应签名**（`X-Response-Sign` + 共享白名单 + fail-closed 40099；`Cache-Control: no-store`；真实 API 5/5）、**R2-B**（旧钥 proof；reset 只认 fresh-login / 内联凭据；不再读旧 grant；限流 / 审计）与**旧签名退役**（`/security/sign/miniapp/key` 40400；旧拦截器 / `USE_LEGACY_INTERCEPTORS` / `SIGN_CREDENTIALS` 删除）。真实回归：MFA-pending 握手 `@WalnutAdminGuardMFAFree()`、响应签 Redis JSON Buffer 回水。**P1/P2（per-session 非对称 / DPoP / RFC 9421 / mTLS / 开源自托管 / R1b 权限）未实施、仅文档**。0051 日志线与 0052 / 0053 已落地结论不变；0051 仍 `Proposed`。
>
> **2026-12-20 Round8 追记**：[0054](./0054-request-signing-hardening-v2-and-device-proof.md) 追记 Round8 收尾（状态仍 `Accepted`）：默认 `SIGN_V2_MODE=required`（v1 sunset；`dual` / `observe` / `off` 仅显式回滚）、SEC-5（nonce 验签后记录 + `/security/sign/challenge` 20 次 / 60s / IP 限流）、OTP-only 改密 reauth ticket 等价 proof（仅 `change-password/finish`，且仅账号无可用 step-up 方式时）、sign / 响应签名指标；**DPoP / RFC 9421 决策：A 暂不立项（保持 X-Sign v2）、条件触发**；P1 其余项仍未实施。见 [Round7 实现摘要 §13](/content/shared/sign) 与 [ADR 0054](./0054-request-signing-hardening-v2-and-device-proof.md) Decision 7 / Implementation Progress。

> **2026-12-20 Round11 追记**：文档站签名 / 加密旧计划与历史页已收敛为 [签名与加密体系](../shared/sign.md) 唯一入口；Round11 新增三篇 **Proposed** 设计提案：[0055](./0055-session-p256-v3-request-signing.md) 每会话 P-256 与 v3（`@walnut/session-key-sdk`）、[0056](./0056-device-identity-sdk.md) 设备身份 SDK（`@walnut/device-identity-sdk`）、[0057](./0057-realm-permission-convergence.md) Realm × 权限收敛。**均未实施**，现行仍以 0.3.2 为准；设备 SDK 是用户本轮新提议，P-256 / 设备身份两个新包并列，不互相合并。
>
> **2026-12-20 Round12 追记**：[0055](./0055-session-p256-v3-request-signing.md) 由 `Proposed` 转 **`Accepted · Implementation Progress`** —— 用户已批准四端整条签名流程（含未登录）与 B2（`pk1-` / `v3-pre`，仅 admin / desktop；native 未登录 sign-free）、MFA-pending 宽限必修。核心协议 / 原语 / `@walnut/session-key-sdk` / 服务端 / 已登录四端客户端在工作区落盘（未提交 / 未发布）；**`SIGN_V3_MODE` 默认 `off`、v2 仍是生产默认**。独立 review 发现 3 P1 + 4 P2（V3R-01…07），7 项中 5 项已修（V3R-01 服务端 / 03 / 04 / 05 / 07）；V3R-02 请求层 / admin、V3R-06、V3R-01 客户端 helper 在途（task-110）；preauth 客户端（task-106）已交报告（真实 WebCrypto + 真实 HTTP 3/3，无真实浏览器 E2E）；`0056`（设备身份 SDK）仍 `Proposed` 未建包，`0057` 仍 `Proposed` 未实施（shared 计数按 review 改为 4 + 双域 `totp/status`）。详见 [Round12 验证快照](../monorepo/round12-v3-preauth-validation.md)。

## 补充文档

- [Zod vs class-validator 评估](./zod-evaluation.md) —— 技术对比评估，记录为何暂不迁移 Zod。
  它不是 ADR（无编号、无 `**Status:**`），所以不参与形态校验；结论已固化进 [ADR 0016](./0016-validation-strategy.md)。
