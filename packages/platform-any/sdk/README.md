# `packages/platform-any/sdk` —— 平台无关 SDK 目录组容器

> 本目录是**平台无关 SDK 族的目录组容器**：自身**没有 `package.json`**，不是 workspace 包；
> 它装的是按 SDK 拆开的子包，并持有本族**唯一的组级规则真源**（准入判据 / 子包规则 / 登记面）。
> 形态先例是 [`packages/platform-web/ui`](../../platform-web/ui/README.md)（UI 目录组容器）；
> SDK 的边界与候选包名以 [ADR 0051](../../../apps/docs/src/zh-CN/content/adr/0051-client-sdk-auth-and-logging-boundaries.md)
> 与 [四端客户端 JSSDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/client-sdk.md) 为准。
> 现有子包事实（导出面 / 构建 / 安全边界）在各自 README，不在这里重复。
>
> **2026-12-19 Round4 状态**：本组已落地四个子包：`sign/`（`@walnut/sign-sdk`）、`crypto/`
> （`@walnut/crypto-sdk`，无状态机制层，admin 真实接入）、`auth/`（`@walnut/auth-sdk`，认证 / 会话编排状态机，
> **admin / miniapp / mobile 三端真实接入**；见 [auth README](./auth/README.md)）与 `storage/`
> （`@walnut/storage-sdk`，记录 v2 / AAD / keyring / rotation 核心；Web adapter / 旧主密钥迁移在 `@walnut/client`
> `persistent/storage-vault`，见 [storage README](./storage/README.md)）。`crypto-sdk` 当前仅 admin 一个真实客户端消费者，**不严格满足准入第 1 条**，
> 由用户批准例外；storage 已接 Web + 小程序 / 手机（miniapp 记录 v2 / keyring / AAD；mobile Keystore 保根 + 规范 AAD；`1d90e755`）。**Round4 最终 HEAD 真实端已补**（`e2e-round4-miniapp.md` / `e2e-round4-mobile.md`）：miniapp DevTools auth-wasm 1/1、capture 10/10、v1 12/12、native verified 29、storage v2 keyring 230 B + v1→v2 真实迁移（**发现并修复**缺文件文案 `not found` 不被 `isMissingFileError` 识别 → keyring 永不生成、vault 永久 fail-closed 的真实 bug，`bfd5b2b0`；单测 59 / 598）；mobile AVD 重打 APK 冷设备全链路 PASS、storage v2 AAD 14/14、旧 APK 兼容 PASS（单测 38 / 383）；**均为模拟器，非真机**；未做：真机、miniapp `40122` 真 DevTools 注入、RSA 旧装默认迁移。见
> [存储 / 加密 / 密钥 SDK 计划](../../../apps/docs/src/zh-CN/content/plans/storage-crypto-sdk-plan.md) 与
> [行业调研](../../../apps/docs/src/zh-CN/content/industry-research/storage-crypto-sdk-research.md)。
>
> **2026-12-19 Round6 更新（最终 HEAD `fa6d86a3`）**：crypto-sdk 增 `RsaProvider` + `./rsa-purejs`（`node-rsa@2.1.0` 纯 JS fallback）；miniapp / mobile 接入设备 RSA + PoP + `/aes-key`，**四端统一 browser-style 签名**（旧 native `signKey` 退役）；sign-sdk 增 `exportKey` 通用 helper（`generateExportKey` / `isExportKey` / `deriveExportKeySubkey`）；auth-sdk `restore()` 移除、A7 跨实例 refresh 共享、`SessionEndReason` 统一；storage-sdk `.bak` 自动恢复 / `.anchor` / 同步记录层。单测：sign-sdk 7/78、crypto-sdk 7/91、storage-sdk 4/52、auth-sdk 8/77、client 22/130；详见 [Round6 实现摘要](../../../apps/docs/src/zh-CN/content/monorepo/round6-native-rsa-exportkey.md)。
>
> **2026-12-19 Round5 审计 / 打包 / 分层（主收口 `29736f64`；追补 HEAD `aea31caa`）**：四包独立审计（sign / crypto 无 P0/P1；storage P0-1 + P1-1/2 与 auth P1-1~4 已修；**auth P1-5 已落地**——`5d16f00f`：`@walnut/request/refresh-policy`；auth-sdk 只留一次 issue + merge + version/stale/单飞/清理/事件/signMaterial 机制；删除 retry / classify / clear / refreshTokenMode / isRotateRaceError 选项与 `refresh:rotate-race` 事件；`restore()` 留作机制无生产调用）；四包统一 tsdown 双配置（ESM + CJS + `.d.ts` + IIFE）+ 混淆单行 `.min.js` + `verify-bundle`（`ec1c561e`；version **0.2.8**；VM 全局键恰为各自命名空间）；storage Web adapter 迁 `@walnut/client/persistent/storage-vault`（`af240b4d`）；**RSA R1 已落地**（`2d0f8b16`：3 个握手 / 公钥端点收窄 Web / Desktop + 非 AuthFlow Public 声明端 enforce；miniapp / mobile → 40122；R1b 候选 `/auth/keys`、`/shared/ali/sts`）。摘要见 [Round5 四 SDK 独立审计](../../../apps/docs/src/zh-CN/content/monorepo/sdk-audit-round5.md)。**追补后 `pnpm test` 40/40**；**旧 v0.2.8 APK 升级 E2E、真机、miniapp 录屏仍为未做。**

