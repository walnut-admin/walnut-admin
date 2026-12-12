import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { ClientType, isBrowserClientType, Realm } from '@walnut/contract'

/**
 * 静态准入 override 登记表（K3）：**按端点 + 按声明端收窄的显式例外**，
 * 每条带 owner / reason / expiresAt（过期即判红）。只对非浏览器声明端生效；
 * `allowWithoutVerifiedDevice` 只给 `@DeviceFree` 端点（不把 DeviceFree 当已验证）；
 * `realmAny` 只是不套 app-realm floor，声明端仍须列在 `clientTypes` 里。
 * admin-mobile 的登录入口由 M0b 显式追加，K3 不预置 admin-mobile 条目。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-kernel-refactor-plan.md §1.5.3
 */
export interface IWalnutAdminAuthAdmissionOverride {
  /** HTTP 谓词（大写） */
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** openapi 形态路径（无全局前缀；`/w/v1/...` 会自动剥前缀后匹配） */
  path: string
  /** 允许兑现本 override 的**声明**端（必须非浏览器；admin-mobile 需要显式列在这里） */
  clientTypes: readonly IWalnutAdminClientType[]
  /** 不套 `declaredRealm === app` 的 native 例外前置（仍需 clientTypes 命中） */
  realmAny: boolean
  /** 免 CAP（只对声明 native 生效；浏览器不受影响） */
  nativeCapExempt: boolean
  /** 允许没有已验证设备（仅 `@DeviceFree` 端点） */
  allowWithoutVerifiedDevice: boolean
  /** 例外所有者（评审 / 过期清理的唯一责任人） */
  owner: string
  /** 为什么必须有这条例外 */
  reason: string
  /** 失效日期（ISO `YYYY-MM-DD`）；过期即门禁失败，不允许静默续期 */
  expiresAt: string
}

/**
 * 静态准入 override 表（signout + M0b admin-mobile 登录入口）。
 * signout：原生端（含 admin-mobile）无 cookie / CAP，且端点 `@DeviceFree`；M0b：admin-mobile
 * 的 OTP / OPAQUE（start / finish / client-error）/ MFA 登录入口与 refresh 逐条列端。`realmAny` 只表示不套 app-realm floor ——
 * 跳过仍要求设备已验证（signout 的 `allowWithoutVerifiedDevice` 例外）+ 策略读取成功 +
 * `status=true` + `require_cap=false`，声明本身不降档。
 * owner / reason / expiresAt 是评审与到期清理的唯一依据；过期即门禁失败，不得静默续期。
 * LINK: apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md §5.2
 */
export const WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES: readonly IWalnutAdminAuthAdmissionOverride[] = [
  {
    method: 'POST',
    path: '/auth/signout',
    clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP, ClientType.ADMIN_MOBILE],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: true,
    owner: 'auth-kernel/M0b',
    reason:
      '原生端（含 admin-mobile）无 cookie / CAP 通道；signout 是 @DeviceFree 且只撤销 RT、不签发凭据，必须始终可用',
    expiresAt: '2027-12-31',
  },
  {
    method: 'POST',
    path: '/auth/otp/send',
    clientTypes: [ClientType.ADMIN_MOBILE],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    owner: 'auth-kernel/M0b',
    reason:
      'admin-mobile 是 admin realm 的原生端，没有 cap.js 通道；登录入口在设备已验证 + 端策略 require_cap=false 时才能免 CAP',
    expiresAt: '2027-12-31',
  },
  {
    method: 'POST',
    path: '/auth/otp/verify',
    clientTypes: [ClientType.ADMIN_MOBILE],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    owner: 'auth-kernel/M0b',
    reason:
      'admin-mobile 的 OTP 登录入口与 send 同条件：设备已验证 + 策略 require_cap=false 才免 CAP，否则仍 40116/40117',
    expiresAt: '2027-12-31',
  },
  {
    method: 'POST',
    path: '/auth/opaque/user/login/start',
    clientTypes: [ClientType.ADMIN_MOBILE],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    owner: 'auth-kernel/M0b',
    reason:
      'admin-mobile 的 OPAQUE 登录握手入口没有 cap.js 通道；设备已验证 + 策略 require_cap=false 才免 CAP',
    expiresAt: '2027-12-31',
  },
  {
    method: 'POST',
    path: '/auth/opaque/user/login/finish',
    clientTypes: [ClientType.ADMIN_MOBILE],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    owner: 'auth-kernel/M0b',
    reason:
      'admin-mobile 的 OPAQUE 登录换发入口与 start 同条件；不放宽设备/策略前提，也不把声明本身当成降档',
    expiresAt: '2027-12-31',
  },
  {
    method: 'POST',
    path: '/auth/opaque/user/login/client-error',
    clientTypes: [ClientType.ADMIN_MOBILE],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    owner: 'auth-kernel/M0b',
    reason:
      'admin-mobile 的 OPAQUE 登录失败上报没有 cap.js 通道；端点只写诊断日志并恒 40103，设备/策略前提不放宽',
    expiresAt: '2027-12-31',
  },
  {
    method: 'POST',
    path: '/auth/mfa/verify',
    clientTypes: [ClientType.ADMIN_MOBILE],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    owner: 'auth-kernel/M0b',
    reason:
      'admin-mobile 的 MFA 登录入口（第一因子之后）没有 cap.js 通道；设备已验证 + 策略 require_cap=false 才免 CAP',
    expiresAt: '2027-12-31',
  },
  {
    method: 'POST',
    path: '/auth/refresh',
    clientTypes: [ClientType.ADMIN_MOBILE],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    owner: 'auth-kernel/M0b',
    reason:
      'admin-mobile 用 body RT 刷新，没有 cookie / CAP token；RT 归属与轮换由刷新服务独立校验，CAP 只在设备已验证 + 策略 ok 时跳过',
    expiresAt: '2027-12-31',
  },
]

