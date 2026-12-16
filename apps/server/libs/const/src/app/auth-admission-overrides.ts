import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { CARRIER_REALM_CEILING, ClientType, isBrowserClientType, Realm } from '@walnut/contract'

/**
 * 静态准入 override 登记表（K3）：按端点 + 按声明端收窄的显式例外，每条带
 * owner / reason / expiresAt（过期即判红）。只对非浏览器声明端生效；DeviceFree 不作为设备已验证。
 * ADR 0044：admin-desktop / mobile-app 已接标准 cap.js，不再列入 admin native CAP
 * 等价门禁；仅 miniapp 保留带 owner / expiresAt 的等价门禁（adminNativeOnly + requiresSignAndMfa）。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-kernel-refactor-plan.md §1.5.3
 */
export interface IWalnutAdminAuthAdmissionOverride {
  /** HTTP 谓词（大写） */
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** openapi 形态路径（无全局前缀；`/w/v1/...` 会自动剥前缀后匹配） */
  path: string
  /** 允许兑现本 override 的**声明**端（必须非浏览器，且需要显式列在这里） */
  clientTypes: readonly IWalnutAdminClientType[]
  /** 不套 `declaredRealm === app` 的 native 例外前置（仍需 clientTypes 命中） */
  realmAny: boolean
  /** 免 CAP（只对声明 native 生效；浏览器不受影响） */
  nativeCapExempt: boolean
  /** 允许没有已验证设备（仅 `@DeviceFree` 端点） */
  allowWithoutVerifiedDevice: boolean
  /**
   * 只允许 admin realm 的原生载体兑现（K7b 登记、K7c 生效）：
   * 载体画像的 `allowedRealms` 必须包含 admin 才可达；策略必须读 **admin 档位**，
   * 不能拿 app 行的 `require_cap=false` 当 admin 免 CAP 的依据。
   */
  adminNativeOnly?: boolean
  /**
   * 兑现前策略必须仍要求 sign + MFA（admin realm 安全下限的等价门禁）。
   * 用来防止「按 app 档位的 require_* 直接免 CAP」。
   */
  requiresSignAndMfa?: boolean
  /**
   * 是否仍要求策略行 `require_cap=false` 才能跳过（默认 true）。仅用于
   * signout 这种 `@DeviceFree`、只撤 RT、不签发凭据且必须始终可用的端点；
   * 标准 CAP 覆盖后 mobile-app 的默认 `require_cap=true` 不能把登出变成死路。
   */
  requiresPolicyRequireCapOff?: boolean
  /** 例外所有者（评审 / 过期清理的唯一责任人） */
  owner: string
  /** 为什么必须有这条例外 */
  reason: string
  /** 失效日期（ISO `YYYY-MM-DD`）；过期即门禁失败，不允许静默续期 */
  expiresAt: string
}

/**
 * miniapp CAP 等价门禁的硬到期日（ADR 0044，owner = auth 后端 owner）。
 * 测试按字面值钉住：修改常量必须同步修改测试并经 owner 复核，防止静默续期。
 */
export const WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL = '2027-12-31'

/**
 * 静态准入 override 表（signout + K7b admin native 登录入口）。
 * signout：原生载体无 cookie 且 @DeviceFree；不签发凭据，必须始终可用
 *（requiresPolicyRequireCapOff=false，不因默认 require_cap=true 阻断登出）。
 * K7b：仅 miniapp 的 OTP send / verify、MFA verify 与 refresh（adminNativeOnly +
 * requiresSignAndMfa；mobile-app 已接标准 cap.js）；owner = auth 后端 owner，
 * expiresAt 由门禁常量约束，到期前由 owner 复核，不得静默续期。
 * owner / reason / expiresAt 是评审与到期清理的唯一依据；过期即门禁失败。
 * LINK: apps/docs/src/zh-CN/content/adr/0044-native-cap-strategy-and-miniapp-wxwebassembly-gate.md
 */
