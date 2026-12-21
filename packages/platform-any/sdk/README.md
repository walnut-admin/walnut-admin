# `packages/platform-any/sdk` —— 平台无关 SDK 目录组容器

> 本目录是**平台无关 SDK 族的目录组容器**：自身**没有 `package.json`**，不是 workspace 包；
> 它装的是按 SDK 拆开的子包，并持有本族**唯一的组级规则真源**（准入判据 / 子包规则 / 登记面）。
> 形态先例是 [`packages/platform-web/ui`](../../platform-web/ui/README.md)（UI 目录组容器）；
> 边界与包名以 [ADR 0051](../../../apps/docs/src/zh-CN/content/adr/0051-client-sdk-auth-and-logging-boundaries.md) /
> [ADR 0053](../../../apps/docs/src/zh-CN/content/adr/0053-client-sdk-four-packages-and-session-key-policies.md) /
> [ADR 0056](../../../apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md) 与
> [客户端 JSSDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/client-sdk.md) 为准。
> 现行协议、密钥边界与 SDK 归属看 [签名与加密体系](../../../apps/docs/src/zh-CN/content/shared/sign.md)；
> 三套端消费矩阵看 [SDK 与业务包消费矩阵](../../../apps/docs/src/zh-CN/content/shared/sdk-consumption.md)。

## 当前状态（Round12 收尾）

本组已落地 **6 个子包**：

- `sign/`（`@walnut/sign-sdk`）：签名协议；已拆 `/protocol`（v3 / v3-pre / PoP / nonce / UA；v2 canonical helper 供 wire body 归一）、`/response`（`resp-v3` / kResp / kRespDevice / HMAC 比对）。**v1 / native / request-signer / `/request` 不存在**；原语与 `exportKey` helper 归 `crypto/`。
- `crypto/`（`@walnut/crypto-sdk`）：无状态原语；AES-GCM / RSA-OAEP / P-256 / HMAC / HKDF / 编码 / KAT / `exportKey` helper；`RsaProvider` 句柄版 v1 入口。**三套端已直接消费**。
- `auth/`（`@walnut/auth-sdk`）：会话机制；三套端已接；不含错误码 / 重试 / 失败清态（归 `@walnut/request/refresh-policy`）。
- `storage/`（`@walnut/storage-sdk`）：加密记录 v2 / AAD / keyring / rotation 核心；**三端三种有效深度**（miniapp 完整直接 / admin 经 `@walnut/client` vault 间接 / mobile 仅 record-v2 AAD + Keystore 保根）。
- `session-key/`（`@walnut/session-key-sdk`）：每会话 P-256 生命周期 + v3 签名；三套端已消费；`signVersions` 固定 `{ accepted: [3], recommended: 3, required: true }`。
- `device/`（`@walnut/device-identity-sdk`）：Device ID / 设备 RSA / PoP / R2-B；**三套端已收编**（admin/desktop、miniapp、mobile），旧 PoP / v1 解包 / RSA 生命周期副本已删或降为 adapter；核心包 **80 tests**。

**不在本组**：`@walnut/request` 与 `@walnut/error-presentation` 在 `packages/business/`（业务层，不是 SDK）；日志 / 可观测 `sdk/logging` 未创建。安全状态：请求签 v3-only（v3 / v3-pre；无版本模式、无 v2 回退；40129 reserved）；响应签 v3-only（`resp-v3`）；没有响应签开关或模式。三套端消费结论与「不接的包」豁免见消费矩阵。

|                |                                                                                                                                                                                                                                                                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 目录           | `packages/platform-any/sdk`（容器；无 manifest，不参与 turbo / boundaries 的包图）                                                                                                                                                                                                                                                                            |
| 子包           | [`sign/`](./sign/README.md) → `@walnut/sign-sdk`；[`crypto/`](./crypto/README.md) → `@walnut/crypto-sdk`；[`auth/`](./auth/README.md) → `@walnut/auth-sdk`；[`storage/`](./storage/README.md) → `@walnut/storage-sdk`；[`session-key/`](./session-key/README.md) → `@walnut/session-key-sdk`；[`device/`](./device/README.md) → `@walnut/device-identity-sdk` |
| 组级文件       | `README.md`（本文件，规则真源）；**刻意没有** `tsconfig.json`（理由见 §3.3，与 UI 容器不同）                                                                                                                                                                                                                                                                  |
| workspace 登记 | `pnpm-workspace.yaml` 的 `packages` 必须含 `packages/platform-any/sdk/*` —— `packages/platform-any/*` 只覆盖下一级，匹配不到本组子包                                                                                                                                                                                                                          |
| 平台 tag       | 本组每个子包的 `turbo.json` 必须是 `kind-lib` + `platform-any`（可带 `layer-infra`）；`lint:turbo-cache` 按目录前缀 `packages/platform-any/` 核对                                                                                                                                                                                                             |

