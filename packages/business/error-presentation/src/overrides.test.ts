import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  ALL_ERROR_CODES,
  ALL_ERROR_SURFACES,
  ERROR_PRESENTATION_BASE,
  ERROR_PRESENTATION_OVERRIDES,
  MINIAPP_PRESENTATION_OVERRIDES,
  MOBILE_PRESENTATION_OVERRIDES,
  NATIVE_INLINE_CODES,
  resolveErrorPresentation,
  WEB_PRESENTATION_OVERRIDES,
} from './index'

describe('override 卫生（每条必须有因）', () => {
  it('所有 override：码已知 / surface 合法 / reason 非空 / priority 有限 / 有实际 patch', () => {
    for (const override of ERROR_PRESENTATION_OVERRIDES) {
      expect(ALL_ERROR_CODES, `code ${override.code}`).toContain(override.code)
      expect(['web', 'miniapp', 'mobile', 'all']).toContain(override.surface)
      expect(override.reason.trim().length, `code ${override.code} reason`).toBeGreaterThan(0)
      if (override.priority !== undefined) expect(Number.isFinite(override.priority)).toBe(true)
      const patchFields = [
        override.actions,
        override.page,
        override.notAllowedType,
        override.tags,
        override.severity,
        override.copy,
        override.once,
      ].filter((value) => value !== undefined)
      expect(patchFields.length, `code ${override.code} patch`).toBeGreaterThan(0)
    }
  })

  it('三端 override 数组非空，且全部 override = 三端之并', () => {
    expect(WEB_PRESENTATION_OVERRIDES.length).toBeGreaterThan(0)
    expect(MINIAPP_PRESENTATION_OVERRIDES.length).toBeGreaterThan(0)
    expect(MOBILE_PRESENTATION_OVERRIDES.length).toBeGreaterThan(0)
    expect(ERROR_PRESENTATION_OVERRIDES).toEqual([
      ...WEB_PRESENTATION_OVERRIDES,
      ...MINIAPP_PRESENTATION_OVERRIDES,
      ...MOBILE_PRESENTATION_OVERRIDES,
    ])
  })

  it('同一 (code, surface) 的 override 不重复（避免隐式顺序依赖）；miniapp 唯一的显式 priority=10', () => {
    const pairs = new Set<string>()
    for (const override of ERROR_PRESENTATION_OVERRIDES) {
      const key = `${override.surface}:${override.code}`
      expect(pairs.has(key), key).toBe(false)
      pairs.add(key)
    }
    const explicit = ERROR_PRESENTATION_OVERRIDES.filter(
      (override) => override.priority !== undefined,
    )
    expect(
      explicit.map((override) => ({
        surface: override.surface,
        code: override.code,
        priority: override.priority,
      })),
    ).toEqual([{ surface: 'miniapp', code: Code.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED, priority: 10 }])
  })
})