export const WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES: readonly IWalnutAdminAuthAdmissionOverride[] = [
  {
    method: 'POST',
    path: '/auth/signout',
    clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: true,
    requiresPolicyRequireCapOff: false,
    owner: 'auth-kernel/M0b',
    reason: '原生载体无 cookie；signout 是 @DeviceFree 且只撤销 RT、不签发凭据，必须始终可用',
    expiresAt: '2027-12-31',
  },

  // ── K7b · admin realm × miniapp 登录 CAP 等价门禁（ADR 0044 过渡期）────────
  // 条件：设备已验证 + admin 策略 ok + sign/MFA + require_cap=false；仅 miniapp，
  // mobile-app / admin-desktop 已接入标准 cap.js，不再享受 native CAP 例外。
  {
    method: 'POST',
    path: '/auth/otp/send',
    clientTypes: [ClientType.MINIAPP],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    adminNativeOnly: true,
    requiresSignAndMfa: true,
    owner: 'auth-backend-owner',
    reason:
      'miniapp 无 cap.js（WXWebAssembly 真机验证前）：管理员在 miniapp 走 OTP 的等价门禁 = 设备已验证 + admin 策略 require_cap=false + admin floor 的 sign/MFA（2027-12-31 前复核）',
    expiresAt: WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL,
  },
  {
    method: 'POST',
    path: '/auth/otp/verify',
    clientTypes: [ClientType.MINIAPP],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    adminNativeOnly: true,
    requiresSignAndMfa: true,
    owner: 'auth-backend-owner',
    reason:
      'miniapp OTP verify 与 send 同条件；签发前仍由 MFA 前置拦截未完成 MFA 的管理员，CAP 例外不降低该义务（2027-12-31 前复核）',
    expiresAt: WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL,
  },
  {
    method: 'POST',
    path: '/auth/mfa/verify',
    clientTypes: [ClientType.MINIAPP],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    adminNativeOnly: true,
    requiresSignAndMfa: true,
    owner: 'auth-backend-owner',
    reason:
      'MFA 入口本身不签发会话；管理员在 miniapp 完成 TOTP/备用码时无 cap.js 通道，等价门禁同上（2027-12-31 前复核）',
    expiresAt: WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL,
  },
  {
    method: 'POST',
    path: '/auth/refresh',
    clientTypes: [ClientType.MINIAPP],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: false,
    adminNativeOnly: true,
    requiresSignAndMfa: true,
    owner: 'auth-backend-owner',
    reason:
      'miniapp 的刷新走 body RT，无 cookie / cap.js；RT 归属与轮换由刷新服务独立校验，CAP 只在设备已验证 + admin 策略 ok + require_cap=false 时跳过（2027-12-31 前复核）',
    expiresAt: WALNUT_ADMIN_MINIAPP_CAP_EQUIVALENCE_GATE_UNTIL,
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
 * `require_cap=false`；原生端只有被显式列进 `clientTypes` 才可能通过。
 * `policyRealm=app` 回退不套用 `requiresSignAndMfa`（admin 门禁）。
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
  /** 策略读取的账号域；缺省 `admin`（既有调用口径） */
  policyRealm?: IWalnutAdminRealm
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
    const allowedRealms = input.carrierAllowedRealms ?? CARRIER_REALM_CEILING[declaredClientType]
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
    // `requiresSignAndMfa` 是 admin realm 的等价门禁（admin native 登录入口）；
    // app realm 没有 MFA 因子通道（require_mfa=false），回退到 app 档位时不能套用，
    // 否则 app native 的 CAP 例外恒失败。缺省 policyRealm=admin 保持既有行为。
    const policyRealm = input.policyRealm ?? Realm.ADMIN
    if (
      policyRealm === Realm.ADMIN &&
      (input.policyRequiresSign !== true || input.policyRequiresMfa !== true)
    ) {
      // 读失败 / 缺少策略事实时按 false（不放行）；admin floor 正常应为 true
      return false
    }
  }

  if (entry.requiresPolicyRequireCapOff !== false && input.policyRequiresCap !== false) {
    return false
  }

  return true
}
