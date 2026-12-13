import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { ClientType, getClientProfile, isBrowserClientType, Realm } from '@walnut/contract'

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
  /**
   * 只允许 admin realm 的原生载体兑现（K7b admin native 登录例外）：
   * 载体画像的 `allowedRealms` 必须包含 admin 才可达 —— K7b 阶段仍为单域，
   * 因此该条目只登记、不会被运行期命中；K7c 扩 `allowedRealms` 后才生效。
   */
  adminNativeOnly?: boolean
  /**
   * 兑现前策略必须仍要求 sign + MFA（admin realm 安全下限的等价门禁）。
   * 用来防止「按 app 档位的 require_* 直接免 CAP」。
   */
  requiresSignAndMfa?: boolean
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

  // ── K7b · admin realm × miniapp / mobile-app 的登录 CAP 等价门禁 ──────────
  // K7b 载体仍单域，以下条目只登记、运行期不可达；K7c 扩 allowedRealms 后才生效。
  // 条件：设备已验证 + admin 策略 ok + sign/MFA 义务，不允许按 app 档位直接免 CAP。
  {
    method: 'POST',
    path: '/auth/otp/send',
    clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    adminNativeOnly: true,
    requiresSignAndMfa: true,
    owner: 'auth-realm/K7b',
    reason:
      'K7c 管理员在 miniapp / mobile-app 走 OTP：原生端无 cap.js，等价门禁 = 设备已验证 + admin 策略 require_cap=false + admin floor 的 sign/MFA',
    expiresAt: '2027-12-31',
  },
  {
    method: 'POST',
    path: '/auth/otp/verify',
    clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    adminNativeOnly: true,
    requiresSignAndMfa: true,
    owner: 'auth-realm/K7b',
    reason:
      'OTP verify 与 send 同条件；签发前仍由 MFA 前置（K7c）拦截未完成 MFA 的管理员，CAP 例外不降低该义务',
    expiresAt: '2027-12-31',
  },
  {
    method: 'POST',
    path: '/auth/mfa/verify',
    clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    adminNativeOnly: true,
    requiresSignAndMfa: true,
    owner: 'auth-realm/K7b',
    reason:
      'MFA 入口本身不签发会话；管理员在 miniapp / mobile-app 完成 TOTP/备用码时无 cap.js 通道，等价门禁同上',
    expiresAt: '2027-12-31',
  },
  {
    method: 'POST',
    path: '/auth/refresh',
    clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    adminNativeOnly: true,
    requiresSignAndMfa: true,
    owner: 'auth-realm/K7b',
    reason:
      'admin realm 在 miniapp / mobile-app 的刷新走 body RT，无 cookie / CAP；RT 归属与轮换由刷新服务独立校验，CAP 只在设备已验证 + admin 策略 ok 时跳过',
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
 * 按 method + path 查全部 override；同一端点可有多条按 clientTypes 收窄的例外，
 * 调用方按声明端选择匹配条目。
 * @param method HTTP 谓词（大小写不敏感）
 * @param path 运行期 `request.path`（可带全局前缀）或 openapi 形态路径
 */
export function resolveWalnutAdminAuthAdmissionOverrides(
  method: string,
  path: string,
): readonly IWalnutAdminAuthAdmissionOverride[] {
  const normalizedMethod = method.toUpperCase()
  const normalizedPath = stripWalnutAdminAuthAdmissionPathPrefix(path)

  return WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES.filter(
    (entry) => entry.method === normalizedMethod && matchesRoutePattern(normalizedPath, entry.path),
  )
}

/**
 * 按 method + path 查第一条 override（向后兼容的便捷入口）。
 * 一个端点有多条同路径例外时，使用 `resolveWalnutAdminAuthAdmissionOverrides`。
 */
export function resolveWalnutAdminAuthAdmissionOverride(
  method: string,
  path: string,
): IWalnutAdminAuthAdmissionOverride | undefined {
  return resolveWalnutAdminAuthAdmissionOverrides(method, path)[0]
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
  /** 策略是否仍要求签名（adminNativeOnly + requiresSignAndMfa 的等价门禁） */
  policyRequiresSign?: boolean
  /** 策略是否仍要求 MFA（同上；缺失按 false → 不放行） */
  policyRequiresMfa?: boolean
  /** 载体画像允许域；缺省按 contract `getClientProfile` 读取 */
  carrierAllowedRealms?: readonly IWalnutAdminRealm[]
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

  // admin native 例外：只有载体画像允许 admin 才可达（K7b 仍单域 → 不可达）
  if (entry.adminNativeOnly) {
    const allowedRealms =
      input.carrierAllowedRealms ?? getClientProfile(declaredClientType).allowedRealms
    if (!allowedRealms.includes(Realm.ADMIN)) {
      return false
    }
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

  if (entry.requiresSignAndMfa) {
    // 读失败 / 缺少策略事实时按 false（不放行）；admin floor 正常应为 true
    if (input.policyRequiresSign !== true || input.policyRequiresMfa !== true) {
      return false
    }
  }

  return input.policyRequiresCap === false
}
