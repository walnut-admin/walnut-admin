import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  ALL_ERROR_ACTIONS,
  ALL_ERROR_CODES,
  ALL_ERROR_GROUPS,
  ALL_ERROR_PAGES,
  ERROR_PRESENTATION_BASE,
  ERROR_PRESENTATION_OVERRIDES,
  resolveErrorPresentation,
  validateErrorPresentation,
} from './index'

const DRILL_ONLY_CODES = [40100, 40110, 40402, 40600, 40666, 40800, 50003, 50303, 50400, 50500]
const LOCKED_CODES = [40100, 40109, 40121, 40122, 40123, 40124, 40127, 40606, 40607, 40666]
const ONCE_CODES = [40102, 40109, 40121, 40123, 40124, 40127]

describe('覆盖率 —— contract 90 码逐一登记（BASE）', () => {
  it('contract 枚举恰好 90 个码（20000 SUCCESS + 89 个错误）', () => {
    const contractCodes = Object.values(Code)
    expect(contractCodes).toHaveLength(90)
    expect(contractCodes.filter((code) => code !== Code.SUCCESS)).toHaveLength(89)
    expect(ALL_ERROR_CODES).toHaveLength(90)
    expect(ALL_ERROR_CODES).toEqual([...contractCodes].sort((a, b) => a - b))
  })

  it('contract 90 码与 BASE 键集逐名相等（无遗漏、无表外键）', () => {
    expect(
      Object.keys(ERROR_PRESENTATION_BASE)
        .map(Number)
        .sort((a, b) => a - b),
    ).toEqual(ALL_ERROR_CODES)
  })

  it('validateErrorPresentation() 对真实表全绿（0 issue）', () => {
    const result = validateErrorPresentation()
    expect(result.issues).toEqual([])
    expect(result.ok).toBe(true)
  })
})

describe('统计读数（BASE，供 B3 manifest / 报告引用）', () => {
  it('证据级别：79 production + 10 drill-only + 1 reserved；10 个无生产 throw 的码精确匹配', () => {
    const { stats } = validateErrorPresentation()
    expect(stats.evidence).toEqual({
      production: 79,
      'drill-only': 10,
      reserved: 1,
      deprecated: 0,
    })
    const drillOnly = ALL_ERROR_CODES.filter(
      (code) => ERROR_PRESENTATION_BASE[code]?.evidence === 'drill-only',
    )
    expect(drillOnly).toEqual(DRILL_ONLY_CODES)
  })

  it('分组计数：22 个语义组，逐组数量与 B1 报告一致（合计 90）', () => {
    const { stats } = validateErrorPresentation()
    expect(stats.groups).toEqual({
      success: 1,
      'request-invalid': 5,
      crypto: 2,
      'login-intent-qr': 8,
      'login-intent-device': 7,
      'auth-refresh': 2,
      'auth-signature': 6,
      'auth-session': 7,
      'auth-credential': 6,
      'auth-wechat': 6,
      captcha: 3,
      'step-up': 1,
      mfa: 2,
      'account-lock': 1,
      capability: 1,
      forbidden: 13,
      device: 3,
      'rate-limit': 2,
      'not-found': 3,
      timeout: 2,
      'server-error': 5,
      'service-unavailable': 4,
    })
    expect(
      Object.keys(stats.groups).every((group) => ALL_ERROR_GROUPS.includes(group as never)),
    ).toBe(true)
    expect(Object.values(stats.groups).reduce((sum, count) => sum + count, 0)).toBe(90)
  })

  it('locked 10 个 / once 6 个；override 计数 web 8 + miniapp 51 + mobile 50 = 109', () => {
    const { stats } = validateErrorPresentation()
    expect(stats.locked).toBe(10)
    expect(stats.once).toBe(6)
    expect(stats.overrides).toBe(109)
    expect(stats.overridesBySurface).toEqual({ web: 8, miniapp: 51, mobile: 50, all: 0 })

    const locked = ALL_ERROR_CODES.filter((code) => ERROR_PRESENTATION_BASE[code]?.locked === true)
    expect(locked).toEqual(LOCKED_CODES)
    const once = ALL_ERROR_CODES.filter((code) => ERROR_PRESENTATION_BASE[code]?.once === true)
    expect(once).toEqual(ONCE_CODES)
  })

  it('动作词表 13 个全部被真实表使用（无死词）', () => {
    const used = new Set<string>()
    for (const rule of Object.values(ERROR_PRESENTATION_BASE)) {
      for (const action of rule.actions) used.add(action)
    }
    for (const override of ERROR_PRESENTATION_OVERRIDES) {
      for (const action of override.actions ?? []) used.add(action)
    }
    expect([...used].sort()).toEqual([...ALL_ERROR_ACTIONS].sort())
  })

  it('每个 BASE 规则都有非空 copy key + 中文 fallback（逐码兜底，不依赖服务端 msg）', () => {
    for (const code of ALL_ERROR_CODES) {
      const rule = ERROR_PRESENTATION_BASE[code]
      expect(rule, `code ${code}`).toBeDefined()
      expect(rule?.copy?.messageKey, `code ${code} messageKey`).toMatch(/^errors\./)
      expect(
        (rule?.copy?.fallbackMessage ?? '').trim().length,
        `code ${code} fallback`,
      ).toBeGreaterThan(0)
      for (const surface of ['web', 'miniapp', 'mobile'] as const) {
        const resolution = resolveErrorPresentation({ code, surface })
        expect(resolution.copy.messageKey, `${surface}:${code}`).toBeTruthy()
        expect((resolution.copy.fallbackMessage ?? '').trim().length).toBeGreaterThan(0)
      }
    }
  })
})

