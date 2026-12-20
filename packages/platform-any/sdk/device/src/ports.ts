/**
 * `@walnut/device-identity-sdk` 端口与协议形状（全部由宿主 adapter 实现；SDK 不读存储、不发 HTTP、
 * 不创建全局单例）。存储 DeviceIdPort / DeviceKeyStorePort<K>；网络 DeviceHandshakeTransport；
 * 密码学 DeviceKeyCryptoPort<K>（RSA-OAEP provider 注入，K 为不透明私钥句柄）；随机 / 时钟端口。
 * K 可为 WebCrypto CryptoKey 或 RsaPrivateKeyHandle；SDK 不序列化 / 不打印 / 不导出私钥，
 * privateKey 只在 store 与 crypto port 之间流转。细节见 README / ADR 0056。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md
 */
/**
 * 不透明 RSA 私钥句柄（与 `@walnut/crypto-sdk` 的 `RsaPrivateKeyHandle` 结构一致，d.ts 不引用
 * workspace 类型）；Web 也可直接用 `CryptoKey` 泛型。
 */
export interface DeviceRsaPrivateKeyHandle {
  readonly kind: 'webcrypto' | 'pure-js'
  readonly type: 'private'
  readonly key: unknown
  readonly extractable: boolean
}

/** 不透明 RSA 公钥句柄（结构兼容 crypto-sdk `RsaPublicKeyHandle`）。 */
export interface DeviceRsaPublicKeyHandle {
  readonly kind: 'webcrypto' | 'pure-js'
  readonly type: 'public'
  readonly key: unknown
}

export type DeviceRsaPrivateKeyInput = DeviceRsaPrivateKeyHandle | CryptoKey | string
export type DeviceRsaPublicKeyInput = DeviceRsaPublicKeyHandle | CryptoKey | string

export interface DeviceRsaKeyPair {
  publicKey: DeviceRsaPublicKeyHandle
  privateKey: DeviceRsaPrivateKeyHandle
}

/** 最小 WebCrypto provider（结构兼容 crypto-sdk `CryptoProvider` / 平台 `Crypto`）。 */
export interface DeviceCryptoProviderLike {
  readonly subtle: SubtleCrypto
  getRandomValues: (array: Uint8Array) => Uint8Array
}

export type DeviceCryptoProviderInput = DeviceCryptoProviderLike | Crypto

/**
 * RSA provider 端口（结构兼容 `@walnut/crypto-sdk` 的 `RsaProvider`；只声明设备 SDK 用到的子集：
 * 生成 2048 / e=65537、导出 SPKI PEM、OAEP 解密）。宿主直接传 `createRsaProvider(...)` 即可。
 */
export interface DeviceRsaProviderPort {
  readonly kind: 'webcrypto' | 'pure-js'
  generateKeyPair: (options?: { extractablePrivate?: boolean }) => Promise<DeviceRsaKeyPair>
  exportPublicKeyPem: (key: DeviceRsaPublicKeyInput) => Promise<string>
  decryptOaep: (input: {
    privateKey: DeviceRsaPrivateKeyInput
    ciphertext: Uint8Array
  }) => Promise<Uint8Array>
}

/** 时钟端口；缺省 `Date.now`。 */
export interface DeviceClockPort {
  now: () => number
}

/**
 * v1 AES-256-GCM 分段端口（结构兼容 `@walnut/crypto-sdk` 的 `V1AesGcmPort`，d.ts 不引用
 * workspace 类型）：无 WebCrypto 的宿主（miniapp / mobile pure-js）注入自己的纯 JS 实现。
 * v1 固定无 AAD、12B IV、16B tag；`decrypt` 认证失败返回 `null`。
 */
export interface DeviceV1AesGcmPort {
  encrypt: (input: {
    key: Uint8Array
    iv: Uint8Array
    plaintext: Uint8Array
  }) => { ct: Uint8Array; tag: Uint8Array } | Promise<{ ct: Uint8Array; tag: Uint8Array }>
  decrypt: (input: {
    key: Uint8Array
    iv: Uint8Array
    ct: Uint8Array
    tag: Uint8Array
  }) => Uint8Array | null | Promise<Uint8Array | null>
}

