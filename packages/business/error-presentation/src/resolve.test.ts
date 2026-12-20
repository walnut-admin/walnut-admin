import type {
  ErrorPresentationRule,
  ErrorPresentationTables,
  ErrorResolution,
  ErrorSurfaceOverride,
} from './types'
import { describe, expect, it } from 'vitest'
import {
  ALL_ERROR_CODES,
  ALL_ERROR_SURFACES,
  ERROR_PRESENTATION_BASE,
  resolveErrorPresentation,
  validateErrorPresentation,
} from './index'

/** 以真实 BASE 为底、只替换 overrides 的自定义表（测试优先级 / 锁定等机制）。 */
function tableWith(
  overrides: readonly ErrorSurfaceOverride[],
  patchBase: Record<number, ErrorPresentationRule> = {},
): ErrorPresentationTables {
  return { base: { ...ERROR_PRESENTATION_BASE, ...patchBase }, overrides }
}

describe('unknown fallback（未知码安全兜底）', () => {
  const UNKNOWN_CODES = [0, 1, 40058, 40130, 59999, 60000, 99999]

  it('web → toast；miniapp / mobile → inline；不登录、不清态、不重试', () => {
    for (const code of UNKNOWN_CODES) {
      const web = resolveErrorPresentation({ code, surface: 'web' })
      expect(web, `web:${code}`).toMatchObject({
        code,
        surface: 'web',
        known: false,
        ui: 'toast',
        actions: ['toast'],
        severity: 'error',
        tags: ['unknown-code'],
        evidence: 'unknown',
        group: 'unknown',
        once: false,
        locked: true,
        source: 'unknown-fallback',
        priority: 0,
      })
      expect(web.page).toBeUndefined()
      expect(web.actions).not.toContain('terminal')
      expect(web.actions).not.toContain('clear-session')
      expect(web.actions).not.toContain('retry')
      expect(web.copy.fallbackMessage).toBe('操作失败，请稍后重试。')
      expect(web.appliedOverrides).toEqual([])
      expect(web.blockedOverrides).toEqual([])

      for (const surface of ['miniapp', 'mobile'] as const) {
        const native = resolveErrorPresentation({ code, surface })
        expect(native, `${surface}:${code}`).toMatchObject({
          known: false,
          ui: 'inline',
          actions: ['inline'],
          tags: ['unknown-code'],
          source: 'unknown-fallback',
        })
        expect(native.page).toBeUndefined()
      }
    }
  })

  it('未知码不会被 override「劫持」（即使表里有人写了同码 override）', () => {
    const tables = tableWith([
      {
        code: 59999,
        surface: 'web',
        actions: ['route'],
        page: 'login',
        tags: ['session-ended'],
        reason: '测试：试图给未知码加路由',
      },
    ])
    const resolution = resolveErrorPresentation({ code: 59999, surface: 'web' }, tables)
    expect(resolution).toMatchObject({ known: false, ui: 'toast', source: 'unknown-fallback' })
    expect(resolution.appliedOverrides).toEqual([])
    expect(resolution.blockedOverrides).toEqual([])
  })
})

