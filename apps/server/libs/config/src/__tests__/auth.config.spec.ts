import { describe, expect, it } from 'vitest'
import { buildAuthConfig } from '../modules/auth.config'

/**
 * `AUTH_RT_REUSE_GRACE_SECONDS` 等数值 env 的解析口径。
 *
 * 旧实现 `readNumber` 用 `parsed > 0` 拒绝 0 —— `AUTH_RT_REUSE_GRACE_SECONDS=0`
 *（关掉 reuse 宽限、立即判重放）会被静默回落成 10 秒，等于配置不生效。
 * 0 是合法值（ttl / 宽限都可以为 0），合法判据应是「非负有限数」。
 */
describe('auth.config 数值 env 解析', () => {
  it('reuseGraceSeconds：AUTH_RT_REUSE_GRACE_SECONDS=0 可配（0 = 无宽限，不是回落 10）', () => {
    const config = buildAuthConfig({ AUTH_RT_REUSE_GRACE_SECONDS: '0' })
    expect(config.client.reuseGraceSeconds).toBe(0)
  })

  it('未配置 → 10 秒', () => {
    expect(buildAuthConfig({}).client.reuseGraceSeconds).toBe(10)
  })

  it('负数 / 非数字 → 回落 10 秒（脏配置不生效）', () => {
    expect(buildAuthConfig({ AUTH_RT_REUSE_GRACE_SECONDS: '-1' }).client.reuseGraceSeconds).toBe(10)
    expect(buildAuthConfig({ AUTH_RT_REUSE_GRACE_SECONDS: 'abc' }).client.reuseGraceSeconds).toBe(
      10,
    )
  })

  it('绝对上限 env 仍可覆盖（0 视作未配置，由策略服务回落到内置默认）', () => {
    const config = buildAuthConfig({
      AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN: '123',
      AUTH_DEFAULT_ABSOLUTE_TTL_APP: '456',
    })
    expect(config.client.absoluteTtlAdmin).toBe(123)
    expect(config.client.absoluteTtlApp).toBe(456)

    const zero = buildAuthConfig({ AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN: '0' })
    expect(zero.client.absoluteTtlAdmin).toBe(0)
  })

  it('device.trustDays：默认 30 天，AUTH_DEVICE_TRUST_DAYS 可覆盖', () => {
    expect(buildAuthConfig({}).device.trustDays).toBe(30)
    expect(buildAuthConfig({ AUTH_DEVICE_TRUST_DAYS: '7' }).device.trustDays).toBe(7)
  })

  it('device.trustDays：0 / 负数 / 非数字回落 30（信任期不允许归零或 NaN）', () => {
    expect(buildAuthConfig({ AUTH_DEVICE_TRUST_DAYS: '0' }).device.trustDays).toBe(30)
    expect(buildAuthConfig({ AUTH_DEVICE_TRUST_DAYS: '-3' }).device.trustDays).toBe(30)
    expect(buildAuthConfig({ AUTH_DEVICE_TRUST_DAYS: 'abc' }).device.trustDays).toBe(30)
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
