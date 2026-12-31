# `@walnut/crypto-sdk`

> **无状态密码学机制 SDK**（`packages/platform-any/sdk/crypto` → `@walnut/crypto-sdk`，`0.3.2`，private，随仓库单一 fixed 组发版）。
> 2026-12-19 Round3 经用户批准作为 SDK 准入例外落地；**Round12 收尾起三套端（Web+Desktop、miniapp、mobile）均已直接消费**（device / session-key / sign / storage / auth / request 共用原语与 `exportKey` helper）。仍**先做内部 core**，不承诺对外稳定公共 API。
>
> 它只回答「怎么算」：AES-256-GCM / RSA-OAEP-SHA256 / **ES256（P-256）** 原语、字节 / base64 编码、v1 字段信封编解码、
> 混合信封的 `seal` / `open`、单步握手命令、typed errors、KAT。RSA 另有 **WebCrypto 优先的 `RsaProvider`** 与
> **显式 `@walnut/crypto-sdk/rsa-purejs` 纯 JS 兜底子路径**（node-rsa，端侧注入、主入口不自动加载）。
> **Round12 C1（2026-12-20）起还拥有**：SHA-256 / HMAC-SHA256（WebCrypto 优先 + 纯 JS 回退）/ HKDF-SHA256 /
> 纯 JS UTF-8 / 宽松 base64url 解码 / `exportKey` 生成与子密钥派生（自 sign-sdk 迁入，单一真源；主入口仍无 noble）。
> P-256 有 **`@walnut/crypto-sdk/p256`（WebCrypto，Node 24 亦可用）** 与 **`@walnut/crypto-sdk/p256-purejs`（noble 纯 JS）**
> 两个显式子路径，主入口 / 主 IIFE 不引用它们（见 §2.7）。
> **不读存储、不发 HTTP、不做重试 / 降级 / force、不认识业务码和端点、不 import admin / store / IDB / DOM / wx / Capacitor。**

## 1. 边界（先看这一节）

| 关注点                                                                      | `@walnut/crypto-sdk`（本包）                                              | 谁拥有                                                     |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------- |
| AES-GCM / 编码 / CSPRNG                                                     | **拥有**（WebCrypto 封装；AES 无纯 JS 回退）                              | 本包                                                       |
| RSA-OAEP-SHA256 / RSA-PSS-SHA256 / keygen / PEM                             | **拥有**：`RsaProvider`（WebCrypto 优先）；`/rsa-purejs` 为显式纯 JS 兜底 | 本包                                                       |
| P-256 / ES256 原语、SPKI 严格解析、`fp`/`kid`、raw `r\|\|s` 签名            | **拥有**：`/p256`（WebCrypto）/ `/p256-purejs`（noble，显式）             | 本包                                                       |
| v1 请求 / 响应信封 wire 编解码、60B `key\|iv\|tag` blob                     | **拥有**（逐字节兼容现有 admin / 服务端）                                 | 本包                                                       |
| `seal` / `open`、wrap / unwrap、RSA keypair 生成与 PEM 导入导出             | **拥有**（单步、显式、无状态）                                            | 本包                                                       |
| 哪些字段 / 端点要加密、何时加密（签名之前）                                 | 不做                                                                      | `@walnut/request` + admin adapter                          |
| 40011 / 40012 / 40112 / 40113 / 40119、重试预算、重放、force、自愈          | **不认识、不内置**                                                        | `@walnut/request` + admin（`sign-aes-key-recovery.ts` 等） |
| 密钥持久化、IDB、keyring、rotation、`extractable` 迁移                      | 不做（`CryptoKey` 由调用方持有）                                          | storage-sdk / 平台 adapter                                 |
| SHA-256 / HMAC-SHA256 / HKDF-SHA256 / 纯 JS UTF-8 / base64url / `exportKey` | **拥有**（无状态原语；WebCrypto 优先 + 纯 JS 回退）                       | 本包                                                       |
| 签名原文 / 签名头 / key schedule / v2 / v3 canonical / 响应签协议           | 不做（原语由本包提供）                                                    | `@walnut/sign-sdk`（`/protocol` `/request` `/response`）   |
| 40119 step-up / UI / 路由 / 日志脱敏                                        | 不做                                                                      | admin / request / UI                                       |
| 40119 之外的业务错误码、HTTP、日志                                          | **无**（连 `console` 都没有）                                             | 调用方                                                     |

红线由 `src/red-line.test.ts` 静态扫描守：只允许 relative import 与 `@walnut/contract/crypto-wire`；
例外只有显式纯 JS 子路径：`src/rsa-purejs.ts` 的 `node-rsa`、`src/p256-purejs.ts` 的 `@noble/curves/*`、
`src/p256-common.ts` + `src/p256-purejs.ts` 的 `@noble/hashes/sha2.js`（`index.ts` / `iife.ts` / `rsa-provider.ts` / `p256.ts` 不得引用它们）。
仍禁止 DOM / wx / Capacitor / Node 运行时 / 存储 / HTTP / UI 全局，禁止业务码 / 端点 / `ResponseDecryptError` / `retry` / `force`。
`dependencies` 只有 `@walnut/contract`、catalog 钉版的 `node-rsa`（仅 RSA fallback 子路径）与 `@noble/curves` / `@noble/hashes`（仅 P-256 子路径）。
`package.json` 的 `walnut.platform = any`、`walnut.type = sdk`。

**安全边界不夸大**：本包是字段级补充机密性的机制层，不是全量加密、不是用户认证、不防 XSS / 主动 MITM / 重放 / 回滚；
真正的边界仍是 TLS + CSP / 依赖治理 + 服务端撤销 + OS 密钥库。**AES-GCM / v1 主入口没有纯 JS 回退**；RSA / P-256 的纯 JS
兜底只在 `@walnut/crypto-sdk/rsa-purejs` / `@walnut/crypto-sdk/p256-purejs` 子路径显式启用（§2.6 / §2.7），
主入口与 `CryptoProvider` 旧接口仍是 WebCrypto-only。v1 **没有 AAD 参数**；`aesGcmEncrypt` 的 AAD 只供新调用方
（如 storage v2）使用，不会进入 v1 信封。密钥 / 明文 / 密文 / 信封 / PEM 不进入错误信息与日志。

## 2. 公开 API（`src/index.ts` 显式导出，无 `export *`）

### 2.1 编码 / 字节（`encoding.ts`）

- `utf8ToBytes(text)` / `bytesToUtf8(bytes)`
- `utf8Bytes(text)`：**纯 JS** UTF-8 编码（不依赖 `TextEncoder`；miniapp / 非安全上下文可用）；`utf8ToBytes` 是 `TextEncoder` 路径。
- `bytesToBase64(bytes)` / `base64ToBytes(text)`：**标准 Base64（`+` `/`，带 `=` padding）**，与现有 `btoa` / `js-base64` / Node `Buffer.toString('base64')` 一致；
  decode 严格校验（URL-safe、缺 padding、空白、非法字符 → `invalid-input`）；非规范 trailing pad bits 仍接受（与 Node `Buffer` 一致）。
- `base64ToBytesFlexible(text)`：宽松解码（标准 + URL-safe 字母表、可无 padding、忽略空白、非法字符跳过）——
  sessionKey / SPKI / exportKey 等协议 wire 材料用；与严格 `base64ToBytes` 分工明确。
- `bytesToBase64Url(bytes)`：无 padding base64url（`exportKey` / 子密钥 / P-256 wire）。
- `concatBytes(...parts)`；类型 `Bytes = Uint8Array<ArrayBuffer>`。

### 2.1b SHA-256 / HMAC / HKDF / exportKey（`hmac-sha256.ts` / `hkdf.ts` / `export-key.ts`）

```ts
import {
  sha256Bytes,
  hmacSha256Bytes,
  hmacSha256Hex,
  signHmacSha256Hex,
  hkdfSha256,
  generateExportKey,
  isExportKey,
  deriveExportKeySubkey,
} from '@walnut/crypto-sdk'
```

- `sha256Bytes(input)` / `utf8Bytes(text)`：纯 JS（`Uint8Array` / `DataView`，无 WebCrypto / TextEncoder），与 Node `createHash` 一致。
- `hmacSha256Bytes(message, key)` / `hmacSha256Hex(message, key)`：纯 JS（RFC 2104 / RFC 4231 向量）；`signHmacSha256Hex`
  为 WebCrypto 优先、`crypto.subtle` 不可用 / 抛错时回落纯 JS，两条路径逐字节一致。
