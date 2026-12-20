import { describeSessionEndNotice } from '@walnut/error-presentation'
import { describe, expect, it } from 'vitest'
import { maskDeviceId } from '../error-flow-state'
import {
  ADMIN_ERROR_SURFACE,
  errorCopyText,
  findNotAllowedPresentationByType,
  legacyDevicePageForNotAllowedType,
  loginNoticeFromResolution,
  loginNoticeFromSessionEnd,
  resolveAdminError,
  resolveCapRefreshFailure,
  resolveForbiddenTarget,
  resolveSessionEndPresentation,
} from '../error-presentation'

/**
 * admin（web surface）resolver 适配层：`@walnut/error-presentation` 的解析结果如何被
 * `onForbidden` / `onSessionExpired` / CAP 回退 / 页面消费。纯函数，不启动 Vue / Router。
 */
describe('admin resolver 适配：surface / 关键码表现', () => {
  it('固定 web surface（Web+Desktop 共用）；40117 stage variant 为 modal + reopen-cap', () => {
    expect(ADMIN_ERROR_SURFACE).toBe('web')
    expect(resolveAdminError(40117)).toMatchObject({
      surface: 'web',
      ui: 'none',
      tags: expect.arrayContaining(['cap-refresh']),
    })
    const fallback = resolveCapRefreshFailure()
    expect(fallback).toMatchObject({
      code: 40117,
      surface: 'web',
      ui: 'modal',
      source: 'variant',
    })
    expect(fallback.actions).toEqual(['dialog', 'reopen-cap'])
    expect(fallback.actions).toContain('reopen-cap')
  })

  it('40102 变体：rotate→silent；deviceBanned→device-blocked；其余已知原因→login+force-quit', () => {
    expect(resolveAdminError(40102, { meta: { revokeReason: 'rotate' } })).toMatchObject({
      ui: 'none',
      once: false,
    })
    expect(resolveAdminError(40102, { meta: { revokeReason: 'rotate' } }).page).toBeUndefined()

    const banned = resolveAdminError(40102, { meta: { revokeReason: 'deviceBanned' } })
    expect(banned).toMatchObject({ page: 'device-blocked', once: false })
    expect(banned.actions).toEqual(['route', 'logout', 'clear-session'])

    for (const revokeReason of [
      'forceQuitOnline',
      'forceQuitOffline',
      'currentRoleBanned',
      'userKickOther',
      'versionUpgrade',
      'updatePass',
    ]) {
      const resolution = resolveAdminError(40102, { meta: { revokeReason } })
      expect(resolution, revokeReason).toMatchObject({ page: 'login', ui: 'page', once: true })
      expect(resolution.tags, revokeReason).toContain('force-quit')
      expect(resolution.actions, revokeReason).toContain('terminal')
    }

    // 未知 revokeReason 不命中 force-quit 变体 → 回落通用终态（仍登录页 + once）。
    const unknown = resolveAdminError(40102, { meta: { revokeReason: 'not-a-reason' } })
    expect(unknown).toMatchObject({ page: 'login', once: true })
    expect(unknown.tags).not.toContain('force-quit')
  })

  it('40606 / 40607 → 专用设备页（locked 语义；40606 可 refresh+logout，40607 只 logout+clear-session）', () => {
    const locked = resolveAdminError(40606)
    expect(locked).toMatchObject({
      page: 'device-locked',
      ui: 'page',
      locked: true,
      severity: 'warning',
      once: false,
    })
    expect(locked.actions).toEqual(['route', 'refresh', 'logout'])
    expect(locked.tags).toContain('device-locked')
    expect(locked.copy.titleKey).toBe('errors.deviceLocked.title')

    const blocked = resolveAdminError(40607)
    expect(blocked).toMatchObject({
      page: 'device-blocked',
      ui: 'page',
      locked: true,
      severity: 'error',
      once: false,
    })
    expect(blocked.actions).toEqual(['route', 'logout', 'clear-session'])
    expect(blocked.actions).not.toContain('refresh')
    expect(blocked.actions).not.toContain('retry')
    expect(blocked.tags).toContain('device-banned')
    expect(blocked.copy.titleKey).toBe('errors.deviceBlocked.title')
  })

  it('40118 → account-locked + web 专属文案（retry+logout）；40119 / 40114 / 40115 / 40122 与现有流程一致', () => {
    const locked = resolveAdminError(40118)
    expect(locked).toMatchObject({ page: 'account-locked', ui: 'page' })
    expect(locked.actions).toEqual(['route', 'retry', 'logout'])
    expect(locked.copy.titleKey).toBe('errors.accountLocked.web.title')
    expect(locked.copy.fallbackTitle).toBe('账号已锁定')

    expect(resolveAdminError(40119, { meta: { challengeId: 'c1' } }).actions).toEqual([
      'dialog',
      'step-up',
    ])
    const signReset = resolveAdminError(40119, { meta: {} })
    expect(signReset.ui).toBe('none')
    expect(signReset.tags).toContain('sign-recovery')

    expect(resolveAdminError(40114).page).toBe('mfa-required')
    expect(resolveAdminError(40115).page).toBe('mfa-verified')

    const capability = resolveAdminError(40122)
    expect(capability).toMatchObject({ ui: 'toast', locked: true })
    expect(capability.page).toBeUndefined()
    expect(capability.actions).not.toContain('terminal')
  })

  it('40127 rotation → silent；其余 → login+session-ended；40124 → login + once', () => {
    expect(resolveAdminError(40127, { meta: { reason: 'rotation_in_progress' } }).ui).toBe('none')
    expect(resolveAdminError(40127, { meta: { reason: 'key_state_revoked' } })).toMatchObject({
      page: 'login',
      once: true,
    })
    expect(resolveAdminError(40124)).toMatchObject({
      page: 'login',
      once: true,
      severity: 'warning',
    })
  })

  it('unknown fallback：web → toast、不登出、不可被 override 劫持', () => {
    const unknown = resolveAdminError(49999)
    expect(unknown).toMatchObject({
      known: false,
      source: 'unknown-fallback',
      surface: 'web',
      ui: 'toast',
      locked: true,
    })
    expect(unknown.page).toBeUndefined()
    expect(unknown.copy.messageKey).toBe('errors.unknown.message')
    expect(unknown.actions).not.toContain('terminal')
  })
})

