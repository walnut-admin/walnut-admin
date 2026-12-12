import type {
  IWalnutAdminConstAppAuthAdmissionMode,
  IWalnutAdminConstAppAuthAdmissionObligations,
} from '@walnut-server/const/app/auth'
import {
  isWalnutAdminAuthAdmissionMode,
  isWalnutAdminAuthAdmissionObligations,
} from '@walnut-server/const/app/auth'

/**
 * 强制开关的唯一解析口径：未设置 / 空串 = 观察模式；`0` / `false` = 显式关闭；
 * `1` / `true` = 强制；其它值抛受控错误（点名 env 与合法值域）。
 * 启动校验与 ConfigService 工厂共用本函数，避免「脏值静默回落观察」。
 */
export interface IWalnutAuthEnforceFlag {
  /** 是否进入强制（enforce）模式 */
  enabled: boolean
  /** 是否由 env 显式设置（用于启动摘要的 source=env/default） */
  explicit: boolean
}

export const AUTH_ENFORCE_ALLOWED_VALUES = '0/1/true/false'

const TRUE_VALUES = new Set(['1', 'true'])
const FALSE_VALUES = new Set(['0', 'false'])

/** 解析单个开关；脏值抛错（由 `validateConfig` 或 `buildAuthConfig` 冒泡为启动失败） */
export function readAuthEnforceFlag(value: unknown, envName: string): IWalnutAuthEnforceFlag {
  if (value === undefined || value === null) {
    return { enabled: false, explicit: false }
  }

  const normalized = String(value).trim().toLowerCase()

  if (normalized === '') {
    return { enabled: false, explicit: false }
  }

  if (TRUE_VALUES.has(normalized)) {
    return { enabled: true, explicit: true }
  }

  if (FALSE_VALUES.has(normalized)) {
    return { enabled: false, explicit: true }
  }

  throw new Error(
    `[config] ${envName}=${String(value)} 非法：只接受 ${AUTH_ENFORCE_ALLOWED_VALUES}` +
      '（大小写不敏感；未设置或空值 = 观察模式）。' +
      '强制开关的上线与回滚顺序见 apps/docs/src/zh-CN/content/plans/auth-r1-production-hardening-plan.md 的「上线 / 回滚 runbook」。',
  )
}

/**
 * 路由准入模式（`AUTH_ADMISSION_MODE`）的唯一解析口径（K2）。
 *
 * - 未设置 / 空串 → `observe`，`explicit=false`（**禁止**从 AUTH_REALM_ENFORCE /
 *   AUTH_CLIENT_ENFORCE 推导 mode —— 两个旧开关只管身份一致性，见 plan §3.3）；
 * - `observe` / `entry` / `all` / `default-deny` → 原值，`explicit=true`；
 * - 其它值抛受控错误（脏值不静默回落）。
 *
 * K2 只有 `entry` 会产生 enforce；`all` / `default-deny` 先解析、留给 K4 / K5。
 */
export interface IWalnutAuthAdmissionModeResolution {
  mode: IWalnutAdminConstAppAuthAdmissionMode
  explicit: boolean
}

export const AUTH_ADMISSION_MODE_ALLOWED_VALUES = 'observe/entry/all/default-deny'

export function readAuthAdmissionMode(
  value: unknown,
  envName = 'AUTH_ADMISSION_MODE',
): IWalnutAuthAdmissionModeResolution {
  if (value === undefined || value === null) {
    return { mode: 'observe', explicit: false }
  }

  const normalized = String(value).trim().toLowerCase()

  if (normalized === '') {
    return { mode: 'observe', explicit: false }
  }

  if (isWalnutAdminAuthAdmissionMode(normalized)) {
    return { mode: normalized, explicit: true }
  }

  throw new Error(
    `[config] ${envName}=${String(value)} 非法：只接受 ${AUTH_ADMISSION_MODE_ALLOWED_VALUES}` +
      '（大小写不敏感；未设置或空值 = observe）。' +
      'K2 只有 entry 会 enforce 登录/刷新入口；all / default-deny 留给 K4 / K5。',
  )
}

