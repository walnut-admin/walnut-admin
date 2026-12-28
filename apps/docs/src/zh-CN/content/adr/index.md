# 架构决策记录 (ADR)

> ADR 只记录**决策当时**：为什么这样定、否掉了什么、后果是什么。`Status` 表示决策是否生效，**不表示实现进度**；某条实现到哪一步，看现行页与代码。
> 现行事实入口：[签名与加密体系](/content/shared/sign) ｜ [Auth 审计收口报告](/content/reports/auth-audit-2026-12) ｜ [架构待办](/content/monorepo/architecture-todo) ｜ [路线图](/content/roadmap/)。
> 取代关系怎么读：完全被取代 → 头部 `**Status:** Superseded by ADR-NNNN`（索引状态列逐字一致）；仅部分决策被取代 → 保留 `Accepted`，头部加 `**Partially superseded by:**` 并登记在下方「部分取代 / 推进关系」；旧 Decision / Alternatives 不回溯改写。
> 术语归一例外：为删除已退役的账号隔离模型，相关 ADR 只做等价术语归一与状态关系更新，不改变仍有效决策的语义；归一前原文见提交 `843de761` 的历史版本。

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

| ADR                                                                      | 决策                                                                                                                                   | 状态                   |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| [0001](./0001-package-naming.md)                                         | 包命名——诚实命名，不用 "shared" / "core"                                                                                               | Accepted               |
| [0002](./0002-dual-mode-consumption.md)                                  | 双模式消费——`"source"` 给 Vite，双格式 dist（ESM 主线 + CJS 兼容面）给 Node                                                            | Accepted               |
| [0003](./0003-no-env-defaults.md)                                        | 共享包不做环境变量默认值                                                                                                               | Accepted               |
| [0004](./0004-direct-contract-consumption.md)                            | 直接 import `@walnut/contract`，不加包装层                                                                                             | Accepted               |
| [0005](./0005-jit-vs-build.md)                                           | 前端 only 包 JIT（源码），共享包构建 CJS（细节演进见 0031 / 0033）                                                                     | Accepted               |
| [0006](./0006-runtime-api-separation.md)                                 | 按运行时 API 依赖分层                                                                                                                  | Accepted               |
| [0007](./0007-backend-libs-not-workspace.md)                             | 后端 libs 保留为 NestJS CLI 内部 monorepo                                                                                              | Accepted               |
| [0008](./0008-unified-versioning-separate-deploy.md)                     | 统一版本号，独立部署                                                                                                                   | Accepted               |
| [0009](./0009-ci-quality-gates.md)                                       | 三级质量门禁：commit → push → CI                                                                                                       | Accepted               |
| [0010](./0010-no-ts-project-references.md)                               | 不用 TypeScript Project References                                                                                                     | Accepted               |
| [0011](./0011-dependency-governance-release.md)                          | `catalogMode: strict`、pnpm 原生发版（单一 fixed 组）+ git-cliff                                                                       | Accepted               |
| [0012](./0012-toolchain-divergence.md)                                   | 前后端工具链分歧（tsconfig 独立、env 加载、hoisting、边界）                                                                            | Accepted               |
| [0013](./0013-barrel-exports-policy.md)                                  | Barrel export 策略——桶由「有没有真实消费者」决定，不用 `export *`                                                                      | Accepted               |
| [0014](./0014-eslint-config-strategy.md)                                 | ESLint 配置策略——共享 config 包 + 三预设（Decision 2 / 3 被 0031 部分取代）                                                            | Accepted               |
| [0015](./0015-testing-strategy.md)                                       | 测试策略——Vitest 统一、co-located、分层覆盖率                                                                                          | Accepted               |
| [0016](./0016-validation-strategy.md)                                    | 验证策略——保持 class-validator，暂不迁移 Zod                                                                                           | Accepted               |
| [0017](./0017-package-reorganization.md)                                 | Package 重组——多维标签 + 目录分组 + 新增包规划                                                                                         | Accepted               |
| [0018](./0018-git-hooks-lefthook.md)                                     | Git Hooks——lefthook 取代 simple-git-hooks                                                                                              | Accepted               |
| [0019](./0019-tsconfig-presets-and-no-mjs.md)                            | 共享 tsconfig 预设包与「无 `.mjs`」约束                                                                                                | Accepted               |
| [0020](./0020-remove-unplugin-auto-import.md)                            | 移除 `unplugin-auto-import`，隐式全局改显式 import                                                                                     | Accepted               |
| [0021](./0021-postgresql-migration.md)                                   | 数据库从 MongoDB 整体迁移到 PostgreSQL                                                                                                 | Accepted               |
| [0022](./0022-backend-lib-layering-and-composition-roots.md)             | 后端领域 lib 分层与组合根形态                                                                                                          | Accepted               |
| [0023](./0023-contract-uplift-and-route-parity-gates.md)                 | 契约上收与路由常量 parity 门禁                                                                                                         | Accepted               |
| [0024](./0024-health-probes-liveness-readiness-separation.md)            | 健康探针 liveness / readiness 分离                                                                                                     | Accepted               |
| [0025](./0025-cron-single-instance-lock-and-bootstrap-ownership.md)      | 定时任务单实例锁与 bootstrap 归属                                                                                                      | Accepted               |
| [0026](./0026-shared-sign-raw-across-frontend-and-backend.md)            | 请求签名原文跨端统一（v1 canonical 已删；现行 v3-only 见 0055）                                                                        | Accepted               |
| [0027](./0027-data-scope-row-level-six-tier-and-rls.md)                  | 数据权限行级设计（六档 + PG RLS 双保险）                                                                                               | Accepted               |
| [0028](./0028-top-level-tooling-directory.md)                            | tooling 提升为顶层目录组                                                                                                               | Accepted               |
| [0029](./0029-command-table-and-entry.md)                                | 命令表与统一入口                                                                                                                       | Accepted               |
| [0030](./0030-admin-build-config-as-tooling-package.md)                  | admin 构建配置抽出为 tooling 包                                                                                                        | Accepted               |
| [0031](./0031-rust-toolchain-migration.md)                               | 前端工具链 Rust 化：oxfmt / oxlint / tsdown / tsrs / TNB（部分取代 0014 Decision 2 / 3）                                               | Accepted               |
| [0032](./0032-backend-tsconfig-single-source-and-build-assertions.md)    | 后端 tsconfig 单真源与产物断言                                                                                                         | Accepted               |
| [0033](./0033-server-esm-migration.md)                                   | server 全面 ESM 迁移                                                                                                                   | Accepted               |
| [0034](./0034-ui-package-phased-rebuild.md)                              | `@walnut/ui` 分批重建：源码直消费 + 纯净度硬约束                                                                                       | Accepted               |
| [0035](./0035-platform-any-purity-admission.md)                          | platform-any 纯度准入判据                                                                                                              | Accepted               |
| [0036](./0036-contract-uplift-cipher-uuid-separator.md)                  | 契约上收 C1 / C2 / C4：加密信封、UUID 判据与批量 id 分隔符                                                                             | Accepted               |
| [0037](./0037-component-sinking-criteria.md)                             | 组件下沉判据与业务组件留置原则                                                                                                         | Accepted               |
| [0038](./0038-value-conversion-in-component-boundary.md)                 | 值转换下沉组件边界（WithValue 退役）                                                                                                   | Accepted               |
| [0039](./0039-multi-end-client-selection.md)                             | 多端客户端选型——Electron / Capacitor / Taro（小程序端 起迁 weapp-vite），uni-app 出局                                                  | Accepted               |
| [0040](./0040-desktop-shell-loopback-integration.md)                     | 桌面壳 loopback 集成——本地 dist 服务 + `/api` / `/socket` 反代                                                                         | Accepted               |
| [0041](./0041-http-uplift-to-platform-any.md)                            | `@walnut/http` 上收 platform-any——三端共用 HTTP 机制层，miniapp 复用实例与拦截器接缝                                                   | Accepted               |
| [0042](./0042-desktop-quick-login-fixed-port-device-key.md)              | 桌面快捷登录——固定 loopback 端口 `47821/47822/47823`、Ed25519 设备密钥与服务端签名 summary                                             | Accepted               |
| [0043](./0043-auth-capability-matrix-and-unified-opaque.md)              | Auth 能力矩阵与统一 OPAQUE——统一 `opaque-v1`、多端 Web / 桌面、中立 QR 与强类型声明解析（账号隔离条款由 ADR-0059 部分取代）            | Accepted               |
| [0044](./0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md)     | 原生 / 桌面端 CAP 策略——标准 cap.js、`X-Cap-Token` 与小程序 WXWebAssembly（`cap-wx`）全量接入                                          | Accepted               |
| [0045](./0045-internal-typed-policy-center-evolution.md)                 | Auth 策略中心演进——内部有类型策略 / 能力中心（Policy Center v1 后端 + Admin UI），外部 PDP 按触发条件后置                              | Accepted               |
| [0046](./0046-backend-env-config-governance.md)                          | 后端 env / config 治理——单一注册表、四类分类、模板对账与禁止裸读 `process.env`                                                         | Accepted               |
| [0047](./0047-auth-multi-instance-readiness-shared-state.md)             | Auth 多实例就绪工程边界——共享 CAP 存储、跨实例失效、实例身份与发布运维边界                                                             | Accepted               |
| [0048](./0048-totp-recovery-replay-and-account-linking-mfa.md)           | TOTP 恢复 / 防重放与账号互联 / MFA 边界——永不重显 secret、原子时间步 CAS、不自动合并与策略驱动 MFA（账号隔离条款由 ADR-0059 部分取代） | Accepted               |
| [0049](./0049-desktop-loopback-progressive-enhancement-diagnostics.md)   | 桌面 loopback 渐进增强、LNA 降级与只读诊断面——显式点击探测、白名单状态、兜底页修复与人工门禁                                           | Accepted               |
| [0050](./0050-database-data-planes-demo-prod-sync.md)                    | 数据库数据平面——Demo ↔ Prod 受控双向同步、可加性 schema、Prod 真实数据回灌与日期化 migration                                           | Accepted               |
| [0051](./0051-client-sdk-auth-and-logging-boundaries.md)                 | 客户端 SDK 的下沉边界——认证编排与日志可观测的纯内核 + 端适配（部分被 0052 / 0053 取代；Proposed）                                      | Proposed               |
| [0052](./0052-client-business-request-layer-and-business-group.md)       | 客户端业务请求层——`business` 目录组、`@walnut/request` 三层与端口边界                                                                  | Accepted               |
| [0053](./0053-client-sdk-four-packages-and-session-key-policies.md)      | 客户端 SDK 四包落地——四包分层、40122 / 同端替换与会话 / 密钥策略（签名 / 会话密钥部分见 0055）                                         | Accepted               |
| [0054](./0054-request-signing-hardening-v2-and-device-proof.md)          | 请求签名 v2 与设备证明方向——v2 已被 0055 的 v3-only 取代；设备证明 / 不做白盒边界仍有效                                                | Superseded by ADR-0055 |
| [0055](./0055-session-p256-v3-request-signing.md)                        | 每会话 P-256 请求签名与 v3 / v3-pre 协议——v3-only：`sk1-` / `pk1-`、MFA-pending 走 `pk1-` v3-pre、40125–40129（40129 reserved）        | Accepted               |
| [0056](./0056-device-identity-sdk.md)                                    | 设备身份 SDK——`@walnut/device-identity-sdk`、Device ID / 设备 RSA / PoP / R2-B 收编（三端收编；现行见顶部注记）                        | Accepted               |
| [0057](./0057-permission-convergence.md)                                 | 权限体系收敛提案——保留账号隔离、clientType 管端、RBAC 管功能；shared / STS 开放边界（未实施，由 ADR-0059 取代）                        | Superseded by ADR-0059 |
| [0058](./0058-package-entrypoints-and-barrel-boundaries.md)              | 包入口与子路径边界——barrel 由消费面与可摇性决定；`@walnut/api-types` 根入口、contract 暂不迁移                                         | Accepted               |
| [0059](./0059-unified-account-role-permission-and-multiclient-access.md) | 统一账号—角色—权限与多端准入——全局账号/角色/菜单/权限；显式角色属性；角色与端策略决定 MFA；菜单先不拆表                                | Accepted               |
| [0060](./0060-unified-permission-model-migration-boundaries.md)          | 统一权限模型的迁移边界与验收——旧库重建导入、最终迁移链、破坏性契约与生成物同步边界                                                     | Accepted               |
| [0061](./0061-response-signing-default-coverage.md)                      | 响应签默认覆盖与端无关策略——删除路径白名单与运行期策略族；有签名计划就签，材料缺失为客观例外                                           | Accepted               |

