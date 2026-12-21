/**
 * `@walnut/session-key-sdk` 的公共类型与端口（全部注入，ADR 0055 §6.2）。
 *
 * P-256 provider / crypto port、本地记录存储、传输（challenge/register/rotate/revoke/status）、
 * 时钟、CSPRNG/nonce、可选锁、日志 / 指标；SDK 不发 HTTP、不拥有 auth 会话、不读 AT / sessionKey。
 * 记录里的 `material` 是平台不透明句柄（WebCrypto non-extractable CryptoKey / pure-JS 封存引用）：
 * SDK 只透传，不序列化、不打印、不检查内部格式。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */

import type { SessionKeyErrorCode, SessionKeyOperation } from './errors'

/** 唯一算法（wire 上不携带 alg；v3 = ES256 / P-256）。 */
export type SessionKeyAlg = 'ES256'

export type SessionKeyPurpose = 'register' | 'rotate'

/** 服务端 `sessionKeys.state`（客户端只用它做视图 / 恢复判断，服务端是权威）。 */
export type SessionKeyServerState = 'none' | 'active' | 'revoked'

/** 本地记录写状态：`pending` = 候选尚未经 register 确认；`active` = 服务端已确认登记。 */
export type SessionKeyLocalState = 'pending' | 'active'

/**
 * 结构化的 P-256 provider 契约，与 `@walnut/crypto-sdk` 的 `P256Provider`（WebCrypto
 * `createP256Provider()` / pure-JS `createP256PureJsProvider()`）完全兼容：
 * - 真 provider 可直接作为 `provider` 传入（无需适配）；
 * - 只在本包重声明最小结构，`.d.ts` 不引用 workspace 包类型（与 `sign-sdk/protocol` 同口径）。
 * 生成固定传入 `extractablePrivate: false`；`sign` 可接收 UTF-8 字符串（或字节）。
 */
export interface SessionKeyP256KeyPair {
  readonly privateKey?: unknown
  readonly spki: string
  readonly fp: string
  readonly kid: string
}

export interface SessionKeyP256Provider {
  readonly kind?: string
  readonly capabilities?: {
    readonly keygen?: boolean
    readonly es256?: boolean
    readonly nonExportable?: boolean
    readonly privateKeyJwkImport?: boolean
    readonly spkiBase64Url?: boolean
  }
  // 方法签名（bivariant）而非函数属性：才能让 `P256Provider`（参数为 `P256SignInput`）结构直传。
  // eslint-disable-next-line ts/method-signature-style
  generateKeyPair(options?: { extractablePrivate?: boolean }): Promise<SessionKeyP256KeyPair>
  // eslint-disable-next-line ts/method-signature-style
  sign(input: { privateKey: unknown; message: string | Uint8Array }): Promise<string>
}

/**
 * 轮换的“在途候选”（新 key）。先随旧 active 记录一起 CAS 落盘，再走 challenge + rotate；
 * 成功后提升为 active，失败回滚；崩溃后由 `ensureRegistered` / `reconcile` 按 status 对齐。
 */
export interface PendingSessionKeyRotation {
  kid: string
  alg: SessionKeyAlg
  spki: string
  fp: string
  createdAt: number
  expiresAt: number
  material: unknown
  /** 发起轮换时的旧 active kid（必须等于外层记录的 `kid`）。 */
  previousKid: string
  startedAt: number
}

/**
 * 本地记录（`v: 1`）。**不是**授权依据：服务端会话 / key 状态才是权威；`expiresAt` 仅 GC 提示。
 *
 * 隐私 / 安全约束：`material` 是句柄；记录不得包含 AT/RT/sessionKey/aesKey/exportKey；不得写日志。
 */