/** 启动校验入口：两个旧开关 + 准入模式 + 义务决策模式都过一遍解析（不通过即抛受控错误） */
export function assertAuthEnforceEnv(env: Record<string, unknown>): void {
  readAuthEnforceFlag(env.AUTH_REALM_ENFORCE, 'AUTH_REALM_ENFORCE')
  readAuthEnforceFlag(env.AUTH_CLIENT_ENFORCE, 'AUTH_CLIENT_ENFORCE')
  readAuthAdmissionMode(env.AUTH_ADMISSION_MODE, 'AUTH_ADMISSION_MODE')
  readAuthAdmissionObligations(env.AUTH_ADMISSION_OBLIGATIONS, 'AUTH_ADMISSION_OBLIGATIONS')
}

export const AUTH_ADMISSION_OBLIGATIONS_ALLOWED_VALUES = 'legacy/policy'

/**
 * 义务决策模式（`AUTH_ADMISSION_OBLIGATIONS`）的唯一解析口径（K3）。
 *
 * - 未设置 / 空串 → `legacy`，`explicit=false`（K3 默认；**禁止**从
 *   `AUTH_ADMISSION_MODE` 或两个旧开关推导 —— 它们各自控制不同阶段）；
 * - `legacy` / `policy` → 原值，`explicit=true`；
 * - 其它值抛受控错误（脏值不静默回落，启动即失败）。
 */
export interface IWalnutAuthAdmissionObligationsResolution {
  mode: IWalnutAdminConstAppAuthAdmissionObligations
  explicit: boolean
}

export function readAuthAdmissionObligations(
  value: unknown,
  envName = 'AUTH_ADMISSION_OBLIGATIONS',
): IWalnutAuthAdmissionObligationsResolution {
  if (value === undefined || value === null) {
    return { mode: 'legacy', explicit: false }
  }

  const normalized = String(value).trim().toLowerCase()

  if (normalized === '') {
    return { mode: 'legacy', explicit: false }
  }

  if (isWalnutAdminAuthAdmissionObligations(normalized)) {
    return { mode: normalized, explicit: true }
  }

  throw new Error(
    `[config] ${envName}=${String(value)} 非法：只接受 ${AUTH_ADMISSION_OBLIGATIONS_ALLOWED_VALUES}` +
      '（大小写不敏感；未设置或空值 = legacy）。' +
      'legacy 保持 K2 及以前的 guard 内判定；policy 由 AuthPolicyService 统一裁决义务。',
  )
}

/**
 * 生产环境的 fail-closed 闸：NODE_ENV=production 时必须显式设置两个强制开关，
 * 否则漏配会让生产静默停在 observe（只有 warn，日志采集可能看不到）。
 * AUTH_ALLOW_OBSERVE_IN_PROD=1 是唯一显式豁免（临时观察窗口用，需在发布检查清单登记）。
 */
export function assertAuthObserveAllowedInProd(env: Record<string, unknown>): void {
  const nodeEnv = typeof env.NODE_ENV === 'string' ? env.NODE_ENV.trim().toLowerCase() : ''
  if (nodeEnv !== 'production') return

  const exemption = readAuthEnforceFlag(
    env.AUTH_ALLOW_OBSERVE_IN_PROD,
    'AUTH_ALLOW_OBSERVE_IN_PROD',
  )
  if (exemption.enabled) return

  const missing: string[] = []
  if (!readAuthEnforceFlag(env.AUTH_REALM_ENFORCE, 'AUTH_REALM_ENFORCE').explicit) {
    missing.push('AUTH_REALM_ENFORCE')
  }
  if (!readAuthEnforceFlag(env.AUTH_CLIENT_ENFORCE, 'AUTH_CLIENT_ENFORCE').explicit) {
    missing.push('AUTH_CLIENT_ENFORCE')
  }
  if (missing.length === 0) return

  throw new Error(
    `[config] NODE_ENV=production 但 ${missing.join(' / ')} 未显式设置：生产禁止默认观察模式（fail-open）。` +
      '请显式设置 0/1（观察窗口结束后切 1），或设置 AUTH_ALLOW_OBSERVE_IN_PROD=1 明确接受观察模式。' +
      '上线 / 回滚顺序见 apps/docs/src/zh-CN/content/plans/auth-r1-production-hardening-plan.md。',
  )
}
