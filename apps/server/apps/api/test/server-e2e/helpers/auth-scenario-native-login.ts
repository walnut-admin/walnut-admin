import type { RedisClientType } from 'redis'
import type { NativeOtpLoginResult } from './auth-scenario-fixtures'
import type { ServerE2EIdentity } from './const'
import type { ServerE2eNativeClientType, ServerE2eNativeSession } from './native-client'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { clearOtpAbuseKeys, readVerifyCode } from './app-users'
import { decodeAt } from './auth-scenario-fixtures'
import { nativeCodeOf, ServerE2eNativeClient } from './native-client'

/**
 * 原生载体真实 OTP 登录（miniapp / mobile-app 共用）：send → 本轮 Redis 读码 →
 * verify → setSession。admin / app 两个账号域共用同一条端点；身份是否允许该载体
 * 由服务端入口策略决定。
 */
export async function loginNativeWithOtp(options: {
  identity: ServerE2EIdentity
  redis: RedisClientType
  identifier: string
  clientType: ServerE2eNativeClientType
  forwardedFor?: string
}): Promise<NativeOtpLoginResult> {
  const { identity, redis, identifier, clientType } = options
  await clearOtpAbuseKeys(redis, identity)

  const client = await ServerE2eNativeClient.create(identity.baseUrl, {
    apiPrefix: identity.apiPrefix,
    apiVersion: identity.apiVersion,
    clientType,
    ...(options.forwardedFor === undefined ? {} : { forwardedFor: options.forwardedFor }),
  })

  const send = await client.anon('POST', '/auth/otp/send', {
    type: 'email',
    identifier,
  })
  if (nativeCodeOf(send) !== 20000) {
    throw new Error(
      `[auth-scenario] OTP send 失败：code=${nativeCodeOf(send)}（client=${clientType}）`,
    )
  }

  const verifyCode = await readVerifyCode(
    redis,
    identity,
    `AUTH:VERIFY_CODE:visitor:login:${identifier}`,
  )
  const verify = await client.anon('POST', '/auth/otp/verify', {
    type: 'email',
    identifier,
    verifyCode,
  })
  const body = verify.body as {
    code: number
    data?: { accessToken?: string; refreshToken?: string; sessionKey?: string }
  }
  if (
    body.code !== WalnutAdminConstAppResponseCode.SUCCESS ||
    typeof body.data?.accessToken !== 'string' ||
    typeof body.data?.refreshToken !== 'string' ||
    typeof body.data?.sessionKey !== 'string'
  ) {
    throw new Error(
      `[auth-scenario] OTP verify 失败：code=${String(body.code)}（client=${clientType}）`,
    )
  }

  const session: ServerE2eNativeSession = {
    accessToken: body.data.accessToken,
    refreshToken: body.data.refreshToken,
    sessionKey: body.data.sessionKey,
  }
  client.setSession(session)
  return { client, session, payload: decodeAt(session.accessToken), identifier }
}
