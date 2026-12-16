import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildPolicyBaselineMap,
  buildPolicyKey,
  buildScenarioEmailSettingValue,
  codeOf,
  dataOf,
  installScenarioFetchClose,
  SCENARIO_EMAIL_SETTING_KEY,
  SCENARIO_FUNCTIONAL_ROLE_KEY,
  SCENARIO_PERMISSIONS,
} from './auth-scenario-fixtures'

/**
 * AU-04 拆分后的稳定基线夹具单测：
 * 拆分只搬移关注点，不改变公共导出与纯 helper 语义（真实场景矩阵由
 * `auth-permission-real-scenario.server-e2e.spec.ts` 覆盖端到端行为）。
 */
describe('auth-scenario fixtures：稳定基线 helper', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('策略键与基线映射按 realm:clientType 归一，保留所有可空字段', () => {
    expect(buildPolicyKey('admin', 'admin-web')).toBe('admin:admin-web')

    const map = buildPolicyBaselineMap([
      {
        realm: 'admin',
        clientType: 'admin-web',
        allowConcurrent: true,
        shareToken: null,
        maxSessions: 5,
        onNewLogin: 'kick-oldest',
        replaceScope: 'oldest',
        absoluteTtlSeconds: 28800,
        requireDevice: true,
        requireSign: false,
        requireCap: null,
        requireMfa: false,
        status: true,
      },
    ])

    expect(Object.keys(map)).toEqual(['admin:admin-web'])
    expect(map['admin:admin-web']).toEqual({
      realm: 'admin',
      clientType: 'admin-web',
      allowConcurrent: true,
      shareToken: null,
      maxSessions: 5,
      onNewLogin: 'kick-oldest',
      replaceScope: 'oldest',
      absoluteTtlSeconds: 28800,
      requireDevice: true,
      requireSign: false,
      requireCap: null,
      requireMfa: false,
      status: true,
    })
  })

  it('场景邮箱设置快照包含启用/验证码/注册/日预算关键字段且可 JSON 解析', () => {
    const value = JSON.parse(buildScenarioEmailSettingValue()) as Record<string, number>
    expect(value).toMatchObject({
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 50,
      sendTtl: 600,
      newUserSignup: 1,
      adminSignup: 0,
      dailyLimit: 0,
    })
    expect(SCENARIO_EMAIL_SETTING_KEY).toBe('app.auth.email')
    expect(SCENARIO_FUNCTIONAL_ROLE_KEY).toBe('app.functional.role')
    expect(SCENARIO_PERMISSIONS.policyRead).toBeTruthy()
  })

  it('响应解包 helper：成功取 data；失败 / 缺 data 抛带标签错误', () => {
    const response = (status: number, body: unknown) => ({
      status,
      body,
      headers: new Headers(),
    })

    expect(
      dataOf<{ id: string }>(response(200, { code: 20000, data: { id: 'ok' } }) as never, 'spec'),
    ).toEqual({ id: 'ok' })
    expect(codeOf({ status: 200, body: { code: 40105 } })).toBe(40105)
    expect(codeOf({ status: 500, body: null })).toBe(500)
    expect(codeOf({ status: 200, body: { data: {} } })).toBe(200)

    expect(() => dataOf(response(200, { code: 40000 }) as never, 'spec-label')).toThrow(
      /spec-label 失败/,
    )
    expect(() => dataOf(response(200, { code: 20000 }) as never, 'spec-label')).toThrow(
      /响应缺少 data/,
    )
  })

  it('installScenarioFetchClose 为请求补 Connection: close，并在恢复后还原全局 fetch', async () => {
    const originalFetch = vi.fn(
      async (_input: string | URL | Request, _init?: RequestInit) => new Response('ok'),
    )
    globalThis.fetch = originalFetch
    const restore = installScenarioFetchClose()
    try {
      await fetch('http://example.invalid/test')
      expect(originalFetch).toHaveBeenCalledOnce()
      const call = originalFetch.mock.calls[0]
      expect(new Headers(call?.[1]?.headers).get('connection')).toBe('close')
    } finally {
      restore()
      restore()
    }
    expect(globalThis.fetch).toBe(originalFetch)
  })
})
