import { describe, expect, it } from 'vitest'
import { buildAuthConfig } from '../modules/auth.config'

/**
 * auth.config 的运行时默认值：reuse 宽限 / device 信任期 / 绝对会话上限不再由 env 覆盖；
 * 默认值来自代码常量与 `@walnut/contract` 的 契约默认 TTL。
 * 运行时调整留待 Policy Center 有界策略（见 plans/backend-env-config-governance-plan.md）。
 */
describe('auth.config 运行时默认值（已移除 env 覆盖）', () => {
  it('reuseGraceSeconds 固定为代码默认 10 秒（忽略遗留 env）', () => {
    expect(buildAuthConfig({}).client.reuseGraceSeconds).toBe(10)
    expect(buildAuthConfig({ AUTH_RT_REUSE_GRACE_SECONDS: '0' }).client.reuseGraceSeconds).toBe(10)
    expect(buildAuthConfig({ AUTH_RT_REUSE_GRACE_SECONDS: '-1' }).client.reuseGraceSeconds).toBe(10)
    expect(buildAuthConfig({ AUTH_RT_REUSE_GRACE_SECONDS: 'abc' }).client.reuseGraceSeconds).toBe(
      10,
    )
  })

  it('绝对上限来自契约默认（web / desktop 7 天，miniapp / mobile-app 30 天；忽略遗留 env）', () => {
    const config = buildAuthConfig({
      AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN: '123',
      AUTH_DEFAULT_ABSOLUTE_TTL_APP: '456',
    })
    expect(config.client.absoluteTtlWeb).toBe(7 * 24 * 60 * 60)
    expect(config.client.absoluteTtlNative).toBe(30 * 24 * 60 * 60)
  })

  it('device.trustDays 固定为代码默认 30 天（忽略遗留 env / 脏值）', () => {
    expect(buildAuthConfig({}).device.trustDays).toBe(30)
    for (const value of ['7', '0', '-3', 'abc']) {
      expect(buildAuthConfig({ AUTH_DEVICE_TRUST_DAYS: value }).device.trustDays, value).toBe(30)
    }
  })
})

/**
 * 小程序微信通道的配置段（全部可选：缺失时只让微信通道不可用，不影响服务启动）。
 * 默认 base URL 与超时必须稳定 —— 生产误配会静默打到错误域名 / 挂死请求。
 */
describe('auth.config 微信小程序段', () => {
  it('未配置：appId / secret 为空、base URL 默认官方域名、超时 5000ms', () => {
    const config = buildAuthConfig({})
    expect(config.wechat.appId).toBeUndefined()
    expect(config.wechat.secret).toBeUndefined()
    expect(config.wechat.apiBaseUrl).toBe('https://api.weixin.qq.com')
    expect(config.wechat.timeoutMs).toBe(5000)
  })

  it('四个变量都可覆盖；超时 0 / 负数 / 非数字回落 5000', () => {
    const config = buildAuthConfig({
      WECHAT_MINIAPP_APPID: 'wx-test',
      WECHAT_MINIAPP_SECRET: 'fake-secret',
      WECHAT_MINIAPP_API_BASE_URL: 'http://127.0.0.1:9999',
      WECHAT_MINIAPP_TIMEOUT_MS: '1200',
    })
    expect(config.wechat.appId).toBe('wx-test')
    expect(config.wechat.secret).toBe('fake-secret')
    expect(config.wechat.apiBaseUrl).toBe('http://127.0.0.1:9999')
    expect(config.wechat.timeoutMs).toBe(1200)

    expect(buildAuthConfig({ WECHAT_MINIAPP_TIMEOUT_MS: '0' }).wechat.timeoutMs).toBe(5000)
    expect(buildAuthConfig({ WECHAT_MINIAPP_TIMEOUT_MS: '-1' }).wechat.timeoutMs).toBe(5000)
    expect(buildAuthConfig({ WECHAT_MINIAPP_API_BASE_URL: '   ' }).wechat.apiBaseUrl).toBe(
      'https://api.weixin.qq.com',
    )
  })
})
