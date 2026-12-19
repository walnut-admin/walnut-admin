import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { CARRIER_REALM_CEILING, isBrowserClientType, Realm } from '@walnut/contract'

/**
 * 静态准入 override 登记表（K3）：按端点 + 按声明端收窄的显式例外，每条带
 * owner / reason / expiresAt（过期即判红）。只对非浏览器声明端生效；DeviceFree 不作为设备已验证。
 * 当前四端（admin-web / admin-desktop / miniapp / mobile-app）都具备标准 CAP 求解能力
 * （miniapp 经 WXWebAssembly 适配 `cap-wx`，含 OPAQUE 客户端），因此 miniapp 的 CAP
 * 等价门禁与带期限例外已全部移除；signout 改由端点 `@CapFree` 声明，登记表保持为空。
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
 * 静态准入 override 表（当前为空）。
 * 四端都已具备标准 CAP 求解能力（miniapp 经 WXWebAssembly 适配 `cap-wx`），
 * 不再有任何按端点/声明端收窄的 CAP 例外；signout 的 `@CapFree` 由端点装饰器表达。
 * 保留空登记表与判定函数的面，供未来确有需要时按 owner / reason / expiresAt 登记。
 */
export const WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES: readonly IWalnutAdminAuthAdmissionOverride[] =
  Object.freeze([])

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
