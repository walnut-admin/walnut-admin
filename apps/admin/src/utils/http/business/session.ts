import type {
  SessionCredentials,
  SessionEndReason,
  SessionPort,
  SessionSnapshot,
} from '@walnut/request/types'
import { AppCoreFn1 } from '@/core'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { getAdminAuthClient } from './auth-client'
import { clearAdminSessionKeyAfterSessionEnd, readCurrentSessionKeySid } from './session-key'

/**
 * admin `SessionPort`：由 `@walnut/auth-sdk` 会话状态机驱动（薄适配）。`refresh` 的 `afterCommit` 把
 * `AppCoreFn1()` 挂在单飞 flight 内（并发刷新只跑一次）；`clearSession` 先 SDK 清本地再走旧 `Signout(false)`
 * 收尾；`ensureSignMaterial(false)` 只读 AES key（防自等待死锁），force 才走 SDK 协调器 → `SingletonPromiseSign()`。
 * 旧 `refreshQueue` / 手写 version / rotate 重试已删；回滚 = revert 本次提交（无 wire / DB 变更）。
 */
export function createAdminSessionPort(): SessionPort {
  return {
    getSnapshot(): SessionSnapshot {
      return getAdminAuthClient().getSnapshot()
    },

    getCredentials(): SessionCredentials {
      const credentials = getAdminAuthClient().getCredentials()
      return {
        accessToken: credentials.accessToken,
        // cookie RT（RT_JTI）不经 JS；记录里恒为空串。
        refreshToken: credentials.refreshToken,
        deviceId: credentials.deviceId === '' ? null : credentials.deviceId,
        version: credentials.version,
      }
    },

    async refresh(): Promise<unknown> {
      return getAdminAuthClient().refresh({
        // 认证 / 授权分离：拿到新 AT 后重拉权限（admin 特有 post-refresh 副作用，单飞内只跑一次）。
        afterCommit: async () => {
          await AppCoreFn1()
        },
      })
    },

    async ensureSignMaterial(force = false): Promise<unknown> {
      if (!force) return useAppStoreSecurity().getSignAesSecretKey || null
      const material = await getAdminAuthClient().ensureSignMaterial(true)
      return material.value ?? null
    },

    async invalidateSignMaterial(): Promise<void> {
      await getAdminAuthClient().invalidateSignMaterial()
    },

    async clearSession(reason?: SessionEndReason): Promise<void> {
      // Sign v3：40127 非 rotation 终态 / 会话结束时清本地 P-256（不 revoke：服务端已撤销或登出链负责）。
      const sessionKeySid = readCurrentSessionKeySid()
      await getAdminAuthClient().clearSession(reason)
      await clearAdminSessionKeyAfterSessionEnd(sessionKeySid)
      await useAppStoreUserAuth().Signout(false)
    },

    subscribe(listener) {
      return getAdminAuthClient().subscribe(listener)
    },
  }
}
