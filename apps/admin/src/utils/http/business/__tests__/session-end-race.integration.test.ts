import type { SessionPort, SessionSnapshot } from '@walnut/request/types'
import type { AxiosAdapter, AxiosResponse } from 'axios'
import { describeSessionEndNotice } from '@walnut/error-presentation'
import { createBusinessAxiosClient } from '@walnut/request/axios'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { peekLoginNotice, rememberLoginNotice, resetErrorFlowState } from '../error-flow-state'
import { loginNoticeFromSessionEnd } from '../error-presentation'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from '../overrides'
import { revokeAdminServerSession } from '../session-end-revoke'

/**
 * F5 真实竞态回归（真实 request runtime + 真实 endSession 单飞 + 真实 `revokeAdminServerSession`）：
 *
 * 40109/40121 → endSession.revoke → `signoutAPI`（真实实现 `revokeAdminServerSession`，这里 mock 传输层）
 * → 服务端 revokeSession 立刻 kick socket 推 FORCE_QUIT。这里在 `signoutAPI` 内模拟「FORCE_QUIT 先到
 * + socket 本地 Signout(false) 已清 AT」→ endSession 的陈旧会话守卫判 stale、跳过 onSessionExpired。
 * 旧实现最终只剩 forceQuitOnline 通用提示；修复后（revoke 前预记 + 优先级）仍是 code-specific 原因。
 */

const mocks = vi.hoisted(() => ({
  signoutAPI: vi.fn(async (_config?: unknown) => undefined),
  onSessionExpired: vi.fn(async () => undefined),
  notify: vi.fn(),
}))

vi.mock('@/api/auth', () => ({ signoutAPI: mocks.signoutAPI }))

function createFakeSession() {
  let token = 'AT1'
  let version = 1
  const session: SessionPort = {
    getSnapshot: (): SessionSnapshot => ({
      status: token === '' ? 'anonymous' : 'authenticated',
      version,
      session:
        token === ''
          ? null
          : {
              userName: 'u',
              userId: '1',
              realm: null,
              clientType: 'admin-web',
              sid: null,
              mfaVerified: true,
            },
    }),
    getCredentials: () => ({ accessToken: token, refreshToken: '', deviceId: null, version }),
    refresh: vi.fn(async () => token),
    ensureSignMaterial: vi.fn(async () => 'aes-key'),
    invalidateSignMaterial: vi.fn(async () => undefined),
    // socket FORCE_QUIT 的 `Signout(false)` 会清 AT（真实链路里是 user-auth.clearTokens()）；
    // 这里清掉当前会话 token 让 endSession 的 identity 变化 → 陈旧守卫判 stale。
    clearSession: vi.fn(async () => {
      token = ''
      version += 1
    }),
  }
  return { session }
}

function envelope(code: number, msg = 'x') {
  return {
    data: { code, msg, data: null },
    status: 200,
    statusText: 'OK',
    headers: {},
  }
}

function createClient(adapter: AxiosAdapter, session: SessionPort) {
  return createBusinessAxiosClient({
    profile: 'admin-web',
    originalConfig: { adapter },
    session,
    revokeServerSession: revokeAdminServerSession,
    effects: { onSessionExpired: mocks.onSessionExpired, notify: mocks.notify },
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
  })
}

function forceQuitNotice() {
  return loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'forceQuitOnline' }))
}

/** 模拟服务端 kick socket 推 FORCE_QUIT + 客户端 socket 本地 Signout(false) 清 AT。 */
async function simulateForcedQuit(fake: ReturnType<typeof createFakeSession>) {
  rememberLoginNotice(forceQuitNotice())
  await fake.session.clearSession()
}

beforeEach(() => {
  resetErrorFlowState()
  mocks.signoutAPI.mockReset()
  mocks.onSessionExpired.mockClear()
  mocks.notify.mockClear()
})

describe('revoke 期间 FORCE_QUIT 先到并清 AT（F5 竞态：endSession 判 stale）', () => {
  it.each([
    [40109, 'duplicateAuth', '已结束本设备旧会话，请重新登录。'],
    [40121, 'clientMismatch', '登录端与会话不匹配，请使用正确的客户端重新登录。'],
  ] as const)(
    '%i（%s）：onSessionExpired 被跳过，但登录页 notice 仍是 code-specific 原因（非 forceQuitOnline）',
    async (code, noticeReason, fallbackMessage) => {
      const fake = createFakeSession()
      const adapter: AxiosAdapter = async (config) =>
        ({ ...envelope(code, `msg-${code}`), config }) as AxiosResponse
      const client = createClient(adapter, fake.session)

      mocks.signoutAPI.mockImplementation(async () => {
        // signout API 请求期间：服务端 revoke 已经 kick socket → FORCE_QUIT 到达 + 本地 Signout(false)。
        await simulateForcedQuit(fake)
      })

      const error = await client.get({ url: '/system/user/me/profile' }).then(
        () => null,
        (caught: unknown) => caught,
      )

      expect(error).toMatchObject({ code })
      expect(mocks.signoutAPI).toHaveBeenCalledOnce()
      // 陈旧守卫确实跳过了 onSessionExpired（复现旧实现的丢失路径）。
      expect(mocks.onSessionExpired).not.toHaveBeenCalled()
      // 但登录页原因来自 revoke 前的预记，且未被通用 forceQuit 覆盖。
      expect(peekLoginNotice()).toMatchObject({
        kind: 'session-end',
        reason: noticeReason,
        fallbackMessage,
      })
    },
  )

  it('对照：无竞态（signout 正常返回）→ clearSession + onSessionExpired 正常执行，notice 仍是具体原因', async () => {
    const fake = createFakeSession()
    const adapter: AxiosAdapter = async (config) =>
      ({ ...envelope(40109, 'duplicate auth'), config }) as AxiosResponse
    const client = createClient(adapter, fake.session)

    const error = await client.get({ url: '/system/user/me/profile' }).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toMatchObject({ code: 40109 })
    expect(mocks.signoutAPI).toHaveBeenCalledOnce()
    expect(mocks.onSessionExpired).toHaveBeenCalledOnce()
    expect(mocks.onSessionExpired).toHaveBeenCalledWith(
      expect.objectContaining({ code: 40109, reason: 'duplicate-auth' }),
    )
    expect(peekLoginNotice()).toMatchObject({
      kind: 'session-end',
      reason: 'duplicateAuth',
    })
  })
})
