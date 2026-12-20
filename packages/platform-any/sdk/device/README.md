# `@walnut/device-identity-sdk`

> 设备身份域核心 SDK：Device ID 客户端状态机 + 设备 RSA 密钥生命周期（TTL / 旧钥 proof / 换钥 / 重置）+
> R2-B PoP（`challenge → initial`）+ `aesKey` 解包 / 设备签名材料 provider（platform-any，纯 TS，无 HTTP 依赖）。
> 设计真源：[ADR 0056](../../../../apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md)、
> Round11 设备身份 SDK 设计报告（`verification-artifacts/2026-12-20-round11/reports/device-identity-sdk-design.md`）。
> 运行时仅依赖 `@walnut/crypto-sdk`（RSA-OAEP / v1 字段信封原语，构建内联）；存储 / 传输 / RNG / 时钟 /
> `normalizeError` 全部端口注入。**不 import** `sign-sdk` / `auth-sdk` / `request` / `storage-sdk` / `api-types`。

## 它是什么 / 不是什么

**是**：设备身份域的一套状态机——`Device ID` 客户端 `ensure / reset`；设备 RSA（RSA-OAEP-SHA256 2048、
e=65537、约 30 天）生成 / 加载 / 过期 / 计划内换钥 / 清理；PoP `challenge → 解 nonce →（旧钥 proof）→
initial`；R2-B `rotate / reset` 编排；`/security/sign/aes-key` 取回、用设备私钥解 v1 响应信封、严格校验
明文 `aesKey`，产出只存内存的 `DeviceSigningMaterial { aesKey, hkdfInfo }`；以及与 `@walnut/auth-sdk`
`SignMaterialProvider` 同形的 `read / issue / persist / clear` 适配。

**不是**（防膨胀，详见 ADR 0056 §Decision / 设计报告 §2）：

- 不拥有 server：Device ID 签发 / `DeviceGuard` / `/sign/*` 权威校验 / challenge 存储 / 锁 / 限流 /
  reset 授权与审计 / 设备管理（lock / ban / list / 强制下线）与 UI。SDK **不生成 / 不派生** Device ID，
  只接受 server 签发值；也不模拟服务端校验。
- 不拥有登录 / 会话 / refresh / `sessionKey` / `exportKey` / P-256；不 import `auth-sdk`、`sign-sdk`、
  `request`、`storage-sdk` 或平台 adapter。
- 不做 HTTP：不认业务码、不做请求重试 / 重放预算 / step-up 流程 / endpoint policy / 40605 自愈编排。
  adapter 把业务码归一为 `DeviceIdentityError`（可经 `normalizeError` 注入映射）；SDK 只做显式
  `autoRecover: 'reset-once'` 与“`/aes-key` 解包失败 → 强制重登记一次”的协议自愈。
- 不做字段信封策略：只经 `getActivePrivateKey()` 给活动设备私钥句柄（不导出 / 不打印）；字段解密范围、
  白名单、40011 恢复仍归 `crypto-sdk` 原语 + `request` transforms。
- 不拥有 `aesKey` 生命周期：解包在本包；缓存 / force / invalidate 在 `auth-sdk` `SignMaterialCoordinator`
  （或宿主），使用（HKDF / HMAC）在 `sign-sdk` / `request`。本包不碰 `sessionKey`、不复制
  `walnut-admin-api-sign-v1` 等 HKDF 缺省值（缺 `hkdfInfo` 时须宿主注入 `hkdfInfoFallback`）。
- 不拥有桌面快捷登录 Ed25519 批准钥（ADR 0042，`auth_device_key`）、CAP / 风险 / 设备指纹 / 设备证明。
- 不统一三端存储实现 / 不重写 Web non-extractable 语义；不保证多标签并发安全（adapter 用 CAS + Web Locks /
  广播；本包只保证单实例串行 / 单飞）。

## 子路径与导出面

`package.json` exports：`.`（根门面 + 全部公共 API）、`./id`、`./key`、`./pop`、`./handshake`、`./errors`。
IIFE 全局名：`WalnutDeviceIdentitySDK`（`dist/walnut-device-identity-sdk.min.js`）。

