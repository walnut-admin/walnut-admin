# `@walnut/session-key-sdk`

> 每会话 P-256（ES256）密钥生命周期 + Sign v3 请求签名核心 SDK（platform-any，纯 TS，无 HTTP 依赖）。
> 设计真源：[ADR 0055](../../../../apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md)
> 与 Round11 P-256 ADR 报告 §2.5 / §3.4 / §4.6 / §6.2（`verification-artifacts/`，gitignored）。
> 共享 canonical / 信封 / PoP 原文只来自 `@walnut/sign-sdk/protocol`（**不复制**）；P-256 原语来自
> `@walnut/crypto-sdk`（经注入的 `P256Provider`）。

## 它是什么 / 不是什么

**是**：`sid ↔ kid ↔ SPKI` 会话密钥的客户端生命周期编排与 v3 头签名。

- `ensureRegistered(sid)`：本地复用 → 生成 P-256 keypair → 原子落候选 → challenge → PoP 签名 → register
  → 标 active；**幂等 / 单飞**；40128 自动换 challenge 重试一次。本地 pending 若服务端已 active 同 kid
  （register 已提交但响应丢失 / 本地 commit 前崩溃）→ 先按 status 对齐为 active，不再撞 40127。
- `rotate(sid)`：生成新 key + 在途候选 → challenge(rotate) → 新钥 PoP + 旧钥 proof → rotate → 提升新 key；
  确定性失败（40127/40128 等 4xx）回滚候选；**歧义失败（网络 / timeout / 5xx）保留候选并抛 `rotate-ambiguous`**，
  由 `ensureRegistered` / `signRequest` / `reconcile` 按 status 提升或清理（不丢新私钥）；40128 重试一次；
  40127 `rotation_in_progress` → `rotation-in-progress`（retryable）；默认不自动轮换。
- `revoke(sid)`：`transport.revoke()` → 清本地 → 内存 tombstone；40127 按“已 revoked”幂等成功。
- `signRequest(sid, input)` / `createSigner({ getSid, ua, now?, nonce? })`：读本地 active 记录 → 用共享
  `prepareSignV3Request` 拼 canonical → crypto 签 → 返回 `X-Sign-Version: 3`、`X-Sign: v3.<kid>.<sig>`、
  `X-Timestamp`、`X-Nonce`（有 ticket 时附带 `X-Sign-Ticket`）。每次调用新 timestamp + nonce；**不发 HTTP**。
- `status(sid)` / `reconcile(sid)`：读服务端状态 / 用 status 对齐本地记录（崩溃后的在途轮换、pending 状态、
  被服务端取代的旧 key）。
- `getActive(sid)` / `getActiveKid(sid)`：脱敏视图（**无 `material`**）；`clear` / `clearAllExcept` / `clearAll`：
  本地清理 + generation 失效在途操作。

**不是**（防膨胀，见 ADR 0055 §6.2 / 6.5）：

- 不拥有 auth 会话 / 登录 / OPAQUE / CAP / MFA / refresh 单飞 / 会话状态机（由 `@walnut/auth-sdk` 负责）。
- 不发 HTTP、不重试业务请求、不做 `code-policy`（40125/40126/40127/40128/40129 的恢复动作归
  `@walnut/request` / 组合根；SDK 只在 40128 上换 challenge 重试一次）。
- 不做响应签（响应签在 `@walnut/request` + `@walnut/sign-sdk/response`，**v3-only**：`X-Response-Sign: v3.<e-kid>.<hmac>`，HMAC `kResp` / `kRespDevice`）、不做设备 RSA / R2-B、不做 UI。
- 不读 AT / RT / `sessionKey` / `aesKey` / `exportKey`，不派生密钥；keypair 由注入 provider 的 CSPRNG 生成。
- 不持久化私钥：`material` 是平台不透明句柄，SDK 不序列化、不打印、不检查其内部格式。

## 导出面

`package.json` exports：`.`（全部公共 API）与 `./errors`（错误类型 / 归一，供请求层 `code-policy` 单独引用）。
IIFE 全局名：`WalnutSessionKeySdk`（`dist/walnut-session-key-sdk.min.js`），只暴露同一个命名空间。

