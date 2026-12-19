/**
 * `pnpm db:seed --admin <userName> --password <pw>` —— **在本机**给某个账号建立口令凭证。
 *
 * ## 为什么不能随仓库发一份口令
 *
 * OPAQUE 的服务端 `serverSetup` **就是 `AUTH_OPAQUE_SECRET`**（见
 * `opaque.core.service.ts` 里 `this.serverSetup = configService.get('jwt.opaque.secret')`），
 * 而客户端产出的注册记录（registration record）是用 OPRF 输出派生的密钥加密的 ⇒ **换一个 secret
 * 就必然登不进去**。发布它等于发布一份在别人机器上无效的凭证；要让它能用就得连 secret 一起发
 */
import { Buffer } from 'node:buffer'
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { client, server } from '@serenity-kit/opaque'

/** 口令身份的固定形状（与服务端 `finishRegister` 一致） */
export const PASSWORD_IDENTITY = { type: 'password', purpose: 'login' } as const

/** 唯一合法的口令身份格式 metadata（与服务端 `OPAQUE_PASSWORD_IDENTITY_METADATA` 逐字一致） */
export const PASSWORD_IDENTITY_METADATA = Object.freeze({
  format: 'opaque-v1',
  algo: 'opaque',
  version: 1,
})

/**
 * 身份值的加密/哈希口径 —— 与服务端 `SysUserIdentitySharedService` / `AppTechCryptoService`
 * 逐字对齐（真源：`libs/identity/src/user_identity/shared/user_identity.shared.service.ts`）。
 * 这里不能用服务端的 Nest 服务（tooling 不起 app），所以常量抄一份；漂移会以登录 40103 暴露。
 */
const IDENTITY_AAD = 'sys_user_identity'
/** AES_GCM_WIRE.IV_LENGTH（`@walnut/contract/crypto-wire`）；authTag 由 getAuthTag() 产出 */
const AES_GCM_IV_LENGTH = 12

/** AES-256-GCM：iv || ciphertext || authTag，base64（与 AppTechCryptoService.encrypt 同序） */
export function encryptIdentityValue(plain: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, 'base64')
  if (key.length !== 32) {
    throw new Error(`USER_ID_ENCRYPTION_KEY 必须是 32 字节的 base64（实际解出 ${key.length} 字节）`)
  }
  const iv = randomBytes(AES_GCM_IV_LENGTH)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(IDENTITY_AAD, 'utf8'))
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([iv, encrypted, cipher.getAuthTag()]).toString('base64')
}

/** AES-GCM auth tag 长度（16 字节，Node `cipher.getAuthTag()` 的固定输出） */
const AES_GCM_TAG_LENGTH = 16

/**
 * `encryptIdentityValue` 的**镜像**：按服务端 `AppTechCryptoService.decrypt` 的口径
 * 还原口令身份的明文 registration record（iv || ciphertext || authTag，base64；
 * AAD `sys_user_identity`；key = `USER_ID_ENCRYPTION_KEY`）。
 *
 */