/** 必填字段（启动期与单测的机械判据；空串视同缺失） */
export const WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDE_REQUIRED_FIELDS = [
  'owner',
  'reason',
  'expiresAt',
] as const

const VERSIONED_PREFIX = /^(?:\/[^/]+)*?\/v\d+(?=\/|$)/

/** 去掉 URI versioning 全局前缀（与 risk.sensitivity 的归一化同口径） */
export function stripWalnutAdminAuthAdmissionPathPrefix(path: string): string {
  const matched = VERSIONED_PREFIX.exec(path)

  if (matched === null) {
    return path
  }

  const stripped = path.slice(matched[0].length)
  return stripped === '' ? '/' : stripped
}

function pathSegments(path: string): string[] {
  return path === '/' ? [] : path.split('/').filter(Boolean)
}

/** `:name` 段按单段通配（与 Nest 路由形态一致；K3 的条目均为静态路径） */
function matchesRoutePattern(concrete: string, pattern: string): boolean {
  const concreteSegments = pathSegments(concrete)
  const patternSegments = pathSegments(pattern)

  if (concreteSegments.length !== patternSegments.length) {
    return false
  }

  return patternSegments.every((segment, index) =>
    segment.startsWith(':') ? concreteSegments[index] !== '' : segment === concreteSegments[index],
  )
}

/**
 * 按 method + path 查 override（不做任何身份判断）。
 * @param method HTTP 谓词（大小写不敏感）
 * @param path 运行期 `request.path`（可带全局前缀）或 openapi 形态路径
 */
export function resolveWalnutAdminAuthAdmissionOverride(
  method: string,
  path: string,
): IWalnutAdminAuthAdmissionOverride | undefined {
  const normalizedMethod = method.toUpperCase()
  const normalizedPath = stripWalnutAdminAuthAdmissionPathPrefix(path)

  return WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES.find(
    (entry) => entry.method === normalizedMethod && matchesRoutePattern(normalizedPath, entry.path),
  )
}

/** 条目是否仍在有效期内（按 UTC 日期比较；无效日期视为已过期） */
export function isWalnutAdminAuthAdmissionOverrideActive(
  entry: IWalnutAdminAuthAdmissionOverride,
  now: Date = new Date(),
): boolean {
  const expiresAt = Date.parse(`${entry.expiresAt}T23:59:59.999Z`)

  if (!Number.isFinite(expiresAt)) {
    return false
  }

  return expiresAt >= now.getTime()
}

/**
 * override 的纯判定（K3 契约）：端点命中 + 未过期 + 声明端非浏览器且被显式列出 +
 * realm floor（除非 `realmAny`）+ 设备已验证（或条目允许无设备）+ 策略读取成功且
 * `require_cap=false`。**admin-mobile 只有被显式列进 `clientTypes` 才可能通过** ——
 * 不存在「非浏览器就自动跳过」的路径。
 */
export function shouldSkipWalnutAdminAuthCapForOverride(input: {
  entry: IWalnutAdminAuthAdmissionOverride | undefined
  declaredClientType: IWalnutAdminClientType | null
  declarationValid: boolean
  declaredRealm: IWalnutAdminRealm
  deviceVerified: boolean
  policyStatus: boolean
  policyRequiresCap: boolean
  policyReadFailed: boolean
  now?: Date
}): boolean {
  const { entry } = input

  if (
    entry === undefined ||
    !entry.nativeCapExempt ||
    !isWalnutAdminAuthAdmissionOverrideActive(entry, input.now)
  ) {
    return false
  }

  const { declaredClientType } = input

  if (
    declaredClientType === null ||
    !input.declarationValid ||
    isBrowserClientType(declaredClientType) ||
    !entry.clientTypes.includes(declaredClientType)
  ) {
    return false
  }

  if (!entry.realmAny && input.declaredRealm !== Realm.APP) {
    return false
  }

  if (!input.deviceVerified && !entry.allowWithoutVerifiedDevice) {
    return false
  }

  if (input.policyReadFailed || !input.policyStatus) {
    return false
  }

  return input.policyRequiresCap === false
}
