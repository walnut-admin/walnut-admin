import type { SecureStorageMode, SecureStorageStatus } from '@/session/secure-storage'
import { createSecureSessionStorage } from '@/session/secure-storage'
import { createSessionStore } from '@/session/session'
import {
  createMobileAccountLockedEffect,
  createMobileSignRecoveryEffect,
  createMobileStepUpPort,
} from './business/flows'
import { createCapSolver } from './cap'
import { createFetchHttpClient } from './fetch-client'

/**
 * app 级 HTTP / 会话单例。
 *
 * 所有 API 模块与页面共享同一个 store：登录页写入的 AT/RT/sessionKey 必须被后续请求
 * 立即看到；登录页只导入 device / OTP API，不直接持有 token。
 *
 * 存储：原生端 AES-256-GCM（Android Keystore），web 开发态显式降级 localStorage，
 * 生产 web 只保留内存态。`main.ts` 必须在 mount 前 await `sessionStorageReady`。
 */
export const secureSessionStorage = createSecureSessionStorage()

export const sessionStorageReady = secureSessionStorage.ready

export const getSessionStorageStatus = (): SecureStorageStatus => secureSessionStorage.status()

export const getSessionStorageMode = (): SecureStorageMode => secureSessionStorage.mode()

export const subscribeSessionStorageStatus = (listener: () => void): (() => void) =>
  secureSessionStorage.subscribe(listener)

export const flushSessionStorage = (): Promise<void> => secureSessionStorage.flush()

export const sessionStore = createSessionStore(secureSessionStorage)

const apiBaseURL = import.meta.env.VITE_API_BASE_URL ?? ''

export const capSolver = createCapSolver({ baseURL: apiBaseURL })

export const http = createFetchHttpClient({
  baseURL: apiBaseURL,
  sessionStore,
  capSolver,
  // Sign v3 pure-js 私钥记录槽：同一 Android Keystore 安全存储外观（独立键，与设备 RSA 槽隔离）。
  sessionKeyStorage: secureSessionStorage,
  // 40118 → /account-locked 锁定页；40119 → /step-up 指引页（导航由 main.ts 晚绑定 router）。
  onAccountLocked: createMobileAccountLockedEffect(),
  stepUp: createMobileStepUpPort(),
  // R2-B：旧签名密钥丢失 + 自动 reset 被拒 → /sign-recovery 恢复页（TOTP 内联 / 重新登录）。
  onSignRecoveryRequired: createMobileSignRecoveryEffect(),
  // 终态清会话（含 Sign v3 40127 session-key-revoked / 串端 / 重复认证 / 刷新终态）→ 统一回登录页；
  // 已在登录页时不重复导航。动态 import 避免 http ↔ router 顶层循环。
  onSessionCleared: () => {
    void import('@/router')
      .then(({ router }) => {
        if (router.currentRoute.value.name !== 'login') {
          return router.replace({ name: 'login' })
        }
        return undefined
      })
      .catch(() => undefined)
  },
})
