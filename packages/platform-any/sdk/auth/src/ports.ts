import type {
  AuthResponsePayload,
  AuthSessionRecord,
  SessionEndReason,
  SignMaterial,
} from './types'

/** 注入时钟（毫秒）；默认 `Date.now`。 */
export interface ClockPort {
  now: () => number
}

/**
 * 会话记录存储端口（会话级，不是通用 KV）：adapter 用它桥接各端已有 store，
 * 保留原有 key / 加密 / 内存兜底 / flush 语义（core 不硬编码任何 storage key）。
 *
 * `writeSession` 只写会话记录，不负责清理 signMaterial / step-up（由 AuthClient 编排）。
 */
export interface SessionPersistencePort {
  readSession: () => AuthSessionRecord | null
  writeSession: (record: AuthSessionRecord) => void | Promise<void>
  clearSession: () => void | Promise<void>
  /** 等待存储异步写队列落盘（Keystore / wx 加密）；同步实现可省略。 */
  flush?: () => Promise<void>
  /** 设备身份（只读；会话清理不清它）。 */
  getDeviceId?: () => string | null
  /** 存储是否降级（仅观测，不参与安全判定）。 */
  isDegraded?: () => boolean
}

/** 通用字符串 KV（step-up 标记等非凭据小状态）。 */
export interface AuthStoragePort {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void | boolean
  removeItem: (key: string) => void
}

/** 刷新传输端口：adapter 用 bare 通道发 `/auth/refresh`（绕过业务拦截器 / 自动重试 / 签名）。 */
export interface RefreshTransportPort {
  /**
   * `refreshToken` 仅用于 body RT 的端（native）；浏览器 cookie RT 的端（admin）可为空串，
   * 由 adapter 的 bare 传输自行携带 cookie。
   */
  issueRefresh: (input: { refreshToken: string }) => Promise<AuthResponsePayload>
}

/** 跨实例刷新锁：Web 用 Web Locks；native 注入 no-op（单实例本身已单飞）。 */
export interface RefreshLockPort {
  runExclusive: <T>(task: () => Promise<T>) => Promise<T>
}

/** 无锁实现（native / 单实例）。 */
export function createNoopLock(): RefreshLockPort {
  return {
    runExclusive: <T>(task: () => Promise<T>) => task(),
  }
}

/**
 * 签名材料 provider（native signKey；admin 的 AES 材料可作 opaque 材料接入，首期不接）。
 * `issue` / `persist` / `clear` 的 HTTP、加密、落盘细节都在 adapter；40122 等错误原样抛出。
 */
export interface SignMaterialProvider<TMaterial extends SignMaterial = SignMaterial> {
  read: () => TMaterial | null
  /** 可选：自定义可用性判定；缺省按 `expiresAt > now + skewMs`（无 expiresAt 视为可用）。 */
  isUsable?: (material: TMaterial, now: number, skewMs: number) => boolean
  issue: (input: { force: boolean }) => Promise<TMaterial>
  /** 落盘（含 adapter 自己的 flush）；失败语义由 adapter 定义，SDK 不吞错。 */
  persist: (material: TMaterial) => void | Promise<void>
  clear: () => void | Promise<void>
}

/** 刷新失败时由端适配器注入的清理策略（错误码分类归业务层 / adapter，SDK 不内置错误表）。 */
export type RefreshFailureClassifier = (
  error: unknown,
  context: { clearOnFailure: boolean },
) => SessionEndReason | null

/** 判断 40102 + `meta.revokeReason === 'rotate'` 的并发刷新墓碑（默认实现）。 */
export function isRotateRaceError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false
  const candidate = error as { code?: unknown; meta?: { revokeReason?: unknown } }
  return candidate.code === 40102 && candidate.meta?.revokeReason === 'rotate'
}