describe('确定性 / 不可变（纯函数）', () => {
  it('同输入同输出；不修改 meta（冻结 meta 也不抛）', () => {
    const meta = Object.freeze({
      revokeReason: 'forceQuitOnline',
      challengeId: 'sc_demo',
      retryAfterSec: 30,
    })
    const snapshot = JSON.stringify(meta)
    const first = resolveErrorPresentation({ code: 40102, surface: 'web', context: { meta } })
    const second = resolveErrorPresentation({ code: 40102, surface: 'web', context: { meta } })
    expect(first).toEqual(second)
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(JSON.stringify(meta)).toBe(snapshot)
  })

  it('不修改默认表：解析前后表 JSON 不变', () => {
    const before = JSON.stringify(ERROR_PRESENTATION_BASE)
    for (const code of ALL_ERROR_CODES) {
      for (const surface of ALL_ERROR_SURFACES) {
        resolveErrorPresentation({ code, surface })
      }
    }
    expect(JSON.stringify(ERROR_PRESENTATION_BASE)).toBe(before)
  })

  it('返回对象与数组 / copy / 轨迹全部冻结；改结果会抛 TypeError', () => {
    const result = resolveErrorPresentation({ code: 40102, surface: 'web' })
    expect(Object.isFrozen(result)).toBe(true)
    expect(Object.isFrozen(result.actions)).toBe(true)
    expect(Object.isFrozen(result.tags)).toBe(true)
    expect(Object.isFrozen(result.copy)).toBe(true)
    expect(Object.isFrozen(result.appliedOverrides)).toBe(true)
    expect(Object.isFrozen(result.blockedOverrides)).toBe(true)
    expect(() => {
      ;(result.actions as string[]).push('toast')
    }).toThrow(TypeError)
    expect(() => {
      ;(result.copy as { fallbackMessage?: string }).fallbackMessage = 'hacked'
    }).toThrow(TypeError)

    const overridden = resolveErrorPresentation({ code: 40118, surface: 'web' })
    expect(Object.isFrozen(overridden.appliedOverrides[0])).toBe(true)
  })

  it('meta 为 null / 原始值 / 数组等未信任输入时不抛错（谓词 total）', () => {
    const weird: unknown[] = [null, 0, 'x', [], { revokeReason: null }, { challengeId: 42 }]
    for (const meta of weird) {
      for (const code of [40102, 40119, 40127, 40117, 42900]) {
        expect(() =>
          resolveErrorPresentation({
            code,
            surface: 'web',
            context: { meta: meta as Readonly<Record<string, unknown>> },
          }),
        ).not.toThrow()
      }
    }
  })
})

describe('variant —— 首个命中生效（按声明顺序）', () => {
  it('两个 when 都为 true 时只应用第一个（variantIndex=0），后续不再合并', () => {
    const baseRule = ERROR_PRESENTATION_BASE[40000]
    expect(baseRule).toBeDefined()
    const tables = tableWith([], {
      40000: {
        ...(baseRule as ErrorPresentationRule),
        variants: [
          {
            when: () => true,
            severity: 'info',
            copy: { fallbackMessage: 'first-variant' },
            tags: ['reserved'],
          },
          {
            when: () => true,
            severity: 'critical',
            copy: { fallbackMessage: 'second-variant' },
            tags: ['unknown-code'],
          },
        ],
      },
    })
    const resolution = resolveErrorPresentation({ code: 40000, surface: 'web' }, tables)
    expect(resolution).toMatchObject({
      source: 'variant',
      variantIndex: 0,
      severity: 'info',
      tags: ['reserved'],
      copy: { fallbackMessage: 'first-variant', messageKey: 'errors.request.badRequest' },
    })
  })

  it('无 variant 命中 → source=base，variantIndex 缺省', () => {
    const resolution = resolveErrorPresentation({ code: 40102, surface: 'web' })
    expect(resolution.source).toBe('base')
    expect('variantIndex' in resolution).toBe(false)
  })
})

