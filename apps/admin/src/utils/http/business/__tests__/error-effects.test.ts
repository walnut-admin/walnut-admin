import type { ForbiddenEvent } from '@walnut/request/types'
import { describeSessionEndNotice } from '@walnut/error-presentation'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAccountLockState,
  peekLoginNotice,
  readAccountLockState,
  readDeviceBlockState,
  rememberLoginNotice,
  resetErrorFlowState,
} from '../error-flow-state'
import { loginNoticeFromSessionEnd, resolveAdminError } from '../error-presentation'

import { mainoutConst, mainoutLockRoute } from '@/router/routes/mainout'
import { createAdminCapPort, createAdminEffectPorts } from '../effects'

/**
 * admin effects 的「集中表现」接线（mock router / message / CAP 弹窗等外部 I/O，resolver 用真表）：
 * - `onForbidden`：not-allowed 的 `type` 来自 resolver `notAllowedType`；40606/40607 → 专用设备页；
 *   并发只跳一次；toast forbidden 交 runtime；40666 死码 log-only 不产 UI。
 * - `onSessionExpired`：40102+revokeReason → 登录页一次性 notice；deviceBanned → 设备页；
 *   rotate / rotation_in_progress 不展示。
 * - `onAccountLocked`（40118 复用 /lock）、`onCapabilityDenied`（40122 保留会话）、`notify` 兜底。
 * - `createAdminCapPort`：40117 无感刷新失败 → 回退交互 CAP（成功重放；仍失败 → false 不循环）。
 */

const mocks = vi.hoisted(() => {
  const routePaths: Record<string, string> = {
    AppErrorNotAllowed: '/not-allowed',
    DeviceBlocked: '/device-blocked',
    DeviceLocked: '/device-locked',
    Lock: '/lock',
    MfaRequired: '/mfa-required',
    MfaVerified: '/mfa-verified',
  }
  const state: {
    currentRoute: {
      name: string | undefined
      path: string
      fullPath: string
      query: Record<string, unknown>
    }
  } = {
    currentRoute: {
      name: 'SystemUser',
      path: '/system/user',
      fullPath: '/system/user?x=1',
      query: {},
    },
  }
  const replace = vi.fn(
    async (to: { name?: string; path?: string; query?: Record<string, unknown> }) => {
      const name = to?.name ?? state.currentRoute.name
      const path = to?.path ?? (name !== undefined ? (routePaths[name] ?? `/${name}`) : '/')
      const query = to?.query ?? {}
      state.currentRoute = {
        name,
        path,
        fullPath: path + (typeof query.type === 'string' ? `?type=${query.type}` : ''),
        query,
      }
    },
  )
  return {
    state,
    replace,
    push: vi.fn(async () => undefined),
    addDynamicAuthRoute: vi.fn(),
    removeRequests: vi.fn(),
    msgError: vi.fn(),
    notiError: vi.fn(),
    geo: { deviceId: 'd1_0123456789abcdef0123456789abcdef' as string | null },
    capInteraction: vi.fn(async () => undefined),
    capRefresh: vi.fn(async () => 'cap-token'),
    sensitiveVerify: vi.fn(async () => undefined),
    deviceReset: vi.fn(async () => undefined),
  }
})

vi.mock('@/router/index', () => ({
  AppRouter: {
    get currentRoute() {
      return { value: mocks.state.currentRoute }
    },
    replace: mocks.replace,
  },
  useAppRouterPush: mocks.push,
}))
vi.mock('@/store/modules/app/app-route', () => ({
  useAppStoreRoute: () => ({ addDynamicAuthRoute: mocks.addDynamicAuthRoute }),
}))
vi.mock('@/store/modules/app/app-geo-ip', () => ({
  useAppStoreGeoIP: () => ({ getDeviceId: mocks.geo.deviceId }),
}))
vi.mock('@/hooks/component/useMessage', () => ({ useAppMsgError: mocks.msgError }))
vi.mock('@/hooks/component/useNoti', () => ({ useAppNotiError: mocks.notiError }))
vi.mock('@/locales/index', () => ({
  // 模拟「缺词条」：t 原样返回 key → errorCopyText 走 resolver 中文 fallback。
  AppI18n: () => ({ global: { t: (key: string) => key } }),
}))
vi.mock('@walnut/http/adapters/cancel', () => ({
  removeCurrentPageRequests: mocks.removeRequests,
}))
vi.mock('@/utils/http/interceptors/response/capJSToken', () => ({
  SingletonPromiseCapJSInteraction: mocks.capInteraction,
  SingletonPromiseCapJSRefresh: mocks.capRefresh,
}))
vi.mock('@/utils/http/interceptors/response/sensitiveVerify', () => ({
  SingletonPromiseSensitiveVerify: mocks.sensitiveVerify,
}))
vi.mock('@/utils/http/interceptors/response/device', () => ({
  SingletonPromiseDeviceReset: mocks.deviceReset,
}))

