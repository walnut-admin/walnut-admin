# `@walnut/sign-sdk`

> 前端请求签名 JS SDK：把「签名原文规范化 → HMAC-SHA256 → 协议头」收口成一份多端可用的纯 TS 实现。
> 2026-12-19 起作为四端客户端 JSSDK 的**签名试点**落地（[ADR 0051](../../../../apps/docs/src/zh-CN/content/adr/0051-client-sdk-auth-and-logging-boundaries.md) 的实现进展，
> 边界仍以 [ADR 0026](../../../../apps/docs/src/zh-CN/content/adr/0026-shared-sign-raw-across-frontend-and-backend.md) 的 wire 同源为底线）。
> 文档站入口：[共享能力 · 请求签名 SDK](../../../../apps/docs/src/zh-CN/content/shared/sign.md)。
> 2026-12-19 起迁入 [SDK 目录组容器](../README.md)（`packages/platform-any/sdk/`）；**包名 `@walnut/sign-sdk` 与消费方均不变**。
>
> **2026-12-19 Round6 现状**：四端已统一 **browser-style**（native 登录后设备 RSA + PoP + `/aes-key`，走 `@walnut/sign-sdk/browser` 的 `buildBrowserSignHeaders` / `signBrowserSession`；旧 native `signKey` / `X-Sign: v1.<kid>.<hmac>` 已退役，服务端 40112）。下方「native 会话签名」/ native 端口为**兼容窗口保留**，不再由 miniapp / mobile 生产调用。新增 **`exportKey` 通用 helper**（`EXPORT_KEY_BYTES` / `EXPORT_KEY_LENGTH` / `isExportKey` / `generateExportKey` / `deriveExportKeySubkey` / `bytesToBase64Url`；无 OPAQUE 特化）—— `exportKey` 是客户端加密根（服务端不签发；`sessionKey` 仍为签名根），见 [Auth 路线图 §2.9](../../../../apps/docs/src/zh-CN/content/roadmap/auth.md)。单测 **7 files / 78**；Round6 摘要见 [Round6 实现摘要](../../../../apps/docs/src/zh-CN/content/shared/sign.md)。

|               |                                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 目录          | `packages/platform-any/sdk/sign`（[SDK 目录组容器](../README.md)子包）                                                                                                                           |
| 包名 / 版本   | `@walnut/sign-sdk` · `0.2.8`（private，随仓库单一 fixed 组发版，不单独升版本）                                                                                                                   |
| 平台 / 运行时 | `platform: any` · `type: sdk` · `runtime: web-crypto`（WebCrypto 优先，缺失 / 抛错时回落纯 JS HMAC）                                                                                             |
| 消费方式      | 双模：`exports` 的 `source` / `types` 指向 `src`（TS / Vite source 条件直接消费）；`import` / `require` 指向 `dist`（tsdown 产物）；另有单文件 IIFE + 单行混淆产物供浏览器 / 外部端 / 小程序加载 |

## 它是什么 / 不是什么

**是**：

- 与服务端 `SignGuard` **逐字节同源**的签名原文构造：直接复用 `@walnut/utils/sign-raw`（不复制实现），
  只在其上补 body JSON 归一、path/query 合并、时钟 / nonce 与协议头。
- 两套协议的可复用实现：
  1. **native 会话签名（legacy 兼容窗口；Round6 起生产已退役，四端统一走 browser-style）**：原 miniapp / mobile-app；固定 UA `walnut-miniapp`；最小三头
     `X-Sign: v1.<kid>.<hmac>`（`kid` = `signKeyId`，`hmac = hex(HMAC-SHA256(raw, signKey))`）/
     `X-Nonce` / `X-Timestamp`，不再发送 `X-Sign-Mode` / `X-Sign-Key-Id`；
     旧五头构造器（`buildNativeSignHeadersLegacy*` / `format: 'legacy'`）仅保留给兼容窗口与迁移测试；
  2. **浏览器形态（Round6 起四端现行）**：未登录单因子 `HMAC(raw, aesKey)`、已登录双因子
     `HMAC(raw, HKDF-SHA256(SHA256(sessionKey), aesKey, hkdfInfo))`，头为 `X-Sign` / `X-Nonce` / `X-Timestamp`；
     native 登录后也用同一 browser 形态（固定 UA `walnut-miniapp`）。
