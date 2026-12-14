import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'

/**
 * 桌面主进程摘要端点（`POST /auth/device/intent/summary`）的真实进程 smoke。
 *
 * 主进程形态是**无 cookie / 无 x-device-id / 无 AT / 不签名**：`@DeviceFree` 必须让
 * 请求走到服务层，而不是被 DeviceGuard 以 40605 拦住（那会同时掩盖 service 的 50301）。
 * 本 spec 不断言 20000：seed 默认 `app.auth.deviceLogin=0`（且摘要私钥通常未配置），
 * 50301 是「功能关闭」的受控响应 —— 关键回归是「不再是 40605」。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md
 */

const identity = serverE2eIdentity()

interface Envelope {
  code?: number
}

describe('server-e2e device summary（无设备身份 smoke）', () => {
  let api: ServerE2eApiClient

  beforeAll(async () => {
    api = await ServerE2eApiClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      opaqueServerIdentifier: identity.opaqueServerIdentifier,
      // 独立 IP：device/initial 的 4/60s 限流按 realIp 分桶，别挤占别的 spec。
      forwardedFor: '127.0.3.250',
    })
  })

  afterAll(() => {
    console.log('[server-e2e][device-summary] smoke finished')
  })

  it('无 cookie / 无 x-device-id 的 admin-desktop 直连 → 不被 40605 拦住', async () => {
    const response = await api.request({
      method: 'POST',
      path: '/auth/device/intent/summary',
      body: { intentId: `se2e-summary-${Date.now()}`, challenge: 'c'.repeat(43) },
      headers: { 'x-client-type': 'admin-desktop' },
      sign: false,
      sendCookies: false,
      captureCookies: false,
    })

    const body = response.body as Envelope | null
    const code = typeof body?.code === 'number' ? body.code : response.status

    expect(code, `summary 不得被设备校验拦成 40605（body=${JSON.stringify(body)}）`).not.toBe(40605)
    // 功能关闭 / 私钥缺失 → 50301；若本轮环境显式打开则是 20000（摘要签发成功）。
    expect([20000, 50301]).toContain(code)
  })
})