function resetRoute(): void {
  mocks.state.currentRoute = {
    name: 'SystemUser',
    path: '/system/user',
    fullPath: '/system/user?x=1',
    query: {},
  }
}

function forbidden(
  code: number,
  reason: ForbiddenEvent['reason'] = 'forbidden',
  meta?: Record<string, unknown>,
): ForbiddenEvent {
  return { code, reason, msg: `msg-${code}`, ...(meta === undefined ? {} : { meta }) }
}

beforeEach(() => {
  resetErrorFlowState()
  clearAccountLockState()
  resetRoute()
  vi.clearAllMocks()
  mocks.geo.deviceId = 'd1_0123456789abcdef0123456789abcdef'
  mocks.capRefresh.mockResolvedValue('cap-token')
  mocks.capInteraction.mockResolvedValue(undefined)
  mocks.replace.mockImplementation(
    async (to: { name?: string; path?: string; query?: Record<string, unknown> }) => {
      const name = to?.name ?? mocks.state.currentRoute.name
      const path = to?.path ?? (name !== undefined ? `/${String(name).toLowerCase()}` : '/')
      const query = to?.query ?? {}
      mocks.state.currentRoute = {
        name,
        path,
        fullPath: path + (typeof query.type === 'string' ? `?type=${query.type}` : ''),
        query,
      }
    },
  )
})

