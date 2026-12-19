import type { AuthStoragePort, ClockPort } from './ports'
import type { AuthEvent } from './types'
import { decodeJwtPayload } from './session-record'

/** 只需要 `accessToken`（sid / exp 从 AT 只解码、不验签）。 */
export interface StepUpSessionLike {
  accessToken: string
}

export interface StepUpRecord {
  sid: string
  /** 验证时刻 AT 的 exp（毫秒时间戳）；与服务端 verified 缓存 TTL 对齐。 */
  expiresAt: number
}

export interface StepUpTracker {
  /** 验证成功后调用：记录当前会话 sid 与 AT exp；AT 无 sid/exp 时不写（fail-closed）。 */
  markVerified: (session: StepUpSessionLike | null | undefined) => boolean
  /** 当前会话是否已在本地记录 step-up（sid 匹配且未过期）。 */
  isVerified: (session: StepUpSessionLike | null | undefined, now?: number) => boolean
  clear: () => void
  read: () => StepUpRecord | null
}

export interface StepUpTrackerOptions {
  storage: AuthStoragePort
  /** 存储键由 adapter 传入（core 不硬编码各端 key）。 */
  key: string
  clock?: ClockPort
  onEvent?: (event: AuthEvent) => void
}

function readRecord(storage: AuthStoragePort, key: string): StepUpRecord | null {
  const raw = storage.getItem(key)
  if (!raw) return null

  try {
    const parsed = JSON.parse(raw) as Partial<StepUpRecord>
    if (
      typeof parsed.sid !== 'string' ||
      parsed.sid === '' ||
      typeof parsed.expiresAt !== 'number' ||
      !Number.isFinite(parsed.expiresAt)
    ) {
      return null
    }
    return { sid: parsed.sid, expiresAt: parsed.expiresAt }
  } catch {
    return null
  }
}

/**
 * MFA step-up 客户端标记（非凭据：sid + exp）。仅用于路由 UX fail-closed 放行；
 * 服务端 `AUTH:MFA:VERIFIED` 缓存仍是权威。SDK 不 gate 路由、不决定跳转。
 */
export function createStepUpTracker(options: StepUpTrackerOptions): StepUpTracker {
  const { storage, key } = options
  const now = options.clock?.now ?? (() => Date.now())
  const emit = options.onEvent

  return {
    markVerified(session) {
      if (session === null || session === undefined) return false
      const payload = decodeJwtPayload(session.accessToken)
      const sid = payload?.sid
      const exp = payload?.exp
      if (
        typeof sid !== 'string' ||
        sid === '' ||
        typeof exp !== 'number' ||
        !Number.isFinite(exp)
      ) {
        return false
      }

      const expiresAt = exp * 1000
      storage.setItem(key, JSON.stringify({ sid, expiresAt } satisfies StepUpRecord))
      emit?.({ type: 'step-up:verified', expiresAt })
      return true
    },

    isVerified(session, at = now()) {
      if (session === null || session === undefined) return false
      const sid = decodeJwtPayload(session.accessToken)?.sid
      if (typeof sid !== 'string' || sid === '') return false

      const record = readRecord(storage, key)
      if (record === null || record.sid !== sid) return false
      return at < record.expiresAt
    },

    clear() {
      const had = readRecord(storage, key) !== null
      storage.removeItem(key)
      if (had) emit?.({ type: 'step-up:cleared' })
    },

    read: () => readRecord(storage, key),
  }
}