- 可插拔的 **`keyProvider` + `signer` 端口**（`createRequestSigner`），以及 native / browser 两个端口版工厂；
  后续日志、风控等签名可复用同一套规范化与时钟口径，只替换端口实现。
- 两套 HMAC 入口：`signHmacSha256Hex`（WebCrypto 优先）与 `hmacSha256Hex` / `buildNativeSignHeadersSync`
  （纯 JS 同步，供小程序 axios 拦截器使用）；结果逐字节一致。
- 正式构建：ESM + CJS + `.d.ts` + 单文件 IIFE + 单行混淆 `.min.js`，由 `scripts/verify-bundle.ts` 实测。

**不是**（刻意留端 / 不做）：

- 不保存、不缓存、不打印密钥 / 会话 / signKey；不碰 localStorage / Keystore / wxStorage；
- 不实现 signKey 的签发、单飞、过期判断、40112 重签（`ensureSignKey` 等仍在各端）；
- 不实现 admin 的请求加密（AES-GCM + RSA-OAEP 信封）、响应解密、RSA 握手、cookie、重放标记与拦截器；
- 不依赖 Vue / axios / DOM / wx / Node 运行时；不提供 axios / fetch 适配器（`@walnut/http` 负责机制层，端侧各自适配）；
- 不改变服务端 `SignGuard` 的任何判定：时间戳 ±5 分钟、nonce 一次性（Redis）、AES key 缓存、会话绑定都在服务端。

## 导出面

`exports` 提供根入口（SDK 公共 API，有真实消费者，保留桶）与按协议裁剪的子路径：

