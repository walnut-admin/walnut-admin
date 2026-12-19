import type { IWalnutAdminClientType, IWalnutAdminRealm, LocaleType } from '@walnut/contract'
import type { IOtpType } from '@walnut/contract/identity'
import type { EntityManager } from 'typeorm'
import { WalnutAdminSocketEvents } from '@walnut/contract/socket'

/**
 * 身份内核的依赖反转端口。背景：user / user_identity / user_oauth / user_mfa / user_device / user_lock /
 * user_preference 七个身份栈模块原先直接 import auth（OTP / MFA post-verification /
 * signout）、app（在线监控 / socket / device 注册表）与 system（data-scope）的
 * 具体服务 —— 这正是 auth ↔ system 的最大一条环。本批把「内核需要的少量能力」
 * 收成窄接口；绑定跟随实现所在层 —— 多数落在 `libs/auth` / `libs/system` /
 * `libs/app-domain` 各自的 @Global 模块，仅 socket 通知（USER_NOTIFIER）依赖
 * app 专属能力而留在 app 的 `AppMonitorUserSharedModule`。依赖方向因此收敛为
 * 「上层 lib / app → identity 内核」单向。绑定缺失 = 启动期 DI 报错（必需注入），不会退化成静默跳过。
 */

// ─── OTP（auth/modules/otp/shared/otp.shared.service）───────────────────────────

/**
 * OTP 通道类型（原 auth otp.const 的 IOtpType；起真源在 `@walnut/contract/identity`，
 * 本文件与 auth 侧都只是 re-export / 引用，不再持有第二份字面量联合）。
 */
export type { IOtpType } from '@walnut/contract/identity'

export const WALNUT_ADMIN_IDENTITY_OTP_SERVICE = Symbol('WALNUT_ADMIN_IDENTITY_OTP_SERVICE')

/** 身份自助发码的服务端上下文（限流 / 审计输入；realm 仅作元数据，不参与放行判定） */
export interface IIdentityOtpSendContext {
  ip?: string
  deviceId?: string
  realm?: IWalnutAdminRealm
}

export interface IIdentityOtpService {
  sendVerifyCode: (
    type: IOtpType,
    identifier: string,
    language: LocaleType,
    userId?: string,
    /** 验证码用途（默认 login；身份绑定传 identity:<purpose>） */
    purpose?: string,
  ) => Promise<boolean>
  verifyCode: (
    type: IOtpType,
    identifier: string,
    code: string,
    userId?: string,
    purpose?: string,
  ) => Promise<boolean>
  /**
   * 身份自助发码前的完整闸门：通道 sendEnable 开关 + 多维防滥用
   * （冷却 / 标识 / IP / 设备）+ 通道日预算。供 check / send-code 在
   * 判断目标是否存在之前统一调用，保证「已存在 / 未绑定」响应与限流行为同形。
   */
  assertIdentitySendAllowed: (
    type: IOtpType,
    identifier: string,
    context?: IIdentityOtpSendContext,
  ) => Promise<void>
}

// ─── MFA 验证后置动作（auth/modules/mfa/mfa.post.service）───────────────────────

export interface IIdentityMfaPostVerificationResult {
  accessToken: string
  jti: string
  /** RT 行的 client_type（服务端权威值）—— controller 据此决定响应体是否回 jti */
  clientType: IWalnutAdminClientType
}

export const WALNUT_ADMIN_IDENTITY_MFA_POST_VERIFICATION = Symbol(
  'WALNUT_ADMIN_IDENTITY_MFA_POST_VERIFICATION',
)

/**
 * 第二因子验证所用因子（与 observability `AUTH_MFA_VERIFY_FACTORS` 同值集）。
 * 只作审计 / 指标标签，**不参与任何放行判定**；`unknown` 仅用于无法判定因子的旧票据。
 */
export type IIdentityMfaVerificationFactor = 'totp' | 'webauthn' | 'backup_code' | 'unknown'

export interface IIdentityMfaPostVerification {
  handlePostVerification: (
    trusted: boolean,
    jti: string,
    sessionId: string,
    userId: string,
    deviceId: string,
    em?: EntityManager,
    /** 本次通过的第二因子（审计 mfa_verify.factor）；缺省表示调用方未提供 */
    factor?: IIdentityMfaVerificationFactor,
  ) => Promise<IIdentityMfaPostVerificationResult>
}

// ─── MFA 首次绑定 / 换绑的再认证证明（auth/modules/password/auth-password.service）──