describe('关键码的 BASE 行为（B1 §4.3 / §4.6）', () => {
  it('40102：默认登录页终态 + once；rotate 静默；deviceBanned 走设备封禁页；已知强制原因带 force-quit', () => {
    const base = resolveErrorPresentation({ code: 40102, surface: 'web' })
    expect(base).toMatchObject({
      ui: 'page',
      page: 'login',
      actions: ['route', 'terminal'],
      tags: ['session-ended'],
      once: true,
      source: 'base',
      known: true,
    })

    const rotate = resolveErrorPresentation({
      code: 40102,
      surface: 'web',
      context: { meta: { revokeReason: 'rotate' } },
    })
    expect(rotate).toMatchObject({
      ui: 'none',
      actions: ['silent'],
      tags: [],
      once: false,
      source: 'variant',
      variantIndex: 0,
    })
    expect(rotate.page).toBeUndefined()
    expect(rotate.appliedOverrides).toEqual([])

    const deviceBanned = resolveErrorPresentation({
      code: 40102,
      surface: 'miniapp',
      context: { meta: { revokeReason: 'deviceBanned' } },
    })
    expect(deviceBanned).toMatchObject({
      ui: 'page',
      page: 'device-blocked',
      tags: ['session-ended', 'device-banned'],
      once: false,
      source: 'variant',
      variantIndex: 1,
    })
    expect(deviceBanned.actions).toContain('logout')

    for (const reason of [
      'forceQuitOnline',
      'forceQuitOffline',
      'currentRoleBanned',
      'currentUserBanned',
      'deviceHighRisk',
      'versionUpgrade',
      'updatePass',
      'resetPass',
      'updateEmail',
      'updatePhoneNumber',
      'userKickOther',
    ]) {
      const forced = resolveErrorPresentation({
        code: 40102,
        surface: 'web',
        context: { meta: { revokeReason: reason } },
      })
      expect(forced, reason).toMatchObject({
        ui: 'page',
        page: 'login',
        tags: ['session-ended', 'force-quit'],
        once: true,
        variantIndex: 2,
      })
    }
  })

  it('40102：未知 / 非字符串 revokeReason 回落通用终态（不误判成 force-quit）', () => {
    for (const meta of [{ revokeReason: 'notARealReason' }, { revokeReason: 1 }, {}, undefined]) {
      const resolution = resolveErrorPresentation({
        code: 40102,
        surface: 'web',
        ...(meta === undefined ? {} : { context: { meta } }),
      })
      expect(resolution).toMatchObject({
        ui: 'page',
        page: 'login',
        tags: ['session-ended'],
        once: true,
        source: 'base',
      })
    }
  })

  it('40127：非 rotation → 登录页终态；rotation_in_progress → silent（不清会话）', () => {
    expect(resolveErrorPresentation({ code: 40127, surface: 'web' })).toMatchObject({
      ui: 'page',
      page: 'login',
      actions: ['route', 'terminal'],
      tags: ['session-ended'],
      once: true,
      locked: true,
    })
    const rotation = resolveErrorPresentation({
      code: 40127,
      surface: 'mobile',
      context: { meta: { reason: 'rotation_in_progress' } },
    })
    expect(rotation).toMatchObject({
      ui: 'none',
      actions: ['silent'],
      tags: [],
      once: false,
      source: 'variant',
      variantIndex: 0,
    })
    expect(rotation.page).toBeUndefined()
  })

  it('40119：带 challengeId → step-up（web 弹窗 / native 独立页）；无 challengeId → sign-recovery silent', () => {
    const challenge = { challengeId: 'sc_demo_challenge' }
    expect(
      resolveErrorPresentation({ code: 40119, surface: 'web', context: { meta: challenge } }),
    ).toMatchObject({ ui: 'modal', actions: ['dialog', 'step-up'], tags: ['step-up'] })

    expect(
      resolveErrorPresentation({ code: 40119, surface: 'miniapp', context: { meta: challenge } }),
    ).toMatchObject({
      ui: 'page',
      page: 'step-up',
      actions: ['route', 'step-up'],
      tags: ['step-up'],
    })
    expect(
      resolveErrorPresentation({ code: 40119, surface: 'mobile', context: { meta: challenge } }),
    ).toMatchObject({ ui: 'page', page: 'step-up', actions: ['route', 'step-up'] })

    for (const surface of ['web', 'miniapp', 'mobile'] as const) {
      const signReset = resolveErrorPresentation({ code: 40119, surface })
      expect(signReset, `${surface}: no meta`).toMatchObject({
        ui: 'none',
        actions: ['silent'],
        tags: ['sign-recovery'],
        source: 'variant',
      })
      expect(signReset.page).toBeUndefined()
      const emptyChallenge = resolveErrorPresentation({
        code: 40119,
        surface,
        context: { meta: { challengeId: '   ' } },
      })
      expect(emptyChallenge.ui).toBe('none')
      expect(emptyChallenge.tags).toEqual(['sign-recovery'])
    }
  })

  it('40117：默认 silent；cap-refresh-failed → web 回退交互 CAP 弹窗；native 仍 silent', () => {
    expect(resolveErrorPresentation({ code: 40117, surface: 'web' })).toMatchObject({
      ui: 'none',
      actions: ['silent'],
      tags: ['cap-refresh', 'risk-challenge'],
    })
    expect(
      resolveErrorPresentation({
        code: 40117,
        surface: 'web',
        context: { stage: 'cap-refresh-failed' },
      }),
    ).toMatchObject({
      ui: 'modal',
      actions: ['dialog', 'reopen-cap'],
      tags: ['cap-refresh', 'risk-challenge', 'cap-interaction'],
      severity: 'warning',
    })
    for (const surface of ['miniapp', 'mobile'] as const) {
      expect(
        resolveErrorPresentation({
          code: 40117,
          surface,
          context: { stage: 'cap-refresh-failed' },
        }),
      ).toMatchObject({ ui: 'none', actions: ['silent'], tags: ['cap-refresh', 'risk-challenge'] })
      expect(resolveErrorPresentation({ code: 40117, surface })).toMatchObject({
        ui: 'none',
        actions: ['silent'],
      })
    }
  })

  it('40606 / 40607：三套端都落设备专用页（locked：不可被端 override 改走）', () => {
    for (const surface of ['web', 'miniapp', 'mobile'] as const) {
      const locked = resolveErrorPresentation({ code: 40606, surface })
      expect(locked, surface).toMatchObject({
        ui: 'page',
        page: 'device-locked',
        tags: ['device-locked'],
        actions: ['route', 'refresh', 'logout'],
        locked: true,
      })
      const banned = resolveErrorPresentation({ code: 40607, surface })
      expect(banned, surface).toMatchObject({
        ui: 'page',
        page: 'device-blocked',
        tags: ['device-banned'],
        actions: ['route', 'logout', 'clear-session'],
        locked: true,
      })
      expect(banned.appliedOverrides).toEqual([])
    }
  })

  it('40666 死码：log-only + reserved + drill-only + locked（不建 UI；不冒充高风险二次验证）', () => {
    for (const surface of ['web', 'miniapp', 'mobile'] as const) {
      expect(resolveErrorPresentation({ code: 40666, surface })).toMatchObject({
        ui: 'console',
        actions: ['log-only'],
        tags: ['reserved'],
        evidence: 'drill-only',
        locked: true,
      })
    }
  })

  it('40122 能力拒绝：保留会话（web toast / native inline），绝不落登录页；locked', () => {
    for (const surface of ['web', 'miniapp', 'mobile'] as const) {
      const cap = resolveErrorPresentation({ code: 40122, surface })
      expect(cap.page, surface).toBeUndefined()
      expect(cap.actions).not.toContain('terminal')
      expect(cap.actions).not.toContain('route')
      expect(cap.locked).toBe(true)
    }
    expect(resolveErrorPresentation({ code: 40122, surface: 'web' }).ui).toBe('toast')
    expect(resolveErrorPresentation({ code: 40122, surface: 'miniapp' }).ui).toBe('inline')
  })

  it('40100 / 40110 无生产 throw 仍入表；40100 不会把人登出（toast / inline，drill-only）', () => {
    expect(resolveErrorPresentation({ code: 40100, surface: 'web' })).toMatchObject({
      ui: 'toast',
      evidence: 'drill-only',
      locked: true,
    })
    expect(resolveErrorPresentation({ code: 40100, surface: 'miniapp' })).toMatchObject({
      ui: 'inline',
      evidence: 'drill-only',
    })
    expect(resolveErrorPresentation({ code: 40110, surface: 'web' })).toMatchObject({
      ui: 'toast',
      evidence: 'drill-only',
    })
    expect(resolveErrorPresentation({ code: 40110, surface: 'mobile' }).ui).toBe('inline')
  })

  it('五类页面槽位都能被真实规则命中：login / not-allowed / mfa-* / account-locked / device-* / step-up', () => {
    const usedPages = new Set<string>()
    for (const code of ALL_ERROR_CODES) {
      for (const surface of ['web', 'miniapp', 'mobile'] as const) {
        const rule = ERROR_PRESENTATION_BASE[code]
        if (rule?.page !== undefined) usedPages.add(rule.page)
        if (rule?.variants !== undefined) {
          for (const variant of rule.variants) {
            if (variant.page !== undefined && variant.page !== null) usedPages.add(variant.page)
          }
        }
        const resolution = resolveErrorPresentation({ code, surface })
        if (resolution.page !== undefined) usedPages.add(resolution.page)
      }
    }
    // step-up 页只在 native 的 40119（带 challengeId）出现（override 的 page 不在 BASE 上）。
    for (const surface of ['miniapp', 'mobile'] as const) {
      const stepUp = resolveErrorPresentation({
        code: 40119,
        surface,
        context: { meta: { challengeId: 'sc_demo_challenge' } },
      })
      if (stepUp.page !== undefined) usedPages.add(stepUp.page)
    }
    expect([...usedPages].sort()).toEqual(
      [
        'account-locked',
        'device-blocked',
        'device-locked',
        'login',
        'mfa-required',
        'mfa-verified',
        'not-allowed',
        'step-up',
      ].sort(),
    )
    expect(ALL_ERROR_PAGES).toEqual(
      expect.arrayContaining([...usedPages, 'home', 'server-error', 'sign-recovery']),
    )
  })
})