describe('native 通用不变量：无全局 toast、无 Web not-allowed 路由页', () => {
  it('toast 的码集合与 NATIVE_INLINE_CODES 逐一相等（漏改会红）', () => {
    const toastCodes = ALL_ERROR_CODES.filter((code) => {
      const web = resolveErrorPresentation({ code, surface: 'web' })
      const rule = ERROR_PRESENTATION_BASE[code]
      return rule?.actions[0] === 'toast' && web.ui === 'toast'
    })
    expect([...NATIVE_INLINE_CODES].sort((a, b) => a - b)).toEqual(toastCodes)
  })

  it('90 码 × miniapp/mobile：解析结果绝不出现 toast / not-allowed 页', () => {
    for (const surface of ['miniapp', 'mobile'] as const) {
      for (const code of ALL_ERROR_CODES) {
        const resolution = resolveErrorPresentation({ code, surface })
        expect(resolution.ui, `${surface}:${code}`).not.toBe('toast')
        expect(resolution.page, `${surface}:${code}`).not.toBe('not-allowed')
        expect(resolution.notAllowedType, `${surface}:${code}`).toBeUndefined()
      }
    }
  })

  it('web 端保留 not-allowed 路由 + 受控 type；native 改 inline', () => {
    const cases: [number, string][] = [
      [Code.NOT_ACCEPTABLE, 'notAllowed'],
      [Code.NOT_ACCEPTABLE_OS_UNSUPPORTED, 'os'],
      [Code.NOT_ACCEPTABLE_BROWSER_UNSUPPORTED, 'browser'],
      [Code.NOT_ACCEPTABLE_IP_BLOCKED, 'ip'],
      [Code.NOT_ACCEPTABLE_USER_AGENT_UNSUPPORTED, 'userAgent'],
      [Code.NOT_ACCEPTABLE_BOT_DETECTED, 'notAllowed'],
    ]
    for (const [code, type] of cases) {
      const web = resolveErrorPresentation({ code, surface: 'web' })
      expect(web, `web:${code}`).toMatchObject({
        ui: 'page',
        page: 'not-allowed',
        notAllowedType: type,
      })
      for (const surface of ['miniapp', 'mobile'] as const) {
        const native = resolveErrorPresentation({ code, surface })
        expect(native, `${surface}:${code}`).toMatchObject({ ui: 'inline', actions: ['inline'] })
        expect(native.page).toBeUndefined()
        expect(native.notAllowedType).toBeUndefined()
      }
    }
  })
})

describe('端差异：CAP / MFA / step-up / 账号锁定', () => {
  it('40116：Web 交互弹窗；miniapp/mobile 无界面自动求解（silent）', () => {
    expect(resolveErrorPresentation({ code: 40116, surface: 'web' })).toMatchObject({
      ui: 'modal',
      actions: ['dialog', 'reopen-cap'],
      tags: ['cap-interaction', 'risk-challenge'],
    })
    for (const surface of ['miniapp', 'mobile'] as const) {
      const native = resolveErrorPresentation({ code: 40116, surface })
      expect(native, surface).toMatchObject({ ui: 'none', actions: ['silent'] })
      expect(native.appliedOverrides).toHaveLength(1)
    }
  })

  it('40111：Web legacy 走 /not-allowed?type=capjsTokenInvalid；native 自动 CAP 求解（silent）', () => {
    expect(resolveErrorPresentation({ code: 40111, surface: 'web' })).toMatchObject({
      ui: 'page',
      page: 'not-allowed',
      notAllowedType: 'capjsTokenInvalid',
      tags: ['cap-interaction'],
      copy: { fallbackMessage: '人机验证失败，请刷新页面后重试。' },
    })
    for (const surface of ['miniapp', 'mobile'] as const) {
      const native = resolveErrorPresentation({ code: 40111, surface })
      expect(native, surface).toMatchObject({
        ui: 'none',
        actions: ['silent'],
        tags: ['cap-interaction'],
        copy: { fallbackMessage: '人机验证失败，请刷新页面后重试。' },
      })
      expect(native.page).toBeUndefined()
      expect(native.notAllowedType).toBeUndefined()
    }
  })

  it('40114 / 40115：Web 动态路由页；native inline（不跳 Web 路由页）', () => {
    const webMfa = resolveErrorPresentation({ code: 40114, surface: 'web' })
    expect(webMfa).toMatchObject({ ui: 'page', page: 'mfa-required', tags: ['mfa-required'] })
    expect(resolveErrorPresentation({ code: 40115, surface: 'web' })).toMatchObject({
      ui: 'page',
      page: 'mfa-verified',
      tags: ['mfa-verify-failed'],
    })
    for (const surface of ['miniapp', 'mobile'] as const) {
      for (const code of [40114, 40115] as const) {
        const native = resolveErrorPresentation({ code, surface })
        expect(native, `${surface}:${code}`).toMatchObject({ ui: 'inline', actions: ['inline'] })
        expect(native.page).toBeUndefined()
        expect(native.tags).toHaveLength(1)
      }
    }
  })

  it('40118：Web 解锁面板（retry + logout + 专属文案）；native 仅返回登录（logout）', () => {
    const web = resolveErrorPresentation({ code: 40118, surface: 'web' })
    expect(web).toMatchObject({
      ui: 'page',
      page: 'account-locked',
      actions: ['route', 'retry', 'logout'],
      tags: ['account-locked'],
      copy: { fallbackMessage: '账号已被锁定。请输入解锁口令后继续操作。' },
    })
    for (const surface of ['miniapp', 'mobile'] as const) {
      const native = resolveErrorPresentation({ code: 40118, surface })
      expect(native, surface).toMatchObject({
        ui: 'page',
        page: 'account-locked',
        actions: ['route', 'logout'],
        tags: ['account-locked'],
      })
      expect(native.copy.fallbackMessage).toBe('账号已被锁定，请先解锁账号后再继续操作。')
    }
  })

  it('40119：Web 保持 BASE 弹窗；native 带 challengeId 时 override 到独立页，无 challengeId 时 override 不命中', () => {
    const challenge = { meta: { challengeId: 'sc_demo_challenge' } }
    const webStepUp = resolveErrorPresentation({ code: 40119, surface: 'web', context: challenge })
    expect(webStepUp).toMatchObject({
      ui: 'modal',
      actions: ['dialog', 'step-up'],
      appliedOverrides: [],
    })
    expect(webStepUp.page).toBeUndefined()

    for (const surface of ['miniapp', 'mobile'] as const) {
      const withChallenge = resolveErrorPresentation({ code: 40119, surface, context: challenge })
      expect(withChallenge, surface).toMatchObject({
        ui: 'page',
        page: 'step-up',
        actions: ['route', 'step-up'],
        tags: ['step-up'],
        source: 'override',
      })
      expect(withChallenge.appliedOverrides).toHaveLength(1)

      const withoutChallenge = resolveErrorPresentation({ code: 40119, surface })
      expect(withoutChallenge, surface).toMatchObject({
        ui: 'none',
        actions: ['silent'],
        tags: ['sign-recovery'],
        source: 'variant',
      })
      expect(withoutChallenge.appliedOverrides).toEqual([])
    }
  })
})