describe('override —— priority 升序 + 同优先级按声明顺序稳定', () => {
  const copyOf = (message: string, reason: string): ErrorSurfaceOverride => ({
    code: 40000,
    surface: 'web',
    copy: { fallbackMessage: message },
    reason,
  })

  it('priority 小先应用、大后应用（后者覆盖 copy）；appliedOverrides 记录应用顺序', () => {
    const tables = tableWith([
      { ...copyOf('p10', 'reason-10'), priority: 10 },
      { ...copyOf('p0', 'reason-0'), priority: 0 },
      { ...copyOf('p5', 'reason-5'), priority: 5 },
    ])
    const resolution = resolveErrorPresentation({ code: 40000, surface: 'web' }, tables)
    expect(resolution.copy.fallbackMessage).toBe('p10')
    expect(resolution.appliedOverrides.map((trace) => trace.reason)).toEqual([
      'reason-0',
      'reason-5',
      'reason-10',
    ])
    expect(resolution.appliedOverrides.map((trace) => trace.priority)).toEqual([0, 5, 10])
    expect(resolution.priority).toBe(10)
    expect(resolution.source).toBe('override')
  })

  it('同 priority 按数组声明顺序：后者最后应用（覆盖 copy）', () => {
    const tables = tableWith([
      copyOf('first', 'first-declared'),
      copyOf('second', 'second-declared'),
    ])
    const resolution = resolveErrorPresentation({ code: 40000, surface: 'web' }, tables)
    expect(resolution.copy.fallbackMessage).toBe('second')
    expect(resolution.appliedOverrides.map((trace) => trace.reason)).toEqual([
      'first-declared',
      'second-declared',
    ])
    expect(resolution.priority).toBe(0)
  })

  it('缺省 priority = 0；负 priority 合法且更先应用', () => {
    const tables = tableWith([
      { ...copyOf('default', 'default-priority'), priority: 0 },
      { ...copyOf('negative', 'negative-priority'), priority: -1 },
    ])
    const resolution = resolveErrorPresentation({ code: 40000, surface: 'web' }, tables)
    expect(resolution.appliedOverrides.map((trace) => trace.reason)).toEqual([
      'negative-priority',
      'default-priority',
    ])
    expect(resolution.copy.fallbackMessage).toBe('default')
    expect(resolution.priority).toBe(0)
  })

  it("surface='all' 对所有端生效；when=false 不应用；其它码不命中", () => {
    const allCopy: ErrorSurfaceOverride = {
      code: 40000,
      surface: 'all',
      copy: { fallbackMessage: 'all-surface' },
      reason: 'all surfaces',
    }
    const whenFalse: ErrorSurfaceOverride = {
      code: 40000,
      surface: 'web',
      when: () => false,
      copy: { fallbackMessage: 'should-not-apply' },
      reason: 'when false',
    }
    const otherCode: ErrorSurfaceOverride = {
      code: 40001,
      surface: 'all',
      copy: { fallbackMessage: 'other-code' },
      reason: 'other code',
    }
    const tables = tableWith([allCopy, whenFalse, otherCode])
    for (const surface of ALL_ERROR_SURFACES) {
      const resolution = resolveErrorPresentation({ code: 40000, surface }, tables)
      expect(resolution.copy.fallbackMessage, surface).toBe('all-surface')
      expect(resolution.appliedOverrides.map((trace) => trace.reason)).toEqual(['all surfaces'])
    }
    expect(
      resolveErrorPresentation({ code: 40001, surface: 'web' }, tables).copy.fallbackMessage,
    ).toBe('other-code')
  })

  it('copy 浅合并：只给 fallbackMessage 不丢 messageKey；titleKey/fallbackTitle 可成对新增', () => {
    const tables = tableWith([
      {
        code: 40000,
        surface: 'web',
        copy: {
          fallbackMessage: '自定义兜底',
          titleKey: 'errors.custom.title',
          fallbackTitle: '自定义标题',
        },
        reason: 'copy merge',
      },
    ])
    const resolution = resolveErrorPresentation({ code: 40000, surface: 'web' }, tables)
    expect(resolution.copy).toEqual({
      messageKey: 'errors.request.badRequest',
      fallbackMessage: '自定义兜底',
      titleKey: 'errors.custom.title',
      fallbackTitle: '自定义标题',
    })
    // 原 BASE copy 未被修改
    expect(ERROR_PRESENTATION_BASE[40000]?.copy?.fallbackMessage).toBe('请求参数错误')
  })

  it('patch 语义：page=null / notAllowedType=null 清除；actions/tags 整体替换', () => {
    const tables = tableWith([
      {
        code: 40601,
        surface: 'web',
        actions: ['inline'],
        page: null,
        notAllowedType: null,
        tags: ['reserved'],
        reason: 'clear page & type',
      },
    ])
    const resolution = resolveErrorPresentation({ code: 40601, surface: 'web' }, tables)
    expect(resolution).toMatchObject({ ui: 'inline', actions: ['inline'], tags: ['reserved'] })
    expect(resolution.page).toBeUndefined()
    expect(resolution.notAllowedType).toBeUndefined()
  })
})