| 入口                        | 源码                     | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@walnut/sign-sdk`          | `src/index.ts`           | 全部公共 API / 类型的桶（SDK 的稳定公共面；不使用 `export *`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `@walnut/sign-sdk/native`   | `src/native-session.ts`  | native 会话签名：`buildNativeSignRaw`、`buildNativeSignHeaders`、`buildNativeSignHeadersSync`、`signNativeSession`、`createNativeSessionSigner`、v1 信封常量 / `formatNativeSignHeaderValue` / `parseNativeSignHeaderValue`、legacy 五头构造器与旧头常量                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `@walnut/sign-sdk/browser`  | `src/browser-session.ts` | admin / 浏览器形态：`signBrowserSession`、`buildBrowserSignHeaders`、`createBrowserSessionSigner`、`resolveBrowserSignKey`、类型                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `@walnut/sign-sdk/hmac`     | `src/hmac-sha256.ts`     | 纯 JS `sha256Bytes` / `utf8Bytes` / `hmacSha256Hex`、`hmacSha256Bytes`、WebCrypto 优先 `signHmacSha256Hex`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `@walnut/sign-sdk/nonce`    | `src/nonce.ts`           | `generateSignNonce`（native 口径）、`generateNonce`（admin 口径）、`isValidSignNonce`、`SIGN_NONCE_PATTERN`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `@walnut/sign-sdk/protocol` | `src/protocol.ts`        | **Sign v3 协议（ADR 0055）纯函数**：`buildSignV3Raw`、`parseSignV3Envelope` / `formatSignV3Envelope`、`prepareSignV3Request`、`buildSignV3RequestHeaders`、`buildSessionKeyPopRaw` / `parseSessionKeyPopRaw`、`sessionKeyFingerprint` / `sessionKeyKidForSpki`、`isSignV3*`、`isSignV3TimestampInWindow`、`parseSignV3Timestamp`、`readSignHeader` + v3 常量；**pre-auth（B2）**：`buildSignV3PreRaw`、`parseSignV3PreEnvelope` / `formatSignV3PreEnvelope`、`prepareSignV3PreRequest`、`buildSignV3PreRequestHeaders`、`buildPreAuthKeyPopRaw` / `parsePreAuthKeyPopRaw`、`preAuthKeyFingerprint` / `preAuthKeyKidForSpki`、`isSignV3PreAuthKid` + `pk1-`/`v3-pre` 常量（v2 仍走 `@walnut/utils/sign-raw`） |
| `@walnut/sign-sdk/sign-raw` | `src/sign-raw.ts`        | `buildSignRaw` / `splitPathAndQuery` / `stripApiPrefix`（委托 `@walnut/utils/sign-raw`）、`MINIAPP_SIGN_UA`、`normalizeSignBody`、`normalizeRequestTarget`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 根导出（`export-key`）      | `src/export-key.ts`      | **Round6 `exportKey` 通用 helper**（无 OPAQUE 特化）：`EXPORT_KEY_BYTES` / `EXPORT_KEY_LENGTH` / `EXPORT_KEY_SUBKEY_BYTES` / `EXPORT_KEY_SUBKEY_LENGTH`、`isExportKey`、`generateExportKey`（CSPRNG，可注入随机源；失败 fail-closed）、`deriveExportKeySubkey`（HKDF-SHA256，32B base64url）、`bytesToBase64Url`                                                                                                                                                                                                                                                                                                                                                                                             |

`package.json` 的每个入口都同时给 `source`、`types`（→ `src/*.ts`）与 `import` / `require` / `default`（→ `dist/*.js` / `dist/*.cjs`）。
`dist` 的 `.d.ts` / `.d.cts` 是给独立消费方的可选产物；本仓 `types:check` 仍走 `types` → `src`（ADR 0002 口径）。

> **Sign v3（每会话 P-256 / ES256，ADR 0055）**：`@walnut/sign-sdk/protocol` 是 v3 canonical（首行 `v3` + 11 个 UTF-8
> 长度前缀字段）、`X-Sign: v3.<kid>.<signature>` 信封、PoP 原文（domain `walnut-session-key-pop-v1` + 12 字段）与
> kid / fingerprint 的共享纯函数入口（server SignGuard 与四端 signer 共用）。它不读密钥、不做 ECDSA / 验签（由
> `@walnut/crypto-sdk` 的 P-256 provider 完成）；常量真源在 `@walnut/contract/sign-v3`。已登录 v3 只接受 `sk1-` / `v3`；
> 未登录走独立 `pk1-` / `v3-pre`（B2，见下）。

> **Pre-auth（未登录 · 设备级 `pk1-` / `v3-pre`，B2）**：未登录（`req.user == null`）请求使用设备级 P-256 key（`pk1-`），
> canonical 首行 `v3-pre`（11 字段，`deviceId` 代 `sid`），信封仍 `X-Sign: v3.<kid>.<signature>`；`v3` 与 `v3-pre`、
> `sk1-` 与 `pk1-` 严格分域、不可互换（`parseSignV3Envelope` 只收 `sk1-`，`parseSignV3PreEnvelope` 只收 `pk1-`）。
> 登记复用设备 RSA PoP：`buildPreAuthKeyPopRaw` / `parsePreAuthKeyPopRaw`（domain `walnut-preauth-key-pop-v1` + 9 字段，purpose 仅 register）。
> 未登录签名面仅 admin-web / admin-desktop；miniapp / mobile 未登录保持 sign-free（`@NativePreAuth`）。

### 核心 API 速览

```ts
import { buildSignRaw, createRequestSigner, generateSignNonce } from '@walnut/sign-sdk'

// 1) 只想要规范化原文（与服务端逐字节同源）
const raw = buildSignRaw({
  method: 'POST',
  path: '/system/user/me',
  query: 'b=2&a=1',
  body: { b: { d: 4, c: 3 }, a: 1 },
  timestamp: 1_760_000_000_000,
  nonce: 'a'.repeat(32),
  ua: 'walnut-miniapp',
})
// => POST|/system/user/me?b=2&a=1|a=1&b.c=3&b.d=4|timestamp=1760000000000|nonce=aaa…|ua=walnut-miniapp

// 2) 端口化：密钥 / 算法由宿主注入，SDK 不读存储、不缓存
const sign = createRequestSigner({
  keyProvider: async () => getCurrentSignKey(), // 你的安全存储 / 单飞签发
  ua: 'walnut-miniapp', // native 通道固定 UA；不要传网络 UA
  nonce: generateSignNonce,
})
const signed = await sign({ method: 'GET', path: '/auth/permissions' })
// signed.signature 是 hex HMAC；signed.raw 含请求体，禁止落日志（见「安全边界」）
```

## 开发态直用（JIT / source）

`exports` 的 `source` 条件指向 `src/*.ts`，`types` 指向源码：

- **命中 `source` 条件的 Vite 配置**（如 `apps/miniapp` 的 `weapp-vite` 显式设置
  `conditions: ['source', ...defaultClientConditions]`）直接编译 TS 源码，不需要先构建本包。
- **未显式声明 `source` 条件的 Vite / Vitest / Node 消费**会按 `import` / `require` 走到 `dist`：
  首次测试 / 构建前先执行本包 build（仓库根 `pnpm build` / turbo 的 `^build` 会按依赖顺序先构建）。
  本仓 admin / mobile-app 的生产构建属于这一类。
- 本包自己的单测 / 构建对 `@walnut/utils`、`@walnut/contract` 使用**源码 alias**（`vitest.config.ts` / `tsdown.config.ts`），
  所以 `pnpm --filter @walnut/sign-sdk test` 与 `pnpm --filter @walnut/sign-sdk build` 在干净 checkout 上**不要求先构建这两个依赖**。

```ts
// mobile-app / miniapp 一类 native 端（可走子路径裁剪）
import { buildNativeSignHeaders, buildNativeSignHeadersSync } from '@walnut/sign-sdk/native'

// 异步（WebCrypto 优先；mobile-app fetch 客户端）
const headers = await buildNativeSignHeaders({
  method: 'POST',
  path: '/auth/wechat/phone', // 业务路由，不含 /api/v1
  body: { phoneCode: 'p1' },
  signKey: credentials.signKey,
  signKeyId: credentials.signKeyId,
  ua: 'walnut-miniapp', // 可省略，缺省即 MINIAPP_SIGN_UA
  // 默认 v1 最小三头；mode 入参仅 legacy 构造器使用（v1 不发 X-Sign-Mode）
})

// 同步（小程序 axios 请求拦截器；纯 JS HMAC，结果与异步逐字节一致）
const syncHeaders = buildNativeSignHeadersSync({
  method: 'POST',
  path: '/auth/wechat/status',
  body: { a: 1, b: '中文' },
  signKey: credentials.signKey,
  signKeyId: credentials.signKeyId,
})

// 旧五头（仅兼容窗口 / 迁移测试；新代码不要用）
const legacyHeaders = await buildNativeSignHeadersLegacy({
  method: 'POST',
  path: '/auth/wechat/status',
  body: { a: 1, b: '中文' },
  signKey: credentials.signKey,
  signKeyId: credentials.signKeyId,
  mode: 'miniapp',
})
```

`X-Sign` wire 格式（`v1.<kid>.<hmac>`）的常量 / 格式化 / 解析放在 `@walnut/utils/sign-header`
（客户端 `sign-sdk` 与服务端 `SignGuard` 同源），SDK 在 native 入口薄转发并导出：
`NATIVE_SIGN_V1_PREFIX`、`NATIVE_SIGN_KID_PATTERN`、`NATIVE_SIGN_HMAC_PATTERN`、
`formatNativeSignHeaderValue`、`parseNativeSignHeaderValue`、`isNativeSignV1Value`。
`kid` 仅允许 `[A-Za-z0-9_-]{1,64}`（`.` 是段分隔符；非法 / 超长直接 `RangeError`，不发送畸形头）；
`hmac` 必须是 64 位 hex（规范小写，读取兼容大写）；`signer` 端口在 v1 下也必须产出 64 位 hex。

## 多端接入

### mobile-app（已接入 —— Round6 起 browser-style）

- 运行时签名在 `apps/mobile-app/src/crypto/sign-engine.ts`（设备 RSA 握手 → `/aes-key` → 双因子 HMAC），由 `http/fetch-client.ts` 调用；
  **Round7 已删除旧 signKey 兼容入口**（旧 `http/sign.ts`、`SignChannelUnavailableError` 与旧安全槽）。
- `@walnut/sign-sdk/native` 的 v1 原语（`buildNativeSignHeaders` 等）仍由 SDK 导出并有自身测试，但四端运行时不再发送 v1 头。
- `apps/mobile-app/src/utils/hmac-sha256.ts` 是 `@walnut/sign-sdk/hmac` 的 re-export（不维护重复实现）。

### miniapp（已接入 —— Round6 起 browser-style）

- 运行时签名在 `apps/miniapp/src/api/browser-sign.ts`（`buildMiniAppSignRaw` / `buildMiniAppSignHeaders` → SDK 纯 JS 入口），
  设备 RSA / PoP / `/aes-key` 在 `apps/miniapp/src/api/sign-handshake.ts`；
  **Round7 已删除旧 `wechat-sign.ts` 兼容模块、旧 `signKey` 类型 / 存储槽与 40122 包装类**。
- `apps/miniapp/src/utils/hmac-sha256.ts` 是 `@walnut/sign-sdk/hmac` 的 re-export。
- 请求与密钥仍由端侧负责：`axios-client.ts` 的 `SIGN_FREE_URLS` 与 40112 重握手 / 重放逻辑不变。

### admin（已接入纯签名原语；加密 / 拦截器保持原样）

`apps/admin/src/store/modules/app/app-security.ts` 的纯签名部分改为消费 SDK：

- `buildSignRaw` / `splitPathAndQuery` 来自 SDK（SDK 转出 `@walnut/utils/sign-raw`，逐字节不变）；
- `computeSingleFactorSignature` → `signHmacSha256Hex(raw, aesKey)`（WebCrypto 优先，纯 JS 回退）；
- `computeDualFactorSignature` → `deriveAdminSignKey(sessionKey, aesKey, hkdfInfo)` + `signHmacSha256Hex`；
  `deriveAdminSignKey` 与服务端 `AuthSessionService.deriveApiSignKey` 对齐（SDK 单测用 Node `hkdfSync` +
  `createHmac` 对拍）。`deriveAdminSignKey` 为纯 JS，浏览器 / 非安全上下文都能用。

**未改**：请求体 AES-GCM + RSA-OAEP 信封加密（`interceptors/request/crypto.ts`）、响应解密、RSA 握手、
`getSignAesKey` 单飞与 40112 / 40113 重签、cookie、`_encrypted` 标记、`X-Sign` 缺失时返回空串的既有降级逻辑。
需要收口整个浏览器请求签名时，下一步可把 `axiosReqInterceptorBuildSign` 切到
`signBrowserSession` / `createBrowserSessionSigner`（保留「无 aesKey → 空 X-Sign」的宿主守卫，SDK 不替宿主决定是否发请求）。

### 浏览器 / 外部端 / 小程序：单文件 IIFE

```html
<!-- 文件来自 packages/platform-any/sdk/sign/dist/walnut-sign-sdk.min.js（gitignored，构建后存在） -->
<script src="/static/walnut-sign-sdk.min.js"></script>
<script>
  const { buildNativeSignHeaders, buildNativeSignHeadersSync } = globalThis.WalnutSignSdk
  buildNativeSignHeaders({
    method: 'GET',
    path: '/auth/permissions',
    signKey: 'sign-key-from-server',
    signKeyId: 'kid-1',
    timestamp: 1760000000000,
    nonce: 'd'.repeat(32),
  }).then((headers) => {
    // headers: X-Sign（v1.<kid>.<hmac>）/ X-Nonce / X-Timestamp
  })
</script>
```

- 全局名 `WalnutSignSdk`（同时由 tsdown `globalName` 与 `src/iife.ts` 显式写到 `globalThis`，不依赖 `window` / `self`）；
- `dist/walnut-sign-sdk.min.js`：**单行**、无外部 `import` / `require`、字符串数组 + 标识符 hex 改名（固定 seed，可重复构建）；
- `dist/walnut-sign-sdk.iife.js`：tsdown 直接产出的单文件 IIFE（压缩、未混淆），便于排障对比；
- 浏览器里普通对象与 SDK 同 realm；若从 VM / iframe 跨 realm 传入普通对象，`isPlainObject` 判定会失效（
  `objectToPaths` 比较 `Object.prototype`），请在同 realm 构造输入或先 `JSON.parse(JSON.stringify(...))`。
- 混淆只提高逆向成本，**不是安全边界**；密钥、签名仍是可被有决心攻击者观察的客户端材料。

### CORS：旧 native 头常量暂留（兼容窗口），新格式不新增头名

新格式 `X-Sign: v1.<kid>.<hmac>` 只使用既有 `X-Sign` 头，**不需要新增任何请求头**。
旧头 `X-Sign-Mode` / `X-Sign-Key-Id` 仍保留在 `@walnut/contract/http` 的 `RequestHeaders`
（`SIGN_MODE` / `SIGN_KEY_ID`）与 CORS `allowHeader` 里 —— 旧客户端在兼容窗口内仍发送它们，
此时删常量会让 preflight 失败。SDK 仍从契约取旧头常量（仅 legacy 构造器使用）：

```ts
import { RequestHeaders } from '@walnut/contract/http'

RequestHeaders.SIGN_MODE // 'X-Sign-Mode'
RequestHeaders.SIGN_KEY_ID // 'X-Sign-Key-Id'
```

- CORS allowlist（`apps/server/libs/config/src/modules/middleware.config.ts` 的 `...Object.values(RequestHeaders)`）
  仍在带出旧的 `X-Sign-Mode` / `X-Sign-Key-Id`（兼容旧客户端 preflight），无需在 middleware 手抄；
- `apps/server/libs/config/src/modules/__tests__/middleware.config.spec.ts` 继续钉住这两个旧头在 allowHeader 中；
- **sunset**：等最低支持客户端版本都已不发旧头、线上旧格式流量归零后，才删服务端 legacy 解析分支、
  `RequestHeaders.SIGN_MODE` / `SIGN_KEY_ID` 常量与 CORS 头；顺序不能反（先删 CORS 会预检失败）。
- 若与另一批 `cors-fix-2` 的 allowlist 修改重叠，合并时以 `RequestHeaders` 为唯一真源统一。

## 构建（tsdown + 后处理）

Round5 起，混淆策略 / seed / 单行与全局名硬约束收敛在 `@walnut/scripts/lib/sdk-bundle`（四 SDK 共享）；本包
`scripts/obfuscate-iife.ts` 只做 javascript-obfuscator 加载与调用。`verify-bundle.ts` 仍保留 sign 的全量向量
（18KB 原脚本），crypto / storage / auth 复用其中的无依赖 / 单行 / 混淆基线并各自补包级向量。

```bash
pnpm --filter @walnut/sign-sdk build       # tsdown → obfuscate → verify-bundle（任一步失败即非 0）
pnpm --filter @walnut/sign-sdk test        # 7 files / 78 tests（RFC 4231 / 协议固定向量 / 端口 / admin 对拍 / exportKey helper；2026-12-19 Round6 最终口径）
pnpm --filter @walnut/sign-sdk test:bundle # 只重跑产物验证（需 dist 已存在）
pnpm --filter @walnut/sign-sdk types:check
```

### 构建选型

| 方案                         | 结论                                                                                                                                                                 |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **tsdown 0.23.7（采用）**    | Rolldown 内核、仓库 `utils-core`/`contract` 已用；同一配置可出 `esm` / `cjs` / `d.ts` / `iife` + `globalName`，支持 `deps.alwaysBundle` 与 alias；无需额外 Vite 配置 |
| tsup                         | 同类 esbuild 封装；本仓未引入，且 tsdown 已在 catalog 且有现成范式；不新增第二套库打包器                                                                             |
| Vite lib 模式                | 面向应用，出多格式/类型/IIFE + 混淆需要另挂插件与配置；对一个纯库过重（见仓库「用 tsdown 取代 Vite lib」注记）                                                       |
| 自写 esbuild / rolldown 脚本 | 能做单文件，但 ESM/CJS/d.ts 与依赖内联要自己拼；仅作 fallback，不采用                                                                                                |

tsdown 的能力边界：**能出 IIFE（`format: 'iife'` + `globalName`），但没有混淆选项**。因此本包分两层：

1. `tsdown.config.ts` 两组配置：ESM + CJS + `.d.ts`（多入口；ESM/CJS 拆共享 chunk，仅相对引用），
   以及 IIFE（`src/iife.ts` → `dist/walnut-sign-sdk.iife.js`，单文件、压缩、无外部依赖）；
2. `scripts/obfuscate-iife.ts` 用 **javascript-obfuscator 5.4.2**（新增 catalog 条目 + 本包 devDependency，
   不进运行时；与 `vite-plugin-bundle-obfuscator` 传递依赖同版）后处理 IIFE：`compact`、字符串数组
   （base64、阈值 1）、标识符 hex 改名、`simplify`、固定 seed；关闭 `controlFlowFlattening` / `deadCodeInjection` /
   `selfDefending`（体积 / 性能 / 稳定性优先）。产出 `dist/walnut-sign-sdk.min.js`（单行）。
   - 对比 `vite-plugin-bundle-obfuscator`：它是应用构建插件，会给库引入 Vite 配置/生态依赖；这里直接在构建脚本里调底层库更薄。
   - 对比 terser：terser 能做压缩/改名，但字符串数组/控制流混淆弱于 javascript-obfuscator；本包已有 tsdown 压缩，
     后处理选择更聚焦混淆的 javascript-obfuscator。
   - 代价：混淆后体积约为未混淆 IIFE 的 2.5 倍（gzip 约 2 倍）；这是「尽量混淆」的显式取舍，可按需调低
     `stringArrayThreshold` 或关闭字符串数组。

> 具体字节数 / gzip / 行数 / sha256 由 `test:bundle` 写入 `dist/sign-sdk-artifacts.json` 并打印；不在 README 写死（会随构建变化）。

### 产物验证（`scripts/verify-bundle.ts`）

- **无依赖**：ESM/CJS 文本只允许相对 chunk 引用；IIFE 在**没有** `require` / `module` / `exports` / `process` /
  `Buffer` / `fetch` / `TextEncoder` 的 Node `vm` 沙箱里加载（若引外部模块会直接抛错）。
- **单行**：`walnut-sign-sdk.min.js`（与 tsdown 压缩 IIFE）去掉末尾换行后不得含 CR/LF。
- **同向量**：VM IIFE（无 crypto 回退 / 注入 `crypto.subtle` 两条路径）、ESM dist、Node crypto 参考实现三方对比：
  native 会话默认 v1（async / sync；`mode=miniapp` 在 v1 下被忽略）、legacy 五头（async / sync）、
  浏览器单因子、浏览器双因子、`signNativeSession`（v1 + legacy）、`buildNativeSignRaw`、v1 格式化 / 解析。
- **WebCrypto**：VM 注入带计数的 `crypto.subtle`，断言 `importKey` / `sign` 实际成功调用（非只走纯 JS 回退）。
- **混淆**：公开全局名 `WalnutSignSdk` 与公开 API 属性名保留；存在 `_0x…` 改名标识符；内联常量
  `walnut-miniapp` / `walnut-admin-api-sign-v1` 不再明文出现；内部函数名消失；与 tsdown IIFE 字节不同。

## 安全边界与约定

1. **密钥只走端口**：`keyProvider` / 显式 `signKey` 参数由宿主注入；SDK 不缓存、不落盘、不打印 key / raw / signature。
2. **raw 含敏感数据**：请求体（密码 / OTP / token / PII）会进签名原文。`SignedRequest.raw` 只供测试对拍 / 排障打摘要，
   **禁止进日志、上报、持久化**；服务端 SignGuard 同样只打长度与 sha256 摘要。
3. **签名不是服务端信任**：客户端签名只能证明「持有 signKey 的客户端发起了请求」；密钥生命周期、会话绑定、
   时间戳 / nonce / 重放由服务端 `SignGuard` 判定。混淆不提供保密性。
4. **UA 口径**：native / miniapp 用固定 `MINIAPP_SIGN_UA = 'walnut-miniapp'`（服务端 native 通道固定值，**不是**网络 UA）；
   admin 用真实 `navigator.userAgent`。不要混用，否则 raw 不一致。
5. **密钥生命周期留端**：signKey 单飞签发、过期余量（`SIGN_KEY_EXPIRY_SKEW_MS`）、40112 重签、40122 能力拒绝、
   加密存储仍在各端；SDK 不含这些策略（避免把安全边界藏进通用层）。
6. **admin 兼容**：`aesKey` 为空时 admin 既有行为是 `X-Sign = ''`；该守卫留在宿主拦截器（SDK 的 `signBrowserSession`
   按传入 key 计算，不替宿主决定是否发请求）。双因子 `sessionKey` 为空串时走单因子（与 admin `if (sessionKey)` 一致）。
7. **CORS 契约 / 兼容窗口**：v1 不再新增头名；旧 `X-Sign-Mode` / `X-Sign-Key-Id` 常量与 allowHeader 暂留到旧客户端退场
   （sunset 顺序：服务端双解析 → 客户端停发 → 观测归零 → 删解析 / 常量 / CORS）。新增签名头时先改契约常量，再改 SDK。

## 版本与发布

- 本包 `private`，版本号随 `pnpm-workspace.yaml` 的单一 `versioning.fixed` 组（当前 `0.2.8`）；不单独 bump / 发布。
- 变更意图走 `pnpm change`（scope `@walnut/sign-sdk`）；`CHANGELOG.md` 由发版工具生成。
- `javascript-obfuscator` 仅 devDependency（构建期）；运行时无第三方依赖，`@walnut/utils` / `@walnut/contract`
  在源码层声明、在 dist 内联。

## 已知限制与后续

- **没有 axios / fetch / wx 适配器**：本包只产出 headers / 签名结果；请求挂载、拦截器、重试标记仍在各端（`@walnut/http` 是机制层）。
- **旧五头格式处于兼容窗口**：`buildNativeSignHeadersLegacy*` / `format: 'legacy'` / `signNativeSession({format:'legacy'})`
  只给旧客户端 / 迁移测试用；等服务端 legacy 分支下线时一并移除（旧 `X-Sign-Mode` / `X-Sign-Key-Id` 常量同批删）。
- **admin 只统一了纯签名原语**：请求加密 / 解密 / RSA 握手 / 拦截器未迁移（避免回归）；`signBrowserSession` / 端口版已可用，
  后续可把整个 `axiosReqInterceptorBuildSign` 切过来。`aesKey` 缺失降级仍留宿主。
- **signKey 单飞与存储未下沉**：miniapp / mobile 仍各自 `ensureSignKey`；后续认证 SDK 可把「签发单飞 + 缓存」作为端口编排，
  但不应把具体存储实现放进本包。
- **ESM/CJS 为多入口拆共享 chunk**：`dist/*.js` / `*.cjs` 之间是相对引用（无外部包依赖）；单文件分发请用 IIFE / `.min.js`。
- **IIFE 与外部包的兼容**：目标是现代浏览器 / 小程序 JS 引擎；`target: 'es2018'`。老旧 WebView 若不支持 `??` 等语法
  需由宿主转译；`globalThis` 在极旧环境需 polyfill。
- **跨 realm 对象**：见 IIFE 小节（`objectToPaths` 的 plain-object 判定是 realm 本地 `Object.prototype`）。
- **非安全上下文**：`crypto.subtle` 缺失时走纯 JS HMAC（结果一致、性能较低）；这是移动端 live reload 等场景的必需回退。
- **浏览器 `crypto.subtle` 依赖**：`deriveAdminSignKey` 为纯 JS，无 WebCrypto 也可用；`signHmacSha256Hex` 会自动回退。
- **CORS 修复合并**：本分支在 `RequestHeaders` 加常量并由 allowlist 自动派生；若主树 `cors-fix-2` 采用显式 allowlist 修改，
  合并时保留契约常量并把显式列表对齐（避免重复 / 漏项）。
- **后续端点替换路径**：
  - mobile：`sign.ts` 现为 re-export shim，可直接改为调用方 import SDK；`hmac-sha256.ts` shim 可删。
  - miniapp：`wechat-sign.ts` 的 `ensureSignKey` 可进一步抽到认证 SDK；`buildMiniAppSign*` 已是薄适配。
  - admin：`axiosReqInterceptorBuildSign` 切到 `signBrowserSession`（保留空 key 守卫）；拦截器其余不动。
  - 日志 / 风控：复用 `createRequestSigner`（`keyProvider` / `signer` / `buildRaw` 端口），不要复制 HMAC / raw 逻辑。

## 相关

- [ADR 0026 签名原文跨端统一](../../../../apps/docs/src/zh-CN/content/adr/0026-shared-sign-raw-across-frontend-and-backend.md)
- [ADR 0051 客户端 SDK 下沉边界（Implementation Progress）](../../../../apps/docs/src/zh-CN/content/adr/0051-client-sdk-auth-and-logging-boundaries.md)
- [共享能力 · 请求签名 SDK（文档站）](../../../../apps/docs/src/zh-CN/content/shared/sign.md)
- [四端客户端 JSSDK 路线图](../../../../apps/docs/src/zh-CN/content/roadmap/client-sdk.md)
- [SDK 目录组容器](../README.md)
- [服务端 SignGuard](../../../../apps/server/libs/guards/src/guards/sign.guard.ts) ｜ [契约 RequestHeaders](../../contract/src/http.ts)
- [签名原文真源](../../utils-core/src/sign-raw.ts) ｜ [HTTP 机制层](../../http/README.md)
