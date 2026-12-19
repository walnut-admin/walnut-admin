import type { NestExpressApplication } from '@nestjs/platform-express'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  ClientType,
  WalnutAdminConstAppResponseCode,
  WalnutAdminConstAuthHeaderKeys,
} from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { createApiApp } from '../helpers/create-api-app'
import { solveCapChallenge } from '../helpers/sign-handshake'

/**
 * CAP token transport（ADR 0044）：cookie 优先 → `X-Cap-Token` header 回落。
 * 真实 HTTP + CAP guard：header 回落必须通过载体能力 / 声明端 + 可信设备门控，
 * 仍走 cap.js 真验 / 缓存 / 40111 / 40116 / 40117 语义；cookie 永远优先。
 */
describe('CAP guard：cookie-first + X-Cap-Token header fallback（真实 HTTP）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let rawCapToken = ''
  let signedCapCookie = ''

  const CAP = WalnutAdminConstCookieKeys.CAPJS_TOKEN
  const DEVICE = WalnutAdminConstCookieKeys.DEVICE_ID
  const capActive = () => api.apiPath('/')

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)

    // 取得一枚真实 CAP token（redeem 响应体返回 token，同时种 CAPJS_TOKEN 签名 cookie）
    const challengeRes = await api.unsigned('POST', api.apiPath('/security/cap/challenge'))
    const challenge = challengeRes.body as {
      challenge: { c: number; s: number; d: number }
      token: string
    }
    const solutions = solveCapChallenge(challenge.challenge, challenge.token)
    const redeemRes = await api.unsigned('POST', api.apiPath('/security/cap/redeem'), {
      token: challenge.token,
      solutions,
    })
    const redeemed = redeemRes.body as { success?: boolean; token?: string }
    if (redeemed.success !== true || typeof redeemed.token !== 'string') {
      throw new Error(`[cap-guard-header] redeem failed: ${JSON.stringify(redeemed)}`)
    }

    rawCapToken = redeemed.token
    signedCapCookie = api.getCookie(CAP) ?? ''
    expect(signedCapCookie).not.toBe('')
  })

  afterAll(async () => {
    if (api !== undefined) {
      await api.pgDataSource
        .query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
        .catch(() => undefined)
      await api.cleanupWalnutCacheKeys(api.deviceId)
    }
    await app?.close()
  })

  it('无 cookie + X-Cap-Token header（合法声明 + 签名 DEVICE_ID cookie）→ 20000', async () => {
    api.dropCookie(CAP)
    try {
      const res = await api.anonWithHeaders('GET', capActive(), undefined, {
        // 匿名 native 自 Round6（browser-only 签名）起要求 AT + x-device-id 绑定 → 会用 40112 拦在
        // Sign 之后；CAP header 回落本身只要求「合法声明 + 可信设备」（ADR 0044，四种载体都支持）。
        // 这里用匿名浏览器声明跑 transport 路径，native 的已登录 header 回落由 mobile-app-sign 覆盖。
        [WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]: ClientType.ADMIN_WEB,
        [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: rawCapToken,
      })
      expectOk(res, 'header CAP token fallback')
    } finally {
      api.setCookie(CAP, signedCapCookie)
    }
  })

  it('cookie 优先：坏 header 不影响有效 cookie', async () => {
    api.setCookie(CAP, signedCapCookie)
    const res = await api.anonWithHeaders('GET', capActive(), undefined, {
      [WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]: ClientType.ADMIN_WEB,
      [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: 'not-a-capjs-token',
    })
    expectOk(res, 'cookie wins over malformed header')
  })

  it('畸形 X-Cap-Token（无 cookie）→ 40111', async () => {
    api.dropCookie(CAP)
    try {
      const res = await api.unsigned('GET', capActive(), undefined, {
        [WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]: ClientType.MOBILE_APP,
        [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: 'not-a-capjs-token',
      })
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_BOT_VERIFY_FAILED)
    } finally {
      api.setCookie(CAP, signedCapCookie)
    }
  })

  it('cookie / header 都缺失 → 40116 / 40117（既有语义不变）', async () => {
    api.dropCookie(CAP)
    try {
      const res = await api.unsigned('GET', capActive(), undefined, {
        [WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]: ClientType.MOBILE_APP,
      })
      expect([
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
      ]).toContain(bodyOf(res).code)
    } finally {
      api.setCookie(CAP, signedCapCookie)
    }
  })

  it('设备门控：无签名 DEVICE_ID cookie（DeviceFree 端点无 verified）时 header 回落不生效', async () => {
    const savedDevice = api.getCookie(DEVICE)
    api.dropCookie(CAP)
    api.dropCookie(DEVICE)
    try {
      const res = await api.unsigned('GET', capActive(), undefined, {
        [WalnutAdminConstAuthHeaderKeys.CLIENT_TYPE]: ClientType.MOBILE_APP,
        [WalnutAdminConstAuthHeaderKeys.CAP_TOKEN]: rawCapToken,
        // 裸 x-device-id 只作风险评分输入；CapGuard 设备门控不认它（无 @NativePreAuth / AT）
        [WalnutAdminConstAuthHeaderKeys.DEVICE_ID]: api.deviceId,
      })
      expect([
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED,
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED,
      ]).toContain(bodyOf(res).code)
    } finally {
      if (savedDevice !== undefined) api.setCookie(DEVICE, savedDevice)
      api.setCookie(CAP, signedCapCookie)
    }
  })
})