## 1. 为什么是目录组，而不是继续平铺 / 层级 package

1. **和基础库分开**：`contract` / `types` / `utils-core` / `http` 是平台无关**基础库与机制层**（纯类型、纯函数、axios 实例 + adapter 链），不是 SDK；它们继续平铺在 `packages/platform-any/*`。SDK 是**独立公共 API 面 + 协议 / 版本语义 + 端口接缝**的一族。
2. **不建层级 package（把 `sdk` 本身做成一个聚合包）**：组容器**没有 manifest**，不产生新的版本号、发布面、依赖面与 barrel。做成层级包会把所有 SDK 绑进同一导出面与依赖图，并逼着每次新增 SDK 都回答「要不要进桶」。本仓要的是**文件系统与文档的归组**，不是新的运行时外壳。
3. **为什么在 `platform-any/` 之下而不是与 platform-any 并列的顶层 SDK 组**：本组只收**平台无关**包，目录组与 `platform-any` tag 一一对应（`lint:turbo-cache` 的 `platform-tag-matches-dir` 按前缀核对，嵌套子包自动落入同一断言）。另开顶层组会再造一套 tag / 目录规则。
4. **为什么不是 `sdk/*` 单层平铺**：`sdk/sign` 这类「族 → 子包」多一层是为了给 `sdk` 一份组级规则真源与组容器身份；代价仅是一条 `packages/platform-any/sdk/*` workspace glob（见 §4）。

## 2. 准入判据（按顺序问，命中即停）

1. **多端复用 / wire 同源**：至少 2 个端复用，或与 server 共享 wire 语义（如签名原文），且有**真实消费方**（`apps/*` 已接入，不是「以后可能用」）。
2. **平台无关**：不依赖 Vue / DOM / Node 运行时 / wx / Electron；平台能力一律走**端口注入**（如签名 SDK 的 `keyProvider` / `signer`，设备 SDK 的存储 / 传输 port）。`turbo.json` tags 为 `kind-lib` + `platform-any`，依赖面只许 `platform-any` 包。
3. **是 SDK 而不是普通纯函数**：有稳定的公共 API 面、协议 / 版本语义、端口或适配器接缝，可能带多形态产物（ESM / CJS / `.d.ts` / IIFE 等）。只有纯函数、无协议 / 端口面的 → 仍归 [`packages/platform-any/utils-core`](../utils-core/README.md)。
4. **是 SDK 而不是机制层**：axios 实例 / 拦截器 / 重试 / 信封解包归 [`@walnut/http`](../http/README.md)；SDK 只产出签名、事件 / 日志等，不接管请求生命周期，也不读宿主存储。
5. **都不命中 → 留端 / 放进既有包 / 不建**：不要为了「归组」造空壳包；风控 SDK 仍按 ADR 0051 不立项（服务端是安全判定方）。

> 业务策略（响应码分类、重试、清态、错误表现）不进 SDK：在 `packages/business/{request,error-presentation}`。`@walnut/client` 的兼容层与 Web vault adapter 是平台适配，不反向把业务策略写进 SDK。

## 3. 子包规则

### 3.1 目录与命名

- 目录 `sdk/<主题>/`，主题用短名词（`sign` 是基准样本）。包名不要求与目录同名：`sign/` → `@walnut/sign-sdk`、`crypto/` → `@walnut/crypto-sdk`、`storage/` → `@walnut/storage-sdk`、`auth/` → `@walnut/auth-sdk`、`session-key/` → `@walnut/session-key-sdk`、`device/` → `@walnut/device-identity-sdk`；完整包名以落地时的 `package.json` 为准并同步登记（见 §5）。日志候选 `logging` 未创建。
- 子包必须有自己的 `package.json` / `turbo.json` / `tsconfig.json` / `README.md`；包级 README 写目录事实、导出面、构建、安全边界与已知限制，组级规则只写在本文件。

