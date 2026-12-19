import type { SessionCredentials, SessionPort, SessionSnapshot } from '@walnut/request/types'
import { SingletonPromise } from '@walnut/client/queue'
import { ClientType } from '@walnut/contract'
import { isBusinessRequestError } from '@walnut/request/errors'
import { AppCoreFn1 } from '@/core'
import { useAppStoreGeoIP } from '@/store/modules/app/app-geo-ip'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { SingletonPromiseSign } from '../interceptors/response/sign'

/**
 * admin 首版 SessionPort：桥接旧 store（user-auth / app-security / app-geo-ip）。
 * refresh：进程内单飞 + Web Locks 跨标签串行 + 40102-rotate 宽限期重试一次（仍失败原样抛，
 * 由业务层按 refresh-race 不清态处理）；ensureSignMaterial(force)：普通请求只读当前 AES key，
 * 40112/40113 自愈传 force=true 重新签发；clearSession 只本地清理 + 导航（Signout(false)）。
 * revoke 由业务层 endSession 注入；version 用「AT 变化即自增」近似（auth-sdk 落地后替换）。
 */
let sessionVersion = 0
let versionedToken: string | null = null
function versionFor(accessToken: string): number {
  if (accessToken !== versionedToken) {
    versionedToken = accessToken
    sessionVersion += 1
  }
  return sessionVersion
}

function readAccessToken(): string {
  try {
    return useAppStoreUserAuth().getAccessToken ?? ''
  } catch {
    return ''
  }
}

function rotateRace(error: unknown): boolean {
  return (
    isBusinessRequestError(error) && error.code === 40102 && error.meta?.revokeReason === 'rotate'
  )
}

interface WebLocksLike {
  request: <T>(name: string, callback: () => Promise<T>) => Promise<T>
}

/** 跨标签刷新锁：可用则串行，不可用（旧浏览器 / jsdom）退回进程内单飞。 */
function withCrossTabRefreshLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: WebLocksLike } }).navigator?.locks
  if (!locks || typeof locks.request !== 'function') return task()
  return locks.request('walnut-admin:refresh', task)
}

const ROTATE_RETRY_DELAY_MS = 60
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 刷新单飞（进程内）：与旧 `SinglePromiseRefreshToken` 同语义（`GetNewATWithRT` + `AppCoreFn1` 只跑一次）。 */
const refreshQueue = new SingletonPromise<unknown>()

async function performRefresh(): Promise<unknown> {
  const userStoreAuth = useAppStoreUserAuth()
  const newAccessToken = await userStoreAuth.GetNewATWithRT()
  // Authentication / Authorization 分离：拿到新 AT 后重新拉权限（admin 特有 post-refresh 副作用）。
  await AppCoreFn1()
  return newAccessToken
}

export function createAdminSessionPort(): SessionPort {
  return {
    getSnapshot(): SessionSnapshot {
      const accessToken = readAccessToken()
      const profileStore = useAppStoreUserProfile()
      const geoStore = useAppStoreGeoIP()
      return {
        status: accessToken !== '' ? 'authenticated' : 'anonymous',
        version: versionFor(accessToken),
        session:
          accessToken === ''
            ? null
            : {
                userName: profileStore.getUserName ?? '',
                userId: profileStore.getUserId ?? null,
                realm: null,
                clientType: ClientType.ADMIN_WEB,
                sid: null,
                mfaVerified: false,
              },
        deviceId: geoStore.getDeviceId ?? null,
        signMaterialExpiresAt: null,
        storageDegraded: false,
      }
    },

    getCredentials(): SessionCredentials {
      const accessToken = readAccessToken()
      return {
        accessToken,
        // admin 的 RT 走 HttpOnly cookie（RT_JTI），不经业务层；这里只作形状占位。
        refreshToken: '',
        deviceId: null,
        version: versionFor(accessToken),
      }
    },

    refresh() {
      // 进程内单飞（SingletonPromise）+ 跨标签串行（Web Locks）；40102-rotate 宽限期重试一次。
      return refreshQueue.run(() =>
        withCrossTabRefreshLock(async () => {
          try {
            return await performRefresh()
          } catch (error) {
            if (!rotateRace(error)) throw error
            // 服务端宽限期：另一个标签页正在轮换 RT；稍等后重试一次（仅一次）。
            await delay(ROTATE_RETRY_DELAY_MS)
            return await performRefresh()
          }
        }),
      )
    },

    async ensureSignMaterial(force = false): Promise<unknown> {
      const security = useAppStoreSecurity()
      // 普通请求只读当前 AES key（签名器直接读 store），绝不重取 `/security/sign/aes-key`；
      // 否则该请求的 prepare 会再次进这里并命中同一个 in-flight SingletonPromise → 自等待死锁。
      if (!force) return security.getSignAesSecretKey || null
      return await SingletonPromiseSign()
    },

    async invalidateSignMaterial(): Promise<void> {
      useAppStoreSecurity().clearSignAesKey()
    },

    async clearSession(): Promise<void> {
      await useAppStoreUserAuth().Signout(false)
    },
  }
}