|                |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 目录           | `packages/platform-any/sdk`（容器；无 manifest，不参与 turbo / boundaries 的包图）                                                                                                                                                                                                                                                                                                                                                                                                     |
| 子包           | [`sign/`](./sign/README.md) → `@walnut/sign-sdk`（请求签名 SDK，沿用包名，消费方零改动）；[`crypto/`](./crypto/README.md) → `@walnut/crypto-sdk`（无状态密码学机制 SDK，source-first）；[`auth/`](./auth/README.md) → `@walnut/auth-sdk`（认证 / 会话编排 SDK，端口注入，admin / miniapp / mobile 真实接入）；[`storage/`](./storage/README.md) → `@walnut/storage-sdk`（加密 KV / keyring / rotation 核心；Web adapter / 旧主密钥迁移在 `@walnut/client` `persistent/storage-vault`） |
| 组级文件       | `README.md`（本文件，规则真源）；**刻意没有** `tsconfig.json`（理由见 §3.3，与 UI 容器不同）                                                                                                                                                                                                                                                                                                                                                                                           |
| workspace 登记 | `pnpm-workspace.yaml` 的 `packages` 必须含 `packages/platform-any/sdk/*` —— `packages/platform-any/*` 只覆盖下一级，匹配不到本组子包                                                                                                                                                                                                                                                                                                                                                   |
| 平台 tag       | 本组每个子包的 `turbo.json` 必须是 `kind-lib` + `platform-any`（可带 `layer-infra`）；`lint:turbo-cache` 按目录前缀 `packages/platform-any/` 核对                                                                                                                                                                                                                                                                                                                                      |

## 1. 为什么是目录组，而不是继续平铺 / 层级 package

1. **和基础库分开**：`contract` / `types` / `utils-core` / `http` 是平台无关**基础库与机制层**
   （纯类型、纯函数、axios 实例 + adapter 链），不是 SDK；它们继续平铺在 `packages/platform-any/*`。
   SDK 是**独立公共 API 面 + 协议 / 版本语义 + 端口接缝**的一族，数量会随认证编排、日志 / 可观测、
   存储 / 加密 / 密钥 SDK 等路线图增长，继续平铺会让「哪些是共享基础、哪些是 SDK」越来越难辨认。
2. **不建层级 package（把 `sdk` 本身做成一个聚合包）**：组容器**没有 manifest**，不产生新的版本号、发布面、
   依赖面与 barrel。做成层级包会把所有 SDK 绑进同一导出面和同一依赖图 —— 消费方为了一个签名
   子路径可能拉入全部 SDK，子包的独立产物 / 裁剪也随之失效；还会逼着每次新增 SDK 都回答「要不要
   进桶」。本仓要的是**文件系统与文档的归组**，不是新的运行时外壳（与 UI 目录组「只借组形态、不借
   构建 / 不做 facade」同一判据）。
3. **为什么在 `platform-any/` 之下而不是与 platform-any 并列的顶层 SDK 组**：本组按准入判据只收**平台无关**包，
   目录组与 `platform-any` tag 一一对应（`lint:turbo-cache` 的 `platform-tag-matches-dir` 按前缀
   `packages/platform-any/` 核对，嵌套子包自动落入同一断言）。另开顶层组会再造一套 tag / 目录
   规则，并把「平台维度」切成两套，收益只有路径短一点。