describe('effects.onForbidden：not-allowed 的 type 来自 resolver（不再手写 map）', () => {
  it.each([
    [40600, 'notAllowed'],
    [40601, 'os'],
    [40602, 'browser'],
    [40603, 'ip'],
    [40604, 'userAgent'],
    [40608, 'notAllowed'],
    [40111, 'capjsTokenInvalid'],
    [42900, 'tooManyRequests'],
  ])('%i → /not-allowed?type=%s（handled → 不 toast；取消旧页在途请求）', async (code, type) => {
    const effects = createAdminEffectPorts()
    const handled = await effects.onForbidden!(
      forbidden(code, 'forbidden', code === 42900 ? { retryAfterSec: 5 } : undefined),
    )

    expect(handled).toBe(true)
    expect(mocks.replace).toHaveBeenCalledTimes(1)
    expect(mocks.replace).toHaveBeenCalledWith({
      name: mainoutConst.notAllowed.name,
      force: true,
      query: { type },
    })
    expect(mocks.removeRequests).toHaveBeenCalledWith('/system/user')
    expect(mocks.msgError).not.toHaveBeenCalled()
  })

  it('40605（deviceReset 自愈失败回落）→ /not-allowed?type=device', async () => {
    const effects = createAdminEffectPorts()
    expect(await effects.onForbidden!(forbidden(40605, 'device'))).toBe(true)
    expect(mocks.replace).toHaveBeenCalledWith({
      name: mainoutConst.notAllowed.name,
      force: true,
      query: { type: 'device' },
    })
  })

  it('已在 /not-allowed → 不重复 replace；再次 406xx 只 handled=true', async () => {
    mocks.state.currentRoute = {
      name: mainoutConst.notAllowed.name,
      path: '/not-allowed',
      fullPath: '/not-allowed?type=os',
      query: { type: 'os' },
    }
    const effects = createAdminEffectPorts()
    expect(await effects.onForbidden!(forbidden(40601, 'os'))).toBe(true)
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.removeRequests).not.toHaveBeenCalled()
  })

  it('40606 → device-locked 页面（状态 + 脱敏设备号 + returnTo）；并发两次只 replace 一次', async () => {
    const effects = createAdminEffectPorts()
    const [first, second] = await Promise.all([
      effects.onForbidden!(forbidden(40606, 'deviceLocked')),
      effects.onForbidden!(forbidden(40606, 'deviceLocked')),
    ])
    expect(first).toBe(true)
    expect(second).toBe(true)
    expect(mocks.replace).toHaveBeenCalledTimes(1)
    expect(mocks.replace).toHaveBeenCalledWith({
      name: mainoutConst.deviceLocked.name,
      force: true,
    })
    expect(mocks.removeRequests).toHaveBeenCalledWith('/system/user')
    expect(readDeviceBlockState()).toEqual({
      page: 'device-locked',
      code: 40606,
      msg: 'msg-40606',
      returnTo: '/system/user?x=1',
      deviceIdMasked: 'd1_••••••cdef',
    })
    // 全量 deviceId 不进状态 / 日志。
    expect(JSON.stringify(readDeviceBlockState())).not.toContain('0123456789abcdef')
  })

  it('40607 → device-blocked 页面（状态记录；不自动清会话 / 不重试）', async () => {
    const effects = createAdminEffectPorts()
    expect(await effects.onForbidden!(forbidden(40607, 'deviceBanned'))).toBe(true)
    expect(mocks.replace).toHaveBeenCalledWith({
      name: mainoutConst.deviceBlocked.name,
      force: true,
    })
    expect(readDeviceBlockState()).toMatchObject({
      page: 'device-blocked',
      code: 40607,
      returnTo: '/system/user?x=1',
      deviceIdMasked: 'd1_••••••cdef',
    })
  })

  it('toast forbidden 码（40105/40106/40300/40609/40610/40667）→ 不路由、handled=false（交 runtime notify）', async () => {
    const effects = createAdminEffectPorts()
    for (const code of [40105, 40106, 40300, 40609, 40610, 40667]) {
      expect(await effects.onForbidden!(forbidden(code)), String(code)).toBe(false)
    }
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.removeRequests).not.toHaveBeenCalled()
  })

  it('40666 死码（log-only）→ handled=true、不路由、不 toast（只 console）', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const effects = createAdminEffectPorts()
    expect(await effects.onForbidden!(forbidden(40666, 'forbidden'))).toBe(true)
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.msgError).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalled()
    info.mockRestore()
  })
})

