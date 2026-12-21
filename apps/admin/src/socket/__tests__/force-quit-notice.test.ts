import { WalnutAdminConstAppSettingForceQuitStrategy as ForceQuitStrategy } from '@walnut/contract/setting'
import { describeSessionEndNotice } from '@walnut/error-presentation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppSocketEvents } from '@/socket/event'
import { setupSocket } from '@/socket/index'
import { destroySocket, getSocketEventHandlers } from '@/socket/instance'
import {
  consumeLoginNotice,
  peekLoginNotice,
  rememberLoginNotice,
  resetErrorFlowState,
} from '@/utils/http/business/error-flow-state'
import { loginNoticeFromSessionEnd } from '@/utils/http/business/error-presentation'
import { rememberSessionEndNoticeBeforeRevoke } from '@/utils/http/business/session-end-revoke'

/**
 * F5：socket `FORCE_QUIT` 的 login-notice 接线（真实 `setupSocket` + 真实 error-flow-state）。
 *
 * 真实链路：40109/40121 终态 revoke=true → 服务端 revokeSession → kick socket 推 FORCE_QUIT；
 * FORCE_QUIT 可能先于 HTTP 响应到达。这里用最小 socket.io-client 假实现捕获 `FORCE_QUIT` 监听并
 * 触发，验证：code-specific 原因不被通用 forceQuit 覆盖；真正强制下线仍提示；仍执行本地 Signout(false)。
 */

const h = vi.hoisted(() => {
  const handlers = new Map<string, Array<(payload: unknown) => unknown>>()
  const signout = vi.fn(async () => undefined)
  const openCountdownModal = vi.fn()
  return { handlers, signout, openCountdownModal }
})

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => {
    const socket = {
      on: vi.fn((event: string, handler: (payload: unknown) => unknown) => {
        const list = h.handlers.get(event) ?? []
        list.push(handler)
        h.handlers.set(event, list)
        return socket
      }),
      off: vi.fn(),
      removeAllListeners: vi.fn(() => {
        h.handlers.clear()
      }),
      disconnect: vi.fn(),
    }
    return socket
  }),
}))

vi.mock('@/hooks/app/useAppEnv', () => ({
  useAppEnvProxy: () => ({
    ws: ['0', '/socket', 'http://127.0.0.1:3002', '/socket', 'socket'],
  }),
}))

vi.mock('@/store/modules/app/app-fingerprint', () => ({
  useAppStoreFingerprint: () => ({ getFingerprint: 'fp-1' }),
}))

vi.mock('@/store/modules/app/app-locale', () => ({
  useAppStoreLocale: () => ({ getLocale: 'zh_CN' }),
}))

vi.mock('@/store/modules/component/comp-force-quit', () => ({
  useStoreCompForceQuit: () => ({ onOpenForceQuitModal: h.openCountdownModal }),
}))

vi.mock('@/store/modules/user/access-token', () => ({
  getAccessTokenValue: () => 'AT-1',
}))

vi.mock('@/store/modules/user/user-auth', () => ({
  useAppStoreUserAuth: () => ({ Signout: h.signout }),
}))

function forceQuitNotice() {
  return loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'forceQuitOnline' }))
}

/** 调起真实 setupSocket 注册的 FORCE_QUIT 监听（socket.io 客户端收包）。 */
async function emitForceQuit(strategy: (typeof ForceQuitStrategy)[keyof typeof ForceQuitStrategy]) {
  await setupSocket()
  const handlers = h.handlers.get(AppSocketEvents.FORCE_QUIT) ?? []
  expect(handlers.length).toBeGreaterThan(0)
  for (const handler of handlers) {
    await handler({ strategy })
  }
}

beforeEach(() => {
  h.handlers.clear()
  h.signout.mockClear()
  h.openCountdownModal.mockClear()
  getSocketEventHandlers().clear()
  resetErrorFlowState()
})

afterEach(() => {
  destroySocket()
  h.handlers.clear()
  resetErrorFlowState()
})

describe('force:quit 与 login notice 优先级（F5）', () => {
  it.each([
    [40109, 'duplicateAuth'],
    [40121, 'clientMismatch'],
  ] as const)(
    '先写入 %i（%s）→ socket 在线收到 FORCE_QUIT：原因不覆盖，仍本地 Signout(false)',
    async (code, reason) => {
      rememberSessionEndNoticeBeforeRevoke({ code })

      await emitForceQuit(ForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT)

      expect(peekLoginNotice()).toMatchObject({ kind: 'session-end', reason })
      expect(h.signout).toHaveBeenCalledOnce()
      expect(h.signout).toHaveBeenCalledWith(false)
    },
  )

  it('真正强制下线（此前没有 notice）→ 仍展示 forceQuitOnline 提示 + 本地 Signout(false)', async () => {
    await emitForceQuit(ForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT)

    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'forceQuitOnline',
      fallbackTitle: '已被强制下线',
      fallbackMessage: '您已被管理员强制下线，请重新登录。',
    })
    expect(h.signout).toHaveBeenCalledOnce()
    expect(h.signout).toHaveBeenCalledWith(false)
  })

  it('40102 + userKickOther 具体原因已写入 → FORCE_QUIT 不覆盖为通用强制下线', async () => {
    rememberLoginNotice(
      loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'userKickOther' }, 40102)),
    )

    await emitForceQuit(ForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT)

    expect(peekLoginNotice()).toMatchObject({
      reason: 'userKickOther',
      fallbackTitle: '已在其他设备登录',
    })
    expect(h.signout).toHaveBeenCalledWith(false)
  })

  it('倒计时策略：只开弹窗、不写 notice；随后具体原因到达仍保留，再到 immediate 也不覆盖', async () => {
    await emitForceQuit(ForceQuitStrategy.FORCE_COUNTDOWN_MODAL)
    expect(h.openCountdownModal).toHaveBeenCalledWith(false)
    expect(peekLoginNotice()).toBeNull()
    expect(h.signout).not.toHaveBeenCalled()

    rememberLoginNotice(
      loginNoticeFromSessionEnd(
        describeSessionEndNotice({ revokeReason: 'versionUpgrade' }, 40102),
      ),
    )
    // 倒计时结束 / 主动立即退出时组件写的是通用 forceQuit 提示 → 不得覆盖更具体原因。
    rememberLoginNotice(forceQuitNotice())
    await emitForceQuit(ForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT)

    expect(peekLoginNotice()).toMatchObject({ reason: 'versionUpgrade' })
    expect(h.signout).toHaveBeenCalledWith(false)
  })

  it('幂等 / 清态：重复 FORCE_QUIT 仍为同一原因；consume 清空后新事件重新提示 forceQuitOnline', async () => {
    await emitForceQuit(ForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT)
    await emitForceQuit(ForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT)
    expect(peekLoginNotice()?.reason).toBe('forceQuitOnline')
    expect(consumeLoginNotice()?.reason).toBe('forceQuitOnline')
    expect(peekLoginNotice()).toBeNull()

    resetErrorFlowState()
    await emitForceQuit(ForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT)
    expect(peekLoginNotice()?.reason).toBe('forceQuitOnline')
  })
})
