/**
 * 响应签运行期策略（Policy Center `auth.response-sign.runtime`）纯函数 / 基线 / 目标路径解析。
 *
 * 响应签**始终是 v3**，本策略没有版本 / 模式 / 关闭开关；只保留可选扩展：`errorShell` /
 * `anonymous` / `signFree` / `extraPaths`（只扩大覆盖，不改变信封版本）。
 * 共享 `RESPONSE_SIGN_WHITELIST` 是**编译期下界**：只可追加 `extraPaths`，不可删除白名单。
 * 读失败 / 非法值 / 缺字段 → baseline（可选扩展全关、无额外路径）；未知字段忽略（旧行遗留 `v3` 字段不参与决策）。
 * `extraPaths` 只对 v3 会话（`sk1-`）成功响应生效（prefix 匹配 /a 或 /a/...；受控归一化路径）。
 */
import type { ResponseSignWhitelistRule } from '@walnut/contract/response-sign'
import {
  findResponseSignRule,
  isResponseSignRequired,
  normalizeResponseSignPath,
} from '@walnut/contract/response-sign'

export const RESPONSE_SIGN_RUNTIME_POLICY_KEY = 'auth.response-sign.runtime'
export const RESPONSE_SIGN_EXTRA_PATHS_MAX = 20
export const RESPONSE_SIGN_EXTRA_PATH_PATTERN =
  /^(?!.*(?:\.\.|\/\/))\/[a-z0-9][a-z0-9._/-]{0,98}[a-z0-9_-]$|^\/[a-z0-9]$/

export interface ResponseSignRuntimePolicy {
  readonly errorShell: boolean
  readonly anonymous: boolean
  readonly signFree: boolean
  readonly extraPaths: readonly string[]
}

/** baseline = 可选扩展全关（会话 v3 共享白名单仍恒签）。读失败 / 非法值一律回落此值。 */
export const RESPONSE_SIGN_RUNTIME_POLICY_BASELINE: ResponseSignRuntimePolicy = Object.freeze({
  errorShell: false,
  anonymous: false,
  signFree: false,
  extraPaths: Object.freeze([]),
})

/** 校验单个 extraPath：必须是归一化后的受控绝对路径（小写 / 无 query / 无尾斜杠 / 无 .. / 无通配）。 */
export function isValidResponseSignPolicyExtraPath(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length < 2 || value.length > 100) return false
  if (!RESPONSE_SIGN_EXTRA_PATH_PATTERN.test(value)) return false
  return normalizeResponseSignPath(value) === value
}

/**
 * 严格归一化策略值：任何字段缺失 / 类型不对 / 非法 extraPath / 过多 / 重复 → baseline（可选扩展全关）。
 * 未知字段忽略（前向兼容；旧行遗留的 `v3: 'off' | 'prefer'` 不参与任何决策）。
 */
export function normalizeResponseSignRuntimePolicy(value: unknown): ResponseSignRuntimePolicy {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return RESPONSE_SIGN_RUNTIME_POLICY_BASELINE
  }
  const record = value as Record<string, unknown>
  if (
    typeof record.errorShell !== 'boolean' ||
    typeof record.anonymous !== 'boolean' ||
    typeof record.signFree !== 'boolean'
  ) {
    return RESPONSE_SIGN_RUNTIME_POLICY_BASELINE
  }
  if (!Array.isArray(record.extraPaths)) return RESPONSE_SIGN_RUNTIME_POLICY_BASELINE
  if (record.extraPaths.length > RESPONSE_SIGN_EXTRA_PATHS_MAX) {
    return RESPONSE_SIGN_RUNTIME_POLICY_BASELINE
  }
  const extraPaths: string[] = []
  for (const item of record.extraPaths) {
    if (!isValidResponseSignPolicyExtraPath(item)) return RESPONSE_SIGN_RUNTIME_POLICY_BASELINE
    if (extraPaths.includes(item)) continue
    extraPaths.push(item)
  }
  return {
    errorShell: record.errorShell,
    anonymous: record.anonymous,
    signFree: record.signFree,
    extraPaths,
  }
}

/**
 * 命中 `extraPaths` 前缀（只追加、不删除）：`path === prefix || path.startsWith(prefix + '/')`。
 * @returns 命中的前缀（日志 / rule id 用）或 undefined。
 */
export function findResponseSignPolicyExtraPath(
  businessPath: string,
  extraPaths: readonly string[],
): string | undefined {
  const normalized = normalizeResponseSignPath(businessPath)
  return extraPaths.find((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))
}

export interface ResponseSignTargetResolution {
  readonly ruleId: string
  readonly source: 'shared' | 'policy-extra'
  readonly rule?: ResponseSignWhitelistRule
}

/**
 * 统一目标解析（会话 v3 上下文）：
 * - shared 白名单永远生效（编译期下界）；
 * - policy `extraPaths` 只追加（受控路径）。
 */
export function resolveResponseSignTarget(
  method: string | undefined,
  businessPath: string,
  policyExtraPaths: readonly string[] = [],
): ResponseSignTargetResolution | undefined {
  if (isResponseSignRequired(method, businessPath)) {
    const rule = findResponseSignRule(method, businessPath)
    return { ruleId: rule?.id ?? 'shared', source: 'shared', ...(rule ? { rule } : {}) }
  }
  const policyExtra = findResponseSignPolicyExtraPath(businessPath, policyExtraPaths)
  if (policyExtra !== undefined) {
    return { ruleId: `policy-extra:${policyExtra}`, source: 'policy-extra' }
  }
  return undefined
}
