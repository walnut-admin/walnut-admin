# `@walnut/sign-sdk`

> 请求 / 响应签名**协议 SDK**（`packages/platform-any/sdk/sign` → `@walnut/sign-sdk`，`0.3.2`，private，
> 随仓库单一 fixed 组发版）。**只做签名协议**：canonical / envelope / header / key schedule / HMAC 比对；
> 不读存储、不发 HTTP、不持有密钥生命周期、不决定「要不要签」。
>
> **Round14（2026-12-21）现状：请求签 + 响应签 v3-only**：
>
> - 密码学原语（SHA-256 / HMAC-SHA256 / HKDF-SHA256 / base64 / `exportKey`）已迁到 **`@walnut/crypto-sdk`**（单一真源）；
> - 本包收敛为两个子路径 **`/protocol` `/response`** + 根协议 barrel；**v2 请求签 `/request`（`signBrowserSessionV2` /
>   `prepareSignV2Request` / `deriveSignV2RequestKey` 等）已删除**；v1 / native / request-signer /
>   v1 browser-session / 旧 `sign-raw` `nonce` `hmac` 子路径**全部删除（无兼容层）**；
> - **请求签唯一协议 = v3（已登录 sk1）+ v3-pre（未登录 / MFA-pending admin·desktop pk1）**；`SIGN_V3_MODE` 已删除。
>   **响应签唯一协议 = `resp-v3`**（`v3.<e-kid>.<64hex>`，无 v2 信封 / v2 raw / accept 模式开关）；`/protocol` 的 v2 canonical helper 只服务 v3 请求的 wire body 归一 / 历史协议常量。
> - 单测 **5 files / 94 tests**；`build`（tsdown → obfuscate → verify-bundle）与 `test:bundle` 通过。

## 1. 子路径与职责

