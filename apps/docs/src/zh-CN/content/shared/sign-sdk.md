# <WPageTitle></WPageTitle>

## 介绍

`@walnut/sign-sdk` 是四端客户端 JSSDK 的**请求签名试点**：把原先散在 admin / miniapp / mobile-app 的
「签名原文 → HMAC-SHA256 → 协议头」收口成一份 UI 无关、多端可用的纯 TS 实现。包目录在
`packages/platform-any/sdk/sign`（SDK 目录组容器 `packages/platform-any/sdk/` 的 `sign` 子包；组级规则见
`packages/platform-any/sdk/README.md`），源码直消费 + 双模构建 + 单文件 IIFE / 混淆产物都由包自己的
`tsdown` 配置产出。

它只做**签名内核与协议适配**，不碰密钥生命周期：

- 密钥 / 会话由宿主的 `keyProvider` / 显式参数注入；SDK 不缓存、不落盘、不打印；
- signKey 的单飞签发、加密存储、过期余量、40112 重签、40122 能力拒绝仍在各端；
- admin 的请求体 AES-GCM + RSA-OAEP 加密、响应解密、RSA 握手、cookie 与拦截器不在包内。

设计依据与边界：[ADR 0026](/content/adr/0026-shared-sign-raw-across-frontend-and-backend)（wire 同源）与
[ADR 0051](/content/adr/0051-client-sdk-auth-and-logging-boundaries)（客户端 SDK 下沉边界；
本页对应其「实现进展」里的签名试点）。服务端判定的完整规则仍见 [接口签名安全防护](./sign)。

## 包与导出