export interface StoredSessionKey {
  v: 1
  sid: string
  kid: string
  alg: SessionKeyAlg
  /** 公钥：base64url(SPKI DER)。公开材料，但不是日志字段（用 `toSessionKeyLogView`）。 */
  spki: string
  /** `sha256(SPKI DER)` 64 位小写 hex（= PoP 的 `spkiSha256Hex`）。 */
  fp: string
  createdAt: number
  /** 仅本地 GC 提示（默认 30 天）；**不是**授权 / 过期依据。 */
  expiresAt: number
  /** 平台不透明私钥句柄 / 引用（SDK 不检查、不序列化）。 */
  material: unknown
  /** 缺省按 `'active'`（兼容旧记录）；`pending` 记录不可用于签名。 */
  state?: SessionKeyLocalState
  /** 在途轮换候选（新 key）；不存在 = 无在途轮换。 */
  rotation?: PendingSessionKeyRotation
}

/** `getActive` 返回的脱敏视图：**不含** `material` / 在途候选材料。 */
export interface SessionKeyPublicRecord {
  v: 1
  sid: string
  kid: string
  alg: SessionKeyAlg
  spki: string
  fp: string
  createdAt: number
  expiresAt: number
  state: SessionKeyLocalState
  /** 在途轮换的新 kid（尚未提升）；无则 null。 */
  pendingRotationKid: string | null
}

/** 可安全写日志 / 指标的记录视图：不含 material、SPKI 全文、指纹、sid 或挑战 / 签名。 */
export interface SessionKeyLogView {
  v: 1
  kid: string
  alg: SessionKeyAlg
  createdAt: number
  expiresAt: number
  state: SessionKeyLocalState
  pendingRotationKid: string | null
}

/** 存储端口一次条件写的结果。`record` 是写入后应采用的记录（可能是别的标签页的 winner）。 */
export interface SessionKeyStoreWriteResult {
  record: StoredSessionKey
  created: boolean
}

/**
 * 本地记录存储端口（ADR 0055 §6.2）——可由 `@walnut/storage-sdk` / Web IDB / 小程序 / mobile 适配层实现。
 *
 * - `load`：不存在 null；损坏记录原样返回（SDK 判丢钥，不静默覆盖）。
 * - `saveIfAbsent`：原子“不存在才写”，返回 `{ record: winner, created }`。
 * - `replace(expectedKid, next)`：仅当前记录 `kid === expectedKid` 时整体替换（CAS；轮换 staging / 提升 / 回滚）。
 * - `delete` 仅删该 sid；`listSids` 供 `clearAllExcept` / 会话切换。
 * Web 多标签：`saveIfAbsent` / `replace` 须在 IDB 单事务内二次检查；跨标签互斥 / 广播由 adapter 的
 * `locks` 负责（SDK 只保证单实例单飞）。`material` 持久化方式由 adapter 决定。
 */
export interface SessionKeyStorePort {
  load: (sid: string) => Promise<StoredSessionKey | null>
  saveIfAbsent: (record: StoredSessionKey) => Promise<SessionKeyStoreWriteResult>
  replace: (expectedKid: string, next: StoredSessionKey) => Promise<boolean>
  delete: (sid: string) => Promise<void>
  listSids: () => Promise<string[]>
}

/** 密码学端口：生成 / 签名（P-256 / ES256）。当前签名材料由 provider 持有。 */
export interface SessionKeyCryptoPort {
  /** 生成新 P-256 keypair：返回不透明 material 与公钥事实（kid / fp 由 SPKI 派生）。 */
  generate: () => Promise<{ material: unknown; spki: string; fp: string; kid: string }>
  /**
   * 对 `message` 的 UTF-8 字节做 ES256（P-256 + SHA-256）。
   * 返回 86 字符 base64url 的 64B `r||s`，或 64 字节 `r||s`（SDK 会编码）。
   * 实现可把 `message` 当 UTF-8 字符串处理（`@walnut/crypto-sdk` 的 P256Provider 即如此）。
   */
  sign: (material: unknown, message: string | Uint8Array) => Promise<string | Uint8Array>
}