| 导出                                                                                                                                 | 说明                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createSessionKeyManager(options)`                                                                                                   | 唯一管理器工厂（见下）                                                                                                                                                                            |
| `createP256CryptoPort(provider)`                                                                                                     | 把 `@walnut/crypto-sdk` 的 `P256Provider` 包成 `SessionKeyCryptoPort`（可选；`provider` 可直接传）                                                                                                |
| `createMemorySessionKeyStore()`                                                                                                      | 内存 store（测试 / 单标签内存态；不跨刷新）                                                                                                                                                       |
| `SessionKeyError` / `isSessionKeyError` / `sessionKeyErrorFromUnknown` / `isAmbiguousSessionKeyFailure` / `sanitizeSessionKeyReason` | 错误模型、传输错误归一、rotate 歧义失败判定                                                                                                                                                       |
| `validateStoredSessionKey` / `readPendingRotation` / `toSessionKeyPublicRecord` / `toSessionKeyLogView`                              | 记录校验 / 脱敏视图                                                                                                                                                                               |
| `DEFAULT_SESSION_KEY_RECORD_TTL_MS` / `DEFAULT_SESSION_KEY_CHALLENGE_RETRIES`                                                        | 默认值                                                                                                                                                                                            |
| 类型                                                                                                                                 | `SessionKeyManager`、`SessionKeyStorePort`、`SessionKeyTransportPort`、`SessionKeyCryptoPort`、`SessionKeyP256Provider`、`StoredSessionKey`、`SessionKeyErrorCode`、`SessionKeyTelemetryEvent` 等 |

### `createSessionKeyManager(options)`

```ts
const manager = createSessionKeyManager({
  provider: createP256Provider(), // Web/Desktop；miniapp/mobile pure-JS 用 createP256PureJsProvider({ random })
  // 或 crypto: createP256CryptoPort(provider) / 自定义 SessionKeyCryptoPort
  store: idbSessionKeyStore, // SessionKeyStorePort（CAS 语义；见下）
  transport: sessionKeyTransport, // SessionKeyTransportPort（request / app adapter 实现）
  now: Date.now, // 可选时钟
  randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)), // 可选 CSPRNG（默认 globalThis.crypto）
  nonce: undefined, // 可选：直接注入 32 hex nonce 生成器（优先于 randomBytes）
  locks: undefined, // 可选：跨标签锁（Web Locks 等）
  telemetry: { onEvent: (event) => metrics.record(event) }, // 可选指标 / 审计事件
  logger: console, // 可选日志（只接收静态消息 + 非敏感 meta）
})
```

`provider` 与 `crypto` 二选一。`Provider` 端口是结构化的 `SessionKeyP256Provider`（与 crypto-sdk 的
`P256Provider` 完全兼容，可直接传入；`.d.ts` 不引用 workspace 类型）。

### 快速开始（组合根接线示意）

```ts
// 1) 登录完成（含 MFA）后：ensure 登记（服务端判定 fresh-login；客户端不自行判断）
const { kid } = await manager.ensureRegistered(session.sid)

// 2) 请求层每次签名：createSigner 读当前 sid；每次调用新 timestamp + nonce；只返回头
const signer = manager.createSigner({
  getSid: () => sessionStore.getSnapshot().session.sid,
  ua: navigator.userAgent, // miniapp / mobile 固定 MINIAPP_SIGN_UA
})
const headers = await signer.sign({
  method: 'POST',
  path: '/auth/example', // 已剥离 API 前缀、不含 query
  query: 'a=1&b=%E4%B8%AD', // 与真实 wire 逐字节一致
  wireBody: JSON.stringify(payload), // 实际发送的文本；body 归一用协议同源 helper
  contentType: 'application/json',
  ticketId: ticketId, // 敏感操作：X-Sign-Ticket 先入头、再签
})
// headers = X-Sign-Version / X-Sign / X-Timestamp / X-Nonce(/ X-Sign-Ticket) —— 由请求层合并到 wire 请求

// 3) 会话结束 / 换号 / 登出：清本地（只清匹配 sid；不误清新登录的 key）
await manager.clear(session.sid) // 或 clearAllExcept(newSid) / clearAll()