| 入口                        | 内容                                                                                                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/sign-sdk`          | 公共 API 桶；`buildSignRaw`、`createRequestSigner`、HMAC / nonce / 两套协议构建器与类型                                                                                                         |
| `@walnut/sign-sdk/native`   | native 会话签名：`buildNativeSignRaw`、`buildNativeSignHeaders`、`buildNativeSignHeadersSync`、`signNativeSession`、`createNativeSessionSigner`、v1 信封常量 / 格式化 / 解析、legacy 五头构造器 |
| `@walnut/sign-sdk/browser`  | admin 形态：`signBrowserSession`、`buildBrowserSignHeaders`、`createBrowserSessionSigner`、`resolveBrowserSignKey`                                                                              |
| `@walnut/sign-sdk/hmac`     | 纯 JS SHA-256 / HMAC-SHA256 与 WebCrypto 优先的 `signHmacSha256Hex`                                                                                                                             |
| `@walnut/sign-sdk/nonce`    | `generateSignNonce`（native）、`generateNonce`（admin）、`isValidSignNonce`                                                                                                                     |
| `@walnut/sign-sdk/sign-raw` | `buildSignRaw` / `splitPathAndQuery` / `stripApiPrefix`（委托 `@walnut/utils/sign-raw`）与 `normalizeSignBody` / `normalizeRequestTarget`                                                       |

`exports` 同时给 `source` / `types`（指向 `src`）与 `import` / `require`（指向 `dist`）：命中 `source` 条件的
Vite 配置（如小程序的 `weapp-vite`）直接编译源码；其余消费走 `dist`（首次测试 / 构建前先构建本包）。
包自己的单测与构建对 `@walnut/utils` / `@walnut/contract` 用源码 alias，不要求先构建它们。

## 两套协议

> **2026-12-19 Round6 现状**：miniapp / mobile 已切到 browser-style（登录后设备 RSA + PoP + `/aes-key`，与 admin 同一 `browser-session` / 双因子 HKDF 口径）；
> 下文「native 会话签名 / `X-Sign: v1.<kid>.<hmac>`」构造器仅保留为兼容 / 历史测试入口；服务端已对旧 `v1.<kid>.<hmac>` 统一 40112、`/sign/miniapp/key` 恒 40122。
> **v2 已实施（Round7，2026-12-20，收口 `b6c56772`）**：`@walnut/sign-sdk` 新增 `sign-v2.ts` —— `signBrowserSessionV2`、`buildBrowserSignHeadersV2`、`createBrowserSessionSignerV2`、`prepareSignV2Request`、`deriveSignV2{Request,AnonymousRequest,Response,Key}`、`readSignV2Header`；canonical 10 字段含 **UA** / `ticketId`、wire body SHA-256、`kid=e<epoch>` 12h、`walnut-reqsign-v2:{req,anon:req,resp,ticket}:<epoch>`。见下文「Sign v2」与 [Round7 实现摘要](../monorepo/round7-signing-hardening.md)；**旧 v1 / native 原语仍保留**（verify-bundle 自洽 / 负向测试）。
> 四端封装架构 + Sign v2 / ticket / 响应签时序见 [四端 SDK 架构与 Sign v2 数据流](../plans/request-signing-architecture.md)（已按实现更新）；
> 长期路线（per-session 非对称 / DPoP / RFC 9421 / mTLS / 开源自托管 / R1b）见 [P1/P2 与长期路线](../plans/request-signing-p1-p2-longterm-plan.md)、
> [DPoP 计划](../plans/dpop-rfc9449-adoption-plan.md)、[RFC 9421 迁移计划](../plans/rfc9421-http-message-signatures-migration-plan.md)。**均未实施**。

### 1. native 会话签名（miniapp / mobile-app）

```text
raw     = METHOD|业务path?query|扁平 body 排序串|timestamp=…|nonce=…|ua=walnut-miniapp
hmac    = hex(HMAC-SHA256(raw, signKey))
X-Sign  = v1.<kid>.<hmac>      （kid = signKeyId；v1 信封，解析与常量在 @walnut/utils/sign-header）
headers = X-Sign / X-Nonce（32 hex）/ X-Timestamp（epoch ms，±5 分钟）
```

- path 用业务路由（不含 `/api/v1`，baseURL 不参与签名）；query 原文不重新编码；
- body 为字符串时先按 JSON 解析（与服务端 `express.json()` 对齐）；
- `path` 自带 query 与显式 `query` 按 `&` 合并（mobile fetch-client 先 `splitPathAndQuery` 再传的场景）；
- 同步入口 `buildNativeSignHeadersSync` 用纯 JS HMAC（小程序 axios 拦截器需要同步）；异步入口
  `buildNativeSignHeaders` 优先 WebCrypto、缺失 / 抛错时回落纯 JS；两者结果逐字节一致。
- 默认**最小三头**：`X-Sign` / `X-Nonce` / `X-Timestamp`；不再发送 `X-Sign-Mode` 与 `X-Sign-Key-Id`
  （`kid` 折叠进 `X-Sign`）。`kid` 只允许 `[A-Za-z0-9_-]{1,64}`（`.` 是段分隔符；非法直接 `RangeError`）；
  `hmac` 必须 64 位 hex（规范小写，服务端读取兼容大写）。
- **兼容窗口**：旧客户端仍可发 `X-Sign = 64 hex` + `X-Sign-Key-Id`（`X-Sign-Mode: native|miniapp` 可选）；
  服务端先看 `X-Sign` 是否以 `v1.` 开头，两种格式都校验 kid 记录绑定 / 过期与 HMAC。旧 5 头构造器
  `buildNativeSignHeadersLegacy*` / `signNativeSession({ format: 'legacy' })` 仅给迁移测试用。

### 2. 浏览器 admin 形态（AES key + sessionKey）

```text
raw       = METHOD|path?query|扁平 body 排序串|timestamp=…|nonce=…|ua=<navigator.userAgent>
未登录    X-Sign = HMAC-SHA256(raw, aesKey)
已登录    X-Sign = HMAC-SHA256(raw, HKDF-SHA256(SHA256(sessionKey), aesKey, hkdfInfo))
headers   = X-Sign / X-Nonce（16 字节随机 hex）/ X-Timestamp
```

`deriveAdminSignKey` 与服务端 `AuthSessionService.deriveApiSignKey` 对齐（`sessionKey` Base64 解码 →
SHA-256 → HKDF，salt = `aesKey` UTF-8，info = 服务端下发值）。`sessionKey` 为空时走单因子，与 admin
现行 `if (sessionKey)` 一致；`aesKey` 缺失时 admin 现行返回空 `X-Sign` 的降级守卫仍留在宿主拦截器。

### 3. Sign v2（Round7 已实现；四端所有签名请求）

```text
headers   = X-Sign-Version: 2 / X-Sign: v2.<kid>.<hmac64hex> / X-Timestamp / X-Nonce(32 hex) / 可选 X-Sign-Ticket
canonical = "v2\n" + 10 个长度前缀字段：METHOD, path, query, content-type, bodySha256Hex, timestamp, nonce, kid, ticketId, ua
kReq(双因子) = HKDF-SHA256(ikm=SHA256(base64decode(sessionKey)), salt=UTF8(aesKey), info="walnut-reqsign-v2:req:<epoch>", 32)
kReq(匿名)   = HKDF-SHA256(ikm=SHA256(UTF8(aesKey)),        salt=UTF8(aesKey), info="walnut-reqsign-v2:anon:req:<epoch>", 32)
kResp        = HKDF-SHA256(同双因子 ikm/salt, info="walnut-reqsign-v2:resp:<epoch>", 32)
```

- `buildSignV2Raw` 真源在 `@walnut/utils/sign-raw`，SDK 与 server 同源；`content-type` 归一（小写 media type、去参数；无 body 为空串）；
  body 只以**实际 wire 字节 SHA-256** 出现（不再扁平化，修 `P2-5`）；`ticketId` 取 `X-Sign-Ticket` 原值；**UA 保留**（admin / desktop 真实 UA；miniapp / mobile 固定 `walnut-miniapp`）。
- 四端所有签名请求发 v2（含 pre-auth 匿名单因子）；`exportKey` 不参与；**Round8 起默认 `SIGN_V2_MODE=required`**（v1 sunset；`dual` / `observe` / `off` 仅显式回滚 / 兼容测试开关，由服务端决定放行）；40112 / 40113 自愈沿用 request 的 sign 预算。
- 响应验签所需的 `kResp` / raw 在 `@walnut/request` 的 `response-sign.ts`（server helper 同公式）；`sign-sdk` 只提供 `deriveSignV2ResponseKey` 原语。
- 旧 `buildSignRaw` / `buildNativeSignHeaders` / v1 信封原语仍在（兼容常量、负向测试与 verify-bundle），运行时四端不再调用旧 native 签名。

## 多端接入

### native 端（mobile-app / miniapp）

```ts
import { buildNativeSignHeaders, buildNativeSignHeadersSync } from '@walnut/sign-sdk/native'

