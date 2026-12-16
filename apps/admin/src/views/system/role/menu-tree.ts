import type { SystemMenuTreeResponse } from '@walnut/api-types'
import type { IAppResponseError } from '@/utils/http/types'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

export function isMenuTreePermissionError(error: unknown): boolean {
  return (
    (error as IAppResponseError | null | undefined)?.code ===
    WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION
  )
}

export interface IMenuTreeLoaderDeps {
  /** visitor-only 等不该请求 `/system/menu/tree` 的场景返回 true */
  shouldSkip: () => boolean
  fetchMenuTree: () => Promise<SystemMenuTreeResponse>
  clear: () => void
  apply: (res: SystemMenuTreeResponse) => void
  onError?: (error: unknown) => void
}

/**
 * `useMenuTree` 的加载流程（纯逻辑，可单测）。
 *
 * `/system/menu/tree` 对 visitor 关闭（40105）：visitor-only 直接跳过并发清空状态；
 * 请求失败统一清空并交给 `onError`，不向 onMounted 抛致命 rejection。
 */
export async function loadMenuTree(deps: IMenuTreeLoaderDeps): Promise<void> {
  deps.clear()

  if (deps.shouldSkip()) return

  try {
    const res = await deps.fetchMenuTree()
    deps.apply(res)
  } catch (error) {
    deps.clear()
    deps.onError?.(error)
  }
}
