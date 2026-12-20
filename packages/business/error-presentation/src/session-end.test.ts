import { describe, expect, it } from 'vitest'
import {
  ALL_SESSION_END_KINDS,
  ALL_SESSION_END_REASON_IDS,
  containsSensitiveCopyLeak,
  describeSessionEndNotice,
  SESSION_END_CODES,
  SESSION_END_NOTICES,
} from './index'

describe('describeSessionEndNotice —— 13 个 revokeReason 全量映射', () => {
  it.each([
    ['forceQuitOnline', 'force-quit', '您已被管理员强制下线，请重新登录。'],
    ['forceQuitOffline', 'force-quit', '您已被管理员强制下线，请重新登录。'],
    ['userKickOther', 'force-quit', '您已在其他设备登录，本会话已结束。'],
    ['currentRoleBanned', 'role-banned', '当前角色已被停用，请重新登录。'],
    ['currentUserBanned', 'account-banned', '账号已被禁用，请联系管理员。'],
    ['deviceHighRisk', 'device-risk', '本次会话因安全风险已结束，请重新登录。'],
    ['deviceBanned', 'device-banned', '本设备已被管理员禁用，请使用其他设备或联系管理员。'],
    ['versionUpgrade', 'version-upgrade', '系统已升级，请重新登录。'],
    ['updatePass', 'credential-changed', '账号安全信息已变更，请重新登录。'],
    ['resetPass', 'credential-changed', '账号安全信息已变更，请重新登录。'],
    ['updateEmail', 'credential-changed', '账号安全信息已变更，请重新登录。'],
    ['updatePhoneNumber', 'credential-changed', '账号安全信息已变更，请重新登录。'],
  ] as const)('%s → kind=%s', (revokeReason, kind, fallback) => {
    const notice = describeSessionEndNotice({ revokeReason })
    expect(notice.kind).toBe(kind)
    expect(notice.fallback).toBe(fallback)
    expect(notice.present).toBe(true)
    expect(notice.titleKey).toMatch(/^errors\.sessionEnd\./)
    expect(notice.messageKey).toBe(`errors.sessionEnd.${notice.reason}.message`)
    expect(notice.titleKey).toBe(`errors.sessionEnd.${notice.reason}.title`)
    expect(notice.fallbackTitle.trim().length).toBeGreaterThan(0)
    expect(notice.severity).toBeTruthy()
  })

  it('updatePass / resetPass / updateEmail / updatePhoneNumber 共用 credentialChanged 原因 id 与 key', () => {
    for (const reason of ['updatePass', 'resetPass', 'updateEmail', 'updatePhoneNumber']) {
      expect(describeSessionEndNotice({ revokeReason: reason }).reason).toBe('credentialChanged')
    }
  })

  it('rotate → rotate-grace, present=false（不是会话结束，端不得展示「被踢下线」）', () => {
    const notice = describeSessionEndNotice({ revokeReason: 'rotate' })
    expect(notice).toMatchObject({
      kind: 'rotate-grace',
      reason: 'rotate',
      present: false,
      severity: 'info',
    })
    expect(notice.fallback).toBe('会话正在刷新，请稍后重试。')
  })

  it('13 个 revokeReason 全部有映射（无未知直落 generic）', () => {
    const reasons = [
      'rotate',
      'updatePass',
      'resetPass',
      'updateEmail',
      'updatePhoneNumber',
      'forceQuitOnline',
      'forceQuitOffline',
      'currentRoleBanned',
      'currentUserBanned',
      'deviceBanned',
      'deviceHighRisk',
      'versionUpgrade',
      'userKickOther',
    ]
    for (const revokeReason of reasons) {
      const notice = describeSessionEndNotice({ revokeReason })
      expect(notice.reason, revokeReason).not.toBe('generic')
    }
  })
})

describe('describeSessionEndNotice —— 终态码分支（meta.revokeReason 缺失 / 不可识别时）', () => {
  it.each([
    [40102, 'generic', '会话已结束，请重新登录。'],
    [40109, 'duplicateAuth', '已结束本设备旧会话，请重新登录。'],
    [40121, 'clientMismatch', '登录端与会话不匹配，请使用正确的客户端重新登录。'],
    [40123, 'absoluteExpired', '会话已达到最长有效期，请重新登录。'],
    [40124, 'rtReuse', '检测到旧令牌重放，本会话已失效，请重新登录。'],
    [40127, 'signKeyRevoked', '会话签名密钥已失效，请重新登录。'],
  ] as const)('code %i → reason=%s', (code, reason, fallback) => {
    const notice = describeSessionEndNotice(undefined, code)
    expect(notice).toMatchObject({ reason, present: true, fallback })
  })

  it('未知 / 缺省 code → generic；40100（三端 override 为 business）不落专属原因', () => {
    expect(describeSessionEndNotice().reason).toBe('generic')
    expect(describeSessionEndNotice(undefined, 40100).reason).toBe('generic')
    expect(describeSessionEndNotice(undefined, 59999).reason).toBe('generic')
  })

  it('40127 + reason=rotation_in_progress → rotate-grace present=false（与 40102 rotate 同口径）', () => {
    const notice = describeSessionEndNotice({ reason: 'rotation_in_progress' }, 40127)
    expect(notice).toMatchObject({ kind: 'rotate-grace', reason: 'rotate', present: false })
    // 非 40127 的码带这个 reason 不触发 rotate-grace
    expect(describeSessionEndNotice({ reason: 'rotation_in_progress' }, 40124).reason).toBe(
      'rtReuse',
    )
  })
})