4. **为什么不是 `sdk/*` 单层平铺**：`sdk/sign` 这类「族 → 子包」多一层是为了给 `sdk` 一份组级
   规则真源与组容器身份；代价仅是一条 `packages/platform-any/sdk/*` workspace glob（见 §4）。

## 2. 准入判据（按顺序问，命中即停）

1. **多端复用 / wire 同源**：至少 2 个端复用，或与 server 共享 wire 语义（如签名原文），且有**真实
   消费方**（`apps/*` 已接入，不是「以后可能用」）。
2. **平台无关**：不依赖 Vue / DOM / Node 运行时 / wx / Electron；平台能力一律走**端口注入**（如签名
   SDK 的 `keyProvider` / `signer`，日志 SDK 的 transport / buffer / clock）。`turbo.json` tags 为
   `kind-lib` + `platform-any`，依赖面只许 `platform-any` 包。
3. **是 SDK 而不是普通纯函数**：有稳定的公共 API 面、协议 / 版本语义、端口或适配器接缝，可能带
   多形态产物（ESM / CJS / `.d.ts` / IIFE 等）。只有纯函数、无协议 / 端口面的 → 仍归
   [`packages/platform-any/utils-core`](../utils-core/README.md)。
4. **是 SDK 而不是机制层**：axios 实例 / 拦截器 / 重试 / 信封解包归 [`@walnut/http`](../http/README.md)；
   SDK 只产出签名、事件 / 日志等，不接管请求生命周期，也不读宿主存储。
5. **都不命中 → 留端 / 放进既有包 / 不建**：不要为了「归组」造空壳包；风控 SDK 仍按 ADR 0051
   不立项（服务端是安全判定方）。

## 3. 子包规则

### 3.1 目录与命名

- 目录 `sdk/<主题>/`，主题用短名词（`sign` 是基准样本）。
- 包名不要求与目录同名：现有 `sign/` → `@walnut/sign-sdk`（沿用迁移前包名）；`crypto/` → `@walnut/crypto-sdk`；`storage/` → `@walnut/storage-sdk`；
  `auth/` → `@walnut/auth-sdk`；`utils-core/` → `@walnut/utils` 说明「目录名 ≠ 包名」在本仓有先例。日志候选 `logging` 未创建；完整包名以落地时的 `package.json` 为准并同步登记（见 §5）。
- 子包必须有自己的 `package.json` / `turbo.json` / `tsconfig.json` / `README.md`；
  包级 README 写目录事实、导出面、构建、安全边界与已知限制，组级规则只写在本文件。

### 3.2 依赖与导出

- 只允许依赖 `platform-any` 包；复用 `@walnut/contract` / `@walnut/utils` 走 `workspace:*`。
- **不得用相对路径跨子包 import**：需要跨 SDK 复用的纯函数先下沉到 `@walnut/utils`（或 `@walnut/contract`
  的契约常量），不做兄弟子包互引；SDK 之间的编排依赖（若将来出现）显式写进 `dependencies`，
  方向由 boundaries 与评审共同约束。
- 根入口桶只在**有真实消费者**时保留（`@walnut/sign-sdk` 的根桶是四端公共面）；协议 / 运行时形态
  差异走子路径导出（如 `/native`、`/browser`、`/hmac`、`/nonce`、`/sign-raw`），不用 `export *`。
- 不建 facade / barrel 把多个 SDK 聚合导出。

### 3.3 形态与构建

- 容器**不需要** `tsconfig.json`：UI 容器那份 tsconfig 是给 Vite / rolldown 解析 `.vue` transform
  用的（会越包根再找一层），SDK 子包是纯 TS，类型检查真源就是子包自己的 `tsconfig.json`
  （经 `@walnut/tsconfig/ts.json`，同其他 platform-any 包）。将来若引入会经 Vite 编译的 `.vue`，
  那已经违反平台无关准入，另案处理。
- **Round5 起四包统一 tsdown 构建**（ESM + CJS + `.d.ts` + IIFE，混淆单行 `.min.js` + `verify-bundle`；共享 helper 在 `@walnut/scripts/lib/sdk-bundle`，各包只保留自有向量与 verify 断言）；产物落 gitignored `dist/`。构建配置里的 workspace 依赖 alias
  要按**新目录深度**写相对路径（`sdk/sign` 到 `utils-core` 是 `../../utils-core`），不要依赖旧层级。