// 4) 可选：安全事件 / 手动轮换；撤销（随后清会话重登）
const rotated = await manager.rotate(session.sid)
await manager.revoke(session.sid)
```

`@walnut/request` 的 `SignerPort` 适配：`createSigner` 返回的 `{ sign(input) }` 直接可用。40125 → 调
`ensureRegistered` 后重放（预算 1）；40126 → 只重签（新 ts/nonce）；40127 里**仅 `rotation_in_progress` 可重试**
（SDK 归类 `rotation-in-progress` / `retryable: true`；请求层不得按 `session-key-revoked` 清会话），其余
40127（`key_state_revoked` / `already_registered` / `register_not_fresh` 等）为终态；40128 在 `ensure`
内部已重试一次；40129 仅 `auto` 回退 v2。SDK 不替请求层做这些决策。

### 完整 manager 方法

| 方法                                         | 行为 / 返回                                                                                                                                       |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ensureRegistered(sid)`                      | `{ sid, kid, reused, registered }`；本地 active 复用；pending / rotation 先按 status 对齐（同 kid active → commit；server none → 重试）；并发单飞 |
| `rotate(sid)`                                | `{ sid, kid, previousKid, previousRetireAt }`；确定性失败回滚；歧义失败保留候选并抛 `rotate-ambiguous`                                            |
| `revoke(sid)`                                | `{ sid, revoked: true, alreadyRevoked, localCleared }`；成功后 tombstone 阻止同实例再 ensure/sign                                                 |
| `status(sid)`                                | 服务端 `SessionKeyStatus`（`key` / `registration` / `signVersions`，只读 SignFree）                                                               |
| `reconcile(sid)`                             | `SessionKeyReconcileResult`：`local` / `server` / `activeKid` / `changed` / `keyLost` / `needsRelogin`                                            |
| `signRequest(sid, input)`                    | v3 头；`no-key`（无记录 / pending）、`key-lost`（损坏）、`session-revoked`、`random-unavailable`、`crypto-unavailable` 等                         |
| `createSigner({ getSid, ua, now?, nonce? })` | `{ sign(input) }`；`getSid()` 返回 null → `no-key`；每次新 ts/nonce                                                                               |
| `getActive(sid)` / `getActiveKid(sid)`       | 脱敏视图 / kid；pending、无记录、已撤销 → null；损坏 → `key-lost`                                                                                 |
| `clear(sid)`                                 | 本地删记录 + 清 tombstone + generation++（在途 ensure/rotate 结果作废 `session-changed`）                                                         |
| `clearAllExcept(sid \| null)` / `clearAll()` | 会话切换清理（按 store `listSids`；不误删保留 sid）                                                                                               |

`signRequest` 入参（`SessionKeySignInput`）：`method`、`path`、`query?`、`contentType?`、`body?`、
`wireBody?`、`headers?`、`ticketId?`、`ua?`、`now?`、`nonce?`。`wireBody` 优先于 `body`；都没有 = 无 body；
`headers` 仅用于大小写不敏感读取 `content-type` / `X-Sign-Ticket`（显式 `contentType` / `ticketId` 覆盖同名头）。
canonical 归一（query 合并、content-type、body 归一、ticket 读取）全部走 `@walnut/sign-sdk/protocol`
的 `prepareSignV3Request`（与 v2 同源），**本包不复制 canonical**。

## 端口与适配器职责