- `hkdfSha256(ikm, salt, info, length = 32)`：RFC 5869（SHA-256；`length` ≤ 255×32）；`hkdf.test.ts` 含 RFC 5869 A.1–A.3 KAT + Node `hkdfSync` 对拍。
- `generateExportKey(randomSource?)`（64B CSPRNG → 86 字符 base64url；可注入 miniapp 随机池；CSPRNG 不可用 fail-closed）、
  `isExportKey`、`deriveExportKeySubkey(exportKey, context)`（通用 HKDF 子密钥；与 OPAQUE / 本地生成根同规则）、`EXPORT_KEY_*` 常量。
  `exportKey` 是客户端加密根（服务端不签发；与签名 `sessionKey` 分离）；不参与请求签名。
- `verify-bundle.ts` 对上述原语做 VM（纯 JS 回退 / WebCrypto）与 ESM 的 KAT 对拍（SHA / RFC 4231 HMAC / RFC 5869 HKDF / exportKey 向量）。

### 2.2 AES-256-GCM（`aes-gcm.ts`）

```ts
import { aesGcmDecrypt, aesGcmEncrypt, generateAes256Key } from '@walnut/crypto-sdk'

const key = await generateAes256Key({ extractable: true }) // 默认 non-extractable
const { iv, ct, tag } = await aesGcmEncrypt({ key, plaintext: 'hello', aad: optionalAad })
const plain = await aesGcmDecrypt({ key, iv, ct, tag, aad: optionalAad }) // Uint8Array，不返回 null
```

- `aesGcmEncrypt({ key, plaintext, iv?, aad?, crypto? })` → `{ iv, ct, tag }`：`key` 可为 32B raw 或 `CryptoKey`；
  IV 默认每次 `getRandomValues` 随机 12B（仅 KAT 才传 `iv`）；tag 16B；`plaintext` 支持 `string` / `Uint8Array`；
  `aad` 支持 `Uint8Array` 或 `string`（UTF-8 编码）。**运行时严格类型**：`plaintext` 仅 `string | Uint8Array`，
  `null` / `undefined` / 数字 / 数组 / `ArrayBuffer` → `invalid-input`（不会被当作空串或零字节）；`aad` 仅
  `Uint8Array | string | undefined`（其他类型 → `invalid-input`，**不再静默丢弃 AAD**）；`iv` 必须是 12B `Uint8Array`。
- `aesGcmDecrypt({ key, iv, ct, tag, aad?, crypto? })` → `Uint8Array`。错 key / IV / tag / AAD、篡改密文 →
  `CryptoError('decrypt-failed', { stage: 'aes' })`，**绝不返回 `null`**；错 key / IV / tag 长度或类型 → `invalid-input`。
- 合并格式：`aesGcmEncryptCombined` / `aesGcmDecryptCombined`（`iv(12) | ct | tag(16)`）、`concatAesGcmParts`、`splitAesGcmPayload`。
- 密钥：`generateAes256Key({ extractable? })`（**默认 `false`**）、`exportAesKeyToRaw`、`importAesGcmKey`（默认不可导出）。
  一次性请求 AES key 必须显式 `{ extractable: true }` 才能被 RSA 包裹 —— admin 的 v1 路径在 SDK 内部这样做。

### 2.3 RSA-OAEP-SHA256（`rsa-oaep.ts`）

```ts
import {
  generateRsaOaepKeyPairPem,
  importRsaKeyPairPem,
  rsaOaepEncrypt,
  rsaOaepDecrypt,
} from '@walnut/crypto-sdk'

const pemPair = await generateRsaOaepKeyPairPem() // { publicKey, privateKey }，与 admin/key 记录同形
const { publicKey, privateKey } = await importRsaKeyPairPem(pemPair)
const wrapped = await rsaOaepEncrypt(publicKey, new Uint8Array(32)) // 也可直接传 SPKI PEM
const plain = await rsaOaepDecrypt(privateKey, wrapped) // 也可直接传 PKCS#8 PEM
```

- 固定 v1 profile：**modulus >= 2048-bit（8 的倍数）、publicExponent 65537**、OAEP + MGF1 都用 SHA-256；`RSA_OAEP_*` 常量导出。
  profile 在**生成与 import / 使用两侧都强制**：`importRsaPublicKey` / `importRsaPrivateKey` / `importRsaKeyPairPem` / 直接传入
  `CryptoKey` 遇到 1024-bit、e=3 等弱 key 一律 `invalid-input`（stage `rsa`）；3072-bit 等 ≥2048 合法 key 仍接受。
- `generateRsaOaepKeyPair({ extractable?, modulusLength?, crypto? })` → `{ publicKey, privateKey }`；默认 `extractable: false`，
  `modulusLength` 默认 / 最小 2048（弱 key 直接 `invalid-input`）。`generateRsaOaepKeyPairPem()` 是显式导出 PEM 的便捷命令。
- `rsaOaepEncrypt(publicKey | spkiPem, plaintext)`：`plaintext` 仅 `string | Uint8Array`（`null` / `undefined` / 数字等 →
  `invalid-input`，不会加密空串）；**>190B（2048-bit OAEP-SHA256 上限）→ `payload-too-large`**，在调用 WebCrypto 前拒绝。
- `rsaOaepDecrypt(privateKey | pkcs8Pem, ciphertext)`：错 key / 篡改 / 长度不符 → `decrypt-failed`（stage `rsa`）；空 key → `key-unavailable`。
- `exportKeyToPem(key, 'public' | 'private')`：SPKI / PKCS#8、64 字符换行，与旧 `exportKeyToPEM` 输出逐字节一致；
  `importRsaPublicKey` / `importRsaPrivateKey`（始终 non-extractable）、`importRsaKeyPairPem`。

### 2.4 v1 信封 / 混合信封（`v1.ts`）

v1 **只有两种固定形状**，本包不提供「任意 envelope」的万能 seal/open：

- **请求字段**：`base64(JSON{ enc:'AES_256_GCM', key, iv, ct, tag })`；`key = base64(RSA-OAEP-SHA256(serverPub, 32B AES key))`。
- **响应字段**：`base64(JSON{ cipher, key })`；`key = base64(RSA-OAEP-SHA256(clientPub, key(32) | iv(12) | tag(16)))`（60B blob）。

```ts
import {
  encryptRequestField,
  decryptResponseField,
  sealV1Envelope,
  sealV1EnvelopeForKAT,
  openV1Envelope,
  encodeV1RequestEnvelope,
  decodeV1RequestEnvelope,
  wrapV1KeyMaterial,
  unwrapV1KeyMaterial,
} from '@walnut/crypto-sdk'

// admin 请求 / 响应 adapter 的真实入口（wire 与旧 admin 逐字节一致）
const encoded = await encryptRequestField(plaintext, serverPublicKeyPem)
const text = await decryptResponseField(encodedServerResponse, clientPrivateKeyPem)

// 低层：请求信封对象（普通 API 无 key/iv 覆盖；确定性向量走显式 ForKAT 入口）
const envelope = await sealV1Envelope({ plaintext, recipientPublicKeyPem })
await openV1Envelope(envelope, recipientPrivateKeyPem)
const katEnvelope = await sealV1EnvelopeForKAT({ plaintext, recipientPublicKeyPem, key, iv })
encodeV1RequestEnvelope(envelope) / decodeV1RequestEnvelope(encoded)

// 单步握手：60B key|iv|tag blob 的 RSA 包裹 / 解包（响应信封的 key 字段）
const wrappedKey = await wrapV1KeyMaterial({ key, iv, tag }, clientPublicKeyPem)
const material = await unwrapV1KeyMaterial(wrappedKey, clientPrivateKeyPem)
```

- `seal = encryptRequestField`（或对象级 `sealV1Envelope`）；`open = decryptResponseField`（响应形状专用）/
  `openV1Envelope`（请求形状的逆，供 KAT / 服务端方向使用）。
- `encryptRequestField` / `sealV1Envelope` 每次生成**全新 32B AES key + 12B IV**，**没有 key/iv 覆盖参数**
  （运行时给 `sealV1Envelope` 传 `key` / `iv` 直接 `invalid-input`）；确定性向量只能走
  `sealV1EnvelopeForKAT({ plaintext, recipientPublicKeyPem, key, iv })`（显式 KAT-only，生产禁止复用）。
- 解析严格：非 base64 / 非 JSON / `enc` 不对 / 字段缺失或类型错 / iv 不是 12B / tag 不是 16B → `invalid-input` + stage `parse`；
  `openV1Envelope(null | undefined | 原始值 | 数组)` 也归一为 `invalid-input` + stage `parse`（不再抛原生 TypeError）；错私钥 / 错 RSA 密文 → stage `rsa`；60B blob 长度不对 / GCM tag 不符 → stage `aes`。
  为兼容 v1，**未知 extra 字段仍被忽略**、非规范 base64 pad bits 接受、UTF-8 解码非 fatal（见 §7）；`plaintext` 运行时仅接受 `string`。
- **v2 不在这里偷塞字段**：版本 / `kid` / AAD / HPKE / 双读需另立契约 + 服务端 + 测试；本包只保留 v1 兼容 profile。