describe('优先级：revokeReason（白名单） > 40127 rotation > code > generic', () => {
  it('revokeReason 优先于 code', () => {
    expect(describeSessionEndNotice({ revokeReason: 'versionUpgrade' }, 40124).reason).toBe(
      'versionUpgrade',
    )
    expect(describeSessionEndNotice({ revokeReason: 'rotate' }, 40124)).toMatchObject({
      reason: 'rotate',
      present: false,
    })
  })

  it('不可识别的 revokeReason 回落 code 分支（不误判成 generic）', () => {
    expect(describeSessionEndNotice({ revokeReason: 'somethingNew' }, 40124).reason).toBe('rtReuse')
    expect(describeSessionEndNotice({ revokeReason: '' }, 40123).reason).toBe('absoluteExpired')
    expect(describeSessionEndNotice({ revokeReason: 123 }, 40121).reason).toBe('clientMismatch')
  })
})

describe('未信任 meta：不模糊匹配、不抛错、不泄漏', () => {
  it('大小写 / 前后空白 / 非字符串 / 原型链键一律回落 generic（不读原型）', () => {
    const hostile: unknown[] = [
      'forcequitonline',
      'FORCEQUITONLINE',
      ' forceQuitOnline ',
      'forceQuitOnline ',
      'toString',
      'constructor',
      'hasOwnProperty',
      '__proto__',
      'valueOf',
    ]
    for (const revokeReason of hostile) {
      expect(describeSessionEndNotice({ revokeReason }), String(revokeReason)).toMatchObject({
        reason: 'generic',
        present: true,
      })
    }
    for (const revokeReason of [null, 0, 1, true, {}, [], ['rotate']]) {
      expect(describeSessionEndNotice({ revokeReason }).reason).toBe('generic')
    }
  })

  it('meta 是 null / 原始值 / 数组也不抛错', () => {
    for (const meta of [null, undefined, 0, 'x', [], Object.freeze({})]) {
      expect(() =>
        describeSessionEndNotice(meta as Readonly<Record<string, unknown>> | null | undefined),
      ).not.toThrow()
      expect(
        describeSessionEndNotice(meta as Readonly<Record<string, unknown>> | null | undefined)
          .reason,
      ).toBe('generic')
    }
  })

  it('不把 meta 里的敏感原值拼进 key / 文案（challengeId / ticket / deviceId / 手机号）', () => {
    const meta = Object.freeze({
      revokeReason: 'forceQuitOnline',
      challengeId: 'sc_secret_challenge_123',
      availableMethods: ['totp', 'email'],
      ticket: 'tkt_secret_ticket_456',
      deviceId: 'dev_secret_full_id_789',
      phone: '13800138000',
      _devMsg: 'stack at internal.ts:42',
    })
    const notice = describeSessionEndNotice(meta)
    const serialized = JSON.stringify(notice)
    for (const secret of [
      'sc_secret_challenge_123',
      'tkt_secret_ticket_456',
      'dev_secret_full_id_789',
      '13800138000',
      'stack at internal.ts:42',
      'availableMethods',
    ]) {
      expect(serialized).not.toContain(secret)
    }
    expect(notice.reason).toBe('forceQuitOnline')
  })

  it('不修改 meta（冻结后调用不抛）并返回冻结对象', () => {
    const meta = Object.freeze({ revokeReason: 'currentUserBanned' })
    const notice = describeSessionEndNotice(meta)
    expect(Object.isFrozen(notice)).toBe(true)
    expect(notice.titleKey).toBe('errors.sessionEnd.currentUserBanned.title')
  })
})

describe('notice 表卫生：16 个 reason id 全部登记、key 形态 / 非空 / 无敏感词', () => {
  it('session-end reason 词表与 SESSION_END_NOTICES 键集一致；key 恰为 errors.sessionEnd.<reason>.*', () => {
    expect(Object.keys(SESSION_END_NOTICES).sort()).toEqual([...ALL_SESSION_END_REASON_IDS].sort())
    expect(ALL_SESSION_END_REASON_IDS).toHaveLength(16)
    for (const reason of ALL_SESSION_END_REASON_IDS) {
      const notice = SESSION_END_NOTICES[reason]
      expect(notice.titleKey).toBe(`errors.sessionEnd.${reason}.title`)
      expect(notice.messageKey).toBe(`errors.sessionEnd.${reason}.message`)
      expect(notice.reason).toBe(reason)
      expect(ALL_SESSION_END_KINDS).toContain(notice.kind)
      expect(notice.fallback.trim().length).toBeGreaterThan(0)
      expect(notice.fallbackTitle.trim().length).toBeGreaterThan(0)
      for (const text of [
        notice.titleKey,
        notice.messageKey,
        notice.fallback,
        notice.fallbackTitle,
      ]) {
        expect(containsSensitiveCopyLeak(text), `${reason}: ${text}`).toBe(false)
      }
    }
  })

  it('present=false 只属于 rotate（rotate-grace）；其余 15 个全部 present=true', () => {
    const notPresent = ALL_SESSION_END_REASON_IDS.filter(
      (reason) => SESSION_END_NOTICES[reason].present === false,
    )
    expect(notPresent).toEqual(['rotate'])
    expect(ALL_SESSION_END_KINDS).toHaveLength(14)
  })

  it('终态码 = 6 个（SESSION_END_CODES；不含 40118 账号锁定与 40100）', () => {
    expect(SESSION_END_CODES).toEqual([40102, 40109, 40121, 40123, 40124, 40127])
    for (const code of SESSION_END_CODES) {
      expect(describeSessionEndNotice(undefined, code).present).toBe(true)
    }
  })
})