| 端口                                              | 谁实现                                                                        | 约定                                                                                                                                                                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SessionKeyCryptoPort` / `SessionKeyP256Provider` | `@walnut/crypto-sdk/p256`（WebCrypto）/ `/p256-purejs`（noble + 注入 CSPRNG） | 生成固定 `extractablePrivate: false`；WebCrypto 若返回可导出私钥 → fail-closed；`sign` 返回 86 字符 base64url 或 64B                                                                                    |
| `SessionKeyStorePort`                             | Web IDB `vault/keyStore` 槽 / miniapp 封存槽 / mobile SecureStore / memory    | `load` / `saveIfAbsent`（原子不存在才写）/ `replace(expectedKid, next)`（CAS）/ `delete(sid)` / `listSids()`                                                                                            |
| `SessionKeyTransportPort`                         | `@walnut/request` 或端 adapter                                                | `challenge` / `register` / `status` 走 SignFree；`rotate` / `revoke` 是正常签名请求（adapter 用当前 signer 签；40125/40126 恢复归请求层）。返回值对齐服务端 DTO                                         |
| `SessionKeyLockPort`                              | Web Locks / 端单飞泵（可选）                                                  | `runExclusive('walnut:session-key:<sid>', task)`；缺省只有单实例 Promise 单飞                                                                                                                           |
| `telemetry` / `logger`                            | 组合根                                                                        | 事件只含 `operation` / `outcome` / `kid` / `previousKid` / `reused` / `serverCode` / `reason` / `durationMs`；**不含**私钥、签名、challenge、SPKI、sid、ticket、URL。observer / logger 抛错不影响主流程 |

### 本地记录（`StoredSessionKey`，`v: 1`）

```ts
{
  v: 1, sid, kid, alg: 'ES256', spki, fp,
  createdAt, expiresAt,            // expiresAt 仅本地 GC 提示；服务端会话才是权威
  material,                       // 平台不透明句柄：Web = non-extractable CryptoKey；pure-JS = 封存/导入句柄
  state?: 'pending' | 'active',    // 缺省 active；pending = 候选尚未 register 确认，不可签名
  rotation?: { kid, alg, spki, fp, createdAt, expiresAt, material, previousKid, startedAt },
}
```

- `pending`：先落候选再 register。登记失败 / 崩溃后保留为 **inert**（`getActive` null、`signRequest` 抛
  `no-key`）；下次 `ensureRegistered` 先用 status 对齐：服务端 active 同 kid → 标 active（不再撞 40127）；
  server none → 用同一 key 重试（服务端 40128 / 网络失败）；server active 是别的 kid → `key-lost`（不接管）。
  `register` 40127 不会被静默覆盖成新 key；`clear` / 重登才会清。
- `rotation`：轮换先 CAS 落“旧 active + 新候选”，再发 rotate；成功提升；**确定性**失败（4xx 业务码）回滚；
  **歧义**失败（网络 / timeout / 5xx / 响应损坏）**不回滚**（候选保留，抛 `rotate-ambiguous`），由
  `ensureRegistered` / `signRequest` / `reconcile` 按 `status.activeKid` 提升或清理。**不会丢新私钥**（候选已落盘）。
- 记录里不含 `sessionKey` / `aesKey` / `exportKey` / AT / RT；`material` 不序列化。`expiresAt` 过期**不**
  阻止签名（服务端权威；必要时由会话 TTL / 401 码驱动清理）。
- 校验失败（sid / kid / SPKI / fp / material 不一致或缺失）→ `key-lost`：**不会**自动生成新 key 覆盖；
  丢钥唯一恢复是重登（新 sid → 新 key）。`clear` 后服务端仍 active 时再 `ensure` 会被 40127
  `already_registered` 拒绝，同样说明必须重登。
- `getActive` / `toSessionKeyPublicRecord` 不含 `material`；日志请用 `toSessionKeyLogView`（无 SPKI / sid / fp）。

## 状态机 / 失败与降级

```
none ──ensure: generate + saveIfAbsent(pending)──▶ pending ──challenge→PoP→register──▶ active
                                                    │ 40128：换 challenge 重试一次；仍失败 → 保留 pending（不可签名）
                                                    │ 40127：register-rejected（already_registered / register_not_fresh / key_state_revoked）
                                                    │ 崩溃/响应丢失：pending + server active 同 kid → ensure 自动 reconcile 标 active
active ──rotate: CAS 落 rotation──▶ active+rotation ──rotate──▶ active(新 kid；旧 key 服务端 retiring 120s)
                                    ├ 40127 / 40128 耗尽等确定性失败 → 回滚 rotation（旧 key 仍可用）
                                    ├ 网络 / timeout / 5xx 歧义 → 保留 rotation，抛 rotate-ambiguous；ensure/sign/reconcile 对齐
                                    └ 已有 retiring 未过期 → 40127 rotation_in_progress → rotation-in-progress（retryable，不清会话）