### 2.5 Typed errors（`errors.ts`）

```ts
export type CryptoErrorCode =
  | 'invalid-input'
  | 'decrypt-failed'
  | 'key-unavailable'
  | 'payload-too-large'
  | 'unsupported'
export type CryptoErrorStage = 'parse' | 'rsa' | 'aes' | 'key' | 'p256'
```

- `CryptoError extends Error`：稳定 `code` + 可选 coarse `stage`；message 只有 `crypto: <code> (stage)`；
  **不带** 密钥 / 明文 / 密文 / 信封 / 底层 WebCrypto 异常原文。`isCryptoError` 类型守卫。
- 无业务错误码（40011 / 40012 / 40119 …）；不 import `ResponseDecryptError`。admin 的
  `decryptResponseValue` 负责把 `CryptoError.stage` 映射回既有 `ResponseDecryptError(stage)`，保持
  `parse | rsa | aes` 语义与 `/security/sign/aes-key` 自愈。
- 注入：所有异步 API 接受 `{ crypto?: CryptoProviderInput }`（`globalThis.crypto` / Node `crypto.webcrypto` / 最小
  `{ subtle, getRandomValues }` 均可）；默认 `globalThis.crypto`。`crypto.subtle` 缺失、或 `subtle` 缺少当前操作所需方法
  （`generateKey` / `importKey` / `exportKey` / `encrypt` / `decrypt`）→ `unsupported`（不再落成 `invalid-input`）。
  `randomBytes` 读取并校验 `getRandomValues` 返回的 `Uint8Array`（必须与传入等长；非原地写 provider 返回新缓冲也可），
  provider 抛错 / 返回错误长度 → `unsupported`，**绝不静默返回全零字节**。

### 2.6 `RsaProvider`（WebCrypto 优先）与纯 JS 兜底子路径（Round6）

`RsaProvider` 是 RSA 密钥生命周期与机制的独立接口：**不伪装 `SubtleCrypto`、不扩展 `CryptoProvider`**，现有
`rsaOaep*` / `generateRsaOaepKeyPair*` / `v1` 函数与 admin/Web 行为保持不变。主入口只导出工厂与检测；纯 JS
实现只从 `@walnut/crypto-sdk/rsa-purejs` 显式 import，**主入口不 re-export、不 dynamic import、不自动加载**。

```ts
import { createRsaProvider } from '@walnut/crypto-sdk'
import { createPureJsRsaProvider } from '@walnut/crypto-sdk/rsa-purejs'

// 端组合根显式注入 fallback（推荐工厂：只有 WebCrypto 不可用时才构造/加载纯 JS 实现）
const rsa = createRsaProvider({
  fallback: () => createPureJsRsaProvider({ random: rsaPool }),
})

const pair = await rsa.generateKeyPairPem() // SPKI + PKCS#8 PEM（与现有记录同形）
const ciphertext = await rsa.encryptOaep({ publicKey: pair.publicKey, plaintext })
const plaintext = await rsa.decryptOaep({ privateKey: pair.privateKey, ciphertext })
const sig = await rsa.signPss?.({ privateKey: pair.privateKey, message }) // 仅 pure-js 有
```

**公开面（`src/rsa-provider.ts`，主入口导出）**

