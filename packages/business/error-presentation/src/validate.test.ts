import type { ErrorPresentationRule, ErrorPresentationTables, ErrorSurfaceOverride } from './types'
import { describe, expect, it } from 'vitest'
import {
  assertValidErrorPresentation,
  containsSensitiveCopyLeak,
  ERROR_PRESENTATION_BASE,
  ERROR_PRESENTATION_OVERRIDES,
  validateErrorPresentation,
} from './index'

function withRule(code: number, patch: Record<string, unknown>): ErrorPresentationTables {
  const current = ERROR_PRESENTATION_BASE[code] as ErrorPresentationRule
  return {
    base: { ...ERROR_PRESENTATION_BASE, [code]: { ...current, ...patch } as ErrorPresentationRule },
    overrides: ERROR_PRESENTATION_OVERRIDES,
  }
}

function withOverrides(overrides: readonly ErrorSurfaceOverride[]): ErrorPresentationTables {
  return { base: ERROR_PRESENTATION_BASE, overrides }
}

function messages(tables: ErrorPresentationTables): string[] {
  return validateErrorPresentation(tables).issues.map((issue) => `${issue.scope} ${issue.message}`)
}

describe('真实表：校验全绿 + 统计', () => {
  it('validateErrorPresentation() → ok, issues=[], 90 码 / 109 override', () => {
    const result = validateErrorPresentation()
    expect(result.issues).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.stats.totalCodes).toBe(90)
    expect(result.stats.baseRules).toBe(90)
    expect(result.stats.overrides).toBe(109)
  })

  it('assertValidErrorPresentation() 对真实表不抛', () => {
    expect(() => assertValidErrorPresentation()).not.toThrow()
  })

  it('assertValidErrorPresentation() 对坏表抛出且带 issue 明细', () => {
    const tables = withRule(40000, { actions: ['toast', 'inline'] })
    expect(() => assertValidErrorPresentation(tables)).toThrow(/表校验失败/)
    expect(() => assertValidErrorPresentation(tables)).toThrow(/主呈现动作/)
  })
})