active ──revoke──▶ 本地清空 + tombstone（服务端 revoked；必须重登）
active ──clear / 会话变化──▶ 本地清空；在途操作 → session-changed（不落盘、不复活）
```

- `no-key`（无记录 / pending）、`key-lost`（记录损坏 / 服务端 active 与本地不符）、`session-revoked`、
  `session-changed` 都是**可判别**错误，不要当作普通失败吞掉。
- 40128 自动重试**仅一次**（`challengeRetries` 默认 1，可 0–3）。40127 **按 reason 区分**：
  `rotation_in_progress` → `rotation-in-progress`（`retryable: true`，宽限后重试，不清 key / 会话）；
  `key_state_revoked` / `rotation_old_key_mismatch` / `already_registered` / `register_not_fresh` → 对应的
  `*-rejected`（`retryable: false`，终态）。40125/40126/40129 在 `rotate` / `revoke` / `status` 的传输错误里
  只做映射（`session-key-required` / `request-signature-invalid` / `sign-version-unsupported`），不改变策略。
- `rotate` 传输失败分类（`isAmbiguousSessionKeyFailure`）：`server-error` 无 `serverCode`（网络 / timeout / 5xx /
  响应损坏）或 `serverCode >= 50000` → **歧义** → 保留 `rotation` 候选并抛 `rotate-ambiguous`
  （`retryable: true`，`reason: 'rotate-outcome-unknown'`）；带 4xxxx 业务码 → 确定性拒绝 → 回滚并抛原分类。
  `rotate-ambiguous` 之后不要盲目重试 rotate：先 `ensureRegistered` / `signRequest`（自动 reconcile）或显式
  `reconcile(sid)`；若已提交会提升新 key，若未提交则清候选、继续用旧 key。
- 非 `required` 模式下的降级（v2）与 `required` 下重登由 `@walnut/request` / 组合根根据 `serverCode` +
  `meta.reason` 决定；SDK 不静默降级 v2。
- `error.toJSON()` 只含 `name` / `code` / `operation` / `serverCode` / `reason` / `retryable`，不含 `cause`；
  `reason` 只接受 `[A-Za-z0-9_.:-]{1,64}`，其它服务端文案被丢弃。错误 message 只含静态文案与 reason。

## 多标签 / 并发

- **同实例**：同 sid 的 `ensureRegistered` / `rotate` / `revoke` / `reconcile` 经进程内 Promise 队列串行；
  并发 `ensureRegistered` 共享同一 Promise；`ensure` 与 `rotate` 不会交错。`clear` 立即递增 generation，
  使在途 async 结果作废（`session-changed`），不会在清后把记录写回。
- **跨标签 / 跨窗口**：先按**单实例语义**（一个 WebView / 一个标签页）。多标签请由 adapter：
  1. 注入 `locks`（Web Locks：`navigator.locks.request('walnut:session-key:<sid>', task)`）；
  2. store 的 `saveIfAbsent` / `replace` 在 IDB 单事务内做二次检查（CAS）；
  3. `clear` / 登出经 BroadcastChannel 通知其它标签调用 `clear(sid)`。
     并发的 loser 会采用 `saveIfAbsent` 的 winner（或返回 `already_registered` → `key-lost` / 重登），
     不会各自登记不同 key。服务端 per-sid 锁 + 幂等 `register` 是最终兜底。
- WebCrypto non-extractable `CryptoKey` 经 IDB 结构化克隆共享（不传私钥）；小程序 / mobile 按其封存槽
  各自实现（AAD 绑定用途域 / sid / kid；不放进 keyring 轮换 / localStorage 明文 / 与设备 RSA 同槽）。

## 错误类型（`SessionKeyErrorCode`）

`invalid-input` · `no-key` · `key-lost` · `session-revoked` · `session-changed` · `store-unavailable` ·
`crypto-unavailable` · `random-unavailable` · `lock-unavailable` · `challenge-rejected` ·
`register-rejected` · `rotate-rejected` · `rotation-in-progress` · `rotate-ambiguous` · `revoke-rejected` · `session-key-required` ·
`request-signature-invalid` · `sign-version-unsupported` · `session-invalid` · `server-error`。

`SessionKeyError` 字段：`code`、`operation`、`serverCode?`、`reason?`、`retryable`（提示，不是自动重试承诺）。
`sessionKeyErrorFromUnknown(error, operation)` 识别业务错误 `{ code | serverCode | businessCode, meta.reason }`
与 axios 风格 `{ response: { status, data: { code, meta } } }`。

| 服务端码                  | SDK 归类（`ensure` / `rotate` / `revoke`）                                                                                                   | 上层动作（请求层 / 组合根）                                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 40125                     | `session-key-required`（retryable）                                                                                                          | ensure 后重放一次（预算 1）                                                                      |
| 40126                     | `request-signature-invalid`（retryable）                                                                                                     | 只重签一次（新 ts/nonce），不换 key                                                              |
| 40127                     | `rotation_in_progress` → `rotation-in-progress`（retryable）；其余 → `register-rejected` / `rotate-rejected` / `revoke-rejected`（terminal） | 仅 `rotation-in-progress` 不清会话（宽限后重试 rotate）；其余终态清会话重登；非 required 可先 v2 |
| 无 code / 5xxxx（rotate） | `rotate-ambiguous`（retryable）                                                                                                              | 保留候选；先 ensure / sign / reconcile 对齐，不盲重试 rotate                                     |
| 40128                     | `challenge-rejected`（SDK 已重试一次）                                                                                                       | 不再自动重试，上报 / 展示                                                                        |
| 40129                     | `sign-version-unsupported`                                                                                                                   | 仅 `auto` 回退 v2 一次（重查 status）                                                            |
| 40101/40102/40123/40124   | `session-invalid`                                                                                                                            | 清 key + 清会话                                                                                  |
| 其它                      | `server-error`（429/5xx 标 retryable）                                                                                                       | 按请求层策略                                                                                     |

## 私钥 / 安全边界

- WebCrypto：`extractable: false`（`createP256CryptoPort` 对 WebCrypto 返回 `extractable !== false` 直接失败）；
  `exportPrivateKeyJwk` 对 non-extractable key 失败 `key-unavailable`。测试断言 JSON 序列化记录不含 `d` / `kty` /
  私钥字段，telemetry / log view / 错误不含 SPKI 全文 / 签名 / challenge / material。
- pure-JS（miniapp / mobile）：材料在 JS 内存；安全边界是封存槽 / Keystore 包裹 + 同沙箱 best-effort，
  **不宣称** OS 级不可导出。CSPRNG 不可用 → `random-unavailable`（绝不 `Math.random`）。
- SDK 不读 `navigator` / `window` / `document` / `wx` / Node 内建（默认 CSPRNG 用 `globalThis.crypto.getRandomValues`，
  可注入 `randomBytes` / `nonce`）；不把用户数据写入日志。
- 不是不可否认签名；不解决 XSS / 被控端 / 服务端完全失陷 / RT 盗用 / 响应签 / 传输层（见 ADR 0055）。

## 构建

- `tsdown` 双配置（与 sign / crypto / storage / auth 同约定）：ESM + CJS + `.d.ts`（入口 `index` / `errors`），
  以及 IIFE `dist/walnut-session-key-sdk.iife.js`。
- `scripts/obfuscate-iife.ts`（共享 `@walnut/scripts/lib/sdk-bundle` 策略 / seed）→ 单行混淆
  `dist/walnut-session-key-sdk.min.js`；`scripts/verify-bundle.ts` 在 Node VM 实测无外部依赖、单行、
  VM 全局键恰为 `WalnutSessionKeySdk`、公开 API 存在、错误类可用，并写 `dist/session-key-sdk-artifacts.json`。
- 产物内联 `@walnut/sign-sdk/protocol`（及其 `@walnut/utils` / `@walnut/contract` 依赖）；运行时依赖面只有
  `@walnut/sign-sdk`。`@walnut/crypto-sdk` 只在 devDependencies（测试用真实 WebCrypto provider + 结构兼容类型）。
- 脚本：`pnpm --filter @walnut/session-key-sdk {test,types:check,lint,build,test:bundle,test:dist}`。

### 测试（49 个用例 / 3 文件 + dist 对抗脚本）

- `src/manager.test.ts`：真实 WebCrypto P-256 + 真实验签的 mock server（校验 PoP / 旧 key proof / 新 key PoP）：
  ensure 注册 / 幂等 / 并发单飞 / 双 manager 共享 store CAS、40128 重试与耗尽、40127 拒绝、pending 不可签名、
  rotate 成功 / 回滚 / 重试 / 崩溃 reconcile、revoke / 40127 幂等 / 网络失败保留、clear 使在途作废、会话切换、
  损坏记录 key-lost、reconcile 对齐、私钥不可导出与不泄漏、telemetry/logger 抛错隔离、locks 端口。
- `src/protocol-integration.test.ts`：**硬编码** v3 canonical / PoP golden、信封往返、域分离（PoP 签名不能通过
  v3 验签，反之亦然）、记录校验与脱敏视图。
- `src/errors.test.ts`：错误归一（axios 风格 / 40125–40129 / 终态码 / 网络 / 5xx / 429）、reason 清洗、无泄漏。
- V3R 回归（`manager.test.ts` 末尾 9 个）：`rotation_in_progress` 可重试 vs `key_state_revoked` 终态；rotate 已提交 +
  响应丢失（网络 / 5xx / 响应损坏）保留候选、ensure / signRequest 自动提升、直接重试不丢 key；未提交的歧义失败
  由 ensure 清候选；register 提交后响应丢失 → pending → ensure 自动对齐（含 status 失败时的 challenge 40127 → adopt）；
  pending + 不同 kid → `key-lost`。mock `challenge` 已对齐真实 server 状态规则（active 时 register → 40127；
  retiring 未过期时 rotate → 40127），不再假绿。
- `scripts/verify-dist-regressions.ts`（`pnpm --filter @walnut/session-key-sdk test:dist`，需先 `build`）：
  直接 import `dist/index.js` + `@walnut/crypto-sdk` dist，复现 V3R-03 / V3R-04 的“已提交但响应丢失 + 重载”场景，
  校验 `rotate-ambiguous` 保留候选、重载 ensure 提升后用新 key 的真实 ES256 签名可通过 `verifyP256Sha256`；
  pending+active 重载 ensure 不再触发第二次 challenge/register。

## 已知限制 / 待办

- 客户端已接入（Round12 收尾）：admin / desktop（组合根 + IDB 槽）、miniapp（纯 JS P-256 + 加密封存槽）、mobile（WebCrypto / Keystore 槽 + pure-js fallback）；本包只提供核心与端口。`SIGN_V3_MODE` 默认 `off`；是否启用 v3 由端组合根按开关与 40125 / 40129 自愈决定。
- 跨标签：本包只保证**单实例**单飞；Web Locks / BroadcastChannel / IDB 事务 CAS 在 adapter 落地前，多标签
  同时首次 ensure 由服务端锁 + 幂等 register 兜底：同 kid 已被服务端 active 时，ensure / challenge 40127 会按
  status adopt 为本地 active（不再死锁）；不同 kid 的 active 属于丢钥，按 `key-lost` 重登处理。仍建议 adapter
  注入 `locks` + 广播减少竞争与额外 RTT。
- pre-auth（未登录 `pk1-` / `v3-pre`）不在本包：协议在 `@walnut/sign-sdk/protocol`、服务端与 admin 组合根；本包只管已登录的每会话 `sk1-`。不要把手写匿名 key 混入本管理器。
- 不自动定时 rotate；不提供 `revokeAll`（服务端会话清理即 key 随记录消失）；`expiresAt` 仅 GC 提示。
- 轮换在途候选若 `store.replace` 在服务端成功后持续失败：`rotate` 抛 `store-unavailable`
  （reason `rotate-commit-failed`），候选保留在记录中，由下次 `ensureRegistered` / `reconcile` 提升；
  **不要**盲目重试 rotate（服务端会 40127 `rotation_in_progress`），先 reconcile。
- `rotate-ambiguous` 是歧义窗口（可能已提交）：不要按确定失败处理；`ensureRegistered` / `signRequest` / `reconcile`
  会自动对齐（已提交 → 提升新 key；未提交 → 清候选继续用旧 key）。若在途候选存在且 status 也不可用，
  `signRequest` 会继续用旧 active key（retiring 宽限内仍有效），恢复后再对齐。
- `resign`（40126）/ `sessionKeyHeal`（40125）/ 版本回退（40129）策略与预算在 `@walnut/request`，不在本包。

## 相关

- [ADR 0055](../../../../apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md)
- [`@walnut/sign-sdk/protocol`](../sign/README.md) — v3 canonical / 信封 / PoP 原文 / golden
- [`@walnut/crypto-sdk`](../crypto/README.md) — P-256 WebCrypto / pure-JS provider
- [`@walnut/auth-sdk`](../auth/README.md) — 会话生命周期 / `sid` 来源 / 清理事件
- [`@walnut/request`](../../../business/request/README.md) — SignerPort / 40125–40129 code-policy / 重试预算
- `packages/platform-any/sdk/README.md` — SDK 目录组规则 / 新包登记面