/**
 * CSPRNG 端口。SDK 只用它生成本地 `kid`（诊断 / CAS 用，不进 wire）；RSA 密钥随机性由
 * `keyCrypto`（provider）负责。不可用 / 返回非法字节 → `random-unavailable`（绝不回退 Math.random）。
 * 缺省用 `globalThis.crypto.getRandomValues`（Web / Node 24）；miniapp / mobile 应注入自己的
 * CSPRNG 池（例如 miniapp 的 256 KiB wx 随机池）。
 */
export interface DeviceRandomPort {
  randomBytes: (length: number) => Uint8Array | Promise<Uint8Array>
}

/**
 * Device ID 客户端存储 / 注册端口。
 *
 * - `read/write/clear` 操作 app 自己的持久化标记（admin localStorage；miniapp/mobile storage 或
 *   session store）；同步即可。
 * - `register` 调 `POST /system/device/initial`（adapter 组装 sr/vp/deviceInfo/hardwareInfo、geo、
 *   cookie/header），只返回 server 签发的 deviceId；SDK 负责校验形态并 `write`。SDK **绝不本地
 *   生成 / 派生** deviceId。
 */
export interface DeviceIdPort {
  read: () => string | null
  write: (deviceId: string) => void | Promise<void>
  clear: () => void | Promise<void>
  register: () => Promise<{ deviceId: string }>
}

/**
 * 设备 RSA 本地记录（内存合同；磁盘 schema 由 adapter 映射）。`v:1` 是合同版本；`kid` 可选
 * （本地诊断 / CAS，不进 wire；SDK 生成 `dk1-<16hex>`，adapter 已有 kid 如 `rsa2-…` 可保留）；
 * `publicKeyPem` 为 SPKI PEM；`privateKey` 是不透明句柄（不得进日志 / 错误 / telemetry）；
 * `expiresAt` 为本地 TTL 提示（服务端缓存才是权威）。
 */
export interface DeviceRsaKeyRecord<K = DeviceRsaPrivateKeyHandle> {
  v: 1
  kid?: string
  /** SPKI PEM（`-----BEGIN PUBLIC KEY-----`）。 */
  publicKeyPem: string
  /** 平台不透明私钥句柄（WebCrypto `CryptoKey` / `RsaPrivateKeyHandle` / 运行时句柄）。 */
  privateKey: K
  /** epoch ms */
  createdAt: number
  /** epoch ms；`now >= expiresAt` 即过期（本地 TTL 提示，服务端缓存才是权威）。 */
  expiresAt: number
}

/**
 * 设备 RSA 记录存储端口（单槽）。`load()` 返回当前记录或 null，**不要**在 load 里静默删过期记录
 * （过期钥仍可用于计划内换钥）；`createIfAbsent` 需 CAS（已存在返回已有记录，否则写入候选并返回）；
 * `remove(kid?)` 给出 kid 时只在当前记录 kid 匹配时删除，无 kid 时删除当前记录。
 */
export interface DeviceKeyStorePort<K = DeviceRsaPrivateKeyHandle> {
  load: () => Promise<DeviceRsaKeyRecord<K> | null>
  createIfAbsent: (candidate: DeviceRsaKeyRecord<K>) => Promise<DeviceRsaKeyRecord<K>>
  remove: (kid?: string) => Promise<void>
}

/**
 * 设备 RSA 密码学端口（provider 注入）。`generateKeyPair()`：RSA-OAEP-SHA256 2048 / e=65537，Web
 * 必须 non-extractable；`decryptChallenge`：base64 密文 → OAEP → UTF-8 nonce；`decryptResponseField?`
 * 为 v1 响应字段解包（crypto-sdk 尚无 provider 句柄入口，pure-JS / mobile 暂须注入；缺失 →
 * `crypto-unavailable`，不复制 v1 信封）。可用 `createDeviceKeyCryptoPort(provider)`（crypto-sdk
 * `RsaProvider`）或 `createWebCryptoDeviceKeyCryptoPort()`（裸 `CryptoKey`）。
 */
