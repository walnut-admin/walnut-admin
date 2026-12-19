import type { ProfileSignoutDeps } from './signout-flow'
import { AuthRoutes, RequestHeaders, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearAuthSession,
  getAccessToken,
  getRefreshToken,
  setAuthSession,
  setRefreshToken,
} from '@/api/auth-token'
import { httpClient } from '@/http/axios-client'
import { performProfileSignout } from './signout-flow'

/**
 * 「我的」页 performSignout 的流程单测（真实页面委托到 performProfileSignout）：
 *   1. 顺序：signout() → clearAuthSession() → reLaunchToLogin()，全部同步发生，不等网络；
 *   2. 快照：默认依赖走真实 signout()，本地已清后请求仍带 RT/AT，且一次只发一条；
 *   3. 兜底：请求失败 / 无凭据 / 重复触发都不抛错、不泄漏请求，本地照常清态。
 */

const ACCESS_TOKEN = 'header.eyJ1c2VyTmFtZSI6ImFsaWNlIn0.signature'
const REFRESH_TOKEN = 'rt-profile-signout'

function seedSession(): void {
  setAuthSession({ accessToken: ACCESS_TOKEN, sessionKey: '', userName: 'alice' })
  setRefreshToken(REFRESH_TOKEN)
}

beforeEach(() => {
  clearAuthSession()
})

afterEach(() => {
  clearAuthSession()
  vi.restoreAllMocks()
})

describe('performProfileSignout · 同步顺序', () => {
  it('signout() → clearSession() → reLaunchToLogin() 同步完成，之后才等网络返回', async () => {
    const order: string[] = []
    let settleSignout!: () => void
    const signout = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          order.push('signout')
          settleSignout = resolve
        }),
    )
    const clearSession = vi.fn(() => {
      order.push('clear')
    })
    const relaunch = vi.fn(() => {
      order.push('relaunch')
    })
    const deps: ProfileSignoutDeps = {
      signout,
      clearSession,
      reLaunchToLogin: relaunch,
    }

    const pending = performProfileSignout(deps)

    // 网络尚未返回，本地清态 + 回登录页已经同步发生。
    expect(order).toEqual(['signout', 'clear', 'relaunch'])
    expect(signout).toHaveBeenCalledTimes(1)
    expect(clearSession).toHaveBeenCalledTimes(1)
    expect(relaunch).toHaveBeenCalledTimes(1)

    settleSignout()
    await expect(pending).resolves.toBeUndefined()
  })

  it('signout 被注入 reject：流程仍 resolve（best-effort），不影响已完成的清态 / 导航', async () => {
    const order: string[] = []
    const deps: ProfileSignoutDeps = {
      signout: vi.fn(async () => {
        order.push('signout')
        throw new Error('network down')
      }),
      clearSession: vi.fn(() => {
        order.push('clear')
      }),
      reLaunchToLogin: vi.fn(() => {
        order.push('relaunch')
      }),
    }

    await expect(performProfileSignout(deps)).resolves.toBeUndefined()
    expect(order).toEqual(['signout', 'clear', 'relaunch'])
  })
})

describe('performProfileSignout · 真实 signout 快照（默认依赖）', () => {
  it('同步清态后请求仍带快照 RT/AT；只发一次 POST /auth/signout', async () => {
    seedSession()
    const calls: Array<{ url: string; headers?: Record<string, string> }> = []
    const post = vi.spyOn(httpClient, 'post').mockImplementation((async (config: {
      url: string
      headers?: Record<string, string>
    }) => {
      calls.push(config)
      return true
    }) as never)

    const pending = performProfileSignout()
    // 调用返回时：本地 AT/RT 已同步清空（登录页不会因 token 仍在而折返首页）。
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    await pending

    expect(post).toHaveBeenCalledTimes(1)
    expect(calls).toEqual([
      {
        url: AuthRoutes.SIGNOUT,
        headers: {
          [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: REFRESH_TOKEN,
          [RequestHeaders.AUTHORIZATION]: `Bearer ${ACCESS_TOKEN}`,
        },
      },
    ])
  })

  it('失败仍清本地且不抛错（默认依赖走真实 signout 的 catch/finally）', async () => {
    seedSession()
    const post = vi.spyOn(httpClient, 'post').mockRejectedValue(new Error('network down'))

    await expect(performProfileSignout()).resolves.toBeUndefined()

    expect(post).toHaveBeenCalledTimes(1)
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
  })

  it('重复触发（如确认回调连点）：只发一次请求', async () => {
    seedSession()
    const post = vi.spyOn(httpClient, 'post').mockResolvedValue(true)

    const first = performProfileSignout()
    const second = performProfileSignout()
    await Promise.all([first, second])

    expect(post).toHaveBeenCalledTimes(1)
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
  })

  it('无凭据：不发请求（不发明文占位头），本地照常清态', async () => {
    const post = vi.spyOn(httpClient, 'post').mockResolvedValue(true)

    await expect(performProfileSignout()).resolves.toBeUndefined()

    expect(post).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
  })
})