describe('覆盖率 / 基础字段校验', () => {
  it('缺 BASE 码 → 报「缺少 BASE 规则」', () => {
    const { 40000: _removed, ...rest } = ERROR_PRESENTATION_BASE
    const result = validateErrorPresentation({ base: rest, overrides: [] })
    expect(result.ok).toBe(false)
    expect(result.issues.some((issue) => issue.scope === 'base:40000')).toBe(true)
    expect(result.issues.map((issue) => issue.message).join('\n')).toContain('缺少 BASE 规则')
  })

  it('contract 之外的 BASE 码 → 报「contract 之外」', () => {
    const tables: ErrorPresentationTables = {
      base: {
        ...ERROR_PRESENTATION_BASE,
        59999: ERROR_PRESENTATION_BASE[40000] as ErrorPresentationRule,
      },
      overrides: [],
    }
    expect(messages(tables).join('\n')).toContain('contract 之外的码')
  })

  it('非法 action / 重复 action / 两个主呈现动作 / 首位不是主呈现', () => {
    expect(messages(withRule(40000, { actions: ['teleport'] })).join('\n')).toContain('非法 action')
    expect(messages(withRule(40000, { actions: ['toast', 'toast'] })).join('\n')).toContain(
      'actions 不得重复',
    )
    const twoPrimary = messages(withRule(40000, { actions: ['toast', 'inline'] })).join('\n')
    expect(twoPrimary).toContain('恰好包含一个主呈现动作')
    const badFirst = messages(withRule(40000, { actions: ['retry', 'toast'] })).join('\n')
    expect(badFirst).toContain('actions[0] 必须是主呈现动作')
  })

  it('route ⇔ page；page=not-allowed 必须带 notAllowedType；notAllowedType 只能配 not-allowed', () => {
    expect(messages(withRule(40000, { actions: ['route'] })).join('\n')).toContain(
      'route 主呈现必须带 page',
    )
    expect(messages(withRule(40000, { actions: ['toast'], page: 'login' })).join('\n')).toContain(
      '不得带 page',
    )
    expect(messages(withRule(40601, { notAllowedType: undefined })).join('\n')).toContain(
      'page=not-allowed 必须带 notAllowedType',
    )
    expect(messages(withRule(40000, { notAllowedType: 'os' })).join('\n')).toContain(
      'notAllowedType 只能与 page=not-allowed 一起出现',
    )
    expect(messages(withRule(40601, { page: 'nowhere' })).join('\n')).toContain('非法 page')
  })

  it('动作配套：step-up / reopen-cap / retry / terminal；once 仅登录页', () => {
    expect(messages(withRule(40000, { actions: ['toast', 'step-up'] })).join('\n')).toContain(
      'step-up 只能配 dialog 或 route 主呈现',
    )
    expect(messages(withRule(40000, { actions: ['toast', 'reopen-cap'] })).join('\n')).toContain(
      'reopen-cap 只能配 dialog 主呈现',
    )
    expect(messages(withRule(40000, { actions: ['toast', 'retry'] })).join('\n')).toContain(
      'retry 只能与 route 主呈现一起出现',
    )
    expect(
      messages(withRule(40000, { actions: ['route', 'terminal'], page: 'home' })).join('\n'),
    ).toContain('terminal 必须落 page=login')
    expect(messages(withRule(40000, { once: true })).join('\n')).toContain('once 只允许用于登录页')
  })

  it('evidence / group / severity / copy 形态', () => {
    expect(messages(withRule(40000, { evidence: 'imaginary' })).join('\n')).toContain(
      '非法 evidence',
    )
    expect(messages(withRule(40000, { group: 'mystery' })).join('\n')).toContain('非法 group')
    expect(messages(withRule(40000, { severity: 'fatal' })).join('\n')).toContain('非法 severity')
    expect(messages(withRule(40000, { copy: undefined })).join('\n')).toContain(
      'copy.messageKey 缺失',
    )
    expect(
      messages(withRule(40000, { copy: { messageKey: 'errors.request.badRequest' } })).join('\n'),
    ).toContain('fallbackMessage 必须是非空')
    expect(
      messages(
        withRule(40000, {
          copy: {
            messageKey: 'errors.request.badRequest',
            fallbackMessage: 'x',
            titleKey: 'errors.x.title',
          },
        }),
      ).join('\n'),
    ).toContain('titleKey 与 copy.fallbackTitle 必须成对')
    expect(
      messages(
        withRule(40000, {
          copy: { messageKey: 'Bad Key', fallbackMessage: 'x' },
        }),
      ).join('\n'),
    ).toContain('不符合 errors.<camelCase>')
  })

  it('variant 合并后的状态同样受校验（base:40000/variant:0）', () => {
    const tables = withRule(40000, {
      variants: [{ when: () => true, page: 'login' }],
    })
    const issue = validateErrorPresentation(tables).issues.find(
      (item) => item.scope === 'base:40000/variant:0',
    )
    expect(issue).toBeDefined()
    expect(issue?.message).toContain('不得带 page')
  })
})