/**
 * MFA 因子变更（首次绑定 / 换绑）的**再认证证明**端口。
 *
 * 判据来自 Auth 内核审计（MFA 再认证）：只拿第一因子 AT 的调用者不得自绑第二因子。
 * ticket 由 auth 的 `reauth/start|finish`（旧口令）或 `reauth/otp/send|verify`
 * 签发，绑定 userId + deviceId + AT 的 sid；`assert` 只验不消费（start 腿，
 * 客户端可以重试同一条证明），`consume` 原子消费（finish 腿，一枚票只完成一次绑定）。
 * 两个方法失败都抛 40103（auth 侧统一口径，不在 identity 里区分票据状态）。
 */
export const WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF = Symbol(
  'WALNUT_ADMIN_IDENTITY_MFA_ENROLL_PROOF',
)

export interface IIdentityMfaEnrollProof {
  assertEnrollTicket: (
    userId: string,
    deviceId: string,
    sessionId: string,
    token: string,
  ) => Promise<void>
  consumeEnrollTicket: (
    userId: string,
    deviceId: string,
    sessionId: string,
    token: string,
  ) => Promise<void>
}

// ─── 设备踢下线（auth/modules/signout/signout.service 的 user-kick-other 分支）────

/** user_device.forceQuit 只走 user-kick-other 一种触发因，按窄形状收口 */
export interface IIdentitySignoutPayload {
  trigger: 'user-kick-other'
  deviceId: string
  fingerprint: string
  isOnline: boolean
}

export const WALNUT_ADMIN_IDENTITY_SIGNOUT_SERVICE = Symbol('WALNUT_ADMIN_IDENTITY_SIGNOUT_SERVICE')

export interface IIdentitySignoutService {
  doSignout: (userId: string, payload: IIdentitySignoutPayload, em?: EntityManager) => Promise<void>
}

// ─── 数据权限缓存失效（system/data-scope/data-scope.service）────────────────────

export const WALNUT_ADMIN_IDENTITY_DATA_SCOPE_INVALIDATOR = Symbol(
  'WALNUT_ADMIN_IDENTITY_DATA_SCOPE_INVALIDATOR',
)

export interface IIdentityDataScopeInvalidator {
  invalidateForUser: (userId: string) => Promise<void>
}

// ─── 高角色目标保护（system/data-scope/data-scope.service）──────────────────────

/**
 * 身份写路径的「按 id 操作用户」目标保护端口。
 *
 * `SysUserCrudService.update` 需要知道「目标用户是否绑定 root/developer 或就是
 * safe user id」，但 identity 不能反向 import system。判定实现（含目标角色查询）
 * 收口在 `DataScopeService.assertTargetUserProtected`，本端口只暴露窄方法。
 * 绑定缺失 = 启动期 DI 报错（与 DATA_SCOPE_INVALIDATOR 同款，不退化成静默跳过）。
 */
export const WALNUT_ADMIN_IDENTITY_TARGET_USER_GUARD = Symbol(
  'WALNUT_ADMIN_IDENTITY_TARGET_USER_GUARD',
)

export interface IIdentityTargetUserGuard {
  assertTargetUserProtected: (
    actorUserId: string,
    targetUserId: string,
    em?: EntityManager,
  ) => Promise<void>
}

// ─── 在线监控仓储（app/monitor/user/repo/user.repo.service）─────────────────────

/** user_device 只读这几列（visitorId / auth / left / lastActiveAt），按窄形状收口；visitor_id 可空（设备画像，非唯一） */
export interface IIdentityMonitorUserRow {
  visitorId: string | null
  auth: boolean
  left: boolean
  lastActiveAt: Date
}

/** 在线监控批量读的窄行（设备活性 cron 只判「有没有活跃行 + 最后活跃时间」） */
export interface IIdentityMonitorDeviceActivityRow {
  deviceId: string
  lastActiveAt: Date | null
}

export const WALNUT_ADMIN_IDENTITY_MONITOR_REPOSITORY = Symbol(
  'WALNUT_ADMIN_IDENTITY_MONITOR_REPOSITORY',
)

