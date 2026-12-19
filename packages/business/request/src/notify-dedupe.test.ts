import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  createNotifyDeduper,
  DEFAULT_NOTIFY_DEDUPE_WINDOW_MS,
  NOTIFY_DEDUPE_EXEMPT_CODES,
} from './notify-dedupe'

describe('notify 短窗口去重（纯函数）', () => {
  it('同一 method + path + code + 文案：窗口内只放行一次；窗口过期后再次放行', () => {
    let now = 1_000
    const deduper = createNotifyDeduper({ windowMs: 3_000, now: () => now })
    const input = { code: 40000, method: 'POST', path: '/x', message: 'bad request' }

    expect(deduper.shouldNotify(input)).toBe(true)
    now += 100
    expect(deduper.shouldNotify(input)).toBe(false)
    now += 2_899
    expect(deduper.shouldNotify(input)).toBe(false)
    now += 1 // 距首次 3000ms：窗口到期
    expect(deduper.shouldNotify(input)).toBe(true)
    expect(deduper.shouldNotify(input)).toBe(false)
  })

  it('不同错误码 / 不同端点 / 不同方法互不抑制', () => {
    const deduper = createNotifyDeduper({ windowMs: 3_000, now: () => 1_000 })

    expect(deduper.shouldNotify({ code: 40000, method: 'GET', path: '/a', message: 'm' })).toBe(
      true,
    )
    expect(deduper.shouldNotify({ code: 40001, method: 'GET', path: '/a', message: 'm' })).toBe(
      true,
    )
    expect(deduper.shouldNotify({ code: 40000, method: 'GET', path: '/b', message: 'm' })).toBe(
      true,
    )
    expect(deduper.shouldNotify({ code: 40000, method: 'POST', path: '/a', message: 'm' })).toBe(
      true,
    )
    // 大小写归一：GET 与 get 是同一个桶
    expect(deduper.shouldNotify({ code: 40000, method: 'get', path: '/a', message: 'm' })).toBe(
      false,
    )
  })

  it('同码同端点但文案变化 → 允许再次提示并刷新窗口（重试提示 / retryAfterSec 不丢）', () => {
    let now = 0
    const deduper = createNotifyDeduper({ windowMs: 3_000, now: () => now })

    expect(
      deduper.shouldNotify({
        code: 42901,
        method: 'POST',
        path: '/otp/send',
        message: '请 30 秒后重试',
      }),
    ).toBe(true)
    now += 1_000
    expect(
      deduper.shouldNotify({
        code: 42901,
        method: 'POST',
        path: '/otp/send',
        message: '请 29 秒后重试',
      }),
    ).toBe(true)
    now += 500
    // 新文案已刷新窗口：同一新文案仍被去重
    expect(
      deduper.shouldNotify({
        code: 42901,
        method: 'POST',
        path: '/otp/send',
        message: '请 29 秒后重试',
      }),
    ).toBe(false)
    now += 2_500
    expect(
      deduper.shouldNotify({
        code: 42901,
        method: 'POST',
        path: '/otp/send',
        message: '请 29 秒后重试',
      }),
    ).toBe(true)
  })

  it('40122 能力拒绝与强制操作类码（40118 / 40119 / 40114 / 40115）永不抑制', () => {
    const deduper = createNotifyDeduper({ windowMs: 60_000, now: () => 0 })
    for (const code of [
      Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      Code.UNAUTHORIZED_ACCOUNT_LOCKED,
      Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      Code.UNAUTHORIZED_MFA_REQUIRED,
      Code.UNAUTHORIZED_MFA_VERIFY_FAILED,
    ]) {
      expect(NOTIFY_DEDUPE_EXEMPT_CODES.has(code), String(code)).toBe(true)
      const input = { code, method: 'GET', path: '/x', message: 'blocked' }
      expect(deduper.shouldNotify(input), String(code)).toBe(true)
      expect(deduper.shouldNotify(input), String(code)).toBe(true)
      expect(deduper.shouldNotify(input), String(code)).toBe(true)
    }
  })

  it('可配置：windowMs<=0 关闭去重；自定义 exemptCodes；reset 清窗口', () => {
    const disabled = createNotifyDeduper({ windowMs: 0, now: () => 0 })
    const input = { code: 40000, method: 'GET', path: '/x', message: 'm' }
    expect(disabled.shouldNotify(input)).toBe(true)
    expect(disabled.shouldNotify(input)).toBe(true)

    const custom = createNotifyDeduper({ windowMs: 1_000, exemptCodes: [], now: () => 0 })
    expect(custom.shouldNotify({ code: 40122, method: 'GET', path: '/x', message: 'm' })).toBe(true)
    expect(custom.shouldNotify({ code: 40122, method: 'GET', path: '/x', message: 'm' })).toBe(
      false,
    )

    let now = 0
    const resetting = createNotifyDeduper({ windowMs: 5_000, now: () => now })
    expect(resetting.shouldNotify(input)).toBe(true)
    resetting.reset()
    expect(resetting.shouldNotify(input)).toBe(true)
    now += 1
    expect(resetting.shouldNotify(input)).toBe(false)
  })

  it('默认窗口为 3000ms', () => {
    expect(DEFAULT_NOTIFY_DEDUPE_WINDOW_MS).toBe(3_000)
  })
})
