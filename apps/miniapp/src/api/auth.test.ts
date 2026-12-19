import { AuthRoutes, RequestHeaders, WalnutAdminConstAuthHeaderKeys } from '@walnut/contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { httpClient } from '@/http/axios-client'
import { signout, signoutAPI } from './auth'
import {
  clearAuthSession,
  getAccessToken,
  getRefreshToken,
  setAuthSession,
  setRefreshToken,
} from './auth-token'

/**
 * signout 接缝测试：不启动真实请求，spy `httpClient.post` 断言显式快照头 / 调用顺序 /
 * 失败兜底 / 空凭据不发明文。真实 axios 拦截器对显式头的保留见 axios-client.test.ts。
 */

const ACCESS_TOKEN = 'header.eyJ1c2VyTmFtZSI6ImFsaWNlIn0.signature'
const REFRESH_TOKEN = 'rt-signout-snapshot'

function seedSession(): void {
  setAuthSession({ accessToken: ACCESS_TOKEN, sessionKey: '', userName: 'alice' })
  setRefreshToken(REFRESH_TOKEN)
}

function spyPost() {
  return vi.spyOn(httpClient, 'post').mockResolvedValue(true)
}

beforeEach(() => {
  clearAuthSession()
})

afterEach(() => {
  clearAuthSession()
  vi.restoreAllMocks()
})

describe('signoutAPI（显式凭据头，只回传非空快照）', () => {
  it('带 RT / AT 快照 → x-refresh-token + Authorization: Bearer', async () => {
    const post = spyPost()
    await signoutAPI({ refreshToken: REFRESH_TOKEN, accessToken: ACCESS_TOKEN })

    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith({
      url: AuthRoutes.SIGNOUT,
      headers: {
        [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: REFRESH_TOKEN,
        [RequestHeaders.AUTHORIZATION]: `Bearer ${ACCESS_TOKEN}`,
      },
    })
  })

  it('只有 RT → 只带 x-refresh-token；只有 AT → 只带 Authorization（不补空头）', async () => {
    const post = spyPost()
    await signoutAPI({ refreshToken: REFRESH_TOKEN })
    await signoutAPI({ accessToken: ACCESS_TOKEN })

    expect(post).toHaveBeenNthCalledWith(1, {
      url: AuthRoutes.SIGNOUT,
      headers: { [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: REFRESH_TOKEN },
    })
    expect(post).toHaveBeenNthCalledWith(2, {
      url: AuthRoutes.SIGNOUT,
      headers: { [RequestHeaders.AUTHORIZATION]: `Bearer ${ACCESS_TOKEN}` },
    })
  })

  it('无快照 / 空串快照 → 不带 headers（不发明文占位头）', async () => {
    const post = spyPost()
    await signoutAPI()
    await signoutAPI({ refreshToken: '', accessToken: '' })

    expect(post).toHaveBeenNthCalledWith(1, { url: AuthRoutes.SIGNOUT })
    expect(post).toHaveBeenNthCalledWith(2, { url: AuthRoutes.SIGNOUT })
  })
})

describe('signout（同步快照 + best-effort + 幂等）', () => {
  it('先 signout() 再 clearAuthSession()：本地已清，请求仍带快照 RT/AT', async () => {
    seedSession()
    const post = spyPost()

    // 与页面 performSignout 同序：signout() 一返回就立刻 clear，不等网络。
    const pending = signout()
    clearAuthSession()
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    await pending

    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith({
      url: AuthRoutes.SIGNOUT,
      headers: {
        [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: REFRESH_TOKEN,
        [RequestHeaders.AUTHORIZATION]: `Bearer ${ACCESS_TOKEN}`,
      },
    })
  })

  it('请求挂起期间本地已清：快照不随 store 变化（RT/AT 仍完整发出）', async () => {
    seedSession()
    const calls: Array<{ url: string; headers?: Record<string, string> }> = []
    let resolvePost!: (value: boolean) => void
    const post = vi.spyOn(httpClient, 'post').mockImplementation(((config: {
      url: string
      headers?: Record<string, string>
    }) => {
      calls.push(config)
      return new Promise<boolean>((resolve) => {
        resolvePost = resolve
      })
    }) as never)

    const pending = signout()
    clearAuthSession()
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
    // 请求尚未返回时，快照头已在请求配置里，不依赖 storage。
    expect(calls).toHaveLength(1)
    expect(calls[0]?.headers).toEqual({
      [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: REFRESH_TOKEN,
      [RequestHeaders.AUTHORIZATION]: `Bearer ${ACCESS_TOKEN}`,
    })

    resolvePost(true)
    await pending
    expect(post).toHaveBeenCalledTimes(1)
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
  })

  it('请求失败：不抛错，本地 AT/RT 仍被清空', async () => {
    seedSession()
    const post = vi.spyOn(httpClient, 'post').mockRejectedValue(new Error('network down'))

    await expect(signout()).resolves.toBeUndefined()

    expect(post).toHaveBeenCalledTimes(1)
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
  })

  it('幂等：首次已发一次请求并清态；再次调用不再发请求、不抛错', async () => {
    seedSession()
    const post = spyPost()

    await signout()
    await expect(signout()).resolves.toBeUndefined()

    expect(post).toHaveBeenCalledTimes(1)
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
  })

  it('无凭据：不发请求（无 RT 无法核实原生会话），本地照常清态', async () => {
    // 预置一个「半截」AT 之外的脏状态：仅确保 store 里没有任何凭据。
    setRefreshToken('')
    const post = spyPost()

    await expect(signout()).resolves.toBeUndefined()

    expect(post).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('')
    expect(getRefreshToken()).toBe('')
  })

  it('快照只有 RT：仍发请求且只带 x-refresh-token（服务端凭 RT 行核实原生会话）', async () => {
    setRefreshToken(REFRESH_TOKEN)
    const post = spyPost()

    await signout()

    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith({
      url: AuthRoutes.SIGNOUT,
      headers: { [WalnutAdminConstAuthHeaderKeys.REFRESH_TOKEN]: REFRESH_TOKEN },
    })
    expect(getRefreshToken()).toBe('')
  })
})