describe('effects.onSessionExpired：40102 原因 → 登录页一次性 banner / 设备页', () => {
  it('40102 + revokeReason=forceQuitOnline → 登录页 notice（不路由，等 Signout 自己跳登录）', async () => {
    const effects = createAdminEffectPorts()
    await effects.onSessionExpired!({
      reason: 'refresh-expired',
      code: 40102,
      meta: { revokeReason: 'forceQuitOnline' },
    })
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'forceQuitOnline',
      titleKey: 'errors.sessionEnd.forceQuitOnline.title',
      fallbackTitle: '已被强制下线',
      fallbackMessage: '您已被管理员强制下线，请重新登录。',
      severity: 'warning',
    })
  })

  it.each([
    ['updatePass', 'credentialChanged', '账号安全信息已变更'],
    ['currentRoleBanned', 'currentRoleBanned', '角色已停用'],
    ['currentUserBanned', 'currentUserBanned', '账号已被禁用'],
    ['deviceHighRisk', 'deviceHighRisk', '会话因安全风险结束'],
    ['versionUpgrade', 'versionUpgrade', '系统已升级'],
    ['userKickOther', 'userKickOther', '已在其他设备登录'],
  ])(
    '40102 + revokeReason=%s → notice reason=%s（%s）',
    async (revokeReason, reason, fallbackTitle) => {
      const effects = createAdminEffectPorts()
      await effects.onSessionExpired!({
        reason: 'refresh-expired',
        code: 40102,
        meta: { revokeReason },
      })
      expect(peekLoginNotice()).toMatchObject({ kind: 'session-end', reason, fallbackTitle })
    },
  )

  it('40102 + deviceBanned → device-blocked 设备页（不落登录 banner）', async () => {
    const effects = createAdminEffectPorts()
    await effects.onSessionExpired!({
      reason: 'refresh-expired',
      code: 40102,
      meta: { revokeReason: 'deviceBanned' },
    })
    expect(peekLoginNotice()).toBeNull()
    expect(mocks.replace).toHaveBeenCalledWith({
      name: mainoutConst.deviceBlocked.name,
      force: true,
    })
    expect(readDeviceBlockState()).toMatchObject({
      page: 'device-blocked',
      code: 40102,
      deviceIdMasked: 'd1_••••••cdef',
    })
  })

  it('40102 rotate / 40127 rotation_in_progress → 不展示（不记 notice / 不路由）', async () => {
    const effects = createAdminEffectPorts()
    await effects.onSessionExpired!({
      reason: 'refresh-expired',
      code: 40102,
      meta: { revokeReason: 'rotate' },
    })
    await effects.onSessionExpired!({
      reason: 'session-key-revoked',
      code: 40127,
      meta: { reason: 'rotation_in_progress' },
    })
    expect(peekLoginNotice()).toBeNull()
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  it('40109/40121/40123/40124/40127 → 专属原因 notice（旧 warning toast 由 banner 取代）', async () => {
    const cases: Array<[number, string, string]> = [
      [40109, 'duplicate-auth', 'duplicateAuth'],
      [40121, 'client-mismatch', 'clientMismatch'],
      [40123, 'unauthenticated', 'absoluteExpired'],
      [40124, 'unauthenticated', 'rtReuse'],
      [40127, 'session-key-revoked', 'signKeyRevoked'],
    ]
    for (const [code, reason, noticeReason] of cases) {
      resetErrorFlowState()
      const effects = createAdminEffectPorts()
      await effects.onSessionExpired!({ reason: reason as never, code })
      expect(peekLoginNotice(), String(code)).toMatchObject({
        kind: 'session-end',
        reason: noticeReason,
      })
    }
  })

  it('先有通用 forceQuit 提示 → 40109/40121 具体原因覆盖通用提示（F5 后到具体原因胜出）', async () => {
    for (const [code, noticeReason] of [
      [40109, 'duplicateAuth'],
      [40121, 'clientMismatch'],
    ] as const) {
      resetErrorFlowState()
      rememberLoginNotice(
        loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'forceQuitOnline' })),
      )
      expect(peekLoginNotice()?.reason).toBe('forceQuitOnline')

      const effects = createAdminEffectPorts()
      await effects.onSessionExpired!({ reason: 'unauthenticated', code })

      expect(peekLoginNotice(), String(code)).toMatchObject({
        kind: 'session-end',
        reason: noticeReason,
      })
    }
  })

  it('已有 40109 具体原因 → 40102 + forceQuitOnline（通用原因）不覆盖具体原因（F5）', async () => {
    const effects = createAdminEffectPorts()
    await effects.onSessionExpired!({ reason: 'duplicate-auth', code: 40109 })
    await effects.onSessionExpired!({
      reason: 'refresh-expired',
      code: 40102,
      meta: { revokeReason: 'forceQuitOnline' },
    })
    expect(peekLoginNotice()).toMatchObject({ kind: 'session-end', reason: 'duplicateAuth' })
  })
})

describe('effects.onAccountLocked：40118 复用 /lock + 账号锁定状态', () => {
  it('记录 account-lock 状态、注册动态 /lock 路由并 replace；重复 40118 不重复 replace', async () => {
    const effects = createAdminEffectPorts()
    await effects.onAccountLocked!({ code: 40118, msg: 'user locked' })
    expect(readAccountLockState()).toEqual({ code: 40118 })
    expect(peekLoginNotice()).toBeNull()
    expect(mocks.addDynamicAuthRoute).toHaveBeenCalledWith(mainoutLockRoute)
    expect(mocks.replace).toHaveBeenCalledWith({ name: mainoutConst.lock.name, force: true })

    mocks.replace.mockClear()
    await effects.onAccountLocked!({ code: 40118, msg: 'user locked' })
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  it('40118 不写登录 notice → 真正强制下线仍按 forceQuit 提示（F5 优先级不影响账号锁定流程）', async () => {
    const effects = createAdminEffectPorts()
    await effects.onAccountLocked!({ code: 40118, msg: 'user locked' })
    expect(peekLoginNotice()).toBeNull()

    rememberLoginNotice(
      loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'forceQuitOnline' })),
    )
    expect(peekLoginNotice()).toMatchObject({ kind: 'session-end', reason: 'forceQuitOnline' })
  })
})

