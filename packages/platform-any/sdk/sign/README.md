# `@walnut/sign-sdk`

> 请求 / 响应签名**协议 SDK**（`packages/platform-any/sdk/sign` → `@walnut/sign-sdk`，`0.3.2`，private，
> 随仓库单一 fixed 组发版）。**只做签名协议**：canonical / envelope / header / key schedule / HMAC 比对；
> 不读存储、不发 HTTP、不持有密钥生命周期、不决定「要不要签」。
>
> **Round12 C1/C2（2026-12-20）现状**：
>
> - 密码学原语（SHA-256 / HMAC-SHA256 / HKDF-SHA256 / base64 / `exportKey`）已迁到 **`@walnut/crypto-sdk`**（单一真源）；
> - 本包收敛为三个子路径 **`/protocol` `/request` `/response`** + 根协议 barrel；v1 / native / request-signer /
>   v1 browser-session / 旧 `sign-raw` `nonce` `hmac` 子路径**全部删除（无兼容层）**；
> - v2 仍是现行生产协议；v3 / v3-pre 已实现（`SIGN_V3_MODE` 默认 `off`）。v2/v3/v3-pre 字节口径不变。
> - 单测 **6 files / 106 tests**；`build`（tsdown → obfuscate → verify-bundle）与 `test:bundle` 通过。

## 1. 子路径与职责

| 子路径                      | 源文件               | 职责                                                                                                                                                                                                                                                                                                                           |
| --------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@walnut/sign-sdk`          | `src/index.ts`       | 公共协议类型 / 协议入口（= `./protocol` 公开面）；**不导出** legacy / `exportKey` / HMAC / HKDF                                                                                                                                                                                                                                |
| `@walnut/sign-sdk/protocol` | `src/protocol.ts`    | 共享协议纯函数：v3 canonical / envelope / `prepareSignV3Request` / session-key PoP；v3-pre / `pk1-` / pre-auth PoP；v2 canonical / epoch / envelope（经 `v2-protocol.ts` 零逻辑转发 `@walnut/utils/sign-raw`，不复制）；`MINIAPP_SIGN_UA`、`generateNonce` / `generateSignNonce`、`normalizeRequestTarget`、`readSignHeader`   |
| `@walnut/sign-sdk/request`  | `src/request.ts`     | Sign v2 请求签：`prepareSignV2Request`（wireBody / body hash / ticketId）、`deriveSignV2RequestKey` / `deriveSignV2AnonymousRequestKey`、`signBrowserSessionV2`、`buildBrowserSignHeadersV2`、`readSignV2Header` + 类型                                                                                                        |
| `@walnut/sign-sdk/response` | `src/response.ts`    | 响应签纯协议：`deriveSignV2ResponseKey`（kResp）/ `deriveResponseSignDeviceKey`（kRespDevice）、`buildResponseSignRaw`（resp-v2）/ `buildResponseSignRawV3`（委托 contract）、`parseResponseSignHeader`、epoch / kid、`generateResponseSignNonce`、`sha256HexOfText`、`responseSignHmacHex` / `responseSignHmacMatches` + 常量 |
| `src/v2-protocol.ts`        | 内部（不导出子路径） | v2 helper 唯一转发层 → `@walnut/utils/sign-raw`（单真源；显式重声明类型让 dist `.d.ts` 自包含）                                                                                                                                                                                                                                |
| `src/types.ts`              | 内部                 | 公共类型：`SignableRequest` / `SignatureContext` / `SignedRequest` / `Signer`                                                                                                                                                                                                                                                  |

原语归属（`@walnut/crypto-sdk`，根入口，无 noble / P-256）：`sha256Bytes`、`hmacSha256Bytes`、`hmacSha256Hex`、
`signHmacSha256Hex`（WebCrypto 优先 + 纯 JS 回退）、`hkdfSha256`、`utf8Bytes`、`base64ToBytesFlexible`、
`bytesToBase64Url`、`generateExportKey` / `isExportKey` / `deriveExportKeySubkey` / `EXPORT_KEY_*`。
P-256 仍是 `@walnut/crypto-sdk/p256` / `/p256-purejs` 子路径，签名 SDK 不引用。

## 2. 协议口径（v2 / v3 / v3-pre）

- **v2 请求**：`X-Sign-Version: 2` + `X-Sign: v2.<e-epoch>.<hmac64hex>` + `X-Timestamp` + `X-Nonce`；
  canonical = `v2\n` + 10 个 `<utf8长度>:<值>` 字段（METHOD, path, query, contentType, bodySha256Hex, timestamp,
  nonce, kid, ticketId, ua）+ 末尾 LF；body 只以**实际 wire 字节 SHA-256** 出现；`kid = e<floor(ts/12h)>`；
  已登录 `HKDF(SHA256(base64(sessionKey)), UTF8(aesKey), "walnut-reqsign-v2:req:<epoch>")`；匿名 `anon:req` 域。
  canonical / epoch / envelope 真源是 `@walnut/utils/sign-raw`（server SignGuard 同源，ADR 0026）。
- **v2 响应**：`X-Response-Sign: v2.<e-kid>.<64hex>`；raw = `resp-v2\n<len>:nonce\n<len>:status\n<len>:bodySha256Hex\n`；
  `kResp = HKDF(SHA256(base64(sessionKey)), UTF8(aesKey), "walnut-reqsign-v2:resp:<epoch>")`；
  设备绑定 `kRespDevice = HKDF(SHA256(UTF8(aesKey)), UTF8(aesKey), "walnut-reqsign-v2:anon:resp:<epoch>")`；
  `resp-v3` raw 真源在 `@walnut/contract/response-sign`（client / server 共用）；白名单也在 contract；
  验签编排（版本协商 / 失败原因 / 重试策略）在 `@walnut/request`。
- **v3**：`X-Sign: v3.<sk1-kid>.<base64url(64B r||s)>`，canonical 首行 `v3` + 11 字段（含 `sid`）；session-key PoP
  `walnut-session-key-pop-v1`（12 字段）。**v3-pre**：`pk1-` kid + `deviceId` 代 `sid`；pre-auth PoP
  `walnut-preauth-key-pop-v1`（9 字段）。常量真源在 `@walnut/contract/sign-v3`；验签 ECDSA 走
  `@walnut/crypto-sdk/p256` + `@walnut/session-key-sdk`，本包只产 canonical / envelope。

## 3. 快速使用

```ts
import { MINIAPP_SIGN_UA } from '@walnut/sign-sdk/protocol'
// v2 请求签（浏览器 / 小程序 / mobile 注入自己的 HMAC 原语与 UA）
import { signBrowserSessionV2 } from '@walnut/sign-sdk/request'

