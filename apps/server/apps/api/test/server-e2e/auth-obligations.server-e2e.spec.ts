import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'

/**
 * K3 真实 server 冒烟（`AUTH_ADMISSION_OBLIGATIONS=policy`）。
 *
 * 只观察真实子进程 + 真实 HTTP 的业务码：`CapGuard` 读 `AuthPolicyService` 决策后，
 * 无 cookie 的 native 请求在 signout 上跳过 CAP（走到 RT 入口 → 缺 RT = 40102），
 * 而 admin / admin-mobile 声明仍被 CAP 拦住（40116/40117）。默认 `test:server:e2e`
 * 是 legacy，本文件 skip；`test:server:e2e:policy` 注入 policy 后执行。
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

    it('admin-mobile 声明 + 同形态请求 → 仍要求 admin 档位 CAP（40116/40117）', async () => {
      const response = await signoutWithoutCookies({ 'x-client-type': 'admin-mobile' })

      expect([40116, 40117]).toContain(codeOf(response))
    })

    it('未声明（默认 admin-web）→ 仍要求 CAP（40116/40117）', async () => {
      const response = await signoutWithoutCookies({})

      expect([40116, 40117]).toContain(codeOf(response))
    })
  },
)
