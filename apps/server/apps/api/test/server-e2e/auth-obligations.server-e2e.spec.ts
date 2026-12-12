import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'

/**
 * K3/M0b 真实 server 冒烟（`AUTH_ADMISSION_OBLIGATIONS=policy`）。
 *
 * 无 cookie 的 native 请求在 signout 上跳过 CAP：miniapp（K3）与 admin-mobile（M0b）
 * 都只走到 RT 入口；admin-mobile 用有效 body RT 真正撤销（20000，重放 40102）。
 * 未声明（admin-web）仍被 CAP 拦住（40116/40117）。默认 `test:server:e2e` 是
 * legacy，本文件 skip；`test:server:e2e:policy` 注入 policy 后执行。
 */

const identity = serverE2eIdentity()
const IS_POLICY = identity.authAdmissionObligations === 'policy'

const DEVICE_ID = `d1_${'0123456789abcdef'.repeat(2)}`
const MISSING_RT = 'se2e-k3-missing-refresh-token'

interface Envelope {
  code?: number
}

function codeOf(response: { status: number; body: unknown }): number {
  const body = response.body as Envelope | null
  return typeof body?.code === 'number' ? body.code : response.status
}

describe.skipIf(!IS_POLICY)(
  'server-e2e K3 obligations（AUTH_ADMISSION_OBLIGATIONS=policy）',
  () => {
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

    it('admin-mobile 声明 + 无 cookie / CAP + 有效 body RT → 20000，RT 已撤销（重放 40102）', async () => {
      const attempt = await api.attemptOpaqueLogin({
        userName: identity.adminUserName,
        password: identity.adminPassword,
        clientTypeHeader: 'admin-mobile',
      })
      expect(attempt.code).toBe(20000)
      const refreshToken = attempt.tokens?.refreshToken
      expect(refreshToken).toBeTruthy()

      const signout = await api.request({
        method: 'POST',
        path: '/auth/signout',
        body: { refreshToken },
        headers: {
          'x-device-id': api.serverDeviceId,
          'x-client-type': 'admin-mobile',
        },
        sign: false,
        sendCookies: false,
        captureCookies: false,
      })
      expect(codeOf(signout)).toBe(20000)

      // 已撤销：同一条 RT 再撤 → 40102（不是 CAP 的 40116/40117）
      const replay = await api.request({
        method: 'POST',
        path: '/auth/signout',
        body: { refreshToken },
        headers: {
          'x-device-id': api.serverDeviceId,
          'x-client-type': 'admin-mobile',
        },
        sign: false,
        sendCookies: false,
        captureCookies: false,
      })
      expect(codeOf(replay)).toBe(40102)
    })

    it('未声明（默认 admin-web）→ 仍要求 CAP（40116/40117）', async () => {
      const response = await signoutWithoutCookies({})

      expect([40116, 40117]).toContain(codeOf(response))
    })
  },
)
