import type {
  IWalnutAdminClientPolicy,
  IWalnutAdminClientPolicyFieldSources,
} from '@walnut/contract'

/**
 * 启动诊断：把每端策略的**生效值 + 来源**格式化为一行结构化 JSON。
 * 不含 token / 口令 / 验证码；策略值是安全配置（布尔 / 数字 / 枚举），可以进日志。
 */
export interface IClientPolicyDiagnosticsEntry {
  policy: IWalnutAdminClientPolicy
  sources: IWalnutAdminClientPolicyFieldSources
  version: number
  updatedAt: Date | null
  effectiveAbsoluteTtlSeconds: number
}

const CONFIG_FIELDS = [
  'allowConcurrent',
  'shareToken',
  'maxSessions',
  'onNewLogin',
  'replaceScope',
  'absoluteTtlSeconds',
  'allowedLoginChannels',
  'requireDevice',
  'requireSign',
  'requireCap',
  'requireMfa',
  'requireMfaSetup',
  'status',
] as const

export function formatClientPolicyDiagnostics(
  entries: readonly IClientPolicyDiagnosticsEntry[],
): string {
  return JSON.stringify({
    policies: entries.map((entry) => {
      const fields: Record<string, { value: unknown; source: string }> = {}

      for (const field of CONFIG_FIELDS) {
        const value =
          field === 'absoluteTtlSeconds' ? entry.effectiveAbsoluteTtlSeconds : entry.policy[field]
        fields[field] = { value, source: entry.sources[field] }
      }

      return {
        clientType: entry.policy.clientType,
        realm: entry.policy.realm,
        version: entry.version,
        updatedAt: entry.updatedAt?.toISOString() ?? null,
        fields,
      }
    }),
  })
}
