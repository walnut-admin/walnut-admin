# `@walnut/crypto-sdk`

> **无状态密码学机制 SDK**（`packages/platform-any/sdk/crypto` → `@walnut/crypto-sdk`，`0.2.8`，private，随仓库单一 fixed 组发版）。
> 2026-12-19 Round3 经用户批准作为 SDK 准入例外落地：当前真实客户端消费者只有 admin（服务端为 v1 wire 对端），
> **先做内部 core**，不承诺对外稳定公共 API；storage / auth SDK 落地后按需复用。
>
> 它只回答「怎么算」：AES-256-GCM / RSA-OAEP-SHA256 原语、字节 / base64 编码、v1 字段信封编解码、
> 混合信封的 `seal` / `open`、单步握手命令、typed errors、KAT。**不读存储、不发 HTTP、不做重试 / 降级 / force、
> 不认识业务码和端点、不 import admin / store / IDB / DOM / wx / Capacitor。**

## 1. 边界（先看这一节）

| 关注点                                                             | `@walnut/crypto-sdk`（本包）              | 谁拥有                                                     |
| ------------------------------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------- |
| AES-GCM / RSA-OAEP / 编码 / CSPRNG                                 | **拥有**（WebCrypto 封装，无纯 JS 回退）  | 本包                                                       |
| v1 请求 / 响应信封 wire 编解码、60B `key\|iv\|tag` blob            | **拥有**（逐字节兼容现有 admin / 服务端） | 本包                                                       |
| `seal` / `open`、wrap / unwrap、RSA keypair 生成与 PEM 导入导出    | **拥有**（单步、显式、无状态）            | 本包                                                       |
| 哪些字段 / 端点要加密、何时加密（签名之前）                        | 不做                                      | `@walnut/request` + admin adapter                          |
| 40011 / 40012 / 40112 / 40113 / 40119、重试预算、重放、force、自愈 | **不认识、不内置**                        | `@walnut/request` + admin（`sign-aes-key-recovery.ts` 等） |
| 密钥持久化、IDB、keyring、rotation、`extractable` 迁移             | 不做（`CryptoKey` 由调用方持有）          | storage-sdk / 平台 adapter                                 |
| HMAC / HKDF / 签名原文 / 签名头                                    | 不做（避免与 sign-sdk 双 owner）          | `@walnut/sign-sdk`                                         |
| 40119 step-up / UI / 路由 / 日志脱敏                               | 不做                                      | admin / request / UI                                       |
| 40119 之外的业务错误码、HTTP、日志                                 | **无**（连 `console` 都没有）             | 调用方                                                     |

红线由 `src/red-line.test.ts` 静态扫描守：只允许 relative import 与 `@walnut/contract/crypto-wire`；
禁止 DOM / wx / Capacitor / Node 运行时 / 存储 / HTTP / UI 全局，禁止业务码 / 端点 / `ResponseDecryptError` / `retry` / `force`；
`dependencies` 只有 `@walnut/contract`。`package.json` 的 `walnut.platform = any`、`walnut.type = sdk`。

**安全边界不夸大**：本包是字段级补充机密性的机制层，不是全量加密、不是用户认证、不防 XSS / 主动 MITM / 重放 / 回滚；
真正的边界仍是 TLS + CSP / 依赖治理 + 服务端撤销 + OS 密钥库。没有纯 JS AES / RSA 回退：`crypto.subtle` 不可用时
直接抛 `unsupported`，由调用方 fail-closed。v1 **没有 AAD 参数**；`aesGcmEncrypt` 的 AAD 只供新调用方（如 storage v2）使用，
不会进入 v1 信封。密钥 / 明文 / 密文 / 信封 / PEM 不进入错误信息与日志。

## 2. 公开 API（`src/index.ts` 显式导出，无 `export *`）

### 2.1 编码 / 字节（`encoding.ts`）

- `utf8ToBytes(text)` / `bytesToUtf8(bytes)`
- `bytesToBase64(bytes)` / `base64ToBytes(text)`：**标准 Base64（`+` `/`，带 `=` padding）**，与现有 `btoa` / `js-base64` / Node `Buffer.toString('base64')` 一致；
  decode 严格校验（URL-safe、缺 padding、空白、非法字符 → `invalid-input`）。
- `concatBytes(...parts)`；类型 `Bytes = Uint8Array<ArrayBuffer>`。

### 2.2 AES-256-GCM（`aes-gcm.ts`）

