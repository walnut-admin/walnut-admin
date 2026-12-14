import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import {
  createDuplicateAuthHealer,
  DUPLICATE_AUTH_HEALED_MESSAGE,
  shouldHealDuplicateAuth,
} from '../duplicateAuth'

/**
 * 40109（同设备已有现役会话）不是「终点」，而是一个**可自愈**的旧会话残留：
 * 启动恢复失败 / signout 网络失败时客户端只清了本地，RT cookie 还在，下次登录就撞 40109。
 *
 * 客户端策略：先 best-effort 调 signout 撤掉当前设备的 RT，再清本地会话回登录页并给出
 * 可操作文案；撤不掉（无 RT / 离线）也必须完成本地清理，绝不让用户卡在「永远登录不上」。
 * 单飞 + 每请求只自愈一次，避免并发 40109 重复撤会话或形成递归。
 */
describe('40109 duplicate-auth 自愈', () => {
  function createHarness(overrides: Partial<Parameters<typeof createDuplicateAuthHealer>[0]> = {}) {
    const calls: string[] = []
    const deps = {
      revokeServerSession: vi.fn(async () => {
        calls.push('revoke')
      }),
      signoutLocally: vi.fn(async () => {
        calls.push('local')
      }),
      notify: vi.fn((message: string) => {
        calls.push(`notify:${message}`)
      }),
      ...overrides,
    }
    const heal = createDuplicateAuthHealer(deps)

    return { calls, deps, heal }
  }

  it('先调 signout 撤当前设备 RT，再清本地并提示可操作文案', async () => {
    const { calls, deps, heal } = createHarness()

    await heal()

    expect(calls).toEqual(['revoke', 'local', `notify:${DUPLICATE_AUTH_HEALED_MESSAGE}`])
    expect(deps.notify).toHaveBeenCalledTimes(1)
  })

  it('撤 RT 失败（无 RT / 离线）仍清本地并提示，不向调用方抛错', async () => {
    const { calls, heal } = createHarness({
      revokeServerSession: vi.fn(async () => {
        calls.push('revoke')
        throw new Error('401 / offline')
      }),
    })

    await expect(heal()).resolves.toBeUndefined()

    expect(calls).toEqual(['revoke', 'local', `notify:${DUPLICATE_AUTH_HEALED_MESSAGE}`])
  })

  it('并发 40109 单飞：只撤一次 RT、只清一次本地', async () => {
    let releaseRevoke: (() => void) | undefined
    const { deps, heal } = createHarness({
      revokeServerSession: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            releaseRevoke = resolve
          }),
      ),
    })

    const first = heal()
    const second = heal()
    releaseRevoke?.()

    await Promise.all([first, second])

    expect(deps.revokeServerSession).toHaveBeenCalledTimes(1)
    expect(deps.signoutLocally).toHaveBeenCalledTimes(1)
    expect(deps.notify).toHaveBeenCalledTimes(1)
  })

  it('一次自愈完成后，下一次 40109（新的登录尝试）仍会重新执行自愈', async () => {
    const { deps, heal } = createHarness()

    await heal()
    await heal()

    expect(deps.revokeServerSession).toHaveBeenCalledTimes(2)
  })

  it('每个请求只自愈一次：已重试过的 40109 不再进自愈分支（防递归）', () => {
    expect(
      shouldHealDuplicateAuth(WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH, false),
    ).toBe(true)
    expect(
      shouldHealDuplicateAuth(WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH, true),
    ).toBe(false)
    // 其他错误码不抢 40109 的分支
    expect(shouldHealDuplicateAuth(WalnutAdminConstAppResponseCode.UNAUTHORIZED, false)).toBe(false)
  })
})