export function decryptIdentityValue(encrypted: string, keyBase64: string): string {
  const key = Buffer.from(keyBase64, 'base64')
  if (key.length !== 32) {
    throw new Error(`USER_ID_ENCRYPTION_KEY 必须是 32 字节的 base64（实际解出 ${key.length} 字节）`)
  }

  const data = Buffer.from(encrypted, 'base64')
  if (data.length < AES_GCM_IV_LENGTH + AES_GCM_TAG_LENGTH) {
    throw new Error(
      `身份密文长度不足（实际 ${data.length} 字节，至少 ${AES_GCM_IV_LENGTH + AES_GCM_TAG_LENGTH}）—— 不是 AES-GCM 信封`,
    )
  }

  const iv = data.subarray(0, AES_GCM_IV_LENGTH)
  const authTag = data.subarray(data.length - AES_GCM_TAG_LENGTH)
  const ciphertext = data.subarray(AES_GCM_IV_LENGTH, data.length - AES_GCM_TAG_LENGTH)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAAD(Buffer.from(IDENTITY_AAD, 'utf8'))
  decipher.setAuthTag(authTag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}

/** HMAC-SHA256(盐=USER_ID_HASH_SALT, 明文 record) → hex（与 generateValueHash 一致） */
export function hashIdentityValue(plain: string, salt: string): string {
  return createHmac('sha256', salt).update(plain).digest('hex')
}

/**
 * OPAQUE 的 `server` identifier —— 必须与 UI 登录**逐字一致**。
 *
 * 真源是 `apps/admin/src/const/auth.ts` 的 `OPAQUE_SERVER_IDENTIFIER`；后端登录链路
 * （`opaque.core.service.ts` / `opaque.user.service.ts`）传的 `app.name` 也是同一个值。
 */
export const OPAQUE_SERVER_IDENTIFIER = 'walnut-admin'

/**
 * 构造 OPAQUE 的 identifiers —— 注册与登录共用这一个出口。
 *
 * `@serenity-kit/opaque` 的契约：只要在 `client.finishRegistration` 里提供了 identifiers，
 * 登录侧（`server.startLogin` / `client.finishLogin`）就必须提供**完全相同**的一份，
 */
export function buildOpaqueIdentifiers(userName: string): { client: string; server: string } {
  return { client: userName, server: OPAQUE_SERVER_IDENTIFIER }
}

export interface PasswordIdentity {
  userId: string
  type: 'password'
  purpose: 'login'
  /** 入库列：registrationRecord 的 AES-GCM 密文（base64，iv||ciphertext||authTag） */
  value: string
  /** 入库列：registrationRecord 的盐化 HMAC（hex） */
  valueHash: string
  maskedValue: string
  verified: boolean
  verifiedAt: Date
  isPrimary: boolean
  status: boolean
  metadata: Record<string, unknown>
  /**
   * **明文** registration record —— 只用于 seed 写完后的登录握手自验（不入库）。
   * 单独留一份，避免为了验证再去解密一遍。
   */
  registrationRecord: string
}

/**
 * 跑一遍 OPAQUE 注册，产出可入库的口令身份行（value/valueHash 已加密/盐化）。
 *
 * `serverSetup` 必须是**本环境**的 `AUTH_OPAQUE_SECRET`（不是随便一个字符串）——
 * 传错了这条记录在本环境登不进去（而下面的验证会当场发现）。
 */
export function buildPasswordIdentity(
  userId: string,
  userName: string,
  password: string,
  serverSetup: string,
  encryptionKey: string,
  hashSalt: string,
  now = new Date(),
): PasswordIdentity {
  const { clientRegistrationState, registrationRequest } = client.startRegistration({ password })
  const { registrationResponse } = server.createRegistrationResponse({
    serverSetup,
    userIdentifier: userName,
    registrationRequest,
  })
  // identifiers 必须与 UI 登录（`apps/admin/src/const/auth.ts` 的 OPAQUE_SERVER_IDENTIFIER，
  // AuthWithOpaque 消费）逐字一致，否则 --admin 造出的口令登不进 UI（注册不带 / 登录带，
  // client.finishLogin 返回 undefined）；只修新凭证，已有旧凭证行仍绑旧口径。
  const { registrationRecord } = client.finishRegistration({
    clientRegistrationState,
    registrationResponse,
    password,
    identifiers: buildOpaqueIdentifiers(userName),
  })

  return {
    userId,
    ...PASSWORD_IDENTITY,
    // ①：与 AuthOpaqueCoreService.finishRegister 同口径 —— 密文 + 盐化哈希
    value: encryptIdentityValue(registrationRecord, encryptionKey),
    valueHash: hashIdentityValue(registrationRecord, hashSalt),
    maskedValue: '********',
    verified: true,
    verifiedAt: now,
    isPrimary: true,
    status: true,
    metadata: { ...PASSWORD_IDENTITY_METADATA },
    registrationRecord,
  }
}

export interface LoginProof {
  ok: boolean
  /** 失败时的原因（握手在哪一步炸的） */
  reason?: string
  /** 成功时会话密钥的长度 —— 只报长度不回显内容，用来证明握手真的走完了 */
  sessionKeyLength?: number
}

/** 用给定的口令与已入库的注册记录跑一遍完整登录握手 —— 验证这份凭证在**本环境**可用 */
export function verifyPasswordIdentity(
  userName: string,
  password: string,
  registrationRecord: string,
  serverSetup: string,
): LoginProof {
  try {
    // 与线上登录同一条链路：客户端起手 → 服务端起手 → 客户端收尾 → 服务端收尾（拿到会话密钥）。
    // identifiers 与注册时同源：注册提供了什么，登录就必须原样提供（见 buildOpaqueIdentifiers）。
    const identifiers = buildOpaqueIdentifiers(userName)
    const { clientLoginState, startLoginRequest } = client.startLogin({ password })
    const { serverLoginState, loginResponse } = server.startLogin({
      serverSetup,
      userIdentifier: userName,
      registrationRecord,
      startLoginRequest,
      identifiers,
    })
    const clientFinish = client.finishLogin({
      clientLoginState,
      loginResponse,
      password,
      identifiers,
    })
    if (clientFinish === undefined)
      return { ok: false, reason: '客户端收尾返回 undefined（口令或注册记录不匹配）' }
    const serverFinish = server.finishLogin({
      serverLoginState,
      finishLoginRequest: clientFinish.finishLoginRequest,
    })
    return {
      ok: serverFinish.sessionKey.length > 0,
      sessionKeyLength: serverFinish.sessionKey.length,
    }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
}
