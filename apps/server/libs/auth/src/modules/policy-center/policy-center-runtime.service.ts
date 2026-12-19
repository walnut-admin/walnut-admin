import type {
  IAuthPolicyRuntimeDecisionKind,
  IAuthPolicyRuntimeMode,
  IAuthPolicyRuntimeReason,
  IPolicyRuntimeDecision,
  IPolicyRuntimeResolution,
  IPolicyRuntimeResolveOptions,
  IPolicyRuntimeResolver,
} from '@walnut-server/const/app/policy-runtime'
import { Injectable, Logger, Optional } from '@nestjs/common'
import {
  AUTH_POLICY_RUNTIME_KEY_SET,
  decidePolicyRuntimeValue,
  fallbackPolicyRuntimeResolution,
} from '@walnut-server/const/app/policy-runtime'
import { AuthMetricsService } from '@walnut-server/observability'
import { PolicyCenterRuntimeCache } from './policy-center-runtime.cache'
import { isPreviewObservePolicyFamily, POLICY_FAMILY_BY_KEY } from './policy-center.registry'
import { PolicyCenterService } from './policy-center.service'

/**
 * Policy Center 运行期消费门面（唯一运行期读路径）。
 *
 * 语义（owner 决策）：
 * - 只服务非安全运行期调参族（AUTH_POLICY_RUNTIME_KEYS）；安全族 / 不变量永远不会被
 *   本门面应用，避免 observe 弱化任何拒绝路径或安全下限；
 * - observe 仅预览候选值（would_apply / would_deny），返回值始终是 fail-closed 基准；
 * - enforce（含过期 observe 回落 enforce）才应用存储值；
 * - 读取失败 / 非法值 / 缺失回落基准值，且每次决策写有界指标 + 去重日志（不含值 / PII）。
 */
@Injectable()
export class PolicyCenterRuntimeService implements IPolicyRuntimeResolver {
  private readonly logger = new Logger(PolicyCenterRuntimeService.name)
  private readonly loggedSignatures = new Set<string>()

  constructor(
    private readonly policyCenterService: PolicyCenterService,
    @Optional() private readonly metrics?: AuthMetricsService,
    @Optional()
    private readonly runtimeCache: PolicyCenterRuntimeCache = new PolicyCenterRuntimeCache(),
  ) {}

  async resolveRuntimePolicy<T>(
    key: string,
    options: IPolicyRuntimeResolveOptions<T>,
  ): Promise<IPolicyRuntimeDecision<T>> {
    const resolution = await this.readResolution(key)
    const decision = decidePolicyRuntimeValue(resolution, options)
    this.recordDecision(decision)
    return decision
  }

  /** 只读诊断：返回 Policy Center 解析结果（不应用、不写库；诊断 / 测试用） */
  async readResolution(key: string): Promise<IPolicyRuntimeResolution> {
    if (!AUTH_POLICY_RUNTIME_KEY_SET.has(key)) {
      return fallbackPolicyRuntimeResolution(key, 'unknown_key')
    }
    const descriptor = POLICY_FAMILY_BY_KEY.get(key)?.descriptor
    if (descriptor === undefined) {
      return fallbackPolicyRuntimeResolution(key, 'unknown_key')
    }
    const previewAllowed = isPreviewObservePolicyFamily(key)

    const cached = this.runtimeCache.read(key)
    if (cached !== undefined) return cached

    try {
      const response = await this.policyCenterService.getEffective({ key })
      const item = response.items.find((entry) => entry.key === key)
      if (item === undefined || item.readFailed || item.source === 'read-failed') {
        return {
          key,
          configuredMode: previewAllowed ? (item?.configuredMode ?? 'enforce') : 'enforce',
          effectiveMode: 'enforce',
          expired: false,
          source: item?.source ?? 'read-failed',
          version: item?.version ?? 0,
          readFailed: true,
          invalid: false,
          previewAllowed,
          candidateValue: null,
          note: item?.note ?? 'policy center effective item missing',
        }
      }

      const invalid = item.source === 'invalid'
      const effectiveMode: IAuthPolicyRuntimeMode =
        previewAllowed && item.mode === 'observe' && !item.modeExpired ? 'observe' : 'enforce'
      const configuredMode: IAuthPolicyRuntimeMode =
        previewAllowed && item.configuredMode === 'observe' ? 'observe' : 'enforce'
      const candidateValue =
        invalid || item.source === 'default' || item.source === 'contract' || item.source === 'env'
          ? null
          : item.value

      const resolution: IPolicyRuntimeResolution = {
        key,
        configuredMode,
        effectiveMode,
        expired: previewAllowed ? item.modeExpired : false,
        source: item.source,
        version: item.version,
        readFailed: false,
        invalid,
        previewAllowed,
        candidateValue,
        note: item.note,
      }
      this.runtimeCache.write(key, resolution)
      return resolution
    } catch (error) {
      return {
        ...fallbackPolicyRuntimeResolution(key, 'read_failed'),
        previewAllowed,
        note: error instanceof Error ? error.message : String(error),
      }
    }
  }

  private recordDecision<T>(decision: IPolicyRuntimeDecision<T>): void {
    this.metrics?.recordPolicyRuntimeDecision({
      key: decision.key,
      version: decision.version,
      mode: decision.mode,
      decision: decision.decision,
      reason: decision.reason,
    })

    // 同一 (key, version, mode, decision, reason) 只打一次：风险判定每请求调用不会刷日志；
    // 版本 / 模式 / 结论变化会重新出现。日志只含受控元数据，不含策略值 / 用户数据。
    const signature = `${decision.key}:${decision.version}:${decision.mode}:${decision.decision}:${decision.reason}`
    if (this.loggedSignatures.has(signature)) return
    this.loggedSignatures.add(signature)

    const line =
      `[PolicyCenterRuntime] key=${decision.key} version=${decision.version} ` +
      `mode=${decision.mode} decision=${decision.decision} reason=${decision.reason} ` +
      `source=${decision.source}`
    if (decision.decision === 'fallback') {
      this.logger.warn(line)
    } else {
      this.logger.log(line)
    }
  }
}

export type { IAuthPolicyRuntimeDecisionKind, IAuthPolicyRuntimeReason }