```ts
import { aesGcmDecrypt, aesGcmEncrypt, generateAes256Key } from '@walnut/crypto-sdk'

const key = await generateAes256Key({ extractable: true }) // 默认 non-extractable
const { iv, ct, tag } = await aesGcmEncrypt({ key, plaintext: 'hello', aad: optionalAad })
const plain = await aesGcmDecrypt({ key, iv, ct, tag, aad: optionalAad }) // Uint8Array，不返回 null
```

- `aesGcmEncrypt({ key, plaintext, iv?, aad?, crypto? })` → `{ iv, ct, tag }`：`key` 可为 32B raw 或 `CryptoKey`；
  IV 默认每次 `getRandomValues` 随机 12B（仅 KAT 才传 `iv`）；tag 16B；`plaintext` 支持 `string` / `Uint8Array`。
- `aesGcmDecrypt({ key, iv, ct, tag, aad?, crypto? })` → `Uint8Array`。错 key / IV / tag / AAD、篡改密文 →
  `CryptoError('decrypt-failed', { stage: 'aes' })`，**绝不返回 `null`**；错 key / IV / tag 长度 → `invalid-input`。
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

- 固定 v1 profile：2048-bit、publicExponent 65537、OAEP + MGF1 都用 SHA-256；`RSA_OAEP_*` 常量导出。
- `generateRsaOaepKeyPair({ extractable?, modulusLength?, crypto? })` → `{ publicKey, privateKey }`；默认 `extractable: false`，
  `modulusLength` 默认 / 最小 2048（弱 key 直接 `invalid-input`）。`generateRsaOaepKeyPairPem()` 是显式导出 PEM 的便捷命令。
- `rsaOaepEncrypt(publicKey | spkiPem, plaintext)`：**>190B（2048-bit OAEP-SHA256 上限）→ `payload-too-large`**，在调用 WebCrypto 前拒绝。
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
  openV1Envelope,
  encodeV1RequestEnvelope,
  decodeV1RequestEnvelope,
  wrapV1KeyMaterial,
  unwrapV1KeyMaterial,
} from '@walnut/crypto-sdk'

// admin 请求 / 响应 adapter 的真实入口（wire 与旧 admin 逐字节一致）
const encoded = await encryptRequestField(plaintext, serverPublicKeyPem)
const text = await decryptResponseField(encodedServerResponse, clientPrivateKeyPem)

// 低层：请求信封对象（确定性向量可传 KAT-only 的 key / iv）
const envelope = await sealV1Envelope({ plaintext, recipientPublicKeyPem })
await openV1Envelope(envelope, recipientPrivateKeyPem)
encodeV1RequestEnvelope(envelope) / decodeV1RequestEnvelope(encoded)

// 单步握手：60B key|iv|tag blob 的 RSA 包裹 / 解包（响应信封的 key 字段）
const wrappedKey = await wrapV1KeyMaterial({ key, iv, tag }, clientPublicKeyPem)
const material = await unwrapV1KeyMaterial(wrappedKey, clientPrivateKeyPem)
```

- `seal = encryptRequestField`（或对象级 `sealV1Envelope`）；`open = decryptResponseField`（响应形状专用）/
  `openV1Envelope`（请求形状的逆，供 KAT / 服务端方向使用）。
- `encryptRequestField` 每次生成**全新 32B AES key + 12B IV**；`key` / `iv` 仅在 `sealV1Envelope` 的
  KAT / 确定性向量选项里可传，生产禁止复用。
- 解析严格：非 base64 / 非 JSON / `enc` 不对 / 字段缺失或类型错 / iv 不是 12B / tag 不是 16B → `invalid-input` + stage `parse`；
  错私钥 / 错 RSA 密文 → stage `rsa`；60B blob 长度不对 / GCM tag 不符 → stage `aes`。
- **v2 不在这里偷塞字段**：版本 / `kid` / AAD / HPKE / 双读需另立契约 + 服务端 + 测试；本包只保留 v1 兼容 profile。

### 2.5 Typed errors（`errors.ts`）

```ts
export type CryptoErrorCode =
  | 'invalid-input'
  | 'decrypt-failed'
  | 'key-unavailable'
  | 'payload-too-large'
  | 'unsupported'
