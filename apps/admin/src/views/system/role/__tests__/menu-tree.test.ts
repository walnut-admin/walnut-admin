import type { SystemMenuTreeResponse } from '@walnut/api-types'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { isMenuTreePermissionError, loadMenuTree } from '../menu-tree'

const emptyResponse = {
  fullTree: [],
  treeWithoutTypeElement: [],
  menuActiveNamesOptions: [],
} as unknown as SystemMenuTreeResponse

describe('useMenuTree 加载流程（CL-06）', () => {
  it('visitor-only 跳过请求并保持清空后的受控空态', async () => {
    const clear = vi.fn()
    const apply = vi.fn()
    const fetchMenuTree = vi.fn(async () => emptyResponse)

    await loadMenuTree({
      shouldSkip: () => true,
      fetchMenuTree,
      clear,
      apply,
    })

    expect(clear).toHaveBeenCalledTimes(1)
    expect(fetchMenuTree).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()
  })

  it('40105 拒绝被吞掉并清空状态，不向 onMounted 抛 rejection', async () => {
    const clear = vi.fn()
    const apply = vi.fn()
    const onError = vi.fn()
    const error = Object.assign(new Error('no permission'), {
      code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    })

    await expect(
      loadMenuTree({
        shouldSkip: () => false,
        fetchMenuTree: vi.fn(async () => {
          throw error
        }),
        clear,
        apply,
        onError,
      }),
    ).resolves.toBeUndefined()

    expect(clear).toHaveBeenCalledTimes(2)
    expect(apply).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledWith(error)
    expect(isMenuTreePermissionError(error)).toBe(true)
  })

  it('其它失败也收敛为空树 + onError（不产生运行时致命遮罩）', async () => {
    const clear = vi.fn()
    const onError = vi.fn()
    const error = new Error('network down')
    const fetchMenuTree = vi.fn(async () => {
      throw error
    })

    await expect(
      loadMenuTree({
        shouldSkip: () => false,
        fetchMenuTree,
        clear,
        apply: vi.fn(),
        onError,
      }),
    ).resolves.toBeUndefined()

    expect(fetchMenuTree).toHaveBeenCalledTimes(1)
    expect(clear).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledWith(error)
    expect(isMenuTreePermissionError(error)).toBe(false)
  })

  it('正常加载应用响应数据', async () => {
    const clear = vi.fn()
    const apply = vi.fn()

    await loadMenuTree({
      shouldSkip: () => false,
      fetchMenuTree: vi.fn(async () => emptyResponse),
      clear,
      apply,
    })

    expect(clear).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith(emptyResponse)
  })
})