/** 跨实例 / 跨标签互斥端口（Web Locks / 分布式锁 / 端 adapter 的单飞泵）。 */
export interface SessionKeyLockPort {
  runExclusive: <T>(name: string, task: () => Promise<T>) => Promise<T>
}

/** `POST /auth/session-key/challenge` 请求（契约见 server DTO）。 */
export interface SessionKeyChallengeRequest {
  purpose: SessionKeyPurpose
  /** rotate 时的可选提示；服务端只以会话记录为准。 */
  previousKid?: string
}

/** challenge 响应：携带完整 PoP 模板（sid / userId / deviceId / 时间；客户端不自造）。 */
export interface SessionKeyChallengeResponse {
  challengeId: string
  challenge: string
  purpose: SessionKeyPurpose
  sid: string
  userId: string
  deviceId: string
  issuedAt: number
  expiresAt: number
}

/** `POST /auth/session-key/register` 请求体。 */
export interface SessionKeyRegisterRequest {
  challengeId: string
  kid: string
  alg: SessionKeyAlg
  /** base64url(SPKI DER) */
  publicKey: string
  /** 新私钥对 PoP 原文的 ES256 签名（86 字符 base64url）。 */
  signature: string
}

/** register 响应。 */
export interface SessionKeyRegisterResponse {
  sid: string
  kid: string
  alg: SessionKeyAlg
  state: SessionKeyServerState
  registeredAt: number
}

/** `POST /auth/session-key/rotate` 请求体：新 PoP + 旧 key proof（同一份 PoP 原文）。 */
export interface SessionKeyRotateRequest {
  challengeId: string
  kid: string
  alg: SessionKeyAlg
  publicKey: string
  signature: string
  previousKid: string
  previousSignature: string
}

/** rotate 响应。 */
export interface SessionKeyRotateResponse {
  activeKid: string
  previousKid: string
  previousRetireAt: number
}

export interface SessionKeyStatusKey {
  state: SessionKeyServerState
  activeKid: string | null
  alg: string | null
  registeredAt: number | null
  previousKid: string | null
  previousRetireAt: number | null
}

export interface SessionKeyStatusRegistration {
  /** 仅提示；服务端 register 独立强制全部条件。 */
  allowed: boolean
  reason: string
}

/**
 * 请求签 v3-only（`SIGN_V3_MODE` / v2 已删除）：status `signVersions` 是固定能力形状，
 * 不再有 `mode` 字段，也没有客户端选版 / 回退。
 */
export type SignVersion = 3

export interface SessionKeySignVersions {
  accepted: readonly SignVersion[]
  recommended: SignVersion
  required: boolean
}

/** `GET /auth/session-key/status` 响应（只读；服务端能力 / 预检 / key 状态）。 */
export interface SessionKeyStatus {
  key: SessionKeyStatusKey
  registration: SessionKeyStatusRegistration
  signVersions: SessionKeySignVersions
}

/**
 * 传输端口（由 `@walnut/request` / 端 adapter 实现；本 SDK 不碰 HTTP）。
 * - `challenge` / `register` / `status` 走 SignFree 通道；
 * - `rotate` / `revoke` 是**正常签名请求**（adapter 用当前 active signer 签，40125/40126 的恢复由
 *   请求层 / 组合根负责；SDK 不重试这两类）。
 * 抛错形状：建议直接抛带业务码的请求层错误（`code` / `serverCode` + `meta.reason`）；SDK 会归一化。
 * transport 的返回值必须与服务端 DTO 一致（SDK 会做关键字段校验，非法 → `server-error`）。
 */
export interface SessionKeyTransportPort {
  challenge: (input: SessionKeyChallengeRequest) => Promise<SessionKeyChallengeResponse>
  register: (input: SessionKeyRegisterRequest) => Promise<SessionKeyRegisterResponse>
  rotate: (input: SessionKeyRotateRequest) => Promise<SessionKeyRotateResponse>
  /** `DELETE /auth/session-key`；成功必须严格返回 `true`（已 revoked 的幂等 true 也可）。 */
  revoke: () => Promise<boolean>
  status: () => Promise<SessionKeyStatus>
}

