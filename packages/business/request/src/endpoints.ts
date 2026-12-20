import type { EndpointFlag, EndpointPolicy, EndpointRule } from './types'
import { AuthRoutes, SecurityRoutes } from '@walnut/contract'

export type EndpointResolver = (method: string, path: string) => EndpointPolicy

function lifecycleRule(path: string, extra: Partial<EndpointPolicy> = {}): EndpointRule {
  return {
    path,
    policy: {
      refresh: 'none',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
      silent: true,
      sessionLifecycle: true,
      ...extra,
    },
  }
}

/**
 * 默认端点表（由 `@walnut/contract` 路由常量生成）：
 * refresh / signout = 生命周期（不自动 refresh/sign 重放/heal、静默）；
 * signKey = 不自动 sign 重放、静默；CAP = raw、无 auth/sign、不重试；其它 auto。
 * `sessionLifecycle` 只填缺省值；显式字段（如 signKey 的 `refresh:'auto'`）优先。
 */
export const DEFAULT_ENDPOINT_RULES: readonly EndpointRule[] = [
  lifecycleRule(AuthRoutes.REFRESH, { refresh: 'none', signRetry: 'none' }),
  lifecycleRule(AuthRoutes.SIGNOUT, { refresh: 'none', signRetry: 'none' }),
  // 40119 验证端点自身绝不能触发 step-up（防递归弹窗）：它的失败（验证码错 / challenge 失效）
  // 由 VerifyAuth 弹窗原地承接；40119 的 step-up 预算只属于**目标高敏请求**。
  {
    path: SecurityRoutes.SENSITIVE_VERIFY,
    policy: { stepUpRetry: 'none' },
  },
  lifecycleRule(SecurityRoutes.SIGN_AES_KEY, {
    sign: 'none',
    refresh: 'auto',
    signRetry: 'none',
    silent: true,
  }),
  {
    path: SecurityRoutes.CAP_CHALLENGE,
    policy: {
      response: 'raw',
      auth: 'none',
      sign: 'none',
      capRetry: 'none',
      capTokenHeader: false,
      sessionLifecycle: true,
      silent: true,
      refresh: 'none',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
    },
  },
  {
    path: SecurityRoutes.CAP_REDEEM,
    policy: {
      response: 'raw',
      auth: 'none',
      sign: 'none',
      capRetry: 'none',
      capTokenHeader: false,
      sessionLifecycle: true,
      silent: true,
      refresh: 'none',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
    },
  },
]

export function normalizePath(path: string): string {
  const noQuery = path.split('?')[0] ?? path
  if (noQuery.length > 1 && noQuery.endsWith('/')) return noQuery.replace(/\/+$/, '')
  return noQuery
}

function normalizeMethod(method: string): string {
  return method.toUpperCase()
}

function methodMatches(rule: EndpointRule, method: string): boolean {
  if (rule.method === undefined) return true
  const methods = Array.isArray(rule.method) ? rule.method : [rule.method]
  return methods.some((candidate) => normalizeMethod(candidate) === method)
}

function withDefaults(rulePolicy: Partial<EndpointPolicy>): EndpointPolicy {
  const lifecycle = rulePolicy.sessionLifecycle === true
  return {
    auth: 'auto',
    sign: 'auto',
    refresh: lifecycle ? 'none' : 'auto',
    signRetry: lifecycle ? 'none' : 'auto',
    capRetry: 'auto',
    stepUpRetry: 'auto',
    deviceResetRetry: 'auto',
    duplicateAuthHeal: lifecycle ? 'none' : 'auto',
    refreshTokenHeader: false,
    capTokenHeader: true,
    response: 'envelope',
    sessionLifecycle: lifecycle,
    silent: lifecycle,
    endSession: 'auto',
    ...rulePolicy,
  }
}

/** 合并「默认表 + 端 override」：同 path 的 override 与默认项**合并**（而不是整条替换）。 */
export function mergeEndpointRules(overrides: readonly EndpointRule[] = []): EndpointRule[] {
  const merged: EndpointRule[] = DEFAULT_ENDPOINT_RULES.map((rule) => ({
    ...rule,
    policy: { ...rule.policy },
  }))
  for (const override of overrides) {
    const normalizedPath = normalizePath(override.path)
    const existing = merged.find(
      (rule) =>
        normalizePath(rule.path) === normalizedPath &&
        (override.method === undefined ||
          rule.method === undefined ||
          String(rule.method) === String(override.method)),
    )
    if (existing) {
      existing.policy = { ...existing.policy, ...override.policy }
    } else {
      merged.push({ ...override, path: normalizedPath, policy: { ...override.policy } })
    }
  }
  return merged
}

export function createEndpointResolver(overrides: readonly EndpointRule[] = []): EndpointResolver {
  const rules = mergeEndpointRules(overrides)
  return (method: string, rawPath: string): EndpointPolicy => {
    const path = normalizePath(rawPath)
    const normalizedMethod = normalizeMethod(method || 'GET')
    for (const rule of rules) {
      if (normalizePath(rule.path) === path && methodMatches(rule, normalizedMethod)) {
        return withDefaults(rule.policy)
      }
    }
    return withDefaults({})
  }
}

const defaultResolver = createEndpointResolver()

/** 单次解析（测试 / 未注入覆盖时使用）。 */
export function resolveEndpointPolicy(
  method: string,
  path: string,
  overrides: readonly EndpointRule[] = [],
): EndpointPolicy {
  if (overrides.length === 0) return defaultResolver(method, path)
  return createEndpointResolver(overrides)(method, path)
}

/** 请求级 `retry` / `heal` 可收窄端点策略，但不能把 lifecycle 端点放开。 */
export function isRetryAllowed(
  kind:
    | 'refresh'
    | 'sign'
    | 'sessionKey'
    | 'resign'
    | 'signVersionFallback'
    | 'cap'
    | 'stepUp'
    | 'deviceReset'
    | 'crypto'
    | 'duplicateAuth',
  endpoint: EndpointPolicy,
  requestPolicy: {
    retry?: Partial<Record<string, 0 | 1>>
    heal?: Partial<Record<string, boolean>>
  } = {},
): boolean {
  if (requestPolicy.retry?.[kind] === 0) return false
  if (requestPolicy.heal?.[kind] === false) return false

  const endpointFlagForKind: Partial<Record<typeof kind, EndpointFlag | undefined>> = {
    refresh: endpoint.refresh,
    sign: endpoint.signRetry,
    // Sign v3 的三种自愈与 v2 请求签共用端点 `signRetry` 闸：sessionLifecycle / signKey 端点
    // 一律 none（防 `/auth/session-key/*` 自身 40125/40126/40129 递归重试）。
    sessionKey: endpoint.signRetry,
    resign: endpoint.signRetry,
    signVersionFallback: endpoint.signRetry,
    cap: endpoint.capRetry,
    stepUp: endpoint.stepUpRetry,
    deviceReset: endpoint.deviceResetRetry,
    duplicateAuth: endpoint.duplicateAuthHeal,
  }
  const flag = endpointFlagForKind[kind]
  if (flag === 'none') return false
  return true
}