describe('locked —— 语义锁定（override 只能改 copy / severity / 呈现通道）', () => {
  it('40122（capability，locked）：改成 route/login + terminal 被整条丢弃，copy 也不生效', () => {
    const tables = tableWith([
      {
        code: 40122,
        surface: 'web',
        actions: ['route', 'terminal'],
        page: 'login',
        tags: ['session-ended'],
        once: true,
        copy: { fallbackMessage: '不该生效的文案' },
        reason: '恶意：把能力拒绝改成登出',
      },
    ])
    const resolution = resolveErrorPresentation({ code: 40122, surface: 'web' }, tables)
    expect(resolution).toMatchObject({
      ui: 'toast',
      actions: ['toast'],
      source: 'base',
      locked: true,
    })
    expect(resolution.page).toBeUndefined()
    expect(resolution.copy.fallbackMessage).toBe(
      '当前登录入口不支持该客户端类型，请使用对应客户端。',
    )
    expect(resolution.appliedOverrides).toEqual([])
    expect(resolution.blockedOverrides).toHaveLength(1)
    expect(resolution.blockedOverrides[0]).toMatchObject({
      reason: '恶意：把能力拒绝改成登出',
      applied: false,
      blockedByLocked: true,
      surface: 'web',
      priority: 0,
    })
  })

  it('locked 码：copy / severity 允许生效；toast ↔ inline 呈现通道允许生效', () => {
    const tables = tableWith([
      {
        code: 40122,
        surface: 'web',
        copy: { fallbackMessage: '能力受限，请使用对应客户端。' },
        severity: 'critical',
        reason: '只改文案与级别',
      },
      { code: 40122, surface: 'web', actions: ['inline'], reason: '通道改写：toast → inline' },
    ])
    const resolution = resolveErrorPresentation({ code: 40122, surface: 'web' }, tables)
    expect(resolution).toMatchObject({
      ui: 'inline',
      severity: 'critical',
      source: 'override',
      locked: true,
    })
    expect(resolution.copy.fallbackMessage).toBe('能力受限，请使用对应客户端。')
    expect(resolution.appliedOverrides).toHaveLength(2)
  })

  it('locked 码：改 page / tags / once / 增删语义动作都被拦；部分字段合法也整条忽略', () => {
    const attempts: ErrorSurfaceOverride[] = [
      {
        code: 40606,
        surface: 'web',
        actions: ['route', 'logout'],
        copy: { fallbackMessage: '合法文案但不该生效' },
        reason: '删掉 refresh',
      },
      { code: 40606, surface: 'web', page: 'home', reason: '改 page' },
      { code: 40606, surface: 'web', tags: ['reserved'], reason: '改 tags' },
      { code: 40606, surface: 'web', once: true, reason: '改 once' },
      { code: 40606, surface: 'web', actions: ['toast'], reason: '改成 toast' },
    ]
    const tables = tableWith(attempts)
    const resolution = resolveErrorPresentation({ code: 40606, surface: 'web' }, tables)
    expect(resolution).toMatchObject({
      ui: 'page',
      page: 'device-locked',
      actions: ['route', 'refresh', 'logout'],
      tags: ['device-locked'],
      once: false,
      source: 'base',
    })
    expect(resolution.appliedOverrides).toEqual([])
    expect(resolution.blockedOverrides).toHaveLength(attempts.length)
    expect(resolution.blockedOverrides.every((trace) => trace.blockedByLocked)).toBe(true)
  })

  it('blocked 与 applied 混合：只应用合法的；priority 取最后一条生效的', () => {
    const tables = tableWith([
      {
        code: 40109,
        surface: 'web',
        actions: ['toast'],
        reason: 'blocked semantic',
        priority: 0,
      },
      {
        code: 40109,
        surface: 'web',
        copy: { fallbackMessage: '已结束本设备旧会话，请重新登录。' },
        reason: 'applied copy',
        priority: 1,
      },
    ])
    const resolution = resolveErrorPresentation({ code: 40109, surface: 'web' }, tables)
    expect(resolution.appliedOverrides.map((trace) => trace.reason)).toEqual(['applied copy'])
    expect(resolution.blockedOverrides.map((trace) => trace.reason)).toEqual(['blocked semantic'])
    expect(resolution.priority).toBe(1)
    expect(resolution.source).toBe('override')
    expect(resolution.actions).toEqual(['route', 'terminal'])
  })

  it('未锁定的 40102 可以被端 override 改语义（miniapp rotate 依赖此点）', () => {
    expect(ERROR_PRESENTATION_BASE[40102]?.locked).toBeUndefined()
    const tables = tableWith([
      {
        code: 40102,
        surface: 'web',
        when: ({ meta }) => meta?.revokeReason === 'rotate',
        actions: ['toast'],
        page: null,
        tags: [],
        once: false,
        reason: '未锁定：允许端重定义',
      },
    ])
    const resolution = resolveErrorPresentation(
      { code: 40102, surface: 'web', context: { meta: { revokeReason: 'rotate' } } },
      tables,
    )
    expect(resolution).toMatchObject({ ui: 'toast', actions: ['toast'], source: 'override' })
    expect(resolution.page).toBeUndefined()
  })
})