- 安全边界老样子：密钥 / 会话 / 存储由宿主注入，SDK 不缓存、不落盘、不打印凭据与签名原文。

### 3.4 现有子包

| 子包                              | 包名                  | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`sign/`](./sign/README.md)       | `@walnut/sign-sdk`    | 请求签名 SDK：签名原文规范化、HMAC-SHA256（WebCrypto 优先 / 纯 JS 回退）、native 会话签名、浏览器 AES/HKDF 签名原语；多端 ESM/CJS + 单文件 IIFE；Round3 native 头收敛为 `X-Sign: v1.<kid>.<hmac>` 三头。                                                                                                                                                                                                                                                                                                               |
| [`crypto/`](./crypto/README.md)   | `@walnut/crypto-sdk`  | 无状态密码学机制 SDK：AES-256-GCM、RSA-OAEP-SHA256、标准 Base64 / UTF-8、v1 字段信封编解码、混合信封 seal/open、单步握手命令、typed errors、KAT / 红线；无存储 / HTTP / 业务码 / 重试；source-first；Round5 起统一 tsdown 构建（ESM / CJS / `.d.ts` / IIFE / 混淆 `.min.js`）。                                                                                                                                                                                                                                        |
| [`auth/`](./auth/README.md)       | `@walnut/auth-sdk`    | 认证 / 会话编排 SDK（纯 TS）：会话凭据记录、版本 / 陈旧守卫、refresh 单飞（锁）、签名材料协调、清理顺序、step-up UX 标记、事件；存储 / 网络 / 时钟 / 锁端口注入，不含 HTTP / 路由 / UI；结构实现 `@walnut/request` 的 `SessionPort`；admin / miniapp / mobile 真实接入。**Round5 追补**：错误码 / 重试 / 失败清态迁 `@walnut/request/refresh-policy`（`5d16f00f`）；auth-sdk 只留一次 issue + merge + version/stale/单飞/清理/事件/signMaterial；`restore()` 留作机制无生产调用；`SessionEndReason` 词表 / A7 等保留。 |
| [`storage/`](./storage/README.md) | `@walnut/storage-sdk` | 加密 KV / keyring / 记录 v2 + AAD / rotation **核心**；Web adapter（localStorage 记录 + IDB keyring + 旧 extractable 主密钥迁移）在 `@walnut/client/src/persistent/storage-vault`（Round5 迁出）；`@walnut/client` / admin / miniapp / mobile 已接（miniapp 记录 v2 / keyring / AAD；mobile Keystore + 规范 AAD）。                                                                                                                                                                                                    |

> **规划中 / 未创建（不在上表，不得写成已落地）**：`sdk/logging`（日志 / 可观测，候选名 `logging`）。落点与准入见
> [四端客户端 JSSDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/client-sdk.md) 与
> [日志与可观测 SDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/logging-sdk.md)；`storage-sdk` 的 miniapp / mobile adapter 已并入（`1d90e755`）并在 Round4 最终 HEAD 真实端验证（DevTools / AVD，非真机；miniapp keyring `not found` bug 修复 `bfd5b2b0`）。

## 4. 新建本组子包必须过的登记面

1. **`pnpm-workspace.yaml`**：`packages` 已有 `packages/platform-any/sdk/*`（新增子包只需落目录）；
   把新包名加入 `versioning.fixed` —— `versioning-config.test.ts` 会核对组成员与有 version 的包
   逐名相等。注意保留 `packages/platform-any/*` 给 contract / http / types / utils-core，两个 glob
   不能互相替代。
2. **子包 `turbo.json`**：`extends: ["//"]`，tags 用三轴口径 `["kind-lib", "platform-any"]`（可加
   `layer-infra`）。根 `turbo.json` 的 `platform-any` tag 规则与 `lint:turbo-cache` 的前缀断言都按
   `packages/platform-any/` 匹配，**嵌套子包自动生效**；新增子包时在
   `tooling/scripts/src/ci/__tests__/check-turbo-cache.test.ts` 补一条 `packages/platform-any/sdk/<name>`
   夹具用例（与 UI 容器 `packages/platform-web/ui/base` 的用例同型）。
3. **`knip.config.ts`**：`workspaces` 加 `'packages/platform-any/sdk/<name>'`（并写 `project`，需要时
   写 `entry`）；`pnpm walnut knip:packages` 的 `./packages/*/*/*` 已覆盖三级目录，命令表无需再加。