export interface DeviceKeyCryptoPort<K = DeviceRsaPrivateKeyHandle> {
  generateKeyPair: () => Promise<{ publicKeyPem: string; privateKey: K }>
  decryptChallenge: (privateKey: K, challengeBase64: string) => Promise<string>
  decryptResponseField?: (encoded: string, privateKey: K) => Promise<string>
}

/** `/security/sign/challenge` 请求（adapter 可合并 `extra` 到 body）。 */
export interface DeviceChallengeRequest {
  rsaPubKey: string
  force: boolean
  /** 可选扩展字段（admin pre-auth B2 的 `preAuthKey` 公钥部分等）；不得覆盖核心字段。 */
  extra?: Record<string, unknown>
}

/** `/security/sign/initial` 请求体（PoP：challengeId + 解出的 nonce；R2-B 另带 previousNonce）。 */
export interface DeviceInitialRequest {
  rsaPubKey: string
  force: boolean
  challengeId: string
  nonce: string
  previousNonce?: string
  /** 可选扩展字段（admin pre-auth B2 的 `preAuthKey` 含 signature 等）；不得覆盖核心字段。 */
  extra?: Record<string, unknown>
}

/** `/security/sign/reset` 请求体。 */
export interface DeviceResetInput {
  method?: 'mfa' | 'sms' | 'email'
  credential?: string
}

/**
 * 握手 transport 端口（只暴露协议级形状；返回值由 SDK 校验 / 解包）：`challenge` 返回
 * `{ challengeId, challenge, previousChallenge? }`；`initial` 返回 `true` 或已登记公钥 PEM；
 * `aesKey` 返回 `{ aesKey: <v1 响应信封>, hkdfInfo? }`；`reset` 的 body 由 adapter 组装。
 * 业务码 / HTTP / 重试 / refresh / cookie / x-device-id 全在 adapter；adapter 应把失败归一成
 * `DeviceIdentityError`（或经 `normalizeError` 注入映射）。SDK 不认识数字码、不做 HTTP 重试。
 */
export interface DeviceHandshakeTransport {
  challenge: (input: DeviceChallengeRequest) => Promise<unknown>
  initial: (input: DeviceInitialRequest) => Promise<unknown>
  aesKey: () => Promise<unknown>
  reset: (input: DeviceResetInput) => Promise<unknown>
}

/** 解析后的 challenge 响应（SDK 已校验核心字段）。 */
export interface DeviceSignChallenge {
  challengeId: string
  /** RSA-OAEP 密文（base64） */
  challenge: string
  /** R2-B：force 覆盖不同旧公钥时附带的旧公钥密文（base64） */
  previousChallenge?: string
  /** 可选，pre-auth 扩展可能用 */
  issuedAt?: number
  /** 可选 */
  expiresAt?: number
}

/** 扩展 hook 看到的上下文（已解密 nonce）。 */
export interface DevicePopExtensionContext {
  publicKeyPem: string
  force: boolean
  challenge: DeviceSignChallenge
  nonce: string
  previousNonce?: string
}

/**
 * 可选 PoP 扩展 hook（不改变核心协议；admin pre-auth B2 用它在同一次 challenge / initial 里绑定
 * 设备级 P-256 公钥）。SDK 只透传 `extra` 给 transport；P-256 签名 / 存储 / 策略归 admin adapter。
 */
export interface DevicePopExtensions {
  /** 附加到 challenge 请求的字段（例如 `{ preAuthKey: { kid, alg, publicKey } }`）。 */
  challengeExtra?: () =>
    | Record<string, unknown>
    | undefined
    | Promise<Record<string, unknown> | undefined>
  /** 附加到 initial 请求的字段（例如 `{ preAuthKey: { kid, alg, publicKey, signature } }`）。 */
  initialExtra?: (
    context: DevicePopExtensionContext,
  ) => Record<string, unknown> | undefined | Promise<Record<string, unknown> | undefined>
}
