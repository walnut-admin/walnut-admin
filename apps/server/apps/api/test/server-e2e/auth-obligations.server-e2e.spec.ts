import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'

/**
 * K3/M0b 真实 server 冒烟（policy 唯一形态，K6）。
 *
 * 无 cookie 的 native 请求在 signout 上跳过 CAP：miniapp（K3）与 mobile-app（K7c）
 * 都只走到 RT 入口（40102）；有效 body RT 撤销在 admin-native e2e 覆盖。
 * 未声明（admin-web）仍被 CAP 拦住（40116/40117）。
 */

const identity = serverE2eIdentity()

const DEVICE_ID = `d1_${'0123456789abcdef'.repeat(2)}`
const MISSING_RT = 'se2e-k3-missing-refresh-token'

interface Envelope {
  code?: number
}

function codeOf(response: { status: number; body: unknown }): number {
  const body = response.body as Envelope | null
  return typeof body?.code === 'number' ? body.code : response.status
}

describe('server-e2e K3 obligations（policy 唯一形态）', () => {
  let api: ServerE2eApiClient

  beforeAll(async () => {
    api = await ServerE2eApiClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      opaqueServerIdentifier: identity.opaqueServerIdentifier,
    })
  })

  afterAll(() => {
    // 不落 token / 设备原文
    console.log('[server-e2e][k3] obligations smoke finished')
  })

  /** 无 cookie / 无 CAP / 无签名的原生登出请求（真实 TCP） */
  async function signoutWithoutCookies(headers: Record<string, string>) {
    return api.request({
      method: 'POST',
      path: '/auth/signout',
      headers: {
        'x-device-id': DEVICE_ID,
        'x-refresh-token': MISSING_RT,
        ...headers,
      },
      sign: false,
      sendCookies: false,
      captureCookies: false,
    })
  }

  it('miniapp 声明 + 无 cookie / CAP → 跳过 CAP，走到 RT 入口（40102）', async () => {
    const response = await signoutWithoutCookies({ 'x-client-type': 'miniapp' })

    expect(codeOf(response)).toBe(40102)
  })

  it('mobile-app 声明 + 无 cookie / CAP → 跳过 CAP，走到 RT 入口（40102）', async () => {
    // K7c：admin 账号不再有 OPAQUE 原生入口（OTP + MFA），这里只验证 mobile-app
    // 的 signout 仍走 native CAP override；有效 body RT 撤销在 admin-native e2e。
    const response = await signoutWithoutCookies({ 'x-client-type': 'mobile-app' })

    expect(codeOf(response)).toBe(40102)
  })

  it('未声明（默认 admin-web）→ 仍要求 CAP（40116/40117）', async () => {
    const response = await signoutWithoutCookies({})

    expect([40116, 40117]).toContain(codeOf(response))
  })
})