| 子路径        | 导出（核心）                                                                                                                                                                                                                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.`           | `createDeviceIdentity`、`createDeviceIdManager`、`createDeviceKeyManager`、`createSignMaterialProvider`、`createDeviceKeyCryptoPort`、`createWebCryptoDeviceKeyCryptoPort`、`createMemoryDeviceKeyStore`、`runSignInitialPop`、`fetchDeviceSigningMaterial`、错误类 / 判据 / 公共类型（显式列表，无 `export *`） |
| `./id`        | `createDeviceIdManager`、`isValidDeviceId`、`WALNUT_DEVICE_ID_PREFIX`、`DEVICE_ID_PATTERN`、`DeviceIdPort`、`DeviceIdManager`                                                                                                                                                                                    |
| `./key`       | `createDeviceKeyManager`、`createMemoryDeviceKeyStore`、`createDeviceKeyCryptoPort`、`createWebCryptoDeviceKeyCryptoPort`、`isValidDeviceRsaKeyRecord`、`isDeviceRsaKeyRecordExpired`、`toDeviceRsaKeyInfo`、`DEVICE_RSA_KEY_TTL_MS`、`DEVICE_RSA_KEY_KID_PREFIX`、记录 / 端口 / provider 类型                   |
| `./pop`       | `parseSignChallenge`、`decryptSignChallengeNonce`、`buildSignInitialRequest`、`validateSignInitialResponse`、`runSignInitialPop`                                                                                                                                                                                 |
| `./handshake` | `fetchDeviceSigningMaterial`、`parseSignAesKeyResponse`、`isValidPlainAesKey`、`createSignMaterialProvider`、`DeviceSigningMaterial`、`DeviceSignMaterialProvider`                                                                                                                                               |
| `./errors`    | `DeviceIdentityError`、`isDeviceIdentityError`、`isOldKeyProofRequiredError`、`toDeviceIdentityError`、`sanitizeDeviceIdentityReason`、错误码 / 操作类型                                                                                                                                                         |

## 端口与适配器职责

| 端口                                       | 谁实现                                                                                                                                                                                | 约定                                                                                                                                                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DeviceIdPort`                             | admin：`app-geo-ip` localStorage 标记 + `initialDeviceAPI`（cookie 由浏览器带）；miniapp：auth-token 存储 + `api/device`；mobile：`SessionStore` + `api/device`                       | `read/write/clear` 同步操作本端标记；`register()` 只调 `POST /system/device/initial` 并返回 `{ deviceId }`（payload / sr / vp / geo / cookie / header 全在 adapter）。SDK 校验 `d1_` + 32 位小写 hex 后 `write`                  |
| `DeviceKeyStorePort<K>`                    | Web：`@walnut/client/persistent/rsa-keypair`（IDB CAS、non-extractable `CryptoKey`）；miniapp：`wxEncryptedStorage` 记录；mobile：Keystore 安全槽；测试：`createMemoryDeviceKeyStore` | 单槽：`load()`（**不要**静默删过期记录）、`createIfAbsent(candidate)`（CAS：已有则返回已有记录）、`remove(kid?)`（给 kid 时仅匹配才删）。磁盘 schema 由 adapter 映射，SDK 只认 `v:1` 内存合同                                    |
| `DeviceKeyCryptoPort<K>`                   | `createDeviceKeyCryptoPort(provider)`（crypto-sdk `RsaProvider` 句柄；WebCrypto 自动桥接 v1 解包）；`createWebCryptoDeviceKeyCryptoPort()`（裸 `CryptoKey`）；或 adapter 自定义       | `generateKeyPair()` → SPKI PEM + 不透明私钥句柄（Web 必须 non-extractable）；`decryptChallenge(handle, base64)` → nonce；`decryptResponseField?(encoded, handle)` → v1 响应字段明文。**`K` 是句柄**，SDK 不序列化 / 不导出私钥   |
| `DeviceHandshakeTransport`                 | 各端 API 层（admin `api/security/sign.ts`；miniapp `http-client` / axios；mobile `request` / fetch client）                                                                           | `challenge` / `initial` / `aesKey` / `reset` 四个协议调用；返回值由 SDK 校验。adapter 负责 payload 组装、header / cookie、业务码 → `DeviceIdentityError`（或 `normalizeError` 钩子）、HTTP 重试 / refresh / step-up 预算         |
| `DeviceRandomPort`                         | 缺省 `globalThis.crypto.getRandomValues`；miniapp / mobile 注入自己的 CSPRNG 池                                                                                                       | 只用于生成本地 `kid`（`dk1-<16hex>`，不进 wire）；不可用 / 非法字节 → `random-unavailable`，绝不回退 `Math.random`。RSA 密钥随机性在 provider 内                                                                                 |
| `clock`                                    | 缺省 `Date.now`；可传 `{ now() }` 或 `() => number`                                                                                                                                   | 计算 `createdAt` / `expiresAt` / `expired`（注意：**不是** `Date.now` 自动过期 job，无定时器）                                                                                                                                   |
| `popExtensions`（可选）                    | admin pre-auth B2 等宿主                                                                                                                                                              | `challengeExtra()` / `initialExtra(context)` 返回的字段放在 transport 请求的 `extra` 下，adapter 合并进 body（核心 PoP 字段永远由 SDK 写入，不可覆盖）；P-256 签名 / 存储归宿主                                                  |
| `normalizeError(error, operation)`（可选） | 各端 adapter                                                                                                                                                                          | 把业务码 / axios 风格错误映射成 `DeviceIdentityError`（如 40099 → `challenge-rejected`、40012 → `key-unavailable`、40119 → `reset-step-up-required`、40605 → `device-binding-lost`、42900 → `rate-limited`）；SDK 自身不读数字码 |