const headers = await buildNativeSignHeaders({
  method: 'POST',
  path: '/auth/wechat/phone',
  body: { phoneCode: 'p1' },
  signKey: credentials.signKey,
  signKeyId: credentials.signKeyId,
  ua: 'walnut-miniapp',
})

const syncHeaders = buildNativeSignHeadersSync({
  method: 'POST',
  path: '/auth/wechat/status',
  body: { a: 1, b: '中文' },
  signKey: credentials.signKey,
  signKeyId: credentials.signKeyId,
})
```

mobile-app 的浏览器式签名在 `apps/mobile-app/src/crypto/sign-engine.ts`（`http/fetch-client.ts` 调用），
miniapp 的浏览器式签名在 `apps/miniapp/src/api/browser-sign.ts`，设备 RSA/握手在 `apps/miniapp/src/api/sign-handshake.ts`；
Round7 已删除两端旧 signKey 兼容入口（`http/sign.ts` / `wechat-sign.ts`）。两端不再维护重复 HMAC 实现，统一走 SDK。

### 浏览器 / admin

```ts
import { signBrowserSession } from '@walnut/sign-sdk/browser'

const { headers, factor } = await signBrowserSession(
  { method: 'POST', path: '/system/user/me', query: 'b=2&a=1', body: form },
  { aesKey, sessionKey, hkdfInfo }, // 由宿主从现有 sign store 取；SDK 不读存储
  { ua: navigator.userAgent },
)
```

admin 的 `app-security.ts` 已把纯签名原语切到 SDK（`buildSignRaw` / `signHmacSha256Hex` /
`deriveAdminSignKey`）；加密、RSA、拦截器与 `getSignAesKey` 单飞保持原样。后续可把
`axiosReqInterceptorBuildSign` 整体切到 `signBrowserSession`（保留无 aesKey 时的空签名守卫）。

### 单文件 IIFE（外部端 / 无构建环境）

```html
<script src="/static/walnut-sign-sdk.min.js"></script>
<script>
  const sdk = globalThis.WalnutSignSdk
  sdk.buildNativeSignHeaders({
    method: 'GET',
    path: '/auth/permissions',
    signKey: 'sign-key-from-server',
    signKeyId: 'kid-1',
  })