describe('override 静态校验', () => {
  const baseOverride = {
    code: 40000,
    surface: 'web' as const,
    copy: { fallbackMessage: '自定义' },
    reason: '有因',
  }

  it('缺 reason / 未知码 / 非法 surface / 空 patch / 非有限 priority / when 不是函数', () => {
    expect(messages(withOverrides([{ ...baseOverride, reason: '   ' }])).join('\n')).toContain(
      'override.reason 必填',
    )
    expect(messages(withOverrides([{ ...baseOverride, code: 59999 }])).join('\n')).toContain(
      'override 指向未知码',
    )
    expect(
      messages(withOverrides([{ ...baseOverride, surface: 'desktop' as unknown as 'web' }])).join(
        '\n',
      ),
    ).toContain('非法 surface')
    expect(
      messages(withOverrides([{ code: 40000, surface: 'web', reason: '空覆写' }])).join('\n'),
    ).toContain('空覆写')
    expect(
      messages(withOverrides([{ ...baseOverride, priority: Number.NaN }])).join('\n'),
    ).toContain('priority 必须是有限数字')
    expect(
      messages(
        withOverrides([{ ...baseOverride, when: 'not-a-function' as unknown as () => boolean }]),
      ).join('\n'),
    ).toContain('when 必须是函数')
  })

  it('override 合并后违反不变量（未清 page / 坏 copy）会被抓到', () => {
    expect(
      messages(
        withOverrides([
          { code: 40601, surface: 'web', actions: ['inline'], reason: '忘了清 page' },
        ]),
      ).join('\n'),
    ).toContain('不得带 page')
    expect(
      messages(
        withOverrides([{ ...baseOverride, copy: { fallbackMessage: 'challengeId=sc_secret' } }]),
      ).join('\n'),
    ).toContain('含敏感 / 内部细节')
  })

  it('locked 码的语义改写不产生校验红（运行时会被整条拦截，见 resolve.test.ts）', () => {
    const tables = withOverrides([
      ...ERROR_PRESENTATION_OVERRIDES,
      {
        code: 40122,
        surface: 'web',
        actions: ['route', 'terminal'],
        page: 'login',
        tags: ['session-ended'],
        once: true,
        reason: '恶意：把能力拒绝改成登出',
      },
    ])
    const result = validateErrorPresentation(tables)
    expect(result.issues).toEqual([])
    expect(result.ok).toBe(true)
  })
})

describe('native 不变量（解析矩阵）', () => {
  it('去掉 miniapp/mobile 的 toast → inline override 后，校验报 native toast', () => {
    const tables: ErrorPresentationTables = {
      base: ERROR_PRESENTATION_BASE,
      overrides: ERROR_PRESENTATION_OVERRIDES.filter((override) => override.surface === 'web'),
    }
    const result = validateErrorPresentation(tables)
    expect(result.ok).toBe(false)
    expect(
      result.issues.some(
        (issue) =>
          issue.scope.startsWith('resolved:miniapp:') && issue.message.includes('无全局 toast'),
      ),
    ).toBe(true)
  })
})

describe('containsSensitiveCopyLeak —— 文案红线', () => {
  it('命中：_devMsg / challengeId / ticket / deviceId / stack / SQL / IP / 邮箱 / URL / 手机号 / JWT', () => {
    const leaks = [
      '_devMsg: boom',
      'challengeId=sc_123',
      'availableMethods: totp',
      'X-Sign-Ticket: abc',
      'deviceId full',
      'stack at Object.<anonymous>',
      'SELECT * FROM sys_user',
      'ECONNREFUSED 127.0.0.1',
      '联系 user@example.com',
      '见 https://internal.example/x',
      '手机号 13800138000',
      'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
    ]
    for (const text of leaks) expect(containsSensitiveCopyLeak(text), text).toBe(true)
  })

  it('不误报：中文业务文案 / 本包的 copy key / 通用词', () => {
    const allowed = [
      '请求参数错误',
      '账号已被锁定，请先解锁账号后再继续操作。',
      '该手机号或邮箱属于另一账号域，请在对应客户端登录，或联系管理员。',
      '响应完整性校验失败，请重试。',
      'errors.sessionEnd.forceQuitOnline.message',
      'errors.sessionKey.challengeInvalid',
      'errors.wechat.bindTicketInvalid',
      'errors.notFound.resource',
      'errors.auth.accessTokenExpired',
      '会话签名密钥已失效，请重新登录。',
    ]
    for (const text of allowed) expect(containsSensitiveCopyLeak(text), text).toBe(false)
  })
})