## 快速开始（组合根接线示意）

```ts
import { createRsaProvider } from '@walnut/crypto-sdk'
import { createDeviceIdentity } from '@walnut/device-identity-sdk'
import { createDeviceKeyCryptoPort } from '@walnut/device-identity-sdk/key'

const identity = createDeviceIdentity({
  deviceId: deviceIdPort, // read / write / clear / register
  keyStore: deviceKeyStore, // load / createIfAbsent / remove（CAS）
  keyCrypto: createDeviceKeyCryptoPort(createRsaProvider(), {
    decryptResponseField: myV1FieldUnwrap, // 仅 pure-JS 句柄需要；WebCrypto provider 自动桥接
  }),
  transport: handshakeTransport, // challenge / initial / aesKey / reset
  // clock?: { now: Date.now }, random?: { randomBytes }, keyTtlMs?: 30d,
  // hkdfInfoFallback?: '…', // 响应缺 hkdfInfo 时的宿主兜底（SDK 不复制 sign-sdk 常量）
  // popExtensions?: { challengeExtra, initialExtra }, // admin pre-auth B2 等
  normalizeError: mapBusinessError, // 业务码 → DeviceIdentityError
})

// 1) 启动 / 登录前：确保 Device ID（absent → server 注册；已有合法值直接返回；单飞）
const deviceId = await identity.ensureDeviceId()

// 2) 取设备签名材料：本地 key（无则生成）→ PoP 登记（force 由宿主选）→ /aes-key → 解 v1 信封 → 校验 aesKey
const material = await identity.ensureSigningMaterial({
  // force: true,          // 丢弃缓存材料后重取；同时作为 registerForce 缺省
  // registerForce: false, // PoP force；admin 启动 false，native 现行固定 true
  // autoRecover: 'none',  // 默认不自动 reset；native 可显式 'reset-once'
})
// material = { aesKey, hkdfInfo }，仅内存；交给 auth-sdk coordinator / sign 层使用

// 3) 高价值业务前的强制刷新 / 找回（宿主自行决定）
const fresh = await identity.ensureSigningMaterial({ force: true })
const reset = await identity.resetKey({ method: 'mfa', credential: '123456' }) // reset → 首次登记 → 重新取材料

// 4) 计划内换钥（新旧私钥都在手；旧钥解 previousChallenge；server 接受后才换本地槽位）
const rotated = await identity.rotateKey()

// 5) 登出：只清内存材料（设备 RSA / deviceId / 会话都不动）
identity.clearSigningMaterial()

// 6) 登录前丢钥 / 换设备身份：新 deviceId → 删本地旧钥 → 清材料（先新身份、后删旧钥）
const newDeviceId = await identity.resetDeviceIdentity()
```

