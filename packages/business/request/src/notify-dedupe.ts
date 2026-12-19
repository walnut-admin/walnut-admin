import { WalnutAdminConstAppResponseCode as Code } from '@walnut/contract'

/**
 * notify 短窗口去重（业务层策略，不依赖 UI）。
 *
 * 同 `METHOD + path + code + 文案` 在窗口内只提示一次；文案变化 / 窗口过期不抑制；
 * 40122 能力拒绝与强制操作类（40118 / 40119 / 40114 / 40115）永不参与去重。
 * 去重表是单 runtime 内存级（单标签 / 单端实例），不跨标签、不跨端、不落盘。
 * 细节与配置见 error-code-matrix §1.4 / README；默认窗口 3000ms，`<= 0` 关闭。
 */
export const DEFAULT_NOTIFY_DEDUPE_WINDOW_MS = 3_000

/**
 * 强制操作类 / 关键能力拒绝：永不因短窗口去重被抑制。
 * 这些都是「必须让用户看见并行动」的码（不是可静默的业务错误）。
 */
export const NOTIFY_DEDUPE_EXEMPT_CODES: ReadonlySet<number> = new Set([
  Code.UNAUTHORIZED_CLIENT_NOT_ALLOWED, // 40122 能力拒绝（保留会话，必须可读）
  Code.UNAUTHORIZED_ACCOUNT_LOCKED, // 40118 账号锁定（强制走锁定态）
  Code.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED, // 40119 step-up（必须让用户完成验证）
  Code.UNAUTHORIZED_MFA_REQUIRED, // 40114 强制 MFA 引导
  Code.UNAUTHORIZED_MFA_VERIFY_FAILED, // 40115 MFA 再验证
])

export interface NotifyDedupeInput {
  code: number
  /** HTTP 方法（缺省按空串，只用于分桶）。 */
  method?: string
  /** 归一化 path（不带 query；缺省按空串，只用于分桶）。 */
  path?: string
  /** 实际展示文案（`error.msg || policy.message || error.message`）；文案变化 → 允许再次提示。 */
  message: string
}

export interface NotifyDeduperOptions {
  /** 去重窗口（毫秒）；`<= 0` = 关闭去重（始终提示）。默认 `DEFAULT_NOTIFY_DEDUPE_WINDOW_MS`。 */
  windowMs?: number
  /** 不参与去重的码集合；默认 `NOTIFY_DEDUPE_EXEMPT_CODES`。 */
  exemptCodes?: Iterable<number>
  /** 时钟注入（单测）。 */
  now?: () => number
}

export interface NotifyDeduper {
  /** 是否应提示；返回 true 时记录本次提示（窗口内重复返回 false）。 */
  shouldNotify: (input: NotifyDedupeInput) => boolean
  /** 清空窗口（测试 / 会话切换用；正常请求链路不需要调用）。 */
  reset: () => void
}

function dedupeKey(input: NotifyDedupeInput): string {
  const method = (input.method ?? '').toUpperCase()
  const path = input.path ?? ''
  return `${method} ${path} ${input.code}`
}

/**
 * 创建 notify 去重器（纯内存、同步、无 IO）。
 * 键 = `METHOD path code`：不同端点上的同一个码各自独立（例如两个页面同时 40300 各自提示一次），
 * 同一端点同一码在窗口内只提示一次；同端点同码但文案变化仍会提示（更新提示内容）。
 */
export function createNotifyDeduper(options: NotifyDeduperOptions = {}): NotifyDeduper {
  const windowMs = options.windowMs ?? DEFAULT_NOTIFY_DEDUPE_WINDOW_MS
  const exemptCodes = new Set(options.exemptCodes ?? NOTIFY_DEDUPE_EXEMPT_CODES)
  const now = options.now ?? (() => Date.now())
  const last = new Map<string, { at: number; message: string }>()

  return {
    shouldNotify(input) {
      if (windowMs <= 0) return true
      if (exemptCodes.has(input.code)) return true

      const at = now()
      const key = dedupeKey(input)
      const previous = last.get(key)

      if (previous && previous.message === input.message && at - previous.at < windowMs) {
        return false
      }

      last.set(key, { at, message: input.message })
      return true
    },

    reset() {
      last.clear()
    },
  }
}
