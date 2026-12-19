import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'

/**
 * K3/M0b 真实 server 冒烟（policy 唯一形态，K6）。
 *
 * `@CapFree('native')` 只认服务端核实的原生会话事实（未撤销 RT 行 clientType +
 * device 匹配）。缺失 / 不存在的 RT 即使伪造 `x-client-type: miniapp/mobile-app`
 * 也仍需 CAP（40116/40117）；有效 body RT 的原生登出撤销在 admin-native e2e 覆盖。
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

describe('server-e2e obligations（policy 唯一形态）', () => {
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

  it('伪造 miniapp 声明 + 不存在的 RT → 不豁免 CAP（40116/40117）', async () => {
    const response = await signoutWithoutCookies({ 'x-client-type': 'miniapp' })

    expect([40116, 40117]).toContain(codeOf(response))
  })

  it('伪造 mobile-app 声明 + 不存在的 RT → 不豁免 CAP（40116/40117）', async () => {
    const response = await signoutWithoutCookies({ 'x-client-type': 'mobile-app' })

    expect([40116, 40117]).toContain(codeOf(response))
  })

  it('未声明（默认 admin-web）→ 仍要求 CAP（40116/40117）', async () => {
    const response = await signoutWithoutCookies({})

    expect([40116, 40117]).toContain(codeOf(response))
  })
})