`@walnut/auth-sdk` 适配（结构同形、**本包不 import auth-sdk**）：

```ts
import { createSignMaterialProvider } from '@walnut/device-identity-sdk/handshake'

const provider = createSignMaterialProvider(identity) // { read, issue({force}), persist(no-op), clear }
// 交给 createSignMaterialCoordinator({ provider })（admin / miniapp 现有接线；mobile 迁移时补上）
```

`DeviceSigningMaterial` 带可选 `expiresAt?` 仅为满足 `SignMaterial` 结构约束；本包不设置（材料失效由服务端 /
`clearSigningMaterial` / 换钥 / reset / 设备 ID 变化驱动）。

## 状态机与不变量

### Device ID（`/id`）

```text
absent ──ensureDeviceId()──▶ register() → [isValidDeviceId?] ──✔──▶ write → present
   ▲                                   └─✘──▶ DeviceIdentityError('invalid-device-id')（不写盘、不空转）
present ──ensureDeviceId()──▶ present（不重复请求）
present ──resetDeviceId()──▶ clear() → register() → present(new)
```

- 并发 `ensureDeviceId` 单飞；`resetDeviceId` 与 ensure 串行——reset 已发起时新的 ensure 等它完成后再读新值
  （不会拿到 reset 前旧值）；reset 失败时本地保持已清空状态，下次 ensure 重新注册。
- 触发 reset 的是宿主（40605 自愈、登录前丢钥、bootstrap 判据），**不是 SDK 自动**；40606 / 40607 永不自愈。
- root `resetDeviceId()` 只换 ID + 清材料（本地 RSA 保留，可由新 deviceId 重新登记）；`resetDeviceIdentity()`
  才“先新 ID、后删旧钥、清材料”。任何**外部观察到的** deviceId 变化同样清材料缓存并作废在途材料（key 保留）。

### 设备 RSA 密钥（`/key`）

- 生成：`keyCrypto.generateKeyPair()`（RSA-OAEP-SHA256 2048 / e=65537；Web `extractable:false` fail-closed）+
  随机 `kid` + `createdAt / expiresAt`（`keyTtlMs` 默认 30 天）。
- `ensureKeyPair()`：加载 / 生成 / `createIfAbsent` CAS；并发单飞；**过期记录不删**，返回 `info.expired: true`。
  损坏记录（形状非法）清掉后重建；store 读失败 → `store-unavailable`（不当损坏、不删）。
- 单飞 / 串行：`inspectStoredKey` / `ensureKeyPair` / `commitCandidate` / `removeLocalKey` 串行；`generateCandidate()`
  只生成不落盘；server 接受后 `commitCandidate(candidate, previous)`（remove 旧 → createIfAbsent 新 → 返回不是候选
  → `key-commit-conflict`）。

### PoP / R2-B（`/pop`）

```text
challenge {rsaPubKey, force}
  → 当前私钥 RSA-OAEP 解 challenge 得 nonce
  → previousChallenge? ──无旧私钥 / 解不开──▶ old-key-proof-required（或 previous-challenge-decrypt-failed）
  → initial {rsaPubKey, force, challengeId, nonce, previousNonce?}
      true                                    → accepted
      字符串 === 提交公钥 PEM                  → already-registered（!force 已登记回吐）
      另一把已登记 PEM                         → old-key-proof-required(reason: registered-key-mismatch)
      false / null / 畸形                      → initial-rejected
```

- `force` 由调用方显式选：`registerKey({ force })`；`ensureSigningMaterial({ registerForce })`（缺省 = `force`）。
  同钥 force 在 server 是幂等写路径（仍需 challenge PoP）；不同钥 force 触发 R2-B 双 proof。
- **旧钥 proof 失败不自动 reset**：`autoRecover` 缺省 `'none'`；只有显式 `'reset-once'` 才在旧 proof 不可用时
  `POST /security/sign/reset` 一次 → 当前钥 force 首次登记。reset 后仍要求旧 proof 直接抛
  `old-key-proof-required`（不循环）；每会话最多一次 reset 的闸门仍归 app（`SignKeyResetRequired` / 恢复页）。