</script>
```

`dist/walnut-sign-sdk.min.js` 为单行、无外部 `import` / `require` 的压缩混淆产物，全局名 `WalnutSignSdk`
同时由 tsdown `globalName` 与 `src/iife.ts` 写入 `globalThis`；`dist/walnut-sign-sdk.iife.js` 是 tsdown 直接产出的
单文件压缩 IIFE（未混淆），可用于排障对比。混淆只提高逆向成本，不是安全边界。

## 构建与验证

```bash
pnpm --filter @walnut/sign-sdk build        # tsdown → obfuscate-iife → verify-bundle
pnpm --filter @walnut/sign-sdk test         # 包级单测（RFC 4231 / 协议固定向量 / 端口 / admin 对拍）
pnpm --filter @walnut/sign-sdk test:bundle  # 只重跑产物验证
```

构建选型：**tsdown 0.23.7**（Rolldown；与 `@walnut/utils` / `@walnut/contract` 同款）一次配置产出 ESM、CJS、
`.d.ts` 与 IIFE（`format: 'iife'` + `globalName`），并内联 `@walnut/utils` / `@walnut/contract`（dist 无外部依赖）。
tsdown 本身不做混淆，所以 IIFE 再由 **javascript-obfuscator** 后处理（字符串数组 + hex 标识符改名 + 固定 seed，
关闭控制流扁平化 / 死代码注入以控体积与性能）；对比 `vite-plugin-bundle-obfuscator`（应用级 Vite 插件，库场景过重）
与 terser（压缩强、字符串混淆弱），选直接后处理。具体对比与取舍见包 README。

`packages/platform-any/sdk/sign/scripts/verify-bundle.ts` 在 Node `vm` 里加载 IIFE（沙箱无 `require` / `module` / `process` / `Buffer`），
断言：单行、无外部依赖、`WalnutSignSdk` 可调用；VM（无 crypto 回退与注入 `crypto.subtle` 两条路径）、
ESM dist 与 Node crypto 参考实现三方同向量一致（默认 v1 三头 / legacy 五头 / 浏览器单双因子 / v1 格式化解析）；
公开 API 名保留、内部标识符与内联常量已混淆。
构建读数写入 gitignored 的 `dist/sign-sdk-artifacts.json`。

## CORS 与契约头

新格式 `X-Sign: v1.<kid>.<hmac>` 只使用既有 `X-Sign` 头，**不新增请求头名**。
旧头 `X-Sign-Mode` / `X-Sign-Key-Id` 仍留在 `@walnut/contract/http` 的 `RequestHeaders`
（`SIGN_MODE` / `SIGN_KEY_ID`）与 CORS `allowHeader` 中 —— 旧客户端在兼容窗口内仍发送它们，
先删常量会让 preflight 失败：

- `middleware.config.ts` 的 allowlist 仍自动带出旧的 `X-Sign-Mode` / `X-Sign-Key-Id`（兼容旧客户端 preflight），无需 middleware 手抄；
- SDK 的 `NATIVE_SIGN_MODE_HEADER` / `NATIVE_SIGN_KEY_ID_HEADER` 仍取自契约常量（仅 legacy 构造器与兼容导出使用）；
- `middleware.config.spec.ts` 与 SDK 单测各有一条断言守住；
- 新增签名头时的顺序：先加 `RequestHeaders`，再改 SDK 常量与 allowlist（禁止在 middleware 另写一份字面量）。
- **sunset**：等最低支持客户端版本都已停发旧头、线上旧格式流量归零后，才删服务端 legacy 解析、`SIGN_MODE` /
  `SIGN_KEY_ID` 常量与 CORS 头。客户端停发与 CORS 删头必须分两个发布窗口（否则旧客户端预检失败）。

若与 `cors-fix-2` 的显式 allowlist 修改重叠，合并时以 `RequestHeaders` 为唯一真源对齐。

## 安全边界

- **密钥只走端口**：`keyProvider` 每次签名按请求解析，SDK 不缓存、不打印、不持久化；
- **raw 含敏感数据**：请求体（密码 / OTP / PII）会进原文；`SignedRequest.raw` 禁止写日志 / 上报，排障只打摘要
  （服务端 `SignGuard` 同样只打长度与 sha256 摘要）；
- **客户端签名不是信任根**：时间戳窗口、nonce 一次性、AES key 缓存、会话绑定与重放判定都在服务端；
- **UA 口径固定**：native 用 `walnut-miniapp`（不是网络 UA），admin 用真实 UA；不要混用；
- **混淆不提供保密性**：密钥与签名在客户端仍可被观察，SDK 不把安全边界藏进大接口。

## 已知限制与后续

- 不提供 axios / fetch / wx 适配器：请求挂载、拦截器、重试标记留各端（`@walnut/http` 负责机制层）；
- admin 只统一了纯签名原语，请求加密 / 解密 / RSA 握手未迁移（避免回归）；
- signKey 单飞与存储仍在各端；后续认证 SDK 可把「签发单飞 + 缓存」做成端口编排，但不把存储实现放进本包；
- ESM / CJS 为多入口拆共享 chunk（仅相对引用，无外部包依赖）；单文件分发用 IIFE / `.min.js`；
- IIFE 目标 `es2018`，极旧 WebView 需宿主转译；`globalThis` 需 polyfill；
- 跨 realm 传入普通对象时 `isPlainObject` 判定会失效（`objectToPaths` 比较 realm 本地 `Object.prototype`），
  请在调用方同 realm 构造或 JSON 往返；
- 混淆产物体积约为未混淆 IIFE 的 2.5 倍（gzip 约 2 倍），可按需调低字符串数组阈值。

## 相关链接

- [Round7 实现摘要](../monorepo/round7-signing-hardening.md) · [请求签名加固与 Sign v2 简化目标计划](../plans/request-signing-hardening-plan.md) · [ADR 0054（Accepted）](../adr/0054-request-signing-hardening-v2-and-device-proof.md) —— **v2 / ticket / 响应签名 / R2-B 已实施**；P1/P2 未实施
- [接口签名安全防护](./sign) — 服务端 RSA + AES + HMAC / 双因子规则与流程图
- [共享能力总览](./index)
- [ADR 0026 签名原文跨端统一](/content/adr/0026-shared-sign-raw-across-frontend-and-backend)
- [ADR 0051 客户端 SDK 下沉边界](/content/adr/0051-client-sdk-auth-and-logging-boundaries)（含 Implementation Progress）
- [四端客户端 JSSDK 路线图](/content/roadmap/client-sdk)
- 包 README：`packages/platform-any/sdk/sign/README.md` ｜ [SDK 目录组容器](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-any/sdk/README.md)
