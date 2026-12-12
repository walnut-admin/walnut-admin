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
 * K3 的唯一预置条目：`POST /auth/signout`。
 *
 * - `nativeCapExempt`：原生端没有 cap.js 通道，登出不能被 40116/40117 拦死；
 * - `allowWithoutVerifiedDevice`：端点是 `@DeviceFree`，本就没有设备事实；
 * - `realmAny`：RT 行可能来自 admin / app 两个 realm，登出只撤销凭据、不签发票据；
 * - `clientTypes` 只列 app realm 的原生端：**admin-mobile 不得自动继承**
 *   （它的登录入口由 M0b 单独登记）；
 * - 仍然受 RT 归属（40102）、Origin 校验、限流保护。
 */
export const WALNUT_ADMIN_AUTH_ADMISSION_OVERRIDES: readonly IWalnutAdminAuthAdmissionOverride[] = [
  {
    method: 'POST',
    path: '/auth/signout',
    clientTypes: [ClientType.MINIAPP, ClientType.MOBILE_APP],
    realmAny: true,
    nativeCapExempt: true,
    allowWithoutVerifiedDevice: true,
    owner: 'auth-kernel/K3',
    reason:
      '登出必须始终可用：原生端无 cookie / CAP 通道，@DeviceFree 不产生已验证设备事实；该端点只撤销 RT，不签发凭据',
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