- `resetKey(input?, { registerForce? })`：清材料（同步）→ `transport.reset(input)`（40119 / 42900 / 会话类错误原样
  传播）→ 首次登记 → 取材料并返回；reset 失败时旧钥 / 旧 server 登记不动，材料保持清空。
- 旧钥丢失（force=false 时 server 回吐别的已登记 PEM，或 force 换钥解不开旧 challenge）统一归
  `old-key-proof-required` / `previous-challenge-decrypt-failed`，可被 `isOldKeyProofRequiredError` 识别。

### 过期（本地 TTL 30 天）

- `ensureKeyPair()` **不删过期记录**（返回 `expired: true`）；`registerKey()` / `ensureSigningMaterial()` 见到过期时：
  生成新候选 → `force=true` 双 proof（旧钥解 `previousChallenge`）→ server 接受 → `commitCandidate` 提交新钥
  → 清旧材料。**先旧钥 proof、不先删旧钥**，避免“本地 TTL 先于 server 缓存到期 → 直接删旧钥 → 误入丢钥恢复”。
- 旧 proof 不可用且 `autoRecover: 'reset-once'` → reset 一次后候选 force 首次登记；旧 proof 不可用且
  `autoRecover: 'none'` → 抛错，旧过期记录 / 旧材料保持（旧 server 登记不动）。
- 续期失败（network / challenge 错）不落半成品：候选不写 store；旧记录仍在；旧材料缓存保持（旧钥仍是 server
  登记钥）。续期成功才清旧材料并切新钥。
- `ensureSigningMaterial()` 在“缓存材料对应的 key 已过期（`peekKeyInfo().expired`）”时不会直接返回缓存，而是走
  上述续期再取新材料。

### `aesKey` / 签名材料（`/handshake`）

- `/aes-key` 响应：`{ aesKey: <v1 响应信封字符串>, hkdfInfo? }`；`aesKey` 必填字符串，`hkdfInfo` 非空且 ≤256，
  缺失（或 null）时用宿主 `hkdfInfoFallback`，都没有 → `aes-key-rejected`（`hkdf-info-missing`）。
- 解包：`crypto.decryptResponseField(encoded, privateKey)` → 明文；不允许空白 / 非 URL-safe base64url / 长度不在
  16–128 → `aes-key-rejected`（`invalid-aes-key-plaintext`）；解包失败 → `material-decrypt-failed`。缺
  `decryptResponseField` 能力 → `crypto-unavailable`（`response-field-unwrap-unavailable`；**不复制 v1 信封**）。
- 解包失败协议自愈：强制重登记一次（`force=true`）→ 重取一次；第二次仍失败 → 抛 `material-decrypt-failed`，
  不缓存半成品。若重登记时旧 proof 不可用，按 `autoRecover` 决定是否 reset-once。
- 材料**只存内存**：`clearSigningMaterial()` 只清材料；换钥成功 / reset / 设备 ID 变化 / `resetDeviceIdentity()` /
  `removeLocalKey()` 清材料；登出只调 `clearSigningMaterial()`，不动 keypair / deviceId。
- 单飞：并发 `ensureSigningMaterial()` 共享同一在途 Promise；`force: true` 作废旧材料与旧在途结果（旧等待者得
  `operation-superseded`，`reason: 'material-invalidated'`）；`clearSigningMaterial()` 同样作废在途签发。

### 失败清理 / 换钥提交

- 登记 / 换钥在 PoP 失败时不改本地 store、不清旧材料（`registerKey` / `rotateKey` 入口会同步清材料缓存，见下）。
- `rotateKey()` / 过期续期：**server 接受后才提交本地**；若提交本地失败（remove / createIfAbsent 抛错），
  保留内存候选 `pendingCommit` 并抛 `store-unavailable`（`key-commit-failed`）；下一次 `ensureSigningMaterial` /
  `ensureKeyPair` / `rotateKey` 先重试提交（**不重新 challenge**），成功后继续取材料。`peekKeyInfo()` /
  `getActivePrivateKey()` 在 pending 期间指向候选（server 已按它加密）。
  进程在重试前退出 / 候选丢失 → server 有新钥而本地旧 → 下一次登记 `old-key-proof-required` → reset（与既有实现同边界）。