/**
 * 一次 v3 请求签名入参（`createSigner().sign(input)` / `manager.signRequest(sid, input)`）。
 * `wireBody` 优先于 `body`；都没有 = 无 body。`headers` 仅用于读 `content-type` 与
 * `X-Sign-Ticket`（ticket 先入头、再签名）；显式 `contentType` / `ticketId` 覆盖同名头。
 */
export interface SessionKeySignInput {
  method: string
  /** 已剥离 API 前缀、不含 query 的业务 path（空回退 `/`）。 */
  path: string
  /** 与真实 wire 逐字节一致的 query 原文（无则省略）。 */
  query?: string
  /** 实际发送的 Content-Type（未归一；无 body 时忽略）。 */
  contentType?: string
  /** 可序列化 body（无 wireBody 时由共享 protocol helper 按 v2 同源规则归一为 wire JSON）。 */
  body?: unknown
  /** 已归一好的实际 wire body 文本；`null` / `''` = 无 body。 */
  wireBody?: string | null
  /** 实际请求头（大小写不敏感读 content-type / X-Sign-Ticket）。 */
  headers?: Record<string, string | string[] | undefined>
  /** `X-Sign-Ticket` 原值（等价于 headers 中同名头；优先）。 */
  ticketId?: string
  /** 进入 canonical 的 UA（admin/desktop 实际 UA；native 固定 `MINIAPP_SIGN_UA`）。 */
  ua?: string
  /** 本次签名时间戳（毫秒）；缺省用注入时钟。仅测试 / 特殊场景显式传。 */
  now?: number
  /** 本次 nonce（32 位小写 hex）；缺省用注入 nonce / CSPRNG。仅测试 / 恢复重签传。 */
  nonce?: string
}

/** v3 签名头（`X-Sign-Ticket` 仅在本次请求带 ticket 时出现；也应同时是 wire 请求头）。 */
export interface SessionKeySignedHeaders {
  'X-Sign-Version': '3'
  'X-Sign': string
  'X-Timestamp': string
  'X-Nonce': string
  'X-Sign-Ticket'?: string
}

/** `createSigner(options)`：组合根注入当前会话读取；每次 `sign` 新生成 timestamp + nonce。 */
export interface SessionKeySignerOptions {
  /** 当前会话 sid（无会话 / 未登录返回 null / undefined）。同步读取，不触碰存储。 */
  getSid: () => string | null | undefined
  /** 默认 UA（必须显式给出；SDK 不读 navigator）。 */
  ua: string
  /** 缺省时钟（毫秒）；缺省 `Date.now`。 */
  now?: () => number
  /** 缺省 nonce 生成器（32 位小写 hex）；缺省用 CSPRNG。 */
  nonce?: () => string
}

/** 组合根注入给 `@walnut/request` 的 SignerPort 适配。 */
export interface SessionKeySigner {
  sign: (input: SessionKeySignInput) => Promise<SessionKeySignedHeaders>
}

export interface SessionKeyEnsureResult {
  sid: string
  kid: string
  /** true = 复用本地已登记记录（未重新 challenge/register）。 */
  reused: boolean
  /** true = 本次调用完成了 challenge + register。 */
  registered: boolean
}

export interface SessionKeyRotateResult {
  sid: string
  kid: string
  previousKid: string
  previousRetireAt: number
}

export interface SessionKeyRevokeResult {
  sid: string
  revoked: true
  /** 服务端返回 40127（已 revoked）时按幂等成功处理。 */
  alreadyRevoked: boolean
  localCleared: boolean
}