| 成员                                                                                         | 说明                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`                                                                                       | `'webcrypto' \| 'pure-js'`                                                                                                                                                        |
| `capabilities`                                                                               | `{ keygen, oaepSha256, pssSha256, pkcs1Sha256, pemSpkiPkcs8, nonExportable }`；WebCrypto `pssSha256=false`、`nonExportable=true`；pure-js `pssSha256=true`、`nonExportable=false` |
| `generateKeyPair({ extractablePrivate? })`                                                   | 2048 / e=65537；返回 `{ publicKey, privateKey }` 句柄（`kind` / `type` / `key` / private `extractable`）                                                                          |
| `generateKeyPairPem()`                                                                       | 直接产出 SPKI + PKCS#8 PEM（WebCrypto 是 `extractable:true` 内部导出；pure-js 同形）                                                                                              |
| `importPublicKey(pem \| CryptoKey)` / `importPrivateKey(pem \| CryptoKey, { extractable? })` | 导入并校验 v1 profile；返回句柄                                                                                                                                                   |
| `exportPublicKeyPem(key)` / `exportPrivateKeyPem(key)`                                       | PEM 导出；WebCrypto 的非可导出 key → `key-unavailable`                                                                                                                            |
| `encryptOaep({ publicKey, plaintext })`                                                      | RSA-OAEP-SHA256；>190B（2048 位）→ `payload-too-large`；密文 256B                                                                                                                 |
| `decryptOaep({ privateKey, ciphertext })`                                                    | 错 key / 篡改 / 长度不符 → `decrypt-failed`                                                                                                                                       |
| `signPss?` / `verifyPss?`                                                                    | 可选能力，仅 pure-js；RSA-PSS-SHA256 + **saltLength 32**；`verifyPss` 对任何坏输入/坏签名返回 `false`，不抛库异常                                                                 |

**选择策略（`createRsaProvider({ prefer = 'auto', crypto?, fallback? })`）**

| `prefer`       | WebCrypto 可用（`crypto.subtle` 有齐全方法 + `getRandomValues` + 文本 API） | WebCrypto 不可用                                               |
| -------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `auto`（默认） | 必须用 WebCrypto                                                            | 有 `fallback` → 用 fallback；否则 `CryptoError('unsupported')` |
| `webcrypto`    | WebCrypto                                                                   | `unsupported`（**永不** fallback）                             |
| `pure-js`      | 用注入的 `fallback`（缺 → `unsupported`）                                   | 同左                                                           |

- **后端创建时固定，运行期不切换**；WebCrypto **操作失败**（例如 `subtle.decrypt` 抛错）直接抛 typed `CryptoError`
  （`decrypt-failed` / `invalid-input` 等），**不会调用 fallback**（fail-closed；测试用 fallback spy 证明零调用）。
- `fallback` 可传 `RsaProvider` 实例或 `() => RsaProvider` 工厂；缺省 / 探测失败 / 全部不可用 → `unsupported`。
- `detectWebCryptoRsa(crypto?)` 只做能力探测；`resolveCryptoProvider` / `CryptoProvider` 旧接口不变。
- **WebCrypto 实现**复用 `rsa-oaep.ts` 的 profile 校验与 `rsaOaep*` / `exportKeyToPem` 原语（无重复实现、无行为漂移）：
  仅 RSA-OAEP key（不能用于 PSS，所以 WebCrypto 不提供 `signPss`/`verifyPss`）；`extractablePrivate` 默认 `false` →
  私钥不可导出；Node 等实现会把公钥半边保持可导出（`exportPublicKeyPem` 仍可用），要导出私钥需
  `generateKeyPair({ extractablePrivate: true })` 或 `generateKeyPairPem()`。`importPublicKey(pem)` 以 extractable
  导入公开材料；`importPrivateKey(pem)` 默认 non-extractable，显式 `{ extractable: true }` 才可导出。
- **纯 JS 实现**：`@walnut/crypto-sdk/rsa-purejs`（`src/rsa-purejs.ts`，唯一 import `node-rsa` 的源文件）导出
  `createPureJsRsaProvider(options?: { random?: PureJsRsaRandomSource })`、`PURE_JS_RSA_KEYGEN_RANDOM_BYTES = 512 KiB`、
  `PURE_JS_RSA_RECOMMENDED_RANDOM_POOL_BYTES = 512 KiB`、`PURE_JS_RSA_PSS_SALT_LENGTH = 32`。
  `node-rsa@2.1.0` 由 `pnpm-workspace.yaml` catalog 精确钉版、仅本包 `dependencies` 引用；ESM/CJS 把它保持为外部依赖，
  浏览器 IIFE 内联其 browser（纯 BigInt，无 Node 内置）入口。

**纯 JS 行为 / 约束（byte-compatible v1）**

- **显式算法**：`encryptionScheme: { scheme: 'pkcs1_oaep', hash: 'sha256' }`、`signingScheme: { scheme: 'pss', hash: 'sha256', saltLength: 32 }`。
  node-rsa 默认 OAEP 是 **sha1**、PSS salt 默认 **20**；默认值会静默成功但不互通。测试包含「raw 默认输出不能被
  WebCrypto OAEP-SHA256 / PSS-salt32 验证」与「provider 输出可被验证」两组对照，选错选项会直接红。
- **190B / 256B 预卡**：`>190B` 在调用库前抛 `payload-too-large`（node-rsa 对 191B 会 `long-message` 分块成 512B 密文）；
  密文长度必须等于该 key 的模长字节数（2048 位 = 256B），否则 `decrypt-failed`。仅接受 `>=2048`、8 的倍数、e=65537
  的 key（1024 / e=3 → `invalid-input`）。
- **PEM**：只接受 SPKI（`BEGIN PUBLIC KEY`）+ PKCS#8（`BEGIN PRIVATE KEY`）；输入归一 CRLF / 扁平换行，输出 LF、
  64 列、无尾随换行（与 `exportKeyToPem` 逐字节同形）；PKCS#1 / 弱 key / 类型错 → `invalid-input`；空 key →
  `key-unavailable`。
- **错误归一**：库异常一律映射为 `CryptoError`（`invalid-input` / `decrypt-failed` / `payload-too-large` /
  `key-unavailable` / `unsupported`，`stage` 为 `rsa` 或 `key`）；`verifyPss` 永远 `false` 而不是抛错；错误 message
  不包含明文 / 密文 / PEM。
- **随机源（必须注入或提前安装）**：纯 JS 的 keygen/OAEP encrypt/decrypt（blinding）/ PSS sign 需要 CSPRNG。
  推荐端侧注入 `random: { ensureCapacity?, fillRandom(target) }`（可直接适配 miniapp `createSyncRandomSource` 的
  `{ ensureCapacity, fillRandom }`）：keygen 前 `ensureCapacity(512 KiB)`（预留整个推荐池），池建议 **512 KiB**
  （`createSyncRandomSource(host, { poolSize: 524288, lowWater: 32768 })`）。2048 keygen 的消耗**不是固定区间**：
  node-rsa 的素数搜索按候选消耗随机字节，且模长不足 2048 位时会重试整对 p/q，形成无界长尾——200 次 Node 采样
  p50 ≈ 35 KiB、p99 ≈ 194 KiB，v0.4.5 发版电池实测单次 339,633 B，超过当时的 256 KiB 建议池。512 KiB 是降低长尾
  耗尽概率的工程余量，**不是硬上界**。**池不足 / `fillRandom` 抛错 → `CryptoError('unsupported')`，
  不回退 `Math.random`**。注入源会临时替换 node-rsa 后端的 `randomBytes`（同步操作结束 `finally` 还原）。
  不传 `random` 时：browser 入口用 `globalThis.crypto.getRandomValues`（miniapp 的 wevu shim 可能是 `Math.random`，
  端侧必须自行用 wx 池覆盖；**不要**把 wevu crypto 当 RSA RNG）；Node 入口用 Node 随机源。
- **shim 顺序**：`TextEncoder` / `TextDecoder` / `atob` / `btoa` 必须在 **import 本子路径之前** 就位
  （node-rsa browser 包在模块求值时就 `new TextEncoder()`）；`globalThis.crypto.getRandomValues` 在调用前就位。
  miniapp 的 `wx-web-polyfills` 当前只装 TextEncoder/TextDecoder/atob（**缺 btoa**），接入时需补 `btoa`；
  任一缺失 → 操作前显式 `CryptoError('unsupported')`（不会退化成明文/弱随机）。
- **威胁模型（诚实）**：纯 JS 私钥是 JS 堆里的可导出数据，`capabilities.nonExportable = false`；
  `generateKeyPair({ extractablePrivate: false })` 的约定在 pure-js 下只是 advisory（句柄 `extractable` 恒为 `true`）。
  它不防 XSS / 同沙箱 / root / 调试器 / 内存快照；at-rest 仍需端侧用 storage-sdk AES-256-GCM + 独立 wrapping key
  （或 Keystore）包裹 PKCS#8。**只在 WebCrypto 不可用时作为显式兜底**，不是等价替代；PoP 走 OAEP 挑战-响应，
  不依赖 PSS。PKCS#1 v1.5 签名本轮未实现（`capabilities.pkcs1Sha256=false`）。

### 2.7 P-256 / ES256（`/p256` WebCrypto；`/p256-purejs` noble；Round12）

ADR 0055（每会话 P-256 v3 请求签名）的原语层。**两个子路径、同一 `P256Provider` 接口**；根入口与主 IIFE **不**
export / 不 import 它们（主包不含 `@noble/*`，v1 / RSA 行为不变）。Web / Desktop / Node 用 `/p256`；miniapp 等无
`crypto.subtle` 的端显式 import `/p256-purejs` 并注入 CSPRNG；SDK 不自动 fallback、不运行期切后端。

```ts
import { createP256Provider, p256Fingerprint, verifyP256Sha256 } from '@walnut/crypto-sdk/p256'
import { createPureJsP256Provider } from '@walnut/crypto-sdk/p256-purejs'

// Web / Desktop / Node：私钥默认 non-extractable
const web = createP256Provider()
const pair = await web.generateKeyPair({ extractablePrivate: false })
// pair = { publicKey, privateKey, spki, fp, kid }
const sig = await web.sign({ privateKey: pair.privateKey, message: canonicalBytes }) // 86 字符 base64url = raw 64B r||s
const ok = await verifyP256Sha256(pair.spki, canonicalBytes, sig) // true
const { fp, kid } = p256Fingerprint(pair.spki) // 同步；纯 JS SHA-256

// miniapp：显式纯 JS；random 可为 { ensureCapacity?, fillRandom }（wx 池）或 randomBytes(length)
const pure = createPureJsP256Provider({ random: p256Pool }) // ADR 命名别名：createP256PureJsProvider
const purePair = await pure.generateKeyPair()
const pureSig = await pure.sign({ privateKey: purePair.privateKey, message: canonicalBytes })
```

**wire 契约（ADR 0055 §3.2；模块内单一实现）**

| 项       | 规则                                                                                                                                                                                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 算法     | 仅 `ES256`（ECDSA P-256 + SHA-256）；无算法 / 曲线协商                                                                                                                                                                                 |
| 公钥     | **canonical 91B SPKI DER**（`30 59 30 13 … 03 42 00` + `04‖X‖Y`）→ base64url 无 padding；`parseP256Spki` / `isP256Spki` 严格校验前缀、长度、点在曲线上；P-384/P-521/Ed25519/RSA、压缩点、非规范 DER、padding、空白、非规范尾位一律拒绝 |
| 指纹/kid | `fp = sha256(SPKI DER)` 64 位小写 hex；`kid = 'sk1-' + base64url(sha256(SPKI DER)[0..12])`（16 字符，总长 20）；`p256Fingerprint(input)` 同步、WebCrypto / noble 同值；`publicKeyFingerprint` 为别名                                   |
| 签名     | raw 64B `r‖s`（IEEE P1363）→ base64url 86 字符（`sign` / `signP256Sha256`）；`signBytes` / `signP256Sha256Bytes` 返回 raw；`verify` 两种都收                                                                                           |
| low-S    | **不要求**：验证必须接受 high-S（WebCrypto / Node crypto 原生接受；noble verify 显式 `lowS:false`）                                                                                                                                    |
| 验签     | `verifyP256Sha256(publicKey, message, signature, { crypto? })`：publicKey = base64url SPKI / DER bytes / handle / CryptoKey；**永不抛**，非法 SPKI / 曲线 / 长度 / padding / 篡改 / 错 key → `false`                                   |
| 正则     | `P256_KID_PATTERN=/^sk1-[\w-]{16}$/`（同 ADR `^sk1-[A-Za-z0-9_-]{16}$`）、`P256_SIGNATURE_BASE64URL_PATTERN=/^[\w-]{86}$/`；常量 `P256_ALGORITHM='ES256'`、`P256_SPKI_BYTES=91`、`P256_SIGNATURE_BYTES=64`                             |

**公开面**

- `/p256`：`createP256Provider({ crypto? })`、`detectWebCryptoP256(crypto?)`、`generateP256KeyPair({ extractablePrivate?, crypto? })`、
  `importP256Spki`、`exportP256Spki`、`signP256Sha256`、`signP256Sha256Bytes`、`verifyP256Sha256`，以及共享 helper / 常量 / 类型
  （`P256Provider`、`P256PrivateKeyInput`、`P256PublicKeyInput` …）。Node 24：`globalThis.crypto` 或注入 `nodeCrypto.webcrypto`。
- `/p256-purejs`：`createPureJsP256Provider({ random? | randomBytes? })`（别名 `createP256PureJsProvider`）、同名 stateless 函数、
  `PURE_JS_P256_KEYGEN_RANDOM_BYTES=256`、`PURE_JS_P256_SIGN_RANDOM_BYTES=128`、`PURE_JS_P256_RECOMMENDED_RANDOM_POOL_BYTES=4096`。
- `P256Provider`：`kind` / `capabilities` / `generateKeyPair` / `importPublicKey` / `importPrivateKeyJwk` / `exportPublicKey` /
  `exportPrivateKeyJwk` / `sign` / `signBytes` / `verify`。`P256KeyPair = { publicKey, privateKey, spki, fp, kid }`。

**私钥 / 存储（诚实边界）**

- WebCrypto `generateKeyPair()` 默认 `extractablePrivate:false`：Node 返回 `privateKey.extractable === false`；后端若违背返回
  可导出 key → `unsupported`（不静默接受）。仅 `{ extractablePrivate:true }` 才可 `exportPrivateKeyJwk`；否则 `key-unavailable`。
- pure-JS 私钥是 JS 堆内材料（`capabilities.nonExportable=false`；`extractable:true` 是诚实值）。`generateKeyPair` **不返回**私钥材料：
  32B scalar 仅在模块私有 `WeakMap`（以句柄对象为 key），句柄属性 / `JSON.stringify` 均不含 scalar。`importPrivateKeyJwk` /
  `exportPrivateKeyJwk` 是唯一封存恢复面（归一化 `{kty:'EC',crv:'P-256',x,y,d,ext:true,key_ops:['sign'],alg:'ES256'}`）；
  端侧用它经 storage-sdk AES-GCM / Keystore 加密后落盘，**不得明文持久化 / 日志**（与 RSA pure-js 同一威胁模型）。
- `importPrivateKeyJwk(jwk, { extractable? })`：只接受 kty=EC、crv=P-256、32B canonical x/y/d、点在曲线上、`1≤d<n`、
  `alg` 缺省或 ES256；拒绝 `d` 与 x/y 不匹配（WebCrypto 以 sign/verify 自检；pure-JS 从 `d` 推导公钥逐字节比对）。
- 纯 JS 随机：keygen 前 `ensureCapacity(256)`、每次 sign 前 `ensureCapacity(128)`；实测构造 48B + keygen 48B = 96B，
  每次 sign 48B（RFC 6979 nonce 确定性；noble 用于 scalar blinding），验签 0B。`random` 直接适配 miniapp
  `createSyncRandomSource`（`{ ensureCapacity, fillRandom }`）；`randomBytes(length)` 为 ADR §6.3 简写。缺失 / 耗尽 / 长度不符 →
  `unsupported`，**绝不** `Math.random`；验签不需要 RNG（无 crypto 的 VM 实测通过）。
- 错误：`CryptoError`，P-256 统一 `stage:'p256'`；`invalid-input`（非法 SPKI / 签名 / JWK / handle / message）、
  `key-unavailable`（不可导出 / 非 CryptoKey）、`unsupported`（WebCrypto 缺失 / 后端异常 / CSPRNG 不可用）。
  message 仍只有 `crypto: <code> (p256)`，不含材料。

**依赖 / 构建**

- `@noble/curves@2.5.1` + `@noble/hashes@2.5.1`：catalog 精确钉版，MIT，纯 ESM/TS，无 native、无 postinstall；
  Node ≥20.19、TS ≥5.7（本仓 Node 24.24 / TNB 6.0.3 满足）。`@noble/curves` 仅 `src/p256-purejs.ts`；`@noble/hashes/sha2.js`
  仅 `src/p256-common.ts` + `src/p256-purejs.ts`（red-line 测试守）。
- `/p256` ESM/CJS 只把 `@noble/hashes/sha2.js` 当外部依赖；IIFE 自包含（内联 SHA-256，无 `@noble/curves`）。
  `/p256-purejs` ESM/CJS 把 `@noble/curves/*` + `@noble/hashes/sha2.js` 当外部依赖；IIFE 自包含（内联 noble；无 require /
  node:crypto / eval）。CJS 在 Node 24 走 `require(esm)`（build / verify 实测）。
- 产物：`dist/p256/{index.js,index.cjs,index.d.ts,p256.iife.js}`（`globalName: WalnutCryptoP256`）、
  `dist/p256-purejs/{index.js,index.cjs,index.d.ts,p256-purejs.iife.js}`（`WalnutCryptoP256PureJs`）。
- **未验**：真实微信开发者工具 / 真机上的 miniapp 打包体积（主包预算）、低端机 p95、BigInt 基础库下限；当前只有 Node VM
  读数（多次单次 keygen 35–76ms、sign 4–19ms，波动；非真机）与 Node 侧 gzip（`/p256-purejs` IIFE 57,089 B / gzip 19,501 B）。

## 3. 单步握手命令（无状态、无网络）

本包**没有** `ensureLocalKey / registerDeviceKey / ensureServerKey / invalidateServerKey` 这些带缓存 / 网络 / 状态机的方法；
`KeyStorePort` / `ServerKeyPort` 也不在本包实现（由 storage-sdk / auth-sdk / admin 适配层持有）。本包只提供可组合的单步命令：

| 步骤（由调用方显式编排）             | 本包命令                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| 生成设备 RSA 密钥对（2048）          | `generateRsaOaepKeyPairPem()`（PEM 记录）或 `generateRsaOaepKeyPair()`（`CryptoKey`） |
| 载入既有 PEM / `CryptoKey`           | `importRsaKeyPairPem` / `importRsaPublicKey` / `importRsaPrivateKey`                  |
| 用公钥 seal 请求字段                 | `encryptRequestField` / `sealV1Envelope`                                              |
| 用设备私钥 open 响应 / 受保护字段    | `decryptResponseField` / `openV1Envelope`                                             |
| 包裹 / 解包 AES 密钥材料（60B blob） | `wrapV1KeyMaterial` / `unwrapV1KeyMaterial`                                           |
| 确定性向量（**仅 KAT/测试**）        | `sealV1EnvelopeForKAT`（普通 `sealV1Envelope` 无 key/iv 覆盖）                        |

**自动策略仍归 admin / `@walnut/request`**：何时 `force` 重登记、40011 后清公钥并重放、40012 重登记、`/sign/aes-key`
解密失败自愈（`sign-aes-key-recovery.ts`）、40119 step-up、重试预算，均不在 SDK。

## 4. Web / admin 真实接入（Round3）

| 旧文件 / 调用点                                                          | 现在                                                                                                                                                             |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/admin/src/utils/http/interceptors/request/crypto.ts`               | 只保留「store 取服务端公钥 → `encryptRequestField`」；不再直接拼 AES/RSA/base64                                                                                  |
| `apps/admin/src/utils/http/interceptors/response/crypto.ts`              | 「store 取本机私钥 → `decryptResponseField`」+ `CryptoError.stage` → `ResponseDecryptError(stage)`（fail-closed 不变）                                           |
| `apps/admin/src/store/modules/app/app-security.ts`                       | `setupSign` 的 RSA 密钥对生成改 `generateRsaOaepKeyPairPem()`（PEM 记录形状不变）                                                                                |
| `apps/admin/src/store/modules/app/app-key.ts`                            | URL 掩码 AES key 载入改 `base64ToBytes` + `importAesGcmKey`                                                                                                      |
| `packages/platform-web/client/src/browser/crypto/shared.ts`              | 原语全部委托 SDK；保留旧导出名 / `ArrayBuffer` 返回类型；`generateAes256Key` 仍 extractable=true、`generateRsaOaepKeyPairCore` 仍可导出 PEM（兼容 IDB / 旧调用） |
| `packages/platform-web/client/src/browser/crypto/symmetric/aes-gcm.ts`   | 委托 SDK；保留旧签名与「失败返回 null」兼容契约（URL 掩码 / localStorage 用户）；admin 加解密不再走它                                                            |
| `packages/platform-web/client/src/browser/crypto/asymmetric/rsa-oaep.ts` | 委托 `generateRsaOaepKeyPairPem`；保留旧 shape / null 行为                                                                                                       |
| `rsaDecrypt.ts` / `sign-aes-key-recovery.ts` / `crypto-error.ts`         | 未改（只做 store 自愈 / 错误类型；策略留在 admin）                                                                                                               |

**wire / 行为不变**：字段名、JSON 字段顺序（请求 `enc,key,iv,ct,tag`；响应 `cipher,key`）、标准 base64 padding、
60B `key|iv|tag` blob 布局、12B IV / 16B tag / 32B AES key、RSA-OAEP-SHA256、`base64(JSON)` 外层编码均与旧实现一致；
加密 → 签名顺序、40011 / 40012 / 40119 重试与 `ResponseDecryptError` fail-closed 语义不变。
真实浏览器 E2E 28/28 不在本轮范围（留给 lead）；本轮用真实 WebCrypto（Node webcrypto 对拍 + admin 现有单测）验证。

**mobile-app / miniapp 未接本包**：它们当前无 RSA 请求加密 / 各自有纯 JS AES 存储（小程序）；后续由 storage-sdk / auth-sdk 复用本包，
不在 Round3 强接。`@walnut/client` 与 `@walnut/admin` 已加 `@walnut/crypto-sdk: workspace:*`。
**Round6 补充**：`RsaProvider` 与 `./rsa-purejs` 子路径已就绪（§2.6）；miniapp 以静态注入 `rsa-purejs`（`wx.getRandomValues` 随机池）使用，mobile 以 WebCrypto 优先 + 动态 import 纯 JS fallback 使用（Round6 native 四端 browser-only）；admin / Web 继续走旧 `rsaOaep*` / v1 函数、不 import fallback（`node-rsa` 不进 admin 包，见 Round6 报告）。

## 5. KAT / 对拍 / 验证矩阵

`pnpm --filter @walnut/crypto-sdk test` → **12 files / 152 tests**（Round12 既有 P-256 全保留；C1 迁入 hmac-sha256 +8、hkdf +4、export-key +7 等）；`types:check` 通过。测试全部用运行时随机生成的测试密钥
（不落盘、不提交真实密钥），固定向量为公开 NIST / 自造 KAT（标注 test-only），不是生产材料。

| 类别                     | 用例 / 真源                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AES-GCM                  | NIST SP 800-38D test case 14：zero key/IV + 16 零字节明文 → `ct=zqdAPU1ga24HTsXTuvOdGA==`，`tag=0NHIp5mZa/AmW5i11Iq5GQ==`                                                                                                                                                                                                                                                                                                                                                                                             |
| AES-GCM KAT              | key `000102…1f` + iv `000102…0b` + `walnut-crypto-sdk-v1-kat` → `ct=MGO6dbCR73j/OOf/3sQLCej78QXdED4I`、`tag=oZ3D40N9sjrtUmXNfTV4Uw==`；AAD=`test-aad` → tag `Xefnz1NZ0pMaIJbasa5Srg==`（Node `createCipheriv` 对拍）                                                                                                                                                                                                                                                                                                  |
| AES-GCM 失败             | 错 key / 错 IV 值 / 错 tag 值 / 篡改 ct / 错 AAD → `decrypt-failed`；错 key/IV/tag 长度 → `invalid-input`；组合格式；随机 IV 不复用；non-extractable key                                                                                                                                                                                                                                                                                                                                                              |
| RSA-OAEP                 | 2048 生成 / 32B、190B 边界、空、UTF-8 往返；191B → `payload-too-large`；篡改 / 错私钥 / 短密文 → `decrypt-failed`；弱 modulus 拒绝                                                                                                                                                                                                                                                                                                                                                                                    |
| RSA 对拍                 | SDK PEM ↔ Node `publicEncrypt` / `privateDecrypt`（RSA_PKCS1_OAEP_PADDING + sha256）双向；Node 生成 PEM 导入 SDK 双向                                                                                                                                                                                                                                                                                                                                                                                                 |
| v1 请求                  | 固定 AES key/IV 的 `ct` / `tag` 与 Node 逐字节一致；`encodeV1RequestEnvelope` === `Buffer.from(JSON.stringify(envelope)).toString('base64')`（旧 `btoa` 同口径）；字段顺序 `enc,key,iv,ct,tag`；`RSA 包裹=32B KAT key`；服务端参考解密可解 SDK 密文；旧 admin 形状（Node 复刻）可被 SDK 打开                                                                                                                                                                                                                          |
| v1 响应                  | 服务端参考（Node）加密 → SDK `decryptResponseField` 成功（含 unicode / 空串）；60B blob 布局由 Node 解包验证；`wrapV1KeyMaterial` / `unwrapV1KeyMaterial` 往返；`encodeV1ResponseEnvelope` 逐字节对拍                                                                                                                                                                                                                                                                                                                 |
| v1 失败                  | 坏 base64 / 坏 JSON / 错 `enc` / 缺字段 / 错 iv/tag 长度 → stage `parse`；错私钥 → stage `rsa`；短 blob / 篡改密文 → stage `aes`；错误 message / stack 不含明文、密文、wrapped key、PEM                                                                                                                                                                                                                                                                                                                               |
| 运行时硬化               | Round5 审计修复：`aad` 仅 `Uint8Array                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | string`（string 为 UTF-8，其他类型 `invalid-input`，不再静默变空）；`plaintext`仅`string | Uint8Array`（拒绝 `null/undefined/数字`）；`iv`必须`Uint8Array`；RSA import / 直接 `CryptoKey`强制 2048+ / 65537（1024、e=3 →`invalid-input`）；`randomBytes`校验 provider 返回值/长度（非原地写 provider 可用、错误返回 →`unsupported`，不返回全零）；partial `subtle`→`unsupported`；普通 `sealV1Envelope`拒`key/iv`，KAT 走 `sealV1EnvelopeForKAT`；`openV1Envelope(null/undefined)`→ typed`parse`；`sealV1Envelope`一次性 raw key`finally fill(0)` |
| RsaProvider（WebCrypto） | `rsa-provider.test.ts`：auto 优先 WebCrypto 且不构造/调用 fallback；`prefer:webcrypto` 不降级；`prefer:pure-js` 显式选 fallback；无 subtle 无 fallback → `unsupported`；**WebCrypto 操作失败（proxy 抛错）→ typed error 且 fallback 工厂 0 调用**；默认 non-extractable / `extractablePrivate`；PEM 导入导出与 `CryptoKey` 句柄；32B/60B/190B/191B、篡改/错 key/错长度；弱 key/e=3 拒绝；Node `publicEncrypt`/`privateDecrypt` 双向对拍；旧 `rsaOaep*` 逐字节兼容                                                     |
| RsaProvider（pure-js）   | `rsa-purejs.test.ts`：kind/capabilities；keygen→SPKI/PKCS#8（LF/64 列）→导入导出/CRLF 归一；弱 key/PKCS#1/e=3 拒绝；32B/60B/190B/191B/空/UTF-8、256B、篡改/错 key/255B/257B；WebCrypto ↔ pure-js OAEP 双向（两种 key 来源）；Node `privateDecrypt`/`publicEncrypt` 对拍；PSS-SHA256 salt32 ↔ WebCrypto 双向验签；**默认 SHA1/salt20 陷阱对照**（raw 默认输出不能通过 WebCrypto 验证）；`verifyPss` 坏输入恒 `false`；注入 RNG：keygen 消耗/`ensureCapacity`、耗尽与池不足 → `unsupported`、恢复后再用；跨后端句柄拒绝 |
| RsaProvider（VM / 产物） | `verify-bundle`：主入口 / 主 IIFE / 混淆产物无 node-rsa、不内联 pure-js；fallback ESM/CJS 仅 external `node-rsa`；fallback IIFE 自包含（无 require/node:crypto/eval）；VM 裸环境只给 TextEncoder/TextDecoder/atob/btoa/getRandomValues，keygen→与宿主 WebCrypto 双向 OAEP（32/60/190B）、191B/篡改/错 key/255B、PSS salt32 双向；**无全局 crypto + 仅注入 random** 的 VM 完成 keygen/OAEP/PSS，池耗尽 fail-closed 且恢复；读数含 keygen ms / 随机消耗 / IIFE 字节数                                                   |
| P-256 共享 / 指纹        | `p256.test.ts`：golden SPKI → `fp=f1d5…7da7` / `kid=sk1-8dWUSbcnFl3nMr8o`（Node SHA-256 独立复算 + protocol 同向量）；严格拒绝 P-384/P-521/Ed25519/RSA、错 OID、压缩点、off-curve、x=p、零点点、90/92B、标准 base64、padding、空白、非规范尾位；`base64Url` 严格 codec（`encoding.test.ts` +3）                                                                                                                                                                                                                       |
| P-256 WebCrypto          | `p256.test.ts`：默认 non-extractable（后端返回可导出 key → `unsupported`）；`extractablePrivate:true` + JWK 归一化往返；`sign`/`signBytes` + `verify` 四种公钥输入（base64url/DER/handle/CryptoKey）；篡改/错 key/长度/padding → false；golden RFC 6979 签名 + high-S 接受；Node crypto 双向（SPKI / IEEE-P1363）；JWK 自检拒绝 `d` 不匹配 / 弱坐标 / 错 crv/alg；P-384 CryptoKey 拒绝                                                                                                                                |
| P-256 pure-js            | `p256-purejs.test.ts`：golden 固定 `d` → SPKI/fp/kid + RFC 6979 确定性签名与 protocol/Node 逐字节一致；pure-js ↔ WebCrypto ↔ Node 双向；High-S 接受；handle 不含 scalar（WeakMap）；注入 RNG 实测 keygen 96B / sign 48B、`ensureCapacity(256/128)`、耗尽/失败 fail-closed 与恢复；无 crypto 环境 keygen/sign/import 拒绝而 verify 可用；`randomBytes` 简写 + 别名 `createP256PureJsProvider`；JWK 不一致拒绝 + 封存恢复                                                                                               |
| P-256（VM / 产物）       | `verify-bundle`：P-256 子路径产物齐全；主入口/主 IIFE 无 noble / P-256；`/p256` ESM/CJS 仅外部 `@noble/hashes/sha2.js`，`/p256-purejs` 仅外部 noble（IIFE 自包含）；CJS `require(esm)` 实测；ESM/CJS/IIFE 四方 golden 验证；VM WebCrypto keygen/sign ↔ 宿主/Node；VM 无 crypto pure-js 验签 / keygen fail-closed；VM 注入 RNG（keygen 96B、sign 48B、耗尽恢复）；VM 无 crypto 下 golden JWK 导入→确定性签名→导出→新 provider 恢复；IIFE 全局键恰为 `WalnutCryptoP256` / `WalnutCryptoP256PureJs`                      |
| 红线                     | 源文件静态扫描：只允许 relative + `@walnut/contract/crypto-wire`；**`node-rsa` 仅 `rsa-purejs.ts`**；**`@noble/curves/*` 仅 `p256-purejs.ts`**、`@noble/hashes/sha2.js` 仅 `p256-common.ts` + `p256-purejs.ts`；root / iife 不 import P-256；`p256.ts` 不 import pure-js；无 DOM/wx/Capacitor/Node/存储/HTTP/console/业务码/端点/retry/force；deps = contract + catalog `node-rsa` + `@noble/curves` + `@noble/hashes`；`./rsa-purejs`、`./p256`、`./p256-purejs` exports 与 catalog 精确钉版有测试                   |

## 6. 命令

```bash
pnpm --filter @walnut/crypto-sdk test        # vitest run（node 环境真实 WebCrypto + Node crypto 对拍）
pnpm --filter @walnut/crypto-sdk build       # tsdown → obfuscate → verify-bundle（任一步失败即非 0）
pnpm --filter @walnut/crypto-sdk test:bundle # 只重跑产物验证（需 dist 已存在）
pnpm --filter @walnut/crypto-sdk types:check # tsrs --noEmit
pnpm --filter @walnut/crypto-sdk lint
```

**运行时 source-first + 发布形态双轨**（Round5 起，与 sign-sdk 同形）：`exports` 同时带 `source` / `import` /
`require` / `default`；admin / miniapp 的 Vite / weapp-vite 配置了 `source` 条件 → 开发与构建直接读
`src/index.ts`（无需先 build）；`import` / `require` 指 `dist/index.js` / `dist/index.cjs`（Node / 未配
`source` 条件的消费方走构建产物）。`types` 仍指 `src/index.ts`（仓库类型检查不依赖构建）。包版本随
`pnpm-workspace.yaml` 单一 `versioning.fixed` 组（当前 `0.3.2`），无 SDK 私有发布版本。`./rsa-purejs`、`./p256`、`./p256-purejs`
子路径同形：`source`/`types` → `src/rsa-purejs.ts` / `src/p256.ts` / `src/p256-purejs.ts`，`import`/`require` →
`dist/rsa-purejs/index.js|cjs` / `dist/p256/index.js|cjs` / `dist/p256-purejs/index.js|cjs`。详见 §10。

## 7. 未做 / 已知限制

- 无 npm 发布（private）；ESM / CJS / `.d.ts` / IIFE / 混淆产物只落 gitignored 的 `dist/`，不随仓库提交。
- 无 v2 信封（版本 / `kid` / AAD / 双读）、无 HPKE、无后量子；无服务端实现改动。
- 无 `KeyStore` / `ServerKeyPort` 实现，无「自动取公钥 / 注册 / force / 失效 / 轮换」状态机（归 storage-sdk / auth-sdk / admin adapter）。
- **主入口 / AES / v1 信封仍无纯 JS 回退**；`crypto.subtle` 不可用（或缺少当前操作所需方法）即 `unsupported`。
  RSA 的纯 JS 兜底只在显式 `@walnut/crypto-sdk/rsa-purejs` 子路径 + `createRsaProvider({ fallback })` 下启用（§2.6）；
  它不改变旧 `rsaOaep*` / `v1` 函数的 WebCrypto-only 语义，也不让 `sealV1Envelope` 在无 subtle 的端可用（AES-GCM 仍需端侧纯 JS 实现）。
  P-256 的纯 JS 实现同样只在显式 `@walnut/crypto-sdk/p256-purejs` 子路径；`/p256` 的失败不会自动落到 noble（无静默降级，
  由端组合根决定 import 哪个 provider）；`p256Fingerprint` / `isP256Spki` 是同步纯 JS（含 SHA-256），WebCrypto / noble 同值。
- **P-256 未验项**：真实微信开发者工具 / 真机上的 miniapp 打包体积（主包 2MB 预算）与低端机 p95、BigInt 基础库下限；真机 /
  mobile WebView 的 `random` 注入与 keygen/sign 实测；真实浏览器 E2E。当前只有 Node VM 读数（keygen 35–76ms / sign 4–19ms，非真机）。
  `/p256-purejs` 私钥是 JS 内存材料（`nonExportable=false`），封存依赖端侧 storage-sdk / Keystore；不防 XSS / 同沙箱 / root。
  未做密码学独立审计（沿用既有状态）；`kid` / 指纹口径与 protocol 用 golden 对拍，不共享实现。
- **v1 兼容取舍（Round5 未收紧）**：未知 extra 字段仍被忽略（不拒绝，避免破坏 v1 对端）；非规范 base64 trailing pad bits 仍接受（与 Node 一致）；
  UTF-8 解码非 fatal（非法字节 → U+FFFD，而非报错）；`encodeV1*` 不校验 base64 / 字段长度；AES / v1 信封无明文/密文字节上限
  （storage-sdk 另有记录级上限）。这些是已登记 P2，收紧需另立 v2 / 兼容评估。
- 一次性请求 AES key 在 `sealV1Envelope` 内生成后，`finally` 做 best-effort `fill(0)`；调用方自持的 raw key、PEM 私钥字符串仍不可清零
  （宿主应限制生命周期）。`sealV1EnvelopeForKAT` 的调用方 key/iv 会被复制后清零副本，不改调用方缓冲。
- `@walnut/contract` 的 `walnut.runtime: "none"` 元数据未改（contract 的 `crypto-wire` 运行时被 crypto-sdk/storage-sdk/server 消费）；
  属 contract 包范围，留给后续元数据/文档修正。
- 无多标签 / 真实浏览器 E2E / 多端真机验证；`extractable` 迁移（Web vault / 设备私钥）未做（仍沿用旧行为；SDK 默认更严格，由兼容层显式 opt-in）。
- 纯 JS fallback 未在真实微信开发者工具/真机验证（只有 Node VM + 构建产物验证）；miniapp/mobile 组合根接入（`wx` RNG 池、补 `btoa`、
  设备私钥 AES-GCM/Keystore 包裹、`/aes-key` 解包、v1 纯 JS AES 适配）留给后续任务；WebCrypto 侧 PSS / PKCS#1 未实现；
  pure-js 只保证 v1 2048 profile（接受 >=2048 的 key，但明文仍预卡 190B、密文长度按 key 模长校验）；没有独立密码学审计。
- 文档站包表 / 计划 / 路线图未在本轮更新（可由 lead 汇总）；Round3 报告在
  `verification-artifacts/2026-12-19-round3/reports/crypto-sdk-implementation.md`，Round6 报告在
  `verification-artifacts/2026-12-19-round6/reports/rsa-provider-impl.md`，Round12 P-256 报告在
  `verification-artifacts/2026-12-21-round12/reports/p256-crypto-report.md`。

## 8. 相关

- [存储 / 加密 / 密钥 SDK 计划](../../../../apps/docs/src/zh-CN/content/shared/sign.md)
- [行业调研](../../../../apps/docs/src/zh-CN/content/shared/sign.md)
- [SDK 目录组规则](../README.md) · [`@walnut/sign-sdk`](../sign/README.md) · [`@walnut/request`](../../../business/request/README.md)

## 9. 登记面（Round3）

`pnpm-workspace.yaml` 的 `versioning.fixed` + 既有 `packages/platform-any/sdk/*`；`tooling/commitlint-config` 的 `crypto-sdk` scope；
`tooling/release/src/release/attribution.ts` 的 `'crypto-sdk'` 兜底；`knip.config.ts` 的 `packages/platform-any/sdk/crypto`；
`apps/admin` 与 `packages/platform-web/client` 的 `workspace:*` 依赖；`tooling/scripts` 的 `check-turbo-cache` 嵌套 SDK 夹具。
Round6 新增：`pnpm-workspace.yaml` catalog `node-rsa: 2.1.0`（精确钉版）；`@walnut/crypto-sdk` `dependencies.node-rsa: catalog:`；
`exports["./rsa-purejs"]`；`tsdown` 两个 fallback 构建对象（ESM/CJS/d.ts 子目录 + 浏览器 IIFE）；`verify-bundle` fallback 段。
Round12 新增：catalog `@noble/curves: 2.5.1` + `@noble/hashes: 2.5.1`（精确钉版，MIT）；`dependencies` 两项 `catalog:`；
`exports["./p256"]` / `exports["./p256-purejs"]`；`tsdown` 四个 P-256 构建对象（各自 ESM/CJS/d.ts 子目录 + 浏览器 IIFE）；
`src/p256*.ts`、`verify-bundle` P-256 段、red-line 例外收敛到 `p256-purejs.ts` / `p256-common.ts`。

## 10. 构建 / 产物 / 版本（Round5）

与 `@walnut/sign-sdk` 同一套打包口径：`tsdown`（Rolldown）出 ESM + CJS + `.d.ts` + 单文件 IIFE，
`javascript-obfuscator` 后处理单行 `.min.js`，`verify-bundle` 在 Node VM 实测。共享的混淆策略 / 产物基线 /
读数逻辑在 `@walnut/scripts/lib/sdk-bundle`；本包的包级向量与不变量在 `scripts/verify-bundle.ts`。

```bash
pnpm --filter @walnut/crypto-sdk build       # tsdown → obfuscate-iife → verify-bundle
pnpm --filter @walnut/crypto-sdk test:bundle # 只跑产物验证（需 dist 已存在）
```

| 产物（`dist/`，gitignored）          | 说明                                                                                                           |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `index.js` / `index.cjs`             | ESM / CJS；`@walnut/contract/crypto-wire` 已内联，无外部包依赖                                                 |
| `index.d.ts`                         | 独立消费方的 d.ts；仓库类型检查仍走 `types: ./src/index.ts`                                                    |
| `walnut-crypto-sdk.iife.js`          | tsdown 单文件 IIFE（压缩、未混淆；`globalName: WalnutCryptoSDK`）                                              |
| `walnut-crypto-sdk.min.js`           | 单行混淆版（固定 seed 20261219；字符串数组 base64 + 标识符 hex 改名）                                          |
| `crypto-sdk-artifacts.json`          | 大小 / gzip / 行数 / sha256 / 验证读数                                                                         |
| `rsa-purejs/index.js` / `index.cjs`  | fallback ESM / CJS；**仅** `node-rsa` 外部依赖（不内联），`@walnut/contract` 已内联                            |
| `rsa-purejs/index.d.ts`              | fallback 类型声明（`PureJsRsaRandomSource` 等）                                                                |
| `rsa-purejs/rsa-purejs.iife.js`      | 自包含 fallback IIFE（`globalName: WalnutCryptoRsaPureJs`；内联 node-rsa browser 入口 / @noble/hashes）        |
| `p256/index.js` / `index.cjs`        | WebCrypto P-256 ESM / CJS；**仅** `@noble/hashes/sha2.js` 外部依赖（SHA-256 指纹），`@walnut/contract` 已内联  |
| `p256/index.d.ts`                    | P-256 类型声明（`P256Provider` / `P256PrivateKeyInput` / 常量等；不暴露 noble 类型）                           |
| `p256/p256.iife.js`                  | WebCrypto P-256 自包含 IIFE（`globalName: WalnutCryptoP256`；内联 SHA-256，无 `@noble/curves`）                |
| `p256-purejs/index.js` / `index.cjs` | pure-JS P-256 ESM / CJS；外部依赖 `@noble/curves/*` + `@noble/hashes/sha2.js`（Node 24 CJS 走 `require(esm)`） |
| `p256-purejs/index.d.ts`             | pure-JS 类型声明（`createPureJsP256Provider` / `PureJsP256RandomSource` / `PURE_JS_P256_*` 等）                |
| `p256-purejs/p256-purejs.iife.js`    | 自包含 pure-JS IIFE（`globalName: WalnutCryptoP256PureJs`；内联 noble curves + hashes）                        |

- **IIFE 用途**：无构建工具的页面 / 外部端 / WebView 用 `<script src=".../walnut-crypto-sdk.min.js">` 引入，
  取 `globalThis.WalnutCryptoSDK`；单文件、无外部依赖、target es2018（运行需要 `crypto.subtle` /
  `TextEncoder` / `TextDecoder`；`crypto.subtle` 不可用即 `unsupported`，主 IIFE 不含 node-rsa）。纯 JS fallback 用
  `dist/rsa-purejs/rsa-purejs.iife.js`（`WalnutCryptoRsaPureJs.createPureJsRsaProvider`）或在构建链中走 `./rsa-purejs` 子路径。
  P-256 用 `dist/p256/p256.iife.js`（`WalnutCryptoP256.*`，需注入 `crypto`）或 `dist/p256-purejs/p256-purejs.iife.js`
  （`WalnutCryptoP256PureJs.*`，可无 `crypto`，需注入 `random` / `randomBytes` CSPRNG）；或走对应子路径。
- **verify-bundle**：AES-256-GCM 与 Node `aes-256-gcm` 参考实现逐字节一致；AES / RSA-OAEP / v1 信封在
  ESM dist 与 VM IIFE 之间双向往返；AAD / tag / 密文篡改被拒绝（typed `CryptoError`）；混淆后保留
  `WalnutCryptoSDK` 与公开 API 属性名、不保留内部标识符与明文常量（`AES_256_GCM` / `RSA-OAEP` /
  `decrypt-failed`）；**主入口 / 主 IIFE 无 `node-rsa`**；fallback 子路径产物存在、ESM/CJS 仅 external `node-rsa`、
  IIFE 自包含；VM 裸环境（仅文本 API + `getRandomValues`）完成 pure-js keygen + 与宿主 WebCrypto 双向 OAEP/PSS，
  无全局 crypto 时仅注入 random source 也完成同样流程并验证池耗尽 fail-closed。读数（含 fallback IIFE 字节数 /
  VM keygen ms / 随机消耗）写入 `dist/crypto-sdk-artifacts.json`。
  **P-256（Round12）**：子路径产物存在；主入口 / 主 IIFE / 混淆产物无 noble、不内联 P-256；`/p256` ESM/CJS 仅 external
  `@noble/hashes/sha2.js`，`/p256-purejs` ESM/CJS 仅 external noble（IIFE 自包含）；`import` / `require` 包 exports 解析实测；
  golden SPKI → `fp` / `kid`；golden 签名在 WebCrypto ESM/CJS、pure-js ESM/CJS、Node crypto 全部验证通过；VM WebCrypto
  keygen/sign ↔ 宿主 / Node 双向；VM 无 crypto 的 pure-js 验签通过、keygen fail-closed → `unsupported`；VM 注入 random
  的 pure-js keygen / sign（96B / 48B、`ensureCapacity(256/128)`）、耗尽 fail-closed 与恢复；VM 无 crypto 下 golden JWK
  导入 → RFC 6979 确定性签名逐字节一致 → JWK 导出 → 新 provider 恢复后同签名；high-S 在 WebCrypto / pure-js / Node 均接受。
- **source-first**：`source` 与 `types` 条件仍指 `src/index.ts`；只有 `import` / `require` / `default`
  走 `dist/`。`pnpm build`（turbo）按 `^build` 先构建本包，再构建依赖它的 storage-sdk / apps。
- **主包体积增量（Round6，相对 main `ac9ff7a8` 的 Round5 dist 读数）**：`index.js` 36,531 → 44,586 B、
  `index.cjs` 37,867 → 45,979 B、IIFE 15,276 → 18,618 B、min 35,542 → 42,710 B（新增的是 `RsaProvider` 主入口代码；
  **不含 node-rsa**）。fallback 另计：ESM 17,870 B（gzip 5,484）、CJS 19,216 B（gzip 5,914）、d.ts 8,442 B、
  IIFE 100,921 B（gzip 28,067）。admin dist 前后对比见 Round6 报告。
- **Round12 P-256 体积读数**（`dist/crypto-sdk-artifacts.json`，最后一次 build）：`p256/index.js` 28,556 B（gzip 7,824）、
  `p256/p256.iife.js` 17,927 B（gzip 6,437）；`p256-purejs/index.js` 29,506 B（gzip 8,358）、
  `p256-purejs/p256-purejs.iife.js` 57,089 B（gzip 19,501）。主入口读数：`index.js` 44,426 B（gzip 11,269）、
  `index.cjs` 45,819 B（gzip 11,517）、IIFE 18,618 B（gzip 5,452）、min 42,710 B（gzip 12,141）——主包不含
  `@noble/*` / P-256；P-256 只计入显式 import 该子路径的消费方。VM 读数：pure-js keygen 35–76 ms、sign 4–19 ms（Node VM，
  多次单次读数波动；不代表真机）。
- **版本**：`version: 0.3.2` 与 fixed 组一致；不单独 bump、不引入 SDK 私有 V1/V2 发布字段；wire 协议
  `v1` 名称与常量保持不变。