- `key-commit-conflict`（CAS 返回另一把钥）不静默接管：抛错、不保留 pending。
- `resetDeviceIdentity()` 顺序：新 deviceId 成功 → 删旧 keypair → 清材料；新 ID 失败**不删旧钥**（材料已清、
  旧钥可复用，下次 ensure 重建 ID）。若新 ID 已成功但删旧钥失败：抛 `store-unavailable`；旧钥仍在 store 中，
  重试 / reload 后可继续（新 ID 下重新登记旧钥）。
- 同步作废：`registerKey` / `rotateKey` / `resetKey` / `resetDeviceId` / `resetDeviceIdentity` / `removeLocalKey`
  在调用入口同步清材料并作废在途材料签发——随后调用的 `ensureSigningMaterial()` 不会拿到操作前的旧 `aesKey`。
  `resetKey` 失败时材料保持清空、旧 server 登记与旧钥不动。

## 错误语义

`DeviceIdentityError { code, operation?, reason?, retryable, serverCode?, toJSON() }`；`message` / `toJSON()` 只含
静态文案与清洗后的短 `reason`（`[A-Za-z0-9_.:-]{1,64}`），**不含**私钥、PEM、challenge / nonce、aesKey 或底层响应体，
`cause` 不序列化。`toDeviceIdentityError(error, operation, fallbackCode, normalize?)` 归一顺序：已 typed → 宿主
`normalizeError` 映射 → 普通对象带已知字符串 `code` → 兜底 `fallbackCode`（默认 `transport-failed`）。

| 分类                                                                                   | 何时                                                                                                  |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `invalid-input` / `invalid-device-id`                                                  | options / reset 入参非法；service 签发值不是 `d1_`+32hex                                              |
| `device-registration-failed`                                                           | `DeviceIdPort.register` 失败（未被 `normalizeError` 映射时）                                          |
| `key-unavailable` / `key-expired`                                                      | 无可用 key / 记录已过期（`ensureKeyPair` 用 `expired:true` 提示；`key-expired` 保留给自定义 adapter） |
| `old-key-proof-required`                                                               | 旧 proof 不可用（旧钥不在手 / `registered-key-mismatch`）                                             |
| `previous-challenge-decrypt-failed`                                                    | 旧钥在手但解不开 `previousChallenge`                                                                  |
| `challenge-decrypt-failed` / `challenge-rejected`                                      | 当前钥解不开 challenge / 服务端拒绝 challenge（adapter 归一）                                         |
| `initial-rejected`                                                                     | `initial` 回值非 true 且非匹配 PEM                                                                    |
| `malformed-response`                                                                   | 响应结构非法（challenge 等）                                                                          |
| `aes-key-rejected` / `material-decrypt-failed`                                         | `/aes-key` 响应或明文非法 / v1 信封解不开                                                             |
| `reset-step-up-required` / `device-binding-lost` / `rate-limited` / `reset-rejected`   | adapter 归一的 reset / 绑定 / 限流 / 拒绝（SDK 不自带数字码）                                         |
| `transport-failed` / `store-unavailable` / `crypto-unavailable` / `random-unavailable` | 传输 / 存储 / provider / CSPRNG 失败                                                                  |
| `extension-failed` / `operation-superseded`                                            | PoP 扩展 hook 失败 / 在途结果被清理或强制重取 / 设备 ID 变更作废                                      |

adapter 归一示例（**数字码表不进 SDK**）：`normalizeError: (error, operation) => { const code = error?.code; if (code === 40099) return new DeviceIdentityError('challenge-rejected', undefined, { operation, serverCode: code }); … }`。

## 三端迁移映射（本轮不改三端）

