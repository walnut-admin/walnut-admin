import type { StoredAuthSession } from './session'
import type { KeyValueStorage } from './storage'
import { decodeAccessTokenPayload } from './jwt'
import { createBrowserStorage } from './storage'

/**
 * 客户端 MFA step-up 完成标记（F3-R）：AT 的 `mfaVerified` 是设备信任语义，`trusted=false` 的
 * TOTP 验证成功后轮换 AT 仍为 false（服务端靠 sid 级 verified 缓存放行），守卫不能据此把已测
 * 会话踢回登录。标记只存非凭据 `sid` + 验证后 AT 的 `exp`（对齐 verified 缓存 TTL）；verify 成功
 * 写入，同 sid refresh/冷启动命中；过期或 signout/新登录清除后 fail-closed。
 */
export const MFA_STEP_UP_STORAGE_KEY = 'WALNUT_MOBILE_APP_MFA_STEP_UP'

export interface MfaStepUpRecord {
  sid: string
  /** 该次验证轮换出的 AT 的 exp（毫秒时间戳）；服务端 verified 缓存 TTL 与之对齐 */
  expiresAt: number
}

function readRecord(storage: KeyValueStorage): MfaStepUpRecord | null {
  const raw = storage.getItem(MFA_STEP_UP_STORAGE_KEY)
  if (!raw) return null

  try {
    const parsed = JSON.parse(raw) as Partial<MfaStepUpRecord>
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

export function createMfaStepUpTracker(storage: KeyValueStorage) {
  return {
    /** 验证成功后调用：记录本次会话 sid 与轮换 AT 的 exp；AT 无 sid/exp 时不写（fail-closed）。 */
    markVerified(session: StoredAuthSession | null | undefined): boolean {
      if (session === null || session === undefined) return false
      const payload = decodeAccessTokenPayload(session.accessToken)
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

      storage.setItem(
        MFA_STEP_UP_STORAGE_KEY,
        JSON.stringify({ sid, expiresAt: exp * 1000 } satisfies MfaStepUpRecord),
      )
      return true
    },

    /** 当前会话是否已在本地记录完成 step-up（sid 匹配且未过期）。 */
    isVerified(session: StoredAuthSession | null | undefined, now = Date.now()): boolean {
      if (session === null || session === undefined) return false
      const sid = decodeAccessTokenPayload(session.accessToken)?.sid
      if (typeof sid !== 'string' || sid === '') return false

      const record = readRecord(storage)
      if (record === null || record.sid !== sid) return false
      return now < record.expiresAt
    },

    clear(): void {
      storage.removeItem(MFA_STEP_UP_STORAGE_KEY)
    },
  }
}

/** 应用单例：localStorage 持久化（写失败退化为内存态，见 storage.ts）。 */
export const mfaStepUpTracker = createMfaStepUpTracker(createBrowserStorage())
