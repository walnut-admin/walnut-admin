import type { ServerE2eHttpResponse } from './helpers/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { assertServerE2eExpectedMode } from './helpers/sentinels'

/**
 * K2 entry 真实 e2e：真实子进程 + 真实 auth 端点，验证 AUTH_ADMISSION_MODE=entry
 * 只对 `@AuthFlow('login')` 的匿名入口 enforce 40099/40122。
 * 默认 `test:server:e2e` 是 observe，本文件被 skipIf 跳过；entry 套件由
 * `test:server:e2e:entry` 注入 SERVER_E2E_AUTH_ADMISSION_MODE=entry 后执行。
 * 只观察 HTTP 业务码，不改 K2 生产代码。
 */

const identity = serverE2eIdentity()
const IS_ENTRY = identity.authAdmissionMode === 'entry'

// 专用 run sentinel：期望 entry 时实际模式不匹配 → 直接抛，而不是 skipIf 整组静默跳过。
assertServerE2eExpectedMode({ specMode: 'entry', actualMode: identity.authAdmissionMode })

const DEVICE_INITIAL_BODY = {
  deviceInfo: {},
  hardwareInfo: {},
  sr: { height: 1080, width: 1920 },
  vp: { height: 900, width: 1600 },
  private: false,
} as const

interface Envelope {
  code?: number
  data?: unknown
}

function codeOf(response: ServerE2eHttpResponse): number {
  const body = response.body as Envelope | null
  return typeof body?.code === 'number' ? body.code : response.status
}

let opaqueModulePromise: Promise<typeof import('@serenity-kit/opaque')> | undefined

/** 生成一条真实的 OPAQUE login/start 请求（本地计算，不访问服务端） */
async function createOpaqueStart(password: string): Promise<string> {
  opaqueModulePromise ??= import('@serenity-kit/opaque')
  const opaque = await opaqueModulePromise
  await opaque.ready
  return opaque.client.startLogin({ password }).startLoginRequest
}

describe.skipIf(!IS_ENTRY)('server-e2e entry（AUTH_ADMISSION_MODE=entry）', () => {
  let api: ServerE2eApiClient
  const observed: Record<string, number> = {}

  beforeAll(async () => {
    api = await ServerE2eApiClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      opaqueServerIdentifier: identity.opaqueServerIdentifier,
    })
  })

  afterAll(() => {
    console.log(`[server-e2e][entry] observed codes: ${JSON.stringify(observed)}`)
  })

  it('device initial 是非 entry Public：非法 x-client-type 统一 40099（RealmGuard）', async () => {
    const response = await api.request({
      method: 'POST',
      path: '/system/device/initial',
      body: DEVICE_INITIAL_BODY,
      headers: {
        'x-client-type': 'bogus',
        // 独立 realIp：避开主设备 4/60s 的 device initial 节流桶
        'x-forwarded-for': '127.0.1.71',
      },
      sign: false,
      captureCookies: false,
      sendCookies: false,
    })
    const code = codeOf(response)
    observed['device.initial.invalid'] = code

    // malformed 声明先于端点准入：非 entry Public 也不再放行。
    // 统一异常壳仍是 HTTP 200 + body.code。
    expect(response.status).toBe(200)
    expect(code).toBe(40099)
  })

  it('opaque login/start + miniapp → 40122（entry 跨 realm 拒绝）', async () => {
    const response = await api.anon(
      'POST',
      '/auth/opaque/user/login/start',
      {
        userName: 'se2e-missing-user',
        start: await createOpaqueStart('Se2e-entry-probe-password'),
      },
      { 'x-client-type': 'miniapp' },
    )
    const code = codeOf(response)
    observed['opaque.start.miniapp'] = code

    expect(code).toBe(40122)
  })

  it('opaque login/start + bogus → 40099（非法声明受控拒绝）', async () => {
    const response = await api.anon(
      'POST',
      '/auth/opaque/user/login/start',
      {
        userName: 'se2e-missing-user',
        start: await createOpaqueStart('Se2e-entry-probe-password'),
      },
      { 'x-client-type': 'bogus' },
    )
    const code = codeOf(response)
    observed['opaque.start.bogus'] = code

    expect(code).toBe(40099)
  })

  it('opaque login/start 不带 header → 20000（默认 admin-web 不被误拒）', async () => {
    const response = await api.anon('POST', '/auth/opaque/user/login/start', {
      userName: identity.adminUserName,
      start: await createOpaqueStart(identity.adminPassword),
    })
    const code = codeOf(response)
    observed['opaque.start.default'] = code

    expect(code).toBe(20000)
    expect(typeof (response.body as Envelope).data).toBe('string')
  })

  it('otp/send + miniapp → 入口放行（B2；Policy Center 默认 sendEnable=1，关闭时 functional guard 50301）', async () => {
    const response = await api.anon(
      'POST',
      '/auth/otp/send',
      { type: 'email', identifier: 'se2e-entry@example.com' },
      { 'x-client-type': 'miniapp' },
    )
    const code = codeOf(response)
    observed['otp.send.miniapp'] = code

    // K2 entry 白名单不再拒绝 miniapp（B2 起 app realm 走同一端点）。迁移后 Policy Center
    // `app.auth.email` 的 descriptor 默认 sendEnable=1（与旧 seed 对齐），故入口放行后成功；
    // 关闭通道时的 50301 由 functional guard 单测覆盖，不再由本套空 seed 的旧假设推断。
    expect(code).toBe(20000)
  })

  it('otp/send 不带 header → 不是 40122/40099（entry 没误杀 admin-web）', async () => {
    const response = await api.anon('POST', '/auth/otp/send', {
      type: 'email',
      identifier: 'se2e-entry@example.com',
    })
    const code = codeOf(response)
    observed['otp.send.default'] = code

    expect([40122, 40099]).not.toContain(code)
  })

  it('oauth/github/url + miniapp → 40122', async () => {
    const response = await api.anon('GET', '/auth/oauth/github/url', undefined, {
      'x-client-type': 'miniapp',
    })
    const code = codeOf(response)
    observed['oauth.github.url.miniapp'] = code

    expect(code).toBe(40122)
  })

  it('oauth/github/url 不带 header → 不是 40122/40099', async () => {
    const response = await api.anon('GET', '/auth/oauth/github/url')
    const code = codeOf(response)
    observed['oauth.github.url.default'] = code

    expect([200, 302]).toContain(response.status)
    expect([40122, 40099]).not.toContain(code)
  })

  it('refresh + bogus（无 RT）→ 40099（非法声明在准入前被拒）', async () => {
    const response = await api.anon('POST', '/auth/refresh', undefined, {
      'x-client-type': 'bogus',
    })
    const code = codeOf(response)
    observed['refresh.bogus.no-rt'] = code

    // 非法声明先于 refresh 的任何 RT 闸：不再进入 refresh 消费者。
    // 统一异常壳仍是 HTTP 200 + body.code。
    expect(response.status).toBe(200)
    expect(code).toBe(40099)
  })

  it('admin-web OPAQUE 登录仍成功 → 20000，AT ct=admin-web（零回归）', async () => {
    const tokens = await api.loginWithOpaque({
      userName: identity.adminUserName,
      password: identity.adminPassword,
    })
    const payload = ServerE2eApiClient.decodeAccessToken(tokens.accessToken)
    observed['opaque.login.default'] = 20000

    expect(tokens.accessToken.length).toBeGreaterThan(0)
    expect(payload.ct).toBe('admin-web')
    expect(payload.realm).toBe('admin')
  })
})