| 端              | 现状                                                                                                                                         | 迁移到 SDK                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| admin / desktop | `sign-initial-pop.ts`（PoP + preauth）；`app-security.ts`（keypair / rotate / reset / `getSignAesKey`）；`app-geo-ip.ts`；`sign-recovery.ts` | `registerSignPublicKeyWithProof` → `runSignInitialPop` / `ensureSigningMaterial`；preauth 用 `popExtensions`；keypair：`@walnut/client/persistent/rsa-keypair` 适配 `DeviceKeyStorePort<CryptoKey>` + `createWebCryptoDeviceKeyCryptoPort()`；`sendRsaPubKeyToServer` → `registerKey`；`rotateDeviceRsaKeyPair` → `rotateKey`；`resetSignKey` → `resetKey`；`getSignAesKey` → `ensureSigningMaterial({ force: true })` + auth-sdk coordinator；`resetDeviceRsaKeyPair` → `removeLocalKey`；`app-geo-ip` → `DeviceIdPort`（`ensure / resetDeviceId / resetDeviceIdentity`）；`sign-recovery` 保留 40119 UI / fresh-login 判据，错误码映射成 SDK 分类；字段解密用 `getActivePrivateKey()` + `decryptResponseValue`（策略留 admin） |
| miniapp         | `utils/device-rsa.ts`、`api/sign-handshake.ts`、`api/device.ts`、`utils/v1-envelope.ts`                                                      | `wxEncryptedStorage` + `DEVICE_RSA_STORAGE_KEY` 适配 `DeviceKeyStorePort`；纯 JS provider `createRsaProvider({prefer:'pure-js', fallback})` + `createDeviceKeyCryptoPort(provider, { decryptResponseField: v1 解包 })`；wx 随机池 → `random` 端口；`ensureDeviceRegistered` → `DeviceIdPort` + `ensureDeviceId`；`sign-handshake` 协议 → root（`autoRecover:'reset-once'` 对应现行自动 reset；会话级闸门 / 恢复页 / `SIGN_FREE_URLS` 留端）；`fetchAesKey` 的解密失败重登记由 SDK 内置一次重试；删除 `pendingRegister` / `pendingEnsure` 重复单飞；`v1-envelope.ts` 暂留到 crypto-sdk provider 句柄入口；`auth-client` provider → `createSignMaterialProvider(identity)`                                                         |
| mobile-app      | `crypto/device-rsa.ts`、`crypto/mobile-crypto-session.ts`、`crypto/v1-response.ts`、`api/device.ts`、`crypto/runtime.ts`                     | Keystore `SessionStore` 安全槽 → `DeviceKeyStorePort`（读入时补 `expiresAt = createdAt + 30d`、`kid` 可缺省）；`runtime` → `DeviceKeyCryptoPort`（`decryptResponseField` 注入 `v1-response`）；`performHandshake` → root；40099 / 40012 / 40605 的一次重试、refresh、`recoverCrypto`、`sign`、`refreshSession` 留 mobile / request；`resetSigningKey` → `resetKey`；`resetDeviceIdentity` → root；`material / inFlight / boundSessionKey / generation` 交给 SDK + auth-sdk coordinator（迁移时补 `signMaterial` 配置）；`v1-response.ts` 暂留至 crypto-sdk 上提                                                                                                                                                                  |

三端都要改的 wiring：`createDeviceIdentity(...)` 实例由组合根创建一次；`DeviceHandshakeTransport` 把业务码经
`normalizeError` 归一；`popExtensions` 仅 admin preauth 使用；`auth-client` 用 `createSignMaterialProvider(identity)`
（不再自建 `pendingEnsure` / `inFlight`）；`getActivePrivateKey()` 仅交给字段解密 adapter（不扩散成 `decryptField`）。

## 未决 / 待上提项（本轮未改 contract / crypto-sdk / 三端）

1. **`isValidDeviceId` / `WALNUT_DEVICE_ID_PREFIX` 上提 `@walnut/contract`**：当前 SDK 内置与 server
   `apps/server/libs/const/src/app/device.ts` 同口径的 predicate（`d1_` + 32 位小写 hex），并允许经
   `isValidDeviceId` option 注入未来 contract 版本。上提后建议 root 默认改 import contract（并加 `@walnut/contract`
   dependency）；本轮未改 contract，避免越界。
2. **`@walnut/crypto-sdk` v1 解包补 `RsaProvider` / `RsaPrivateKeyHandle` 句柄入口**：当前 `decryptResponseField`
   只接 `CryptoKey | PEM string`。WebCrypto provider 由 `createDeviceKeyCryptoPort` 自动桥接；pure-JS / mobile 的
   `RsaPrivateKeyHandle` 需 adapter 注入 `decryptResponseField`（`v1-envelope` / `v1-response` 副本暂不能删）。
   上提后删除注入与副本。