describe('解析矩阵（90 码 × 3 端）一致性', () => {
  it('每格：ui 由 actions 推导 / page 与 route 一致 / copy 完整 / evidence·group 合法', () => {
    for (const surface of ALL_ERROR_SURFACES) {
      for (const code of ALL_ERROR_CODES) {
        const res: ErrorResolution = resolveErrorPresentation({ code, surface })
        expect(res.known, `${surface}:${code}`).toBe(true)
        expect(res.code).toBe(code)
        expect(res.surface).toBe(surface)
        expect(res.actions.length).toBeGreaterThan(0)
        if (res.ui === 'page') {
          expect(res.page, `${surface}:${code}`).toBeDefined()
          expect(res.actions[0]).toBe('route')
        } else {
          expect(res.page, `${surface}:${code}`).toBeUndefined()
          expect(res.actions[0]).not.toBe('route')
        }
        if (res.ui === 'modal') expect(res.actions[0]).toBe('dialog')
        if (res.ui === 'toast') expect(res.actions[0]).toBe('toast')
        if (res.ui === 'inline') expect(res.actions[0]).toBe('inline')
        expect((res.copy.messageKey ?? '').length, `${surface}:${code}`).toBeGreaterThan(0)
        expect(
          (res.copy.fallbackMessage ?? '').trim().length,
          `${surface}:${code}`,
        ).toBeGreaterThan(0)
        expect(['production', 'drill-only', 'reserved', 'deprecated']).toContain(res.evidence)
        expect(res.group).toBe(ERROR_PRESENTATION_BASE[code]?.group)
        expect(res.locked).toBe(ERROR_PRESENTATION_BASE[code]?.locked === true)
        expect(res.appliedOverrides.length + res.blockedOverrides.length).toBeLessThanOrEqual(1)
      }
    }
  })

  it('真实表经 validateErrorPresentation() 校验通过（含 override 合并后的静态与解析检查）', () => {
    expect(validateErrorPresentation().issues).toEqual([])
  })
})
