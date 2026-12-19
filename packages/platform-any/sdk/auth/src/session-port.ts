import type { AuthClient } from './auth-client'
import type { AuthEvent, AuthSnapshot, SessionEndReason } from './types'

/**
 * `AuthSessionPort` 是 `@walnut/request` 的 `SessionPort` 的**结构镜像**（形状真源在业务层
 * `packages/business/request/src/types.ts`；SDK 不 import request，以结构兼容实现，admin 组合根编译期核对）。
 * `getCredentials()` 只暴露四字段（AT/RT/deviceId/version，不含 sessionKey），`clearSession` 只清本地。
 */
export interface AuthSessionPortCredentials {
  readonly accessToken: string
  readonly refreshToken: string
  readonly deviceId: string | null
  readonly version: number
}

export interface AuthSessionPort {
  getSnapshot: () => AuthSnapshot
  getCredentials: () => AuthSessionPortCredentials
  refresh: () => Promise<unknown>
  ensureSignMaterial: (force?: boolean) => Promise<unknown>
  invalidateSignMaterial: () => Promise<void>
  clearSession: (reason?: SessionEndReason) => Promise<void>
  subscribe?: (listener: (event: unknown) => void) => () => void
}

/** 端 adapter 需要覆盖的少量口径（例如 admin 的只读 `ensureSignMaterial(false)` / 完整登出收尾）。 */
export interface SessionPortOverrides {
  getSnapshot?: () => AuthSnapshot
  getCredentials?: () => AuthSessionPortCredentials
  refresh?: () => Promise<unknown>
  ensureSignMaterial?: (force?: boolean) => Promise<unknown>
  invalidateSignMaterial?: () => Promise<void>
  clearSession?: (reason?: SessionEndReason) => Promise<void>
  subscribe?: (listener: (event: unknown) => void) => () => void
}

/**
 * 把 `AuthClient` 映射为 request `SessionPort` 形状（默认实现；全部方法可被端 adapter 覆盖）。
 * `getCredentials()` 会裁掉 `sessionKey`（request 层不需要）。
 */
export function toSessionPort(
  client: AuthClient,
  overrides: SessionPortOverrides = {},
): AuthSessionPort {
  const credentials = (): AuthSessionPortCredentials => {
    const current = client.getCredentials()
    return {
      accessToken: current.accessToken,
      refreshToken: current.refreshToken,
      deviceId: current.deviceId === '' ? null : current.deviceId,
      version: current.version,
    }
  }

  return {
    getSnapshot: overrides.getSnapshot ?? (() => client.getSnapshot()),
    getCredentials: overrides.getCredentials ?? credentials,
    refresh: overrides.refresh ?? (() => client.refresh()),
    ensureSignMaterial:
      overrides.ensureSignMaterial ??
      ((force?: boolean) => client.ensureSignMaterial(force ?? false)),
    invalidateSignMaterial:
      overrides.invalidateSignMaterial ?? (() => client.invalidateSignMaterial()),
    clearSession:
      overrides.clearSession ?? ((reason?: SessionEndReason) => client.clearSession(reason)),
    subscribe:
      overrides.subscribe ??
      ((listener) => client.subscribe((event: AuthEvent) => listener(event))),
  }
}

/** 便于类型测试：`AuthClient` 本身也结构上是 `AuthSessionPort`（`ensureSignMaterial` 接受 boolean）。 */
export type AuthClientAsSessionPort = AuthClient extends AuthSessionPort ? true : never
