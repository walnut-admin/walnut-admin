import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'

/**
 * 授权矩阵执行计划 + 豁免登记（R2-B2）。判据：每个带权限元数据的 handler 要么在
 * EXECUTED_SCOPES、要么逐条登记 DEFERRED（owner/reason/expiresAt；悬空/重复/过期/
 * 冗余即红）。PREEMPTION_CODES 只登记真实先于权限门的拒绝，不能兜「权限漏挂」。
 * 公开/SSE 不进执行集但仍在扫描面；先执行 auth-system + app-domain，techniques
 * health 延后。
 */

export type AuthorizationMatrixExecutedScope = 'auth-system' | 'app-domain'

export const EXECUTED_SCOPES: readonly AuthorizationMatrixExecutedScope[] = [
  'auth-system',
  'app-domain',
]

export interface IAuthorizationMatrixDeferredHandler {
  /** `<ControllerClassName>.<handlerName>` */
  handler: string
  /** 负责模块 / 责任方 */
  owner: string
  /** 为什么本批不执行（必须写清依赖或限流/外部系统约束） */
  reason: string
  /** 到期日（ISO date）；过期后 drift spec 直接红 */
  expiresAt: string
}

export const DEFERRED_HANDLERS: readonly IAuthorizationMatrixDeferredHandler[] = [
  {
    handler: 'AppTechHealthController.checkNetwork',
    owner: 'techniques/health',
    reason:
      'health 端点带类级 root/developer 角色门；零权限 actor 只会命中 40106，执行矩阵不增加 least-privilege 覆盖。随 R1 3C 运维批次改为真实 HTTP 探针',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AppTechHealthController.checkPostgres',
    owner: 'techniques/health',
    reason:
      '同上：类级 root/developer 角色门先行，权限门不可达；本轮登记延后，避免对真实 PG 探针产生副作用',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AppTechHealthController.checkMemoryHeap',
    owner: 'techniques/health',
    reason: '同上：类级 root/developer 角色门先行，零权限 actor 无可观测的权限门',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AppTechHealthController.checkMemoryRSS',
    owner: 'techniques/health',
    reason: '同上：类级 root/developer 角色门先行，零权限 actor 无可观测的权限门',
    expiresAt: '2027-06-30',
  },
  {
    handler: 'AppTechHealthController.checkDisk',
    owner: 'techniques/health',
    reason: '同上：类级 root/developer 角色门先行，零权限 actor 无可观测的权限门',
    expiresAt: '2027-06-30',
  },
]

export interface IAuthorizationMatrixPreemption {
  /** 先于权限门返回的业务码（`WalnutAdminConstAppResponseCode` 数值） */
  codes: number[]
  /** 为什么该 handler 到不了权限门（哪个 guard / 装饰器先拒） */
  reason: string
}

/** key = `<ControllerClassName>.<handlerName>`；当前批次为空（没有真实先于权限门的 handler） */
export const PREEMPTION_CODES: Readonly<Record<string, IAuthorizationMatrixPreemption>> = {}

const CONTRACT_RESPONSE_CODES = new Set<number>(
  Object.values(WalnutAdminConstAppResponseCode) as number[],
)

/** 权限/角色门自身的拒绝码 —— 登记成「前置」会掩盖元数据判据，必须由 allowed set 自己产生 */
const PERMISSION_GATE_CODES = new Set<number>([
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
  WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_ROLE_PERMISSION,
])

/**
 * PREEMPTION_CODES 的机械校验（R2-B review）：只允许**真实先于权限门**的失败码。
 * 至少禁止 2xxxx 成功码 —— 否则零权限 actor 拿到 20000 也会被矩阵判绿；
 * 同时拒绝 contract 之外的码、5xx（handler/服务已执行）、4xx 参数校验码（pipe 在
 * guard 之后）与权限/角色门自身的 40105/40106。
 */
export function findPreemptionCodeViolations(
  entries: Readonly<Record<string, IAuthorizationMatrixPreemption>>,
): string[] {
  const violations: string[] = []

  for (const [handler, preemption] of Object.entries(entries)) {
    for (const code of preemption.codes) {
      if (!Number.isInteger(code)) {
        violations.push(`${handler}: ${code} 不是整数响应码`)
        continue
      }
      if (code >= 20000 && code < 30000) {
        violations.push(`${handler}: ${code} 是成功码（2xxxx），不能登记为前置拒绝`)
        continue
      }
      if (!CONTRACT_RESPONSE_CODES.has(code)) {
        violations.push(`${handler}: ${code} 不在 contract 响应码枚举里`)
        continue
      }
      if (code >= 50000) {
        violations.push(`${handler}: ${code} 是 5xx —— handler/服务已执行，不是前置拦截`)
        continue
      }
      if (code >= 40000 && code < 40100) {
        violations.push(`${handler}: ${code} 是请求参数/校验码（pipe 在 guard 之后执行）`)
        continue
      }
      if (PERMISSION_GATE_CODES.has(code)) {
        violations.push(`${handler}: ${code} 是权限/角色门自身的结果码，不是前置拒绝`)
      }
    }
  }

  return violations
}

/**
 * 路由参数的 concrete 值（key = handler，value = `{ param: value }`）。
 * 默认用随机 UUID；但有些 handler 的权限门**按路径参数分叉**，随机值会走到
 * 「放行分支」再被参数 pipe 拒成 40099（假红）。这里给它们一个能触达权限门的值：
 * - `AppKeyController.getCurrent`：只有 `type=RSA_PAIR` 才进入 `app:key:read` 判定，
 *   其余类型按登录态放行（`AppKeyCurrentGuard` 的产品语义）。
 */
export const PARAM_VALUES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'AppKeyController.getCurrent': { type: 'RSA_PAIR' },
}
