import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutApiClient, WalnutAuthTokens } from './api-client'
import { Buffer } from 'node:buffer'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import * as opaque from '@serenity-kit/opaque'
import { bodyOf } from './api-client'
import { performHttpOpaqueLogin } from './auth-login'

/**
 * 多端登录链的测试夹具（F 段补齐）：
 * `performHttpOpaqueLoginWithClient`：与 `auth-login.performHttpOpaqueLogin` 同一条真实 HTTP 链路，但允许给 login/start + login/finish 带声明头（`x-client-type`）——用于 admin-desktop 登录、入口白名单 40122、realm/clientType 强制 40121 等用例。`anon()` 不接受额外头，故走 `api-client` 新增的 `anonWithHeaders()`。
 * `decodeJwtPayload`：只读 AT/RT 的 payload（测试侧不验签，仅取 sid/jti/ct/realm）。
 * `resignAccessToken`：用服务端同一把 AT secret 重签「claims 被篡改但签名合法」的 AT（40121 的 AT claims × 会话记录不一致用例），不伪造签名。
 */

export interface WalnutOpaqueLoginFixture {
  userName: string
  password: string
  userId: string
}

export function decodeJwtPayload(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >
}

export interface WalnutOpaqueLoginAttempt {
  code: number
  data: { accessToken: string; sessionKey: string } | null
}

export interface IWalnutOpaqueLoginEndpointOptions {
  /** legacy = `/auth/opaque/user/login/*`（admin 兼容别名）；unified = `/auth/opaque/login/*`（双域新端点） */
  endpoint?: 'legacy' | 'unified'
}

/** 带声明头的真实 OPAQUE 登录（不抛业务错误版；code 供负路径断言） */
export async function attemptHttpOpaqueLoginWithClient(
  api: WalnutApiClient,
  app: NestExpressApplication,
  fixture: WalnutOpaqueLoginFixture,
  headers: Record<string, string> = {},
  options: IWalnutOpaqueLoginEndpointOptions = {},
): Promise<WalnutOpaqueLoginAttempt> {
  const appName = app.get(ConfigService).get<string>('app.name')!

  // 登录链是单因子签名面：客户端若还挂着 sessionKey，api-client 会按双因子签名，
  // 服务端（无 req.user）按单因子校验 → 假 40112。沿用既有 spec 的纪律（先 setAuth(null)），
  // 这里 fail-fast 给出可读原因，而不是让调用方去猜签名错误。
  if (api.getAuth() !== null) {
    throw new Error(
      '[client-login] login helper requires an anonymous client; call setAuth(null) first',
    )
  }

  const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
    password: fixture.password,
  })

  const unified = options.endpoint === 'unified'
  const startRes = await api.anonWithHeaders(
    'POST',
    api.apiPath(unified ? '/auth/opaque/login/start' : '/auth/opaque/user/login/start'),
    unified
      ? { identifier: fixture.userName, identifierType: 'userName', start: startLoginRequest }
      : { userName: fixture.userName, start: startLoginRequest },
    headers,
  )
  const startBody = unified
    ? bodyOf<{ start: string; identifier: string }>(startRes)
    : bodyOf<string>(startRes)

  if (startBody.code !== 20000) {
    return { code: startBody.code, data: null }
  }

  const loginResponse = unified
    ? (startBody.data as { start: string; identifier: string }).start
    : (startBody.data as unknown as string)
  const canonicalIdentifier = unified
    ? (startBody.data as { start: string; identifier: string }).identifier
    : fixture.userName

  const loginResult = opaque.client.finishLogin({
    clientLoginState,
    loginResponse,
    password: fixture.password,
    identifiers: { client: canonicalIdentifier, server: appName },
  })
  if (!loginResult) {
    throw new Error('[client-login] opaque client finishLogin returned falsy')
  }

  const finishRes = await api.anonWithHeaders(
    'POST',
    api.apiPath(unified ? '/auth/opaque/login/finish' : '/auth/opaque/user/login/finish'),
    { userName: canonicalIdentifier, finish: loginResult.finishLoginRequest },
    headers,
  )
  const finishBody = bodyOf<{ accessToken: string; sessionKey: string }>(finishRes)

  if (finishBody.code !== 20000 || finishBody.data === undefined) {
    return { code: finishBody.code, data: null }
  }

  return { code: finishBody.code, data: finishBody.data }
}

/** 带声明头的真实 OPAQUE 登录（失败抛错；成功返回可注入 api 的 tokens） */
export async function performHttpOpaqueLoginWithClient(
  api: WalnutApiClient,
  app: NestExpressApplication,
  fixture: WalnutOpaqueLoginFixture,
  headers: Record<string, string> = {},
  options: IWalnutOpaqueLoginEndpointOptions = {},
): Promise<WalnutAuthTokens> {
  const attempt = await attemptHttpOpaqueLoginWithClient(api, app, fixture, headers, options)

  if (attempt.code !== 20000 || attempt.data === null) {
    throw new Error(`[client-login] login failed: code=${attempt.code}`)
  }

  return {
    userId: fixture.userId,
    userName: fixture.userName,
    accessToken: attempt.data.accessToken,
    sessionKey: attempt.data.sessionKey,
  }
}

/**
 * 用服务端 AT secret 重签一枚 claims 被改过的 AT（签名合法、会话记录不变）。
 *
 * 用途：`validateAccessPayload` 的 AT claims × 会话记录一致性判定（K6 起始终 40121）。
 * 直接改字符串的 payload 无法伪造签名，所以走 JwtService 的真实签名腿。
 */
export async function resignAccessToken(
  app: NestExpressApplication,
  accessToken: string,
  patch: Record<string, unknown>,
): Promise<string> {
  const jwtService = app.get(JwtService)
  const accessSecret = app.get(ConfigService).get<string>('jwt.access.secret')!
  const decoded = jwtService.decode<Record<string, unknown>>(accessToken)
  const { iat: _iat, exp: _exp, ...payload } = decoded

  return jwtService.signAsync({ ...payload, ...patch }, { secret: accessSecret, expiresIn: '1h' })
}

/**
 * 在同一台设备（同一个 `WalnutApiClient`）上切换到另一个账号。
 * 设备 initial 有 4/60s 限流：多账号矩阵不能一个账号一台设备。切号前必须结束既有会话（同设备重复登录 → 40109）；cookie 已丢/signout 失败时按 SQL 收敛（测试前置，不改变被测行为）。
 */
export async function loginFixtureOnClient(
  app: NestExpressApplication,
  client: WalnutApiClient,
  fixture: WalnutOpaqueLoginFixture,
): Promise<WalnutAuthTokens> {
  const current = client.getAuth()
  if (current !== null) {
    const res = await client.root('POST', client.apiPath('/auth/signout'))
    if (bodyOf(res).code !== 20000) {
      await client.pgDataSource.query(
        `UPDATE auth_refresh_token SET revoked = true
          WHERE user_id = $1 AND device_id = $2 AND revoked = false`,
        [current.userId, client.deviceId],
      )
    }
  }
  client.setAuth(null)

  const tokens = await performHttpOpaqueLogin(client, app, fixture)
  client.setAuth(tokens)
  await client.seedMfaVerifiedCache(fixture.userId)
  return tokens
}