4. **`tooling/commitlint-config/index.ts`**：`SCOPES` 加**最终包名的 scope 段**（`@walnut/<x>` →
   `<x>`）。若该包也要走 scope 兜底归属，在 `tooling/release/src/release/attribution.ts` 的
   `SCOPE_TO_PACKAGE` 加 `'<x>': '@walnut/<x>'`；`attribution.test.ts` 会要求其值必须是真实存在的
   workspace 包（因此**不要预留尚未创建包的 scope 映射**）。路径归属由 workspace 包的目录自动
   得出（最长前缀），不需要手写路径映射表。
5. **消费方**：`apps/*/package.json` 按需加 `"@walnut/<x>": "workspace:*"`；pnpm 会按新的
   workspace 路径重建链接，`pnpm-lock.yaml` 的 workspace 路径随之更新。
6. **文档**：包 README（必须）、本文件 §3.4 子包表、[文档站请求签名 SDK 页](../../../apps/docs/src/zh-CN/content/shared/sign-sdk.md)
   同族页面、[架构页](../../../apps/docs/src/zh-CN/content/monorepo/architecture.md)目录树 /
   包表、[knip 文档](../../../apps/docs/src/zh-CN/content/monorepo/knip.md) 等活文档；跑
   `pnpm walnut lint:docs-refs` / `lint:doc-ts` / `lint:adr` 与 `pnpm walnut format:check`。
   `check-doc-refs.ts` 的 `ALLOWED_MISSING_PACKAGES` **只**用于「文档先于包落地」的窗口，包落地后
   应删除对应豁免。
7. **`tsconfig`**：子包 `extends: "@walnut/tsconfig/ts.json"`，`devDependencies` 加 `@walnut/tsconfig`。

## 5. 后续 SDK 的放置约定与准入（日志未创建）

> **2026-12-19 Round4 口径**：`sign/`、`crypto/`、`storage/` 与 `auth/` 四个子包均已落地（[ADR 0053](../../../apps/docs/src/zh-CN/content/adr/0053-client-sdk-four-packages-and-session-key-policies.md)）；日志 `sdk/logging` 仍规划未创建。
> `auth-sdk` 已接 admin / miniapp / mobile；`storage-sdk` 已接 Web / admin / miniapp / mobile；`crypto-sdk` 仅 admin / Web 真实消费（用户批准例外）。
> **Round5 追补**：四包审计与修复见 [审计摘要](../../../apps/docs/src/zh-CN/content/monorepo/sdk-audit-round5.md)；`auth-sdk` 的 **P1-5 已落地**（`5d16f00f`：`@walnut/request/refresh-policy`；auth-sdk 只留机制），`restore()` 留作机制 / 无生产调用、`SessionEndReason` 词表 / A7 等仍保留；RSA R1 已落地（`2d0f8b16`）；打包统一 `ec1c561e`。

- **认证 / 会话编排**：`sdk/auth`（`@walnut/auth-sdk`，**已落地**；纯 TS 状态机 + 端口注入；结构实现 `@walnut/request` 的
  `SessionPort`，不反向依赖 request；admin / miniapp / mobile 真实接入）。具体存储（wxStorage / Keystore / localStorage）
  与 signKey / aesKey 生命周期策略**仍留端 adapter**；`@walnut/sign-sdk` 不因此改包名或挪位置。
- **加密 / 存储 / 密钥 SDK**：`sdk/crypto`（`@walnut/crypto-sdk`，**已落地**；无状态机制：AES-GCM / RSA-OAEP-SHA256 /
  编码 / v1 信封编解码 / 混合信封 / 单步握手 / KAT；不认识 40011 / 40012 / 40119 / 端点 / UI；见 [README](./crypto/README.md)）。
  `sdk/storage`（`@walnut/storage-sdk`：加密 KV / keyring / 记录 v2 + AAD / `kid` / generation 轮换）**已落地**，
  Web / admin / miniapp / mobile 已接（miniapp 记录 v2 / keyring / AAD；mobile Keystore + 规范 AAD；`1d90e755`）；
  **Round5 分层**：Web adapter（localStorage 记录 + IDB keyring + 旧 extractable 主密钥迁移）迁至
  `@walnut/client/src/persistent/storage-vault`，SDK 只保留平台无关核心（record / keyring / SecureVault / ports）。
  Round4 最终 HEAD 真实端已验（miniapp DevTools keyring 230 B / v1→v2 迁移 + 修复 `not found` bug `bfd5b2b0`；mobile AVD AAD 14/14；非真机）。
  **不建 `secure-sdk` / `keystore-sdk` / facade / 聚合桶**；不新造 platform tag。**准入**：`storage-sdk` 有 Web + 小程序
  多端需求，可先立项做 core + PoC；`crypto-sdk` 当前只有 admin 一个真实客户端消费者，**不满足准入第 1 条** →
  经用户明确批准先做内部 core（后续 storage / auth 复用）。Android 保留原生 Keystore 实现（只作强 adapter），
  不重写为 JS 加密；小程序首轮不做 RSA；40119 不进 crypto-sdk。详见
  [计划](../../../apps/docs/src/zh-CN/content/plans/storage-crypto-sdk-plan.md) 与
  [行业调研](../../../apps/docs/src/zh-CN/content/industry-research/storage-crypto-sdk-research.md)。