3. **admin pre-auth B2（`preAuthKey`）**：核心包不拥有 P-256 / preauth 状态；通过 `popExtensions.challengeExtra /
   initialExtra` 透传字段（transport 把 `extra` 合并进 body），`preauth-key.ts` 的存储 / 签名 / 清理仍留 admin。
4. **mobile / miniapp 内存-only 关闭**：`closeDeviceRsaMemory`（onHide 丢内存引用、不删磁盘）当前无对应 API；
   可后续在 `/key` 增加 `forgetKeyCache()` 或由 adapter 在 onHide 丢弃实例（本包保留为待办）。
5. **多标签 / 跨实例**：本包只保证单实例单飞；Web IDB CAS / Web Locks / BroadcastChannel 清理广播由 adapter 落地。
6. **`pendingCommit` 内存态**：换钥 server 已接受但本地提交失败时有效；进程重启前未重试提交则退回丢钥重置边界。
7. **`rotateKey` 的歧义网络失败**：候选未落盘；若 server 实际已接受而响应丢失，下一次会走旧 proof 失败 → reset
   （与 admin 现有 `rotateDeviceRsaKeyPair` 同边界）；后续可评估候选持久化 / 对账。
8. **三端收编 / 文档更新**：本包未改 admin / miniapp / mobile / server / sign-sdk / contract；`sdk/README.md`、
   `shared/sign.md`、ADR 0056 状态与 `tooling/scripts/src/lib/sdk-bundle.ts` 的 `SDK_BUNDLE_SPECS` 收编由后续任务做
   （本包 `scripts/bundle-spec.ts` 自持 spec，与 session-key 同法）。

## 构建 / 验证 / 测试

```bash
pnpm install --ignore-scripts --prefer-offline
pnpm --filter @walnut/device-identity-sdk test          # vitest（真 WebCrypto RSA / 真 v1 信封）
pnpm --filter @walnut/device-identity-sdk types:check   # tsrs --noEmit
pnpm --filter @walnut/device-identity-sdk lint          # eslint
pnpm --filter @walnut/device-identity-sdk build         # tsdown + 混淆 + verify-bundle
pnpm exec oxfmt --check packages/platform-any/sdk/device
```

- 构建：`tsdown` 产 ESM（`.js`）+ CJS（`.cjs`）+ `.d.ts` / `.d.cts`（多入口 `.` / `./id` / `./key` / `./pop` /
  `./handshake` / `./errors`，共享 chunk 落 `dist/`）+ `walnut-device-identity-sdk.iife.js`；`scripts/obfuscate-iife.ts`
  产单行混淆 `walnut-device-identity-sdk.min.js`；`scripts/verify-bundle.ts` 在 Node VM 实测：ESM/CJS/chunk 无外部
  import（仅相对 chunk；crypto-sdk 与 contract wire 已内联）、IIFE 无 require/import、min 单行 / 含 `_0x…` /
  保留全局名与公开 API、VM 全局键恰为 `WalnutDeviceIdentitySDK`、判据与错误类可用，读数写
  `dist/device-identity-sdk-artifacts.json`。产物不提交（`dist/` gitignored）。
- 测试（5 文件 / 75 用例）：`id.test.ts`（10）· `key.test.ts`（14）· `pop.test.ts`（13）· `handshake.test.ts`（9）·
  `device-identity.test.ts`（29）。用**真 WebCrypto RSA-2048 provider** + 真 AES-256-GCM / RSA-OAEP v1 响应信封；
  假 `DeviceHandshakeTransport` / `DeviceIdPort` 按 server R2-B 语义实现（challenge 加密、强制旧 proof、reset 清态），
  覆盖首次登记 / 幂等 / 单飞 / rotate / reset / 旧钥丢失 / 过期续期 / 设备 ID 变更清理 / 换钥提交恢复 /
  在途作废 / 不泄漏。
- `scripts/verify-bundle.ts` 的公开 API 列表覆盖根入口关键导出；新增导出时同步更新。`iife.ts` 只把命名空间挂
  `globalThis.WalnutDeviceIdentitySDK`（不依赖 `window`）。