describe('resolveForbiddenTarget：not-allowed / 设备页 / 不处理', () => {
  it('10 个 not-allowed 码的 type 均由 resolver 的 notAllowedType 给出（含 4 个旧缺失文案 type）', () => {
    const expected: Record<number, string> = {
      40111: 'capjsTokenInvalid',
      40600: 'notAllowed',
      40601: 'os',
      40602: 'browser',
      40603: 'ip',
      40604: 'userAgent',
      40605: 'device',
      40608: 'notAllowed',
      42900: 'tooManyRequests',
    }
    for (const [code, type] of Object.entries(expected)) {
      const target = resolveForbiddenTarget(Number(code))
      expect(target, code).toMatchObject({ page: 'not-allowed', notAllowedType: type })
      expect(target?.actions).toContain('route')
      expect(target?.locked, code).toBe(false)
    }
    expect(resolveForbiddenTarget(40605, undefined)?.tags).toContain('device-reset')
    // 42900 带 retryAfterSec → tag retry-after（adapter 可据此禁用提交，不自动重试）。
    expect(resolveForbiddenTarget(42900, { retryAfterSec: 5 })?.tags).toContain('retry-after')
  })

  it('40606 / 40607 → 设备页；toast / log-only / 非页面 forbidden 返回 null（交 runtime notify）', () => {
    expect(resolveForbiddenTarget(40606)).toMatchObject({ page: 'device-locked', locked: true })
    expect(resolveForbiddenTarget(40607)).toMatchObject({ page: 'device-blocked', locked: true })

    for (const code of [40105, 40106, 40300, 40609, 40610, 40667]) {
      expect(resolveForbiddenTarget(code), String(code)).toBeNull()
    }
    // 40666 死码：log-only（console），不是页面路由。
    expect(resolveForbiddenTarget(40666)).toBeNull()
    expect(resolveAdminError(40666).ui).toBe('console')
  })
})

describe('findNotAllowedPresentationByType / 旧链接兼容', () => {
  it('type → resolver 解析（不再手写 type→码 表）；缺省/未知回落 notAllowed', () => {
    expect(findNotAllowedPresentationByType('userAgent')?.resolution.copy.fallbackTitle).toBe(
      '客户端标识不受支持',
    )
    expect(findNotAllowedPresentationByType('tooManyRequests')?.resolution.code).toBe(42900)
    expect(findNotAllowedPresentationByType('capjsTokenInvalid')?.resolution.code).toBe(40111)
    expect(findNotAllowedPresentationByType('os')?.resolution.code).toBe(40601)
    expect(findNotAllowedPresentationByType('deviceLocked')).toBeNull()
    expect(findNotAllowedPresentationByType('not-a-type')).toBeNull()
    expect(findNotAllowedPresentationByType(undefined)?.type).toBe('notAllowed')
  })

  it('旧 /not-allowed?type=deviceLocked|deviceBanned → 专用设备页', () => {
    expect(legacyDevicePageForNotAllowedType('deviceBanned')).toBe('device-blocked')
    expect(legacyDevicePageForNotAllowedType('deviceLocked')).toBe('device-locked')
    expect(legacyDevicePageForNotAllowedType('os')).toBeNull()
    expect(legacyDevicePageForNotAllowedType(undefined)).toBeNull()
  })
})