- **日志 / 可观测**：纯核心落 `sdk/logging`（候选包名 `logging`，未创建）；浏览器 / WebView 适配仍归
  `packages/platform-web`（候选 `logging-web`），不属本组；隐私 / 脱敏 / 采集边界按
  [日志与可观测 SDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/logging-sdk.md) 的 L1 结论走。
- **落地时要同步的预留项**（按最终包名；`auth-sdk` / `storage-sdk` / `crypto-sdk` 已登记）：
  - `pnpm-workspace.yaml`：无需新增 glob（`packages/platform-any/sdk/*` 已覆盖）；只需把包名加进
    `versioning.fixed`。
  - `tooling/commitlint-config/index.ts` 的 `SCOPES`：加最终包名的 scope 段（`auth-sdk` / `storage-sdk` / `crypto-sdk` 已登记；`logging` 未登记）。
  - `tooling/release/src/release/attribution.ts` 的 `SCOPE_TO_PACKAGE`：加最终 scope 到真实包名的映射（值必须是真实包，
    `attribution.test.ts` 反查 workspace）。
  - `knip.config.ts` 的 `workspaces` 加 `'packages/platform-any/sdk/<dir>'`；`turbo.json` tags 用
    `kind-lib` + `platform-any`。
  - 仍**不预占** `logging` 等未落地 scope：attribution 的 `SCOPE_TO_PACKAGE` 值必须是真实包（单测钉住），预留空 scope 只会让提交看起来像「包已存在」。
- **不要放进来**：风控 SDK（ADR 0051：不立项，服务端判定）、通用 `AuthClient` 大框架、transport / storage 抽象统一、
  `@walnut/http` 的拦截器策略；**业务请求编排不放这里**（`@walnut/request` 在 `packages/business/request`，不是 SDK）。

## 6. 相关

- [sign 子包](./sign/README.md)（`@walnut/sign-sdk`） · [crypto 子包](./crypto/README.md)（`@walnut/crypto-sdk`）
- [auth 子包](./auth/README.md)（`@walnut/auth-sdk`） · [storage 子包](./storage/README.md)（`@walnut/storage-sdk`）
- [请求签名 SDK（文档站）](../../../apps/docs/src/zh-CN/content/shared/sign-sdk.md)
- [四端客户端 JSSDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/client-sdk.md) ·
  [日志与可观测 SDK 路线图](../../../apps/docs/src/zh-CN/content/roadmap/logging-sdk.md)
- [存储 / 加密 / 密钥 SDK 计划](../../../apps/docs/src/zh-CN/content/plans/storage-crypto-sdk-plan.md) ·
  [行业调研](../../../apps/docs/src/zh-CN/content/industry-research/storage-crypto-sdk-research.md)
- [ADR 0051：客户端 SDK 的认证 / 日志下沉边界](../../../apps/docs/src/zh-CN/content/adr/0051-client-sdk-auth-and-logging-boundaries.md) ·
  [ADR 0052：业务请求层与 business 目录组](../../../apps/docs/src/zh-CN/content/adr/0052-client-business-request-layer-and-business-group.md) ·
  [ADR 0053：客户端 SDK 四包落地与会话 / 密钥策略](../../../apps/docs/src/zh-CN/content/adr/0053-client-sdk-four-packages-and-session-key-policies.md)
- [UI 目录组容器（形态先例）](../../platform-web/ui/README.md)
- [platform-any 名录](../../../README.md)（仓库根目录树）