export interface SessionKeyReconcileResult {
  sid: string
  /** 本次 reconcile 之后本地记录状态（none = 本地无记录）。 */
  local: 'none' | 'pending' | 'active'
  /** 服务端 status.key 原样。 */
  server: SessionKeyStatusKey
  /** 本地记录（若有）的 kid。 */
  localKid: string | null
  /** 对齐后应使用的 active kid（服务端 activeKid，服务端 none 时为 null）。 */
  activeKid: string | null
  /** 本次是否改动了本地记录。 */
  changed: boolean
  /** 本地 key 已无法作为服务端 active key 使用（丢钥 / 被别的 key 取代）。 */
  keyLost: boolean
  /** 需要重新登录（新 sid / 新 key）才可恢复；非 required 时上层可先降级 v2。 */
  needsRelogin: boolean
}

/**
 * 可选指标 / 审计事件（经 `telemetry.onEvent` 注入）。**不含**私钥、签名、挑战、SPKI、sid、
 * AT / RT 或请求 URL；只有操作、结果、kid（公钥指纹，非秘密）、服务端码 / reason 与耗时。
 * `SessionKeyError` 分类同样可用于日志；不要记录 `cause`。
 */
export interface SessionKeyTelemetryEvent {
  operation: SessionKeyOperation
  outcome: 'success' | 'failure'
  /** 受控错误分类（仅 failure）。 */
  code?: SessionKeyErrorCode
  kid?: string
  previousKid?: string
  reused?: boolean
  serverCode?: number
  reason?: string
  durationMs?: number
}

export interface SessionKeyTelemetryPort {
  onEvent: (event: SessionKeyTelemetryEvent) => void
}

/** 可选日志端口（与 `console` 兼容）。SDK 只传静态消息 + 非敏感 meta；实现不得输出材料。 */
export interface SessionKeyLoggerPort {
  debug?: (message: string, meta?: Record<string, unknown>) => void
  info?: (message: string, meta?: Record<string, unknown>) => void
  warn?: (message: string, meta?: Record<string, unknown>) => void
  error?: (message: string, meta?: Record<string, unknown>) => void
}

export interface SessionKeyManagerOptions {
  /** 本地记录存储端口（必须实现 CAS 语义）。 */
  store: SessionKeyStorePort
  /** challenge / register / rotate / revoke / status 传输端口。 */
  transport: SessionKeyTransportPort
  /**
   * P-256 provider（`@walnut/crypto-sdk/p256` 的 `createP256Provider()` 或
   * `@walnut/crypto-sdk/p256-purejs` 的 `createP256PureJsProvider()`）。
   * 与 `crypto` 二选一。
   */
  provider?: SessionKeyP256Provider
  /** 低层 crypto 端口（自定义 provider / 测试）；与 `provider` 二选一。 */
  crypto?: SessionKeyCryptoPort
  /** 时钟（毫秒）；缺省 `Date.now`。 */
  now?: () => number
  /** 16 字节 CSPRNG（miniapp 可注入 `wx.getRandomValues` 包装）。缺省 `globalThis.crypto.getRandomValues`。 */
  randomBytes?: (length: number) => Uint8Array
  /** 直接注入 nonce 生成器（32 位小写 hex）；优先于 randomBytes。 */
  nonce?: () => string
  /** 本地 `expiresAt` 的 GC 提示时长；默认 30 天。 */
  recordTtlMs?: number
  /** 40128 时重取 challenge 的次数；默认 1（最多 2 次尝试）。范围 0–3。 */
  challengeRetries?: number
  /** 跨实例 / 跨标签互斥（Web Locks 等）；缺省只有单实例 Promise 单飞。 */
  locks?: SessionKeyLockPort
  telemetry?: SessionKeyTelemetryPort
  logger?: SessionKeyLoggerPort
}