describe('errorCopyText：copy key → i18n → fallback', () => {
  const copy = {
    titleKey: 'errors.demo.title',
    fallbackTitle: '中文标题',
    messageKey: 'errors.demo.message',
    fallbackMessage: '中文正文',
  }

  it('有翻译用翻译；缺词条（返回 key）用 fallback；无 translate 直接用 fallback', () => {
    expect(errorCopyText(copy, 'title', (key) => `T:${key}`)).toBe('T:errors.demo.title')
    expect(errorCopyText(copy, 'message', (key) => key)).toBe('中文正文')
    expect(errorCopyText(copy, 'title')).toBe('中文标题')
    expect(errorCopyText(copy, 'title', () => '')).toBe('中文标题')
  })

  it('无 key 时直接 fallback', () => {
    expect(
      errorCopyText({ fallbackMessage: '只有 fallback' }, 'message', (key) => `T:${key}`),
    ).toBe('只有 fallback')
  })
})

describe('resolveSessionEndPresentation：终态 → 设备页 / 登录 banner / 不展示', () => {
  it('40102 + revokeReason=forceQuitOnline → 登录页 notice（reason 来自 describeSessionEndNotice）', () => {
    const p = resolveSessionEndPresentation(40102, { revokeReason: 'forceQuitOnline' })
    expect(p.kind).toBe('login')
    if (p.kind !== 'login') return
    expect(p.notice.reason).toBe('forceQuitOnline')
    expect(p.notice.fallbackTitle).toBe('已被强制下线')
    expect(p.notice.titleKey).toBe('errors.sessionEnd.forceQuitOnline.title')
  })

  it('40102 + deviceBanned → 设备封禁页（不落登录 banner）', () => {
    expect(resolveSessionEndPresentation(40102, { revokeReason: 'deviceBanned' })).toEqual({
      kind: 'device',
      page: 'device-blocked',
      code: 40102,
    })
  })

  it('40102 未知 / 缺失 revokeReason → generic；rotate 不展示', () => {
    const generic = resolveSessionEndPresentation(40102, { revokeReason: 'whatever' })
    expect(generic.kind).toBe('login')
    if (generic.kind === 'login') expect(generic.notice.reason).toBe('generic')

    expect(resolveSessionEndPresentation(40102, { revokeReason: 'rotate' })).toEqual({
      kind: 'none',
    })
  })

  it('once 语义：未标 once 的码不进登录 banner（40100 business 不落登录页）', () => {
    expect(resolveSessionEndPresentation(40100)).toEqual({ kind: 'none' })
    expect(resolveSessionEndPresentation(40122)).toEqual({ kind: 'none' })
  })

  it('40109/40121/40123/40124/40127 按 code 给专属原因；40127 rotation 不展示', () => {
    const expectReason = (code: number, reason: string) => {
      const p = resolveSessionEndPresentation(code)
      expect(p.kind, String(code)).toBe('login')
      if (p.kind === 'login') expect(p.notice.reason, String(code)).toBe(reason)
    }
    expectReason(40109, 'duplicateAuth')
    expectReason(40121, 'clientMismatch')
    expectReason(40123, 'absoluteExpired')
    expectReason(40124, 'rtReuse')
    expectReason(40127, 'signKeyRevoked')
    expect(describeSessionEndNotice(undefined, 40127).reason).toBe('signKeyRevoked')

    expect(resolveSessionEndPresentation(40127, { reason: 'rotation_in_progress' })).toEqual({
      kind: 'none',
    })
  })

  it('loginNoticeFromSessionEnd / loginNoticeFromResolution 保留 key + fallback + severity', () => {
    const notice = describeSessionEndNotice({ revokeReason: 'versionUpgrade' }, 40102)
    const loginNotice = loginNoticeFromSessionEnd(notice)
    expect(loginNotice).toMatchObject({
      kind: 'session-end',
      reason: 'versionUpgrade',
      titleKey: notice.titleKey,
      fallbackTitle: notice.fallbackTitle,
      messageKey: notice.messageKey,
      fallbackMessage: notice.fallback,
      severity: notice.severity,
    })

    const deviceNotice = loginNoticeFromSessionEnd(notice, 'device-blocked')
    expect(deviceNotice.kind).toBe('device-blocked')

    const locked = loginNoticeFromResolution(resolveAdminError(40606), 'device-locked')
    expect(locked).toMatchObject({
      kind: 'device-locked',
      titleKey: 'errors.deviceLocked.title',
      fallbackTitle: '设备已被锁定',
      severity: 'warning',
    })
  })
})

describe('maskDeviceId：设备号脱敏', () => {
  it('保留前缀 + 末 4 位，中间打码；不返回全量', () => {
    const full = 'd1_0123456789abcdef0123456789abcdef'
    const masked = maskDeviceId(full)
    expect(masked).toBe('d1_••••••cdef')
    expect(masked).not.toBe(full)
    expect(masked).not.toContain('0123456789')
  })

  it('无前缀 / 短值 / 空值', () => {
    expect(maskDeviceId('abcdefghij')).toBe('••••••ghij')
    expect(maskDeviceId('ab')).toBe('••••••ab')
    expect(maskDeviceId('')).toBeNull()
    expect(maskDeviceId(null)).toBeNull()
    expect(maskDeviceId(undefined)).toBeNull()
    expect(maskDeviceId('   ')).toBeNull()
  })
})