describe('effects.onCapabilityDenied / notify / onTransportError', () => {
  it('40122：保留会话，只 toast 服务端 msg；msg 空时回落 resolver copy', () => {
    const effects = createAdminEffectPorts()
    effects.onCapabilityDenied!({ code: 40122, msg: 'server msg' })
    expect(mocks.msgError).toHaveBeenLastCalledWith('server msg')

    effects.onCapabilityDenied!({ code: 40122, msg: '' })
    expect(mocks.msgError).toHaveBeenLastCalledWith(resolveAdminError(40122).copy.fallbackMessage)
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  it('notify：沿用 runtime 的 message（服务端 msg）；空串才回落 resolver copy', () => {
    const effects = createAdminEffectPorts()
    effects.notify!({
      level: 'error',
      message: 'server msg',
      code: 40000,
      msg: 'server msg',
      kind: 'business',
    })
    expect(mocks.msgError).toHaveBeenLastCalledWith('server msg')

    effects.notify!({ level: 'error', message: '', code: 40000, msg: '', kind: 'business' })
    expect(mocks.msgError).toHaveBeenLastCalledWith(resolveAdminError(40000).copy.fallbackMessage)
  })

  it('onTransportError：network → /500；timeout/unknown → 502 通知', async () => {
    const effects = createAdminEffectPorts()
    await effects.onTransportError!({ kind: 'network', error: new Error('x'), message: 'x' })
    expect(mocks.push).toHaveBeenCalledWith({ name: 'App500' })
    await effects.onTransportError!({ kind: 'timeout', error: new Error('x'), message: 'x' })
    expect(mocks.notiError).toHaveBeenCalledWith('app.ajax.502')
  })
})

describe('createAdminCapPort：40117 无感刷新失败 → 回退交互 CAP（单次重放，不循环）', () => {
  it('40117 刷新成功（有 token）→ 返回 true，不弹交互框', async () => {
    const cap = createAdminCapPort()
    expect(await cap.solve({ code: 40117, usedToken: null })).toBe(true)
    expect(mocks.capRefresh).toHaveBeenCalledTimes(1)
    expect(mocks.capInteraction).not.toHaveBeenCalled()
  })

  it('40117 刷新返回空 token → 重新弹交互 CAP → 成功返回 true（runtime 重放原请求）', async () => {
    mocks.capRefresh.mockResolvedValueOnce('')
    const cap = createAdminCapPort()
    expect(await cap.solve({ code: 40117, usedToken: null })).toBe(true)
    expect(mocks.capRefresh).toHaveBeenCalledTimes(1)
    expect(mocks.capInteraction).toHaveBeenCalledTimes(1)
  })

  it('40117 刷新抛错 → 同样回退交互 CAP', async () => {
    mocks.capRefresh.mockRejectedValueOnce(new Error('wasm blocked'))
    const cap = createAdminCapPort()
    expect(await cap.solve({ code: 40117, usedToken: null })).toBe(true)
    expect(mocks.capInteraction).toHaveBeenCalledTimes(1)
  })

  it('40117 刷新失败 + 交互 CAP 取消/失败 → false（只弹一次，不静默重试死循环）', async () => {
    mocks.capRefresh.mockResolvedValueOnce('')
    mocks.capInteraction.mockRejectedValueOnce(new Error('canceled'))
    const cap = createAdminCapPort()
    expect(await cap.solve({ code: 40117, usedToken: null })).toBe(false)
    expect(mocks.capInteraction).toHaveBeenCalledTimes(1)
  })

  it('40116 → 交互 CAP；未知码 → false', async () => {
    const cap = createAdminCapPort()
    expect(await cap.solve({ code: 40116, usedToken: null })).toBe(true)
    expect(mocks.capInteraction).toHaveBeenCalledTimes(1)
    expect(await cap.solve({ code: 40111, usedToken: null })).toBe(false)
    expect(mocks.capInteraction).toHaveBeenCalledTimes(1)
  })
})