export type CryptoErrorStage = 'parse' | 'rsa' | 'aes' | 'key'
```

- `CryptoError extends Error`：稳定 `code` + 可选 coarse `stage`；message 只有 `crypto: <code> (stage)`；
  **不带** 密钥 / 明文 / 密文 / 信封 / 底层 WebCrypto 异常原文。`isCryptoError` 类型守卫。
- 无业务错误码（40011 / 40012 / 40119 …）；不 import `ResponseDecryptError`。admin 的
  `decryptResponseValue` 负责把 `CryptoError.stage` 映射回既有 `ResponseDecryptError(stage)`，保持
  `parse | rsa | aes` 语义与 `/security/sign/aes-key` 自愈。
- 注入：所有异步 API 接受 `{ crypto?: CryptoProviderInput }`（`globalThis.crypto` / Node `crypto.webcrypto` / 最小
  `{ subtle, getRandomValues }` 均可）；默认 `globalThis.crypto`。`crypto.subtle` 缺失 → `unsupported`。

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

## 5. KAT / 对拍 / 验证矩阵

`pnpm --filter @walnut/crypto-sdk test` → **5 files / 43 tests**；`types:check` 通过。测试全部用运行时随机生成的测试密钥
（不落盘、不提交真实密钥），固定向量为公开 NIST / 自造 KAT（标注 test-only），不是生产材料。

| 类别         | 用例 / 真源                                                                                                                                                                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AES-GCM      | NIST SP 800-38D test case 14：zero key/IV + 16 零字节明文 → `ct=zqdAPU1ga24HTsXTuvOdGA==`，`tag=0NHIp5mZa/AmW5i11Iq5GQ==`                                                                                                                                                                    |
| AES-GCM KAT  | key `000102…1f` + iv `000102…0b` + `walnut-crypto-sdk-v1-kat` → `ct=MGO6dbCR73j/OOf/3sQLCej78QXdED4I`、`tag=oZ3D40N9sjrtUmXNfTV4Uw==`；AAD=`test-aad` → tag `Xefnz1NZ0pMaIJbasa5Srg==`（Node `createCipheriv` 对拍）                                                                         |
| AES-GCM 失败 | 错 key / 错 IV 值 / 错 tag 值 / 篡改 ct / 错 AAD → `decrypt-failed`；错 key/IV/tag 长度 → `invalid-input`；组合格式；随机 IV 不复用；non-extractable key                                                                                                                                     |
| RSA-OAEP     | 2048 生成 / 32B、190B 边界、空、UTF-8 往返；191B → `payload-too-large`；篡改 / 错私钥 / 短密文 → `decrypt-failed`；弱 modulus 拒绝                                                                                                                                                           |
| RSA 对拍     | SDK PEM ↔ Node `publicEncrypt` / `privateDecrypt`（RSA_PKCS1_OAEP_PADDING + sha256）双向；Node 生成 PEM 导入 SDK 双向                                                                                                                                                                        |
| v1 请求      | 固定 AES key/IV 的 `ct` / `tag` 与 Node 逐字节一致；`encodeV1RequestEnvelope` === `Buffer.from(JSON.stringify(envelope)).toString('base64')`（旧 `btoa` 同口径）；字段顺序 `enc,key,iv,ct,tag`；`RSA 包裹=32B KAT key`；服务端参考解密可解 SDK 密文；旧 admin 形状（Node 复刻）可被 SDK 打开 |
| v1 响应      | 服务端参考（Node）加密 → SDK `decryptResponseField` 成功（含 unicode / 空串）；60B blob 布局由 Node 解包验证；`wrapV1KeyMaterial` / `unwrapV1KeyMaterial` 往返；`encodeV1ResponseEnvelope` 逐字节对拍                                                                                        |
| v1 失败      | 坏 base64 / 坏 JSON / 错 `enc` / 缺字段 / 错 iv/tag 长度 → stage `parse`；错私钥 → stage `rsa`；短 blob / 篡改密文 → stage `aes`；错误 message / stack 不含明文、密文、wrapped key、PEM                                                                                                      |
| 红线         | 源文件静态扫描：只允许 relative + `@walnut/contract/crypto-wire`；无 DOM/wx/Capacitor/Node/存储/HTTP/console/业务码/端点/retry/force；deps 仅 contract                                                                                                                                       |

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
`pnpm-workspace.yaml` 单一 `versioning.fixed` 组（当前 `0.2.8`），无 SDK 私有发布版本。详见 §10。

## 7. 未做 / 已知限制

- 无 npm 发布（private）；ESM / CJS / `.d.ts` / IIFE / 混淆产物只落 gitignored 的 `dist/`，不随仓库提交。
- 无 v2 信封（版本 / `kid` / AAD / 双读）、无 HPKE、无后量子；无服务端实现改动。
- 无 `KeyStore` / `ServerKeyPort` 实现，无「自动取公钥 / 注册 / force / 失效 / 轮换」状态机（归 storage-sdk / auth-sdk / admin adapter）。
- 无纯 JS AES / RSA 回退；`crypto.subtle` 不可用即 `unsupported`（非安全上下文 / 老 WebView 由上层能力探测处理）。
- 无多标签 / 真实浏览器 E2E / 多端真机验证；`extractable` 迁移（Web vault / 设备私钥）未做（仍沿用旧行为；SDK 默认更严格，由兼容层显式 opt-in）。
- 文档站包表 / 计划 / 路线图未在本轮更新（可由 lead 汇总）；本报告在 `verification-artifacts/2026-12-19-round3/reports/crypto-sdk-implementation.md`。

## 8. 相关

- [存储 / 加密 / 密钥 SDK 计划](../../../../apps/docs/src/zh-CN/content/plans/storage-crypto-sdk-plan.md)
- [行业调研](../../../../apps/docs/src/zh-CN/content/industry-research/storage-crypto-sdk-research.md)
- [SDK 目录组规则](../README.md) · [`@walnut/sign-sdk`](../sign/README.md) · [`@walnut/request`](../../../business/request/README.md)

## 9. 登记面（Round3）

`pnpm-workspace.yaml` 的 `versioning.fixed` + 既有 `packages/platform-any/sdk/*`；`tooling/commitlint-config` 的 `crypto-sdk` scope；
`tooling/release/src/release/attribution.ts` 的 `'crypto-sdk'` 兜底；`knip.config.ts` 的 `packages/platform-any/sdk/crypto`；
`apps/admin` 与 `packages/platform-web/client` 的 `workspace:*` 依赖；`tooling/scripts` 的 `check-turbo-cache` 嵌套 SDK 夹具。

## 10. 构建 / 产物 / 版本（Round5）

与 `@walnut/sign-sdk` 同一套打包口径：`tsdown`（Rolldown）出 ESM + CJS + `.d.ts` + 单文件 IIFE，
`javascript-obfuscator` 后处理单行 `.min.js`，`verify-bundle` 在 Node VM 实测。共享的混淆策略 / 产物基线 /
读数逻辑在 `@walnut/scripts/lib/sdk-bundle`；本包的包级向量与不变量在 `scripts/verify-bundle.ts`。

```bash
pnpm --filter @walnut/crypto-sdk build       # tsdown → obfuscate-iife → verify-bundle
pnpm --filter @walnut/crypto-sdk test:bundle # 只跑产物验证（需 dist 已存在）
```

| 产物（`dist/`，gitignored） | 说明                                                                  |
| --------------------------- | --------------------------------------------------------------------- |
| `index.js` / `index.cjs`    | ESM / CJS；`@walnut/contract/crypto-wire` 已内联，无外部包依赖        |
| `index.d.ts`                | 独立消费方的 d.ts；仓库类型检查仍走 `types: ./src/index.ts`           |
| `walnut-crypto-sdk.iife.js` | tsdown 单文件 IIFE（压缩、未混淆；`globalName: WalnutCryptoSDK`）     |
| `walnut-crypto-sdk.min.js`  | 单行混淆版（固定 seed 20261219；字符串数组 base64 + 标识符 hex 改名） |
| `crypto-sdk-artifacts.json` | 大小 / gzip / 行数 / sha256 / 验证读数                                |

- **IIFE 用途**：无构建工具的页面 / 外部端 / WebView 用 `<script src=".../walnut-crypto-sdk.min.js">` 引入，
  取 `globalThis.WalnutCryptoSDK`；单文件、无外部依赖、target es2018（运行需要 `crypto.subtle` /
  `TextEncoder` / `TextDecoder`；`crypto.subtle` 不可用即 `unsupported`，本包无纯 JS AES/RSA 回退）。
- **verify-bundle**：AES-256-GCM 与 Node `aes-256-gcm` 参考实现逐字节一致；AES / RSA-OAEP / v1 信封在
  ESM dist 与 VM IIFE 之间双向往返；AAD / tag / 密文篡改被拒绝（typed `CryptoError`）；混淆后保留
  `WalnutCryptoSDK` 与公开 API 属性名、不保留内部标识符与明文常量（`AES_256_GCM` / `RSA-OAEP` /
  `decrypt-failed`）。读数写入 `dist/crypto-sdk-artifacts.json`。
- **source-first**：`source` 与 `types` 条件仍指 `src/index.ts`；只有 `import` / `require` / `default`
  走 `dist/`。`pnpm build`（turbo）按 `^build` 先构建本包，再构建依赖它的 storage-sdk / apps。
- **版本**：`version: 0.2.8` 与 fixed 组一致；不单独 bump、不引入 SDK 私有 V1/V2 发布字段；wire 协议
  `v1` 名称与常量保持不变。
