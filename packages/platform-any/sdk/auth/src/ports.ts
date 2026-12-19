import type { AuthResponsePayload, AuthSessionRecord, SignMaterial } from './types'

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
   * `signal` 可选：SDK 的 `refresh({ timeoutMs, signal })` 会在超时 / 外部取消时 abort；
   * 未实现 signal 的 transport 仍会被 SDK 的 Promise race 及时释放单飞 / 锁。
   */
  issueRefresh: (input: {
    refreshToken: string
    signal?: AbortSignal
  }) => Promise<AuthResponsePayload>
}

/** 跨实例刷新锁：Web 用 Web Locks；native 注入 no-op（单实例本身已单飞）。 */
export interface RefreshLockPort {
  runExclusive: <T>(task: () => Promise<T>) => Promise<T>
}

/**
 * 跨实例刷新结果共享（多标签 Web 去重）：Web Locks 只负责串行，等待锁的第二个实例
 * 在锁内读共享结果，若同一会话已由其它实例刷新成功且 AT 可用 → 直接采用，不再二次 refresh。
 * - 仅用于 cookie RT 的共享载体（admin 多标签）；native 单实例不注入。
 * - 实现必须同源、内存级（BroadcastChannel / 同源事件），**不得持久化 AT**。
 * - SDK 只在注入 `lock` 时读取共享结果；读到的记录还要通过客户端类型 + 同一会话（sid/userId）
 *   + AT 未过期校验才会采用。
 */
export interface RefreshSharePort {
  /**
   * 可选同步预检：返回当前缓存的共享结果（没有 → null）。SDK 在非空时才 `await readLatest()`，
   * 避免「本标签页还没见过任何共享结果」时给每次刷新增加异步等待（admin 多标签用缓存即可）。
   * 未实现 peek 的端口每次都会走 readLatest。
   */
  peek?: () => AuthSessionRecord | null
  /** 锁内读取其它实例最近一次 refresh 成功提交的会话记录；无 / 不可用 → null。 */
  readLatest: () => Promise<AuthSessionRecord | null> | AuthSessionRecord | null
  /** 本次 refresh 成功提交后发布（同源通道；不得落盘）。 */
  publish: (record: AuthSessionRecord) => void | Promise<void>
  /** 登录 / 轮换 / 清理时丢弃已缓存的共享结果（可选，best-effort）。 */
  clear?: () => void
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