### 3.2 依赖与导出

- 只允许依赖 `platform-any` 包；复用 `@walnut/contract` / `@walnut/utils` 走 `workspace:*`。
- **不得用相对路径跨子包 import**：需要跨 SDK 复用的纯函数先下沉到 `@walnut/utils`（或 `@walnut/contract` 的契约常量）；SDK 之间的依赖显式写进 `dependencies`（如 sign-sdk → crypto-sdk 的原语依赖），方向由 boundaries 与评审共同约束，不反向依赖协议层。
- 根入口桶只在**有真实消费者**时保留；协议 / 运行时形态差异走子路径导出（`/protocol`、`/response`、`/p256`、`/rsa-purejs`），不用 `export *`。
- 不建 facade / barrel 把多个 SDK 聚合导出。

### 3.3 形态与构建

- 容器**不需要** `tsconfig.json`：SDK 子包是纯 TS，类型检查真源是子包自己的 `tsconfig.json`（经 `@walnut/tsconfig/ts.json`，同其他 platform-any 包）。
- 子包统一 tsdown 构建（ESM + CJS + `.d.ts` + IIFE，混淆单行 `.min.js` + `verify-bundle`；共享 helper 在 `@walnut/scripts/lib/sdk-bundle`，各包保留自有向量与 verify 断言）；产物落 gitignored `dist/`。构建配置里的 workspace 依赖 alias 按新目录深度写相对路径。
- 安全边界：密钥 / 会话 / 存储由宿主注入，SDK 不缓存、不落盘、不打印凭据与签名原文。

### 3.4 现有子包

| 子包                                      | 包名                          | 说明                                                                                                                                                                                |
| ----------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`sign/`](./sign/README.md)               | `@walnut/sign-sdk`            | 签名协议：`/protocol`、`/response`；根 barrel = 协议公共面；原语与 `exportKey` 归 crypto-sdk；v1 / native / request-signer / `/request` 不存在；多端 ESM/CJS + IIFE + verify-bundle |
| [`crypto/`](./crypto/README.md)           | `@walnut/crypto-sdk`          | 无状态原语：AES-256-GCM、RSA-OAEP-SHA256、P-256、HMAC / HKDF / SHA、Base64 / UTF-8、v1 信封、单步握手、KAT / 红线；`RsaProvider` 句柄版 v1 入口；三套端已消费                       |
| [`auth/`](./auth/README.md)               | `@walnut/auth-sdk`            | 会话机制：会话记录、version / 陈旧守卫、刷新单飞、签名材料协调、清理顺序、step-up 标记、事件；端口注入，不含 HTTP / 路由 / UI；三套端已接                                           |
| [`storage/`](./storage/README.md)         | `@walnut/storage-sdk`         | 记录 v2 + AAD、keyring / rotation、SecureVault 核心、`.bak` 恢复 / `.anchor`；Web adapter 在 `@walnut/client/persistent/storage-vault/`；三端三种有效深度（见消费矩阵）             |
| [`session-key/`](./session-key/README.md) | `@walnut/session-key-sdk`     | 每会话 P-256（`sk1-`）生命周期：登记 / PoP / rotate / revoke / status + v3 请求签名；三套端已接；`signVersions` 固定 `{ accepted: [3], recommended: 3, required: true }`            |
| [`device/`](./device/README.md)           | `@walnut/device-identity-sdk` | Device ID / 设备 RSA / PoP / R2-B；三套端已收编；80 tests；不 import `storage-sdk` / `sign-sdk`                                                                                     |

> **未创建**：`sdk/logging`（日志 / 可观测，候选名 `logging`）。落点与准入见 [客户端 JSSDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/client-sdk.md) 与 [日志与可观测 SDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/logging-sdk.md)。

## 4. 新建本组子包必须过的登记面