## 部分取代 / 推进关系

- [0005](./0005-jit-vs-build) 的「共享包 CJS 构建」被 [0031](./0031-rust-toolchain-migration)（tsdown 双格式）与 [0033](./0033-server-esm-migration)（server ESM）部分取代；「前端 only JIT、共享包产出 dist」的分工继续有效。
- [0014](./0014-eslint-config-strategy) 的 Decision 2 / 3（不引入 oxlint、格式化交给 ESLint stylistic）被 [0031](./0031-rust-toolchain-migration) 部分取代。
- [0026](./0026-shared-sign-raw-across-frontend-and-backend) 的 v1 `buildSignRaw` 已删；「请求签名原文跨端统一」的原则由 [0054](./0054-request-signing-hardening-v2-and-device-proof) 的 v2 canonical、再到 [0055](./0055-session-p256-v3-request-signing) 的 v3 / v3-pre canonical 承接。
- [0032](./0032-backend-tsconfig-single-source-and-build-assertions) 的 Decision 5（`module: nodenext` 暂不采用）由 [0033](./0033-server-esm-migration) 推进：方向不变，落地形态改为 `esnext` / `bundler` + SWC。
- [0040](./0040-desktop-shell-loopback-integration) 的 Decision 1 随机端口部分与 Alternatives 里对固定端口的否决，被 [0042](./0042-desktop-quick-login-fixed-port-device-key) 部分取代（本地 dist、反代与安全基线继续有效）；[0049](./0049-desktop-loopback-progressive-enhancement-diagnostics) 承接 0040 / 0042 的 loopback 渐进增强与诊断面，不取代既有承载 / 端口决策。
- [0051](./0051-client-sdk-auth-and-logging-boundaries) 的落地方案被 [0052](./0052-client-business-request-layer-and-business-group)（请求层）与 [0053](./0053-client-sdk-four-packages-and-session-key-policies)（四包）部分取代；0051 的 `Status` 保持 `Proposed`（日志 L1+ 未开工）。
- [0053](./0053-client-sdk-four-packages-and-session-key-policies) 的签名 / 会话密钥部分随 v3-only 演进：`sessionKey` / `aesKey` 不再是请求签名根，`@walnut/sign-sdk` 只保留 `/protocol` `/response`；四包分层 / 40122 / 同端替换 / 密钥迁移结论仍有效，详见 0053 顶部。
- [0054](./0054-request-signing-hardening-v2-and-device-proof) 的 v2 请求签 / v2·v1 双读回滚 / 响应签模式与 `resp-v2` 被 [0055](./0055-session-p256-v3-request-signing) 的 v3-only 完全取代（`Status: Superseded by ADR-0055`）；设备证明 / 不做白盒 / 安全边界不承诺仍有效，见 0054 顶部。[0056](./0056-device-identity-sdk) 承接设备身份 SDK（`aesKey` 只服务响应签）。
- [0043](./0043-auth-capability-matrix-and-unified-opaque) 中按账号分类隔离账号 / 权限 / 安全下限、按账号分类收窄扫码确认的条款，被 [0059](./0059-unified-account-role-permission-and-multiclient-access) 部分取代；统一 OPAQUE、能力矩阵、独立登录表单与独立能力解析继续有效。
- [0048](./0048-totp-recovery-replay-and-account-linking-mfa) 中按账号分类决定 MFA 义务与分流的条款，被 [0059](./0059-unified-account-role-permission-and-multiclient-access) 部分取代；TOTP 恢复、防重放、不自动合并、keep-one 与 MFA 复用继续有效。
- [0055](./0055-session-p256-v3-request-signing) 的响应签策略 / 路径扩展部分由 [0061](./0061-response-signing-default-coverage) 取代；请求签 v3 / v3-pre 决策继续有效。