const result = await signBrowserSessionV2(
  { method: 'POST', path: '/system/user/me', query: 'a=1', body: { x: 1 }, wireBody: '{"x":1}' },
  { aesKey, sessionKey },
  { ua: MINIAPP_SIGN_UA, timestamp, nonce },
)
// result.headers = { X-Sign-Version, X-Sign, X-Timestamp, X-Nonce }
```

```ts
// v3 canonical / envelope（admin session-key-signer / server verifier 共用）
import {
  buildSignV3Raw,
  buildSignV3RequestHeaders,
  prepareSignV3Request,
} from '@walnut/sign-sdk/protocol'

// 响应签纯函数（request 层验签编排用；kResp/raw/HMAC 比对单一真源）
import {
  deriveSignV2ResponseKey,
  buildResponseSignRaw,
  responseSignHmacMatches,
} from '@walnut/sign-sdk/response'
```

> 无 aesKey（未完成设备握手）时调用方必须 fail-closed（admin `signAdminBrowserRequest` 直接抛错），
> **不再发**无版本 3 头旧 wire。

## 4. 已删除的 legacy（无兼容层）

- `native-session.ts`（native v1 头 / `X-Sign-Mode` / `X-Sign-Key-Id` / legacy 五头 / `signNativeSession` 等）
- `request-signer.ts`（`buildRequestRaw` / `createRequestSigner`，v1 扁平化 raw）
- `browser-session.ts`（v1 `buildBrowserSignHeaders` / `signBrowserSession` / `createBrowserSessionSigner`）
- `kdf.ts` 的 v1 `deriveAdminSignKey` / `DEFAULT_BROWSER_SIGN_HKDF_INFO`；`sign-raw.ts` 的 `buildSignRaw` / `normalizeSignBody`；
  `nonce.ts` 独立子路径（函数并入 `/protocol`）；`hmac-sha256.ts`、`export-key.ts`（迁 crypto-sdk）
- `@walnut/utils/sign-raw` 的 v1 `buildSignRaw` / `SignRawParts`（Round13 残余清理；e2e 的 `lib/protocol/sign-raw.ts` 只桥接 v2 canonical）
- 旧子路径 `./browser` `./native` `./hmac` `./nonce` `./sign-raw`；`createBrowserSessionSignerV2`、`signV2HmacSha256Hex` 等无消费导出
- 端侧同步删除：admin 空 aesKey 旧 3 头 wire；miniapp `buildMiniAppSignRaw` / v1 常量 / hkdf 默认 fallback / `utils/hmac-sha256.ts`；
  mobile `computeBrowserSignature` / `deriveBrowserSignKeyWebCrypto` / `MOBILE_BROWSER_SIGN_UA` / `runtime.signRaw` / `utils/hmac-sha256.ts`；
  `@walnut/utils/sign-header`（module + export + entry + test）；e2e 与 server v1 由后续任务处理（[四端 SDK 审计](../../../../verification-artifacts/2026-12-21-round12/reports/sdk-four-end-audit.md)）。

## 5. 构建 / 验证

```bash
pnpm --filter @walnut/sign-sdk test        # 6 files / 106 tests（v2 request / response / protocol-v2 / v3 / v3-pre / nonce）
pnpm --filter @walnut/sign-sdk build       # tsdown（4 入口 + IIFE）→ obfuscate → verify-bundle
pnpm --filter @walnut/sign-sdk test:bundle # 只重跑产物验证（需 dist 已存在）
pnpm --filter @walnut/sign-sdk types:check
pnpm --filter @walnut/sign-sdk lint
```

`verify-bundle.ts` 只验证 **v2 / v3 / v3-pre 现状**（旧 v1 断言全部删除）：

- 产物：ESM/CJS（`index` / `protocol` / `request` / `response` + shared chunks）+ d.ts + IIFE + 混淆单行 `.min.js`；
  全部只允许相对 chunk，不引用 `@walnut/*` 运行时、不含 noble / P-256 / node-rsa；
- Node exports 解析：根 + `/protocol` + `/request` + `/response` 的 ESM `import` 与 CJS `require` 均可用；
- VM：无 `crypto` 沙箱走纯 JS 回退产 v2 请求向量；注入 `crypto.subtle` 时实际走 WebCrypto（importKey / sign 计数）；
  三方（VM 纯 JS / VM WebCrypto / ESM dist）与 Node crypto 独立复算逐字节一致；
- 向量：v2 双因子 / 匿名单因子请求头与 raw；`prepareSignV2Request` ticketId；v3 / v3-pre canonical（手动长度前缀）；
  `prepareSignV3Request`（wireBody / ticket / content-type）；envelope 正反；session-key / pre-auth PoP 往返；
  SPKI fingerprint / sk1 / pk1 kid；kResp / kRespDevice / resp-v2 raw / resp-v3 raw / HMAC 比对；envelope 解析；
- 负向：IIFE 与 ESM 公开对象 / 各 d.ts 不再出现 v1 / native / exportKey / HMAC 原语；v2 前缀拒绝 v3 envelope 等。

产物内联 `@walnut/utils`（sign-raw）、`@walnut/contract` 与 `@walnut/crypto-sdk`；构建不要求先构建依赖
（tsdown alias 直指源码）。主入口 / 主 IIFE 不引入 `@noble/*` 或 P-256 子路径。

## 6. 依赖与边界

- 运行时依赖：`@walnut/contract`、`@walnut/utils`、`@walnut/crypto-sdk`。不读存储 / 网络 / DOM 全局；不 import
  session / auth / request / client；不决定重试 / 清态 / 错误码策略。
- 协议常量真源：header 名 / 版本 / 错误码 / 响应白名单在 `@walnut/contract`；v2 canonical 在 `@walnut/utils/sign-raw`；
  v3 常量在 `@walnut/contract/sign-v3`；`resp-v3` raw + 响应白名单在 `@walnut/contract/response-sign`。
- 构建配置 `tsdown.config.ts`（4 入口 + IIFE）；`vitest.config.ts` 把 workspace 依赖 alias 回 `src`。
- 变更意图走 `pnpm change`（scope `@walnut/sign-sdk`）；`CHANGELOG.md` 由发版工具生成。