export interface IIdentityMonitorRepository {
  findFirstByDeviceId: (
    deviceId: string,
    em?: EntityManager,
  ) => Promise<IIdentityMonitorUserRow | null>
  /**
   * 按设备**批量**取 monitor 行（用户设备列表）。
   * 旧实现逐设备 `findFirstByDeviceId`：app_monitor_user 在 RLS 表清单里，无 em 时
   * 每条自带一层 system 事务，N 台设备 = N 层事务；批量后固定 1 条 IN 读。
   * 语义与逐条版一致：不筛 left（对齐 `findOne` 任取一行）；同一 deviceId 多行由
   * 实现按「先到先得」收敛；缺行不进 Map（调用方按 null 收敛）。
   */
  findFirstByDeviceIds: (
    deviceIds: string[],
    em?: EntityManager,
  ) => Promise<Map<string, IIdentityMonitorUserRow>>
  findByUserIdAndDeviceId: (
    userId: string,
    deviceId: string,
    em?: EntityManager,
  ) => Promise<IIdentityMonitorUserRow | null>
  /**
   * 设备活性 cron：批量取「未离开」监控行的最后活跃时间。
   * 为什么必须批量：逐设备 `findOne` 在 RLS 表上每条都要单独开一层 system 事务
   * （BEGIN / set_config / SELECT / COMMIT），N 台设备 = N 层事务；批量后固定 1 条。
   * 同一 deviceId 多行（state 按 deviceId upsert，正常不会发生）由调用方按「先到先得」
   * 收敛 —— 对齐 `findOne` 不带 order 的任取语义。
   */
  findActiveByDeviceIds: (deviceIds: string[]) => Promise<IIdentityMonitorDeviceActivityRow[]>
  /**
   * 按设备批量删在线监控行：留存清理与设备行删除同事务（monitor 无 FK，
   * 避免残留无主的在线行）；设备活性 cron 也走这里。
   * 传 `em` 走 system 事务 —— 非 system 通道的 DELETE 会被 RLS 过滤成 0。
   */
  deleteByDeviceIds: (deviceIds: string[], em?: EntityManager) => Promise<number>
}

// ─── 在线监控 socket 通知（app/monitor/user/shared/user.shared.service）─────────

/**
 * user_lock 只发 lock / unlock 两个事件 —— 事件名真源在 `@walnut/contract/socket`
 * （去重：此前这里与 contract 各有一份字面量联合）。
 */
export type IIdentitySocketEvent =
  | typeof WalnutAdminSocketEvents.LOCK
  | typeof WalnutAdminSocketEvents.UNLOCK

export const WALNUT_ADMIN_IDENTITY_USER_NOTIFIER = Symbol('WALNUT_ADMIN_IDENTITY_USER_NOTIFIER')

export interface IIdentityUserNotifier {
  sendSocketEventToUserAllMonitors: (
    userId: string,
    event: IIdentitySocketEvent,
    data?: object,
  ) => Promise<void>
  sendSocketEventToUserDevice: (
    userId: string,
    fingerprint: string,
    event: IIdentitySocketEvent,
  ) => void
}

// ─── 设备注册表（system/device 的 repo + shared service）────────────────────────

/** user_device / cron 只读这几列 */
export interface IIdentityDeviceRow {
  deviceId: string
  deviceName?: string | null
  deviceInfo?: { type?: unknown } | null
  locationInfo?: { country?: unknown; region?: unknown; city?: unknown } | null
}

export const WALNUT_ADMIN_IDENTITY_DEVICE_SERVICE = Symbol('WALNUT_ADMIN_IDENTITY_DEVICE_SERVICE')

export interface IIdentityDeviceService {
  findDeviceByDeviceId: (deviceId: string, em?: EntityManager) => Promise<IIdentityDeviceRow | null>
  /**
   * 按设备**批量**取设备行（用户设备列表）。
   * 旧实现逐设备 `findDeviceByDeviceId`（N 条点查）；批量后固定 1 条 `IN` 读。
   * 语义与逐条版一致：缺行不进 Map（调用方按 null 收敛）；重复 id 收敛为一条。
   */
  findDeviceByDeviceIds: (
    deviceIds: string[],
    em?: EntityManager,
  ) => Promise<Map<string, IIdentityDeviceRow>>
  getDeviceNameByDeviceId: (deviceId: string, em?: EntityManager) => Promise<string>
  getAllActiveDevices: () => Promise<IIdentityDeviceRow[]>
  /**
   * 批量把「没有真实浏览器活动」的设备行标记为 stale（**不再物理删行**）。
   * 行保留 ⇒ cookie 还在的浏览器不会退化成 40605 死胡同，banned / locked 也不会被抹掉。
   * 为什么是批量：设备活性 cron 原先逐设备 findOne + save（+ 逐设备缓存双写），
   * 语句数随设备数线性增长；批量腿按 `device_id IN (...)` 一次落库。
   * @returns 实际被标记的行数（无行/并发删掉的不计数）
   */
  markDeviceStaleByIds: (deviceIds: string[]) => Promise<number>
  updateDeviceActive: (deviceId: string, active: boolean, em?: EntityManager) => Promise<boolean>
  /**
   * 批量启用/停用设备（设备活性 cron）。
   * @returns 实际更新行数
   */
  updateDeviceActiveByIds: (deviceIds: string[], active: boolean) => Promise<number>
}