/**
 * 会话密钥管理器（ADR 0055 §6.2 的落地 API）。
 *
 * 并发语义：**同实例**按 sid 单飞（ensure / rotate / revoke / reconcile 串行；并发 ensure 共享同一
 * Promise）；跨标签 / 跨窗口需 adapter 注入 `locks` 并以存储 CAS（`saveIfAbsent` / `replace`）兜底，
 * 或按单实例语义运行（先单标签 / 单 WebView）。`clear` 立即递增 generation，使在途操作不落盘。
 */
export interface SessionKeyManager {
  /**
   * 幂等 / 单飞：本地有 active 记录 → 直接返回；否则生成 → `saveIfAbsent`（并发失败方采用 winner）
   * → challenge → PoP → register → 标 active。40128 自动换 challenge 重试一次。是否 fresh-login /
   * 是否允许登记**完全由服务端判定**；被拒（40127）原样抛出 `register-rejected`。
   * 本地 `pending` 记录（上次登记失败 / 崩溃）会被重试登记，**不会**拿去签名。
   */
  ensureRegistered: (sid: string) => Promise<SessionKeyEnsureResult>
  /**
   * 轮换：生成新 key → 以旧记录 CAS 落盘在途候选 → challenge(rotate) → 新钥 PoP + 旧钥 proof →
   * rotate → 成功提升新 key（旧 key 服务端 retiring 宽限）；失败回滚在途候选，旧 key 仍可用。
   * 40128 换 challenge 重试一次。默认不自动调用、不设定时器。
   */
  rotate: (sid: string) => Promise<SessionKeyRotateResult>
  /**
   * 撤销当前会话 key：`transport.revoke()` → 清本地 → 内存 tombstone（阻止同实例再 ensure）。
   * 40127 按“已 revoked”幂等成功；其它失败不动本地 key。成功后调用方应清会话并重登。
   */
  revoke: (sid: string) => Promise<SessionKeyRevokeResult>
  /** 只读服务端状态 + 版本能力（SignFree）。 */
  status: (sid: string) => Promise<SessionKeyStatus>
  /**
   * 以服务端 `status` 对齐本地记录：提升已生效的轮换候选 / 清掉未生效候选 / 处理 pending 与被取代
   * 的旧 key；返回是否丢钥、是否需重登。**不**触发 register / rotate。
   */
  reconcile: (sid: string) => Promise<SessionKeyReconcileResult>
  /**
   * 为指定 sid 的请求生成 v3 头：读本地 active 记录（pending / 无 key → `no-key`；损坏 →
   * `key-lost`）→ 共享 `prepareSignV3Request` 拼 canonical → crypto 签 → `X-Sign: v3.<kid>.<sig>`。
   * 每次调用生成新的 timestamp + nonce；**不发 HTTP、不重试**（重试由请求层负责）。
   * 若本地存在在途轮换候选，会先 best-effort reconcile 再签（修复崩溃后的 activeKid 对齐）。
   */
  signRequest: (sid: string, input: SessionKeySignInput) => Promise<SessionKeySignedHeaders>
  /** 组合根给 `@walnut/request` 的 SignerPort 适配：闭包读取当前 sid，默认 UA / 时钟 / nonce。 */
  createSigner: (options: SessionKeySignerOptions) => SessionKeySigner
  /** 当前本地 active key 的脱敏视图（无 material）；pending / 无记录 / 已撤销 → null；损坏 → `key-lost`。 */
  getActive: (sid: string) => Promise<SessionKeyPublicRecord | null>
  /** 当前本地 active kid；无则 null。 */
  getActiveKid: (sid: string) => Promise<string | null>
  /** 本地清理（不发 HTTP）：删本 sid 记录 + tombstone，并让在途 ensure/rotate 作废（session-changed）。 */
  clear: (sid: string) => Promise<void>
  /** 会话切换 / 换号：清掉除 `keepSid` 外所有本地记录（`null` = 全清）。 */
  clearAllExcept: (keepSid: string | null) => Promise<void>
  /** 清掉所有本地记录。 */
  clearAll: () => Promise<void>
}
