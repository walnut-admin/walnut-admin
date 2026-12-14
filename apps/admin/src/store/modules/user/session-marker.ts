import { getStorageKey } from '@walnut/client/persistent/shared'
import { AppConstPersistKey } from '@/const/persistent'

/**
 * `HAS_SESSION` 是**非凭据**的布尔标记：告诉「新标签页 / 刷新后的当前标签页」可能存在
 * 一个可恢复的登录会话（RT 在 HttpOnly cookie 里，AT 在内存里）。
 *
 * 为什么放 localStorage：sessionStorage 是标签页私有的，新标签页看不到；
 * 而恢复流程恰恰需要「新标签页知道别的标签页里可能有会话」。标记本身不含任何凭据，
 * 泄露它只能说明「这台浏览器可能登录过」，不能换取任何访问权。
 */
const SESSION_MARKER_KEY = getStorageKey(AppConstPersistKey.HAS_SESSION)

function safeLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function hasSessionMarker(): boolean {
  try {
    return safeLocalStorage()?.getItem(SESSION_MARKER_KEY) !== null
  } catch {
    return false
  }
}

export function setSessionMarker(value: boolean): void {
  try {
    const storage = safeLocalStorage()
    if (storage === null) return

    if (value) storage.setItem(SESSION_MARKER_KEY, '1')
    else storage.removeItem(SESSION_MARKER_KEY)
  } catch {
    // 隐私模式下 localStorage 也可能不可用：标记写不进去时，恢复流程会退化为
    // 「无 HAS_SESSION 且无 sessionKey → 按未登录处理」，不会崩。
  }
}

export function clearSessionMarker(): void {
  setSessionMarker(false)
}
