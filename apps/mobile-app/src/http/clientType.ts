import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { AuthRoutes, ClientType, Realm } from '@walnut/contract'
import { ADMIN_MOBILE_SIGN_UA, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'

/**
 * 移动壳的构建形态（build-time 固定，运行期不可改）。
 *
 * admin-mobile = 管理员 APP（admin realm，OTP+MFA+QR 确认端）；app = C 端（app realm，OTP/B4 密码）。
 * 由 VITE_MOBILE_APP_TARGET 决定（缺省 app）；非法值直接抛错，绝不静默串端。
 *
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.1/§5.3
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §2.1
 */
export const MOBILE_APP_TARGETS = ['admin-mobile', 'app'] as const

export type MobileAppTarget = (typeof MOBILE_APP_TARGETS)[number]

export interface MobileAppTargetConfig {
  readonly target: MobileAppTarget
  /** 每笔请求固定写入的 `x-client-type`（服务端据此推导 realm / 策略 / 审计） */
  readonly clientType: IWalnutAdminClientType
  readonly realm: IWalnutAdminRealm
  /** native 签名原文的固定 UA 段（与服务端 SignGuard 的通道一一对应） */
  readonly signUa: string
  /** 对外展示名（登录页 / 诊断） */
  readonly label: string
  /** 该形态是否允许 MFA(TOTP)：只有 admin realm 的 admin-mobile 有通道 */
  readonly allowsMfa: boolean
  /** 密码登录是否已可用（B4 前为 false，登录页只留禁用 tab） */
  readonly allowsPasswordLogin: boolean
  /** 该形态是否开放 QR 扫码确认（M2）：只有 admin-mobile 是 admin-web 的确认端 */
  readonly allowsQrConfirm: boolean
}

const TARGET_CONFIGS: Record<MobileAppTarget, MobileAppTargetConfig> = {
  'admin-mobile': Object.freeze({
    target: 'admin-mobile',
    clientType: ClientType.ADMIN_MOBILE,
    realm: Realm.ADMIN,
    signUa: ADMIN_MOBILE_SIGN_UA,
    label: '管理员 App',
    allowsMfa: true,
    // admin-mobile 的 OPAQUE 是可选路径（M1 只做 OTP）；密码 tab 留给后续批次。
    allowsPasswordLogin: false,
    // M2：admin-mobile 是 admin-web 扫码登录的确认端。
    allowsQrConfirm: true,
  }),
  app: Object.freeze({
    target: 'app',
    clientType: ClientType.MOBILE_APP,
    realm: Realm.APP,
    signUa: MINIAPP_SIGN_UA,
    label: '用户 App',
    allowsMfa: false,
    // B4 的 /auth/app/password/* 落地且服务端 sign 通道就绪后再打开。
    allowsPasswordLogin: false,
    // app realm 不参与扫码确认（跨 realm 明确不支持）。
    allowsQrConfirm: false,
  }),
}

/**
 * 把构建期 env 值解析成目标形态。undefined / 空串 → 默认 `app`；
 * 其它未知值直接抛（构建失败好过串端）。
 */
export function resolveMobileAppTarget(raw: unknown): MobileAppTarget {
  if (raw === undefined || raw === null || raw === '') {
    return 'app'
  }

  if (typeof raw === 'string' && (MOBILE_APP_TARGETS as readonly string[]).includes(raw)) {
    return raw as MobileAppTarget
  }

  throw new Error(
    `[mobile-app] invalid VITE_MOBILE_APP_TARGET=${String(raw)}; expected one of ${MOBILE_APP_TARGETS.join(
      ' | ',
    )}`,
  )
}

/** 构建期目标（模块求值时固定一次；没有任何 setter）。 */
export const MOBILE_APP_TARGET: MobileAppTarget = resolveMobileAppTarget(
  import.meta.env?.VITE_MOBILE_APP_TARGET,
)

/** 当前构建的目标配置（冻结对象；运行期只读）。 */
export const MOBILE_APP_TARGET_CONFIG: MobileAppTargetConfig = TARGET_CONFIGS[MOBILE_APP_TARGET]

export function getMobileAppTargetConfig(target: MobileAppTarget): MobileAppTargetConfig {
  return TARGET_CONFIGS[target]
}

export function isAdminMobileTarget(target: MobileAppTarget = MOBILE_APP_TARGET): boolean {
  return target === 'admin-mobile'
}

/** 目标形态禁止访问的路由（前缀按路径段匹配，避免 `/auth/app` 误伤 `/auth/apple`）。 */
const FORBIDDEN_PREFIXES: Record<MobileAppTarget, readonly string[]> = {
  'admin-mobile': Object.freeze([
    // app realm 的自助入口（密码 / 能力探测之外都属于 C 端）
    AuthRoutes.APP,
    // 微信 legacy 端点只给 miniapp
    AuthRoutes.WECHAT,
    // app realm 的 OPAQUE 自助入口
    AuthRoutes.OPAQUE_USER,
    // 浏览器 OAuth 端点只对 admin-web / admin-desktop 开放
    AuthRoutes.GOOGLE,
    '/auth/oauth',
  ]),
  app: Object.freeze([
    // admin realm 的 QR 扫码确认端点（admin-mobile 专属）
    AuthRoutes.QR,
    // admin realm 的 MFA / TOTP 自助端点
    AuthRoutes.MFA,
    '/system/user/mfa',
    // 管理员口令通道
    AuthRoutes.OPAQUE_ADMIN,
    // 浏览器 OAuth 端点只对 admin-web / admin-desktop 开放
    AuthRoutes.GOOGLE,
    '/auth/oauth',
    // 微信 legacy 端点只给 miniapp
    AuthRoutes.WECHAT,
  ]),
}

function matchesPathPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

export class MobileTargetEndpointError extends Error {
  readonly path: string
  readonly target: MobileAppTarget

  constructor(target: MobileAppTarget, path: string) {
    super(
      `[mobile-app] ${target} build must not call ${path}: target/clientType is fixed at build time`,
    )
    this.name = 'MobileTargetEndpointError'
    this.target = target
    this.path = path
  }
}

/**
 * 目标与端点的静态约束：admin-mobile 不得调用 app realm 自助端点；app 不得调用
 * admin realm 的 MFA/OPAQUE 端点。**不给调用方传 header 的逃生口**。
 */
export function assertTargetAllowsRequest(
  target: MobileAppTarget,
  path: string,
  forbidden: readonly string[] = FORBIDDEN_PREFIXES[target],
): void {
  if (!path.startsWith('/')) {
    throw new MobileTargetEndpointError(target, path)
  }

  if (forbidden.some((prefix) => matchesPathPrefix(path, prefix))) {
    throw new MobileTargetEndpointError(target, path)
  }
}