| 子路径                      | 源文件               | 职责                                                                                                                                                                                                                                                                                                                                              |
| --------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@walnut/sign-sdk`          | `src/index.ts`       | 公共协议类型 / 协议入口（= `./protocol` 公开面）；**不导出** legacy / `exportKey` / HMAC / HKDF                                                                                                                                                                                                                                                   |
| `@walnut/sign-sdk/protocol` | `src/protocol.ts`    | 共享协议纯函数：v3 canonical / envelope / `prepareSignV3Request` / session-key PoP；v3-pre / `pk1-` / pre-auth PoP；v2 canonical / epoch / envelope（经 `v2-protocol.ts` 零逻辑转发 `@walnut/utils/sign-raw`，不复制）；`MINIAPP_SIGN_UA`、`generateNonce` / `generateSignNonce`、`normalizeRequestTarget`、`readSignHeader`                      |
| `@walnut/sign-sdk/response` | `src/response.ts`    | 响应签纯协议（**v3-only**）：`deriveSignV2ResponseKey`（kResp，域名字）/ `deriveResponseSignDeviceKey`（kRespDevice）、`buildResponseSignRawV3`（委托 contract）、`parseResponseSignHeader`（只接受 `v3.<e-kid>.<64hex>`）、epoch / kid、`generateResponseSignNonce`、`sha256HexOfText`、`responseSignHmacHex` / `responseSignHmacMatches` + 常量 |
| `src/v2-protocol.ts`        | 内部（不导出子路径） | v2 helper 唯一转发层 → `@walnut/utils/sign-raw`（单真源；显式重声明类型让 dist `.d.ts` 自包含）                                                                                                                                                                                                                                                   |
| `src/types.ts`              | 内部                 | 公共类型：`SignableRequest` / `SignatureContext` / `SignedRequest` / `Signer`                                                                                                                                                                                                                                                                     |

原语归属（`@walnut/crypto-sdk`，根入口，无 noble / P-256）：`sha256Bytes`、`hmacSha256Bytes`、`hmacSha256Hex`、
`signHmacSha256Hex`（WebCrypto 优先 + 纯 JS 回退）、`hkdfSha256`、`utf8Bytes`、`base64ToBytesFlexible`、
`bytesToBase64Url`、`generateExportKey` / `isExportKey` / `deriveExportKeySubkey` / `EXPORT_KEY_*`。
P-256 仍是 `@walnut/crypto-sdk/p256` / `/p256-purejs` 子路径，签名 SDK 不引用。

## 2. 协议口径（v2 / v3 / v3-pre）

- **v2 请求签已删除（Round14）**：`X-Sign-Version` 只接受 `3`；无 v2 signer / 40129 fallback。`/protocol` 的
  `buildSignV2Raw` / `formatSignV2Envelope` / epoch helper 仍保留（v3 请求的 wire body 归一 / 历史 canonical 同源）。
- **响应签 v3-only（Round14 task-155）**：`X-Response-Sign: v3.<e-kid>.<64hex>`（`kid` 恒 `e<epoch>`，不是 sk1/pk1 kid）；
  raw = `resp-v3\n<len>:METHOD\n<len>:path\n<len>:nonce\n<len>:status\n64:<bodySha256Hex>\n`（**METHOD + 归一化业务 path 绑定**，不绑 query）；
  `kResp = HKDF(SHA256(base64(sessionKey)), UTF8(aesKey), "walnut-reqsign-v2:resp:<epoch>")`；
  设备绑定 `kRespDevice = HKDF(SHA256(UTF8(aesKey)), UTF8(aesKey), "walnut-reqsign-v2:anon:resp:<epoch>")`（info 中 `reqsign-v2` 是历史域名字，非协议版本）；
  `resp-v3` raw 真源在 `@walnut/contract/response-sign`（client / server 共用）；白名单也在 contract；
  **v2 信封 / `resp-v2` raw / `RESPONSE_SIGN_VERSION` / `RESPONSE_SIGN_RAW_PREFIX` 已删除**；收到 v2 头 → `malformed` fail-closed；
  验签编排（失败原因 / 重试策略）在 `@walnut/request`，没有 off / prefer / required 模式参数。
- **v3**：`X-Sign: v3.<sk1-kid>.<base64url(64B r||s)>`，canonical 首行 `v3` + 11 字段（含 `sid`）；session-key PoP
  `walnut-session-key-pop-v1`（12 字段）。**v3-pre**：`pk1-` kid + `deviceId` 代 `sid`；pre-auth PoP
  `walnut-preauth-key-pop-v1`（9 字段）。常量真源在 `@walnut/contract/sign-v3`；验签 ECDSA 走
  `@walnut/crypto-sdk/p256` + `@walnut/session-key-sdk`，本包只产 canonical / envelope。

## 3. 快速使用

```ts
import { MINIAPP_SIGN_UA } from '@walnut/sign-sdk/protocol'
// v3 请求签：调用方持有 P-256 私钥（admin/miniapp/mobile 的 session-key 层）→
// prepareSignV3Request / buildSignV3RequestHeaders（v3-pre 用 prepareSignV3PreRequest / buildSignV3PreRequestHeaders）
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
  buildResponseSignRawV3,
  responseSignHmacMatches,
} from '@walnut/sign-sdk/response'
```

> 没有 active sk1 且不可登记（未登录 / MFA-pending）时走 pk1 的 v3-pre（admin/desktop）；native 无 sk1 时
> 空头（仅 SignFree / MFAFree 端点）。**不再发** v2 或旧 v1 wire。

## 4. 已删除的 legacy（无兼容层）

- `native-session.ts`（native v1 头 / `X-Sign-Mode` / `X-Sign-Key-Id` / legacy 五头 / `signNativeSession` 等）
- `request-signer.ts`（`buildRequestRaw` / `createRequestSigner`，v1 扁平化 raw）
- `browser-session.ts`（v1 `buildBrowserSignHeaders` / `signBrowserSession` / `createBrowserSessionSigner`）
- `kdf.ts` 的 v1 `deriveAdminSignKey` / `DEFAULT_BROWSER_SIGN_HKDF_INFO`；`sign-raw.ts` 的 `buildSignRaw` / `normalizeSignBody`；
  `nonce.ts` 独立子路径（函数并入 `/protocol`）；`hmac-sha256.ts`、`export-key.ts`（迁 crypto-sdk）
- `@walnut/utils/sign-raw` 的 v1 `buildSignRaw` / `SignRawParts`（Round13 残余清理；e2e 的 `lib/protocol/sign-raw.ts` 只桥接 v2 canonical）
- 旧子路径 `./browser` `./native` `./hmac` `./nonce` `./sign-raw`；`createBrowserSessionSignerV2`、`signV2HmacSha256Hex` 等无消费导出
- **`./request` 子路径 + `src/request.ts`（`prepareSignV2Request` / `signBrowserSessionV2` / `buildBrowserSignHeadersV2` /
  `deriveSignV2RequestKey` / `deriveSignV2AnonymousRequestKey` / `readSignV2Header`）**：Round14 请求签 v3-only 时删除
  （exports / tsdown entry / IIFE / verify-bundle / README 同步）；`@walnut/sign-sdk/protocol` 的 v2 canonical helper 保留给响应签。
- 端侧同步删除：admin 空 aesKey 旧 3 头 wire；miniapp `buildMiniAppSignRaw` / v1 常量 / hkdf 默认 fallback / `utils/hmac-sha256.ts`；
  mobile `computeBrowserSignature` / `deriveBrowserSignKeyWebCrypto` / `MOBILE_BROWSER_SIGN_UA` / `runtime.signRaw` / `utils/hmac-sha256.ts`；
  `@walnut/utils/sign-header`（module + export + entry + test）；e2e 与 server v1 由后续任务处理（[四端 SDK 审计](../../../../verification-artifacts/2026-12-21-round12/reports/sdk-four-end-audit.md)）。

## 5. 构建 / 验证

```bash
pnpm --filter @walnut/sign-sdk test        # 5 files / 94 tests（response / protocol-v2 / v3 / v3-pre / nonce）
pnpm --filter @walnut/sign-sdk build       # tsdown（3 入口 + IIFE）→ obfuscate → verify-bundle
pnpm --filter @walnut/sign-sdk test:bundle # 只重跑产物验证（需 dist 已存在）
pnpm --filter @walnut/sign-sdk types:check
pnpm --filter @walnut/sign-sdk lint
```

`verify-bundle.ts` 只验证 **v2 / v3 / v3-pre 现状**（旧 v1 断言全部删除）：

- 产物：ESM/CJS（`index` / `protocol` / `response` + shared chunks）+ d.ts + IIFE + 混淆单行 `.min.js`；
  全部只允许相对 chunk，不引用 `@walnut/*` 运行时、不含 noble / P-256 / node-rsa；
- Node exports 解析：根 + `/protocol` + `/response` 的 ESM `import` 与 CJS `require` 均可用；
- VM：无 `crypto` 沙箱走纯 JS 回退；v3 / v3-pre canonical 向量由 VM 纯 JS / VM WebCrypto / ESM protocol 与 Node crypto 独立复算一致
  （v2 请求 HMAC 向量已随 `/request` 删除）；
- 向量：v3 / v3-pre canonical（手动长度前缀）；
  `prepareSignV3Request`（wireBody / ticket / content-type）；envelope 正反；session-key / pre-auth PoP 往返；
  SPKI fingerprint / sk1 / pk1 kid；kResp / kRespDevice / resp-v3 raw / HMAC 比对；envelope 解析（v3 接受、v2 / v1 拒绝）；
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