1. **`pnpm-workspace.yaml`**：`packages` 已有 `packages/platform-any/sdk/*`；把新包名加入 `versioning.fixed` —— `versioning-config.test.ts` 会核对组成员与有 version 的包逐名相等。保留 `packages/platform-any/*` 给 contract / http / types / utils-core，两个 glob 不能互相替代。
2. **子包 `turbo.json`**：`extends: ["//"]`，tags 用 `["kind-lib", "platform-any"]`（可加 `layer-infra`）；在 `tooling/scripts/src/ci/__tests__/check-turbo-cache.test.ts` 补夹具用例。
3. **`knip.config.ts`**：`workspaces` 加 `'packages/platform-any/sdk/<name>'`（需要时写 `entry`）；`knip:packages` 不是阻塞门禁（既有未用导出在 tooling/db 等），属定期复审项。
4. **`tooling/commitlint-config/index.ts`**：`SCOPES` 加最终包名的 scope 段；走 scope 兜底归属时在 `tooling/release/src/release/attribution.ts` 的 `SCOPE_TO_PACKAGE` 加映射（值必须是真实包）。
5. **消费方**：`apps/*/package.json` 按需加 `"@walnut/<x>": "workspace:*"`；`pnpm-lock.yaml` 随之更新。
6. **文档**：包 README（必须）、本文件 §3.4、[SDK 消费矩阵](../../../apps/docs/src/zh-CN/content/shared/sdk-consumption.md)、相关文档站页面、[架构页](../../../apps/docs/src/zh-CN/content/monorepo/architecture.md) 目录树 / 包表；跑 docs 门禁与 `format:check`。
7. **`tsconfig`**：子包 `extends: "@walnut/tsconfig/ts.json"`，`devDependencies` 加 `@walnut/tsconfig`。

## 5. 后续 SDK 的放置约定与准入（日志未创建）

- **认证 / 会话编排**：`sdk/auth`（已落地，三套端接入）；请求策略归 `@walnut/request`，错误表现策略归 `@walnut/error-presentation`（business）——不再另起 `auth-flow` 包。
- **设备身份**：`sdk/device`（已落地并三端收编）；服务端设备签发 / Device Guard / 设备管理 UI / 登录重试仍留 server / app / request。设备 key 绑定 / 设备证明（P2）不在本组当前范围。
- **日志 / 可观测**：`sdk/logging` 未创建；隐私 / 脱敏 / 采集边界按 [日志与可观测 SDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/logging-sdk.md) 的结论走。
- **不要放进来**：风控 SDK（ADR 0051：不立项，服务端判定）、通用 `AuthClient` 大框架、transport / storage 抽象统一、`@walnut/http` 的拦截器策略、业务请求编排（`@walnut/request`）、错误码表现策略（`@walnut/error-presentation`）。
- **豁免不是缺口**：miniapp 不接 `@walnut/client` / `ui*`；mobile 不接 `@walnut/http`；Desktop 不单独接 SDK；storage 保持三端三种深度。理由见 [SDK 消费矩阵](../../../apps/docs/src/zh-CN/content/shared/sdk-consumption.md)。

## 6. 相关

- [sign 子包](./sign/README.md) · [crypto 子包](./crypto/README.md) · [auth 子包](./auth/README.md) · [storage 子包](./storage/README.md) · [session-key 子包](./session-key/README.md) · [device 子包](./device/README.md)
- [签名与加密体系（文档站）](../../../apps/docs/src/zh-CN/content/shared/sign.md) · [SDK 与业务包消费矩阵](../../../apps/docs/src/zh-CN/content/shared/sdk-consumption.md)
- [客户端 JSSDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/client-sdk.md) · [日志与可观测 SDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/logging-sdk.md)
- [ADR 0051](../../../apps/docs/src/zh-CN/content/adr/0051-client-sdk-auth-and-logging-boundaries.md) · [ADR 0052](../../../apps/docs/src/zh-CN/content/adr/0052-client-business-request-layer-and-business-group.md) · [ADR 0053](../../../apps/docs/src/zh-CN/content/adr/0053-client-sdk-four-packages-and-session-key-policies.md) · [ADR 0056](../../../apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md)
- [UI 目录组容器（形态先例）](../../platform-web/ui/README.md) · [platform-any 名录](../../../README.md)
