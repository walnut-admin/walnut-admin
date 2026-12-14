import type { RedisClientType } from 'redis'
import type { ServerE2EIdentity } from './const'
import { Buffer } from 'node:buffer'
import { miniAppCodeOf, ServerE2eMiniAppClient } from './miniapp-client'

/**
 * app realm（miniapp）真实 OTP 夹具：真实 HTTP + 真实 Redis 验证码，不手搓 JWT。
 *
 * 与 `auth-app-password.server-e2e.spec.ts` 内联的 B4 登录同一条链：
 * `/auth/otp/send` → 从本轮 Redis 前缀读 6 位码 → `/auth/otp/verify`（x-client-type=miniapp）
 * → 换 app AT/RT/sessionKey → 签发 per-session signKey（后续 signed 请求用）。
 * 只在 app 用户 fixture 里复用；不 mock 服务端任何一步。
 */

export interface AppOtpSession {
  client: ServerE2eMiniAppClient
  accessToken: string
  refreshToken: string
  sessionKey: string
  /** AT payload 的 userId（不验签，只做关联断言 / DB 定位） */
  userId: string
  identifier: string
}

export interface LoginAppUserInput {
  identity: ServerE2EIdentity
  redis: RedisClientType
  /** 小写邮箱；同一 identifier 复用同一 app 用户 */
  identifier: string
  forwardedFor?: string
}

interface Envelope<T = unknown> {
  code: number
  data?: T
}

/** run 身份前缀拼 Redis 逻辑键（与 `AppTechCacheService` 同一拼键口径） */
export function appCacheKey(identity: ServerE2EIdentity, logicalKey: string): string {
  return `${identity.cachePrefix}_${logicalKey}`
}

/** 读一次性验证码（存储形态 `{ v }`；缺失时把现有键打进错误信息便于排障） */
export async function readVerifyCode(
  redis: RedisClientType,
  identity: ServerE2EIdentity,
  logicalKey: string,
): Promise<string> {
  const raw = await redis.get(appCacheKey(identity, logicalKey))

  if (raw === null) {
    const keys = await redis.keys(appCacheKey(identity, 'AUTH:VERIFY_CODE:*'))
    throw new Error(`[server-e2e][app] 验证码未落缓存：${logicalKey}；现有键：${keys.join(', ')}`)
  }

  return String((JSON.parse(raw) as { v: number | string }).v)
}

/**
 * 清掉本 run 的 OTP 冷却 / 发送计数（`AUTH:OTP:*`）。
 * 只动本轮隔离 Redis 逻辑库的 run 前缀键；不触碰其它 run / dev 库。
 */
export async function clearOtpAbuseKeys(
  redis: RedisClientType,
  identity: ServerE2EIdentity,
): Promise<void> {
  const keys = await redis.keys(appCacheKey(identity, 'AUTH:OTP:*'))
  if (keys.length > 0) {
    await redis.del(keys)
  }
}

/** 发码并读出验证码（登录 / 跨 realm 负路径共用） */
export async function sendOtpCode(input: {
  client: ServerE2eMiniAppClient
  redis: RedisClientType
  identity: ServerE2EIdentity
  identifier: string
  key: string
}): Promise<string> {
  const send = await input.client.anon('POST', '/auth/otp/send', {
    type: 'email',
    identifier: input.identifier,
  })
  const code = miniAppCodeOf(send)
  if (code !== 20000) {
    throw new Error(`[server-e2e][app] OTP send 失败：code=${code}`)
  }

  return readVerifyCode(input.redis, input.identity, input.key)
}

/**
 * 完整 OTP 登录：send（真实发码，码只落 Redis）→ verify → 设置会话 → 签发 signKey。
 * 返回的 client 已带 app AT + per-session signKey，可直接 `signed()`。
 */
export async function loginAppUserWithOtp(input: LoginAppUserInput): Promise<AppOtpSession> {
  const { identity, redis, identifier } = input

  await clearOtpAbuseKeys(redis, identity)

  const client = await ServerE2eMiniAppClient.create(identity.baseUrl, {
    apiPrefix: identity.apiPrefix,
    apiVersion: identity.apiVersion,
    ...(input.forwardedFor === undefined ? {} : { forwardedFor: input.forwardedFor }),
  })

  const verifyCode = await sendOtpCode({
    client,
    redis,
    identity,
    identifier,
    key: `AUTH:VERIFY_CODE:visitor:login:${identifier}`,
  })

  const verify = await client.anon('POST', '/auth/otp/verify', {
    type: 'email',
    identifier,
    verifyCode,
    clientType: 'miniapp',
  })
  const body = verify.body as Envelope<{
    accessToken?: string
    refreshToken?: string
    sessionKey?: string
  }>

  if (body.code !== 20000 || body.data === undefined) {
    throw new Error(`[server-e2e][app] OTP verify 失败：code=${String(body.code)}`)
  }

  const accessToken = body.data.accessToken ?? ''
  const refreshToken = body.data.refreshToken ?? ''
  const sessionKey = body.data.sessionKey ?? ''
  if (accessToken === '' || refreshToken === '' || sessionKey === '') {
    throw new Error('[server-e2e][app] OTP verify 响应缺少 accessToken / refreshToken / sessionKey')
  }

  client.setSession({ accessToken, refreshToken, sessionKey })
  await client.issueSignKey()

  const payload = JSON.parse(
    Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
  ) as { userId?: string }

  if (typeof payload.userId !== 'string' || payload.userId === '') {
    throw new Error('[server-e2e][app] app AT 缺少 userId')
  }

  return {
    client,
    accessToken,
    refreshToken,
    sessionKey,
    userId: payload.userId,
    identifier,
  }
}