describe('端差异：限流 / 设备 / 微信 / 40102 rotate', () => {
  it('42900：Web not-allowed?type=tooManyRequests；native inline；retryAfterSec 只加 tag', () => {
    const web = resolveErrorPresentation({ code: 42900, surface: 'web' })
    expect(web).toMatchObject({
      ui: 'page',
      page: 'not-allowed',
      notAllowedType: 'tooManyRequests',
      tags: ['rate-limited'],
    })
    for (const surface of ['miniapp', 'mobile'] as const) {
      const native = resolveErrorPresentation({ code: 42900, surface })
      expect(native, surface).toMatchObject({
        ui: 'inline',
        actions: ['inline'],
        tags: ['rate-limited'],
      })
      expect(native.page).toBeUndefined()
      const withRetry = resolveErrorPresentation({
        code: 42900,
        surface,
        context: { meta: { retryAfterSec: 30 } },
      })
      expect(withRetry.tags).toEqual(['rate-limited', 'retry-after'])
    }
  })

  it('42901：Web toast；native inline；retryAfterSec tag 在两端都加；非正数 / 字符串不认', () => {
    expect(resolveErrorPresentation({ code: 42901, surface: 'web' })).toMatchObject({
      ui: 'toast',
      tags: ['rate-limited'],
    })
    expect(resolveErrorPresentation({ code: 42901, surface: 'miniapp' })).toMatchObject({
      ui: 'inline',
      tags: ['rate-limited'],
    })
    for (const surface of ALL_ERROR_SURFACES) {
      expect(
        resolveErrorPresentation({ code: 42901, surface, context: { meta: { retryAfterSec: 12 } } })
          .tags,
      ).toEqual(['rate-limited', 'retry-after'])
      for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '12', null]) {
        expect(
          resolveErrorPresentation({
            code: 42901,
            surface,
            context: { meta: { retryAfterSec: bad } },
          }).tags,
        ).toEqual(['rate-limited'])
      }
    }
  })

  it('40605：BASE 自愈 silent；Web 失败回落 not-allowed?type=device；native inline（保留 device-reset tag）', () => {
    expect(ERROR_PRESENTATION_BASE[40605]?.actions).toEqual(['silent'])
    expect(resolveErrorPresentation({ code: 40605, surface: 'web' })).toMatchObject({
      ui: 'page',
      page: 'not-allowed',
      notAllowedType: 'device',
      tags: ['device-reset'],
    })
    for (const surface of ['miniapp', 'mobile'] as const) {
      const native = resolveErrorPresentation({ code: 40605, surface })
      expect(native, surface).toMatchObject({
        ui: 'inline',
        actions: ['inline'],
        tags: ['device-reset'],
      })
      expect(native.page).toBeUndefined()
      expect(native.notAllowedType).toBeUndefined()
    }
  })

  it('40131–40136 微信 legacy：BASE/miniapp inline；Web 无入口若出现按 toast', () => {
    for (const code of [40131, 40132, 40133, 40134, 40135, 40136]) {
      expect(
        resolveErrorPresentation({ code, surface: 'miniapp' }),
        `miniapp:${code}`,
      ).toMatchObject({
        ui: 'inline',
        tags: expect.arrayContaining(['wechat-legacy']),
      })
      expect(resolveErrorPresentation({ code, surface: 'web' }), `web:${code}`).toMatchObject({
        ui: 'toast',
        tags: expect.arrayContaining(['wechat-legacy']),
      })
      expect(resolveErrorPresentation({ code, surface: 'mobile' }).ui).toBe('inline')
    }
    expect(resolveErrorPresentation({ code: 40136, surface: 'miniapp' }).tags).toEqual([
      'wechat-legacy',
      'realm-conflict',
    ])
  })

  it('40102 + rotate：miniapp 终态回登录页（已知端差异）；Web / mobile 保持 silent 宽限', () => {
    const rotate = { meta: { revokeReason: 'rotate' } }
    const web = resolveErrorPresentation({ code: 40102, surface: 'web', context: rotate })
    expect(web).toMatchObject({ ui: 'none', actions: ['silent'], once: false, source: 'variant' })
    const mobile = resolveErrorPresentation({ code: 40102, surface: 'mobile', context: rotate })
    expect(mobile).toMatchObject({
      ui: 'none',
      actions: ['silent'],
      once: false,
      source: 'variant',
    })
    expect(mobile.appliedOverrides).toEqual([])

    const miniapp = resolveErrorPresentation({ code: 40102, surface: 'miniapp', context: rotate })
    expect(miniapp).toMatchObject({
      ui: 'page',
      page: 'login',
      actions: ['route', 'terminal'],
      tags: ['session-ended'],
      once: true,
      source: 'override',
      variantIndex: 0,
    })
    expect(miniapp.appliedOverrides).toHaveLength(1)
    expect(miniapp.appliedOverrides[0]).toMatchObject({
      surface: 'miniapp',
      priority: 10,
      applied: true,
      blockedByLocked: false,
    })
    expect(miniapp.appliedOverrides[0]?.reason).toContain('rotate')
  })

  it('40102 + deviceBanned：三端都走 device-blocked（BASE variant 先于端 override）', () => {
    for (const surface of ALL_ERROR_SURFACES) {
      expect(
        resolveErrorPresentation({
          code: 40102,
          surface,
          context: { meta: { revokeReason: 'deviceBanned' } },
        }),
        surface,
      ).toMatchObject({
        ui: 'page',
        page: 'device-blocked',
        tags: ['session-ended', 'device-banned'],
      })
    }
  })
})
