import type { ApiPath, components } from '@walnut/api-types'
import type {
  IWalnutAdminPolicyCenterBoundaryClass,
  IWalnutAdminPolicyCenterCatalog,
  IWalnutAdminPolicyCenterDescriptor,
  IWalnutAdminPolicyCenterEffectiveItem,
  IWalnutAdminPolicyCenterEffectiveResponse,
  IWalnutAdminPolicyCenterMode,
  IWalnutAdminPolicyCenterRevisionKind,
  IWalnutAdminPolicyCenterScope,
  IWalnutAdminPolicyCenterValueSource,
  IWalnutAdminPolicyExceptionItem,
  IWalnutAdminPolicyExceptionResponse,
  IWalnutAdminPolicyModeView,
  IWalnutAdminPolicyRevisionDiff,
  IWalnutAdminPolicyRevisionListResponse,
  IWalnutAdminPolicyRevisionView,
  IWalnutAdminPolicySimulationResponse,
  IWalnutAdminPolicySimulationSample,
  IWalnutAdminPolicySimulationSummary,
} from '@walnut/contract'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { fillRoute } from '../path'

/**
 * 内部有类型策略中心（Policy Center v1）的 admin API 客户端。
 *
 * 响应面直接用 `@walnut/contract` 的跨端 wire 类型：server 的 OpenAPI DTO 对
 * `@WalnutAdminDecoratorFieldAny` 字段生成的是松散 `unknown`，而 contract 已把这些
 * 嵌套结构（descriptor / effective / revision / simulate）收敛成精确类型；请求 DTO
 * 则复用生成类型（`@walnut/api-types`），避免手写镜像。simulate 的事实样本结构是
 * server 服务输入面，这里给出与 `PolicyCenterDTOSimulateRequest` / `IPolicyCenterSimulateInput`
 * 对齐的显式类型（生成侧同样是 `unknown[]`）。
 */

export type PolicyCenterCatalog = IWalnutAdminPolicyCenterCatalog
export type PolicyCenterDescriptor = IWalnutAdminPolicyCenterDescriptor
export type PolicyCenterBoundaryClass = IWalnutAdminPolicyCenterBoundaryClass
export type PolicyCenterEffectiveItem = IWalnutAdminPolicyCenterEffectiveItem
export type PolicyCenterEffectiveResponse = IWalnutAdminPolicyCenterEffectiveResponse
export type PolicyCenterValueSource = IWalnutAdminPolicyCenterValueSource
export type PolicyCenterMode = IWalnutAdminPolicyCenterMode
export type PolicyCenterScope = IWalnutAdminPolicyCenterScope
export type PolicyCenterRevisionKind = IWalnutAdminPolicyCenterRevisionKind
export type PolicyCenterRevision = IWalnutAdminPolicyRevisionView
export type PolicyCenterRevisionDiff = IWalnutAdminPolicyRevisionDiff
export type PolicyCenterRevisionListResponse = IWalnutAdminPolicyRevisionListResponse
export type PolicyCenterExceptionsResponse = IWalnutAdminPolicyExceptionResponse
export type PolicyCenterExceptionItem = IWalnutAdminPolicyExceptionItem
export type PolicyCenterSimulationResponse = IWalnutAdminPolicySimulationResponse
export type PolicyCenterSimulationSample = IWalnutAdminPolicySimulationSample
export type PolicyCenterSimulationSummary = IWalnutAdminPolicySimulationSummary
export type PolicyCenterModeView = IWalnutAdminPolicyModeView

/** mutation 响应：值更新带 effective，模式更新带 mode（见 server `IPolicyCenterRevisionViewResult`） */
export interface PolicyCenterRevisionMutationResponse {
  revision: PolicyCenterRevision
  effective?: PolicyCenterEffectiveItem
  mode?: PolicyCenterModeView
}

export type PolicyCenterFamilyUpdateRequest =
  components['schemas']['PolicyCenterDTOFamilyUpdateRequest']
export type PolicyCenterRollbackRequest = components['schemas']['PolicyCenterDTORollbackRequest']
export type PolicyCenterModeUpdateRequest =
  components['schemas']['PolicyCenterDTOModeUpdateRequest']

/** simulate 草稿端策略补丁（server `ISimulateClientPolicyDraft`） */
export interface PolicyCenterSimulateClientPolicyDraft {
  realm: string
  clientType: string
  patch: Record<string, unknown>
}

/** simulate 草稿策略族值（server `{ key, value }[]`） */
export interface PolicyCenterSimulateAppSettingDraft {
  key: string
  value: unknown
}

export interface PolicyCenterSimulateLoginEntry {
  realm: string
  clientType: string
  channel: string
}

export interface PolicyCenterSimulateRegistrationSample {
  channel: string
  clientType: string
  newUserSignup: boolean
}

export interface PolicyCenterSimulateObligationSample {
  realm: string
  clientType: string
  occurrence: 'cap' | 'sign' | 'device'
}

export interface PolicyCenterSimulateMfaSample {
  realm: string
  clientType: string
  effectiveRoleNames: string[] | null
}

export interface PolicyCenterSimulateQrSample {
  targetRealm: string | null
  allowedRealms: string[]
  confirmerRealm: string
  confirmerClientType: string
}

export type PolicyCenterSimulateSection =
  | 'clientPolicies'
  | 'appSettings'
  | 'loginEntries'
  | 'registrations'
  | 'obligations'
  | 'mfa'
  | 'qrConfirmations'

/** POST /system/policy-center/simulate 请求体（全部可选；matrix 缺省 true） */
export interface PolicyCenterSimulateRequest {
  matrix?: boolean
  capabilities?: boolean
  clientPolicies?: PolicyCenterSimulateClientPolicyDraft[]
  appSettings?: PolicyCenterSimulateAppSettingDraft[]
  loginEntries?: PolicyCenterSimulateLoginEntry[]
  registrations?: PolicyCenterSimulateRegistrationSample[]
  obligations?: PolicyCenterSimulateObligationSample[]
  mfa?: PolicyCenterSimulateMfaSample[]
  qrConfirmations?: PolicyCenterSimulateQrSample[]
}

export interface PolicyCenterEffectiveQuery {
  key?: string
  realm?: string
  clientType?: string
}

export interface PolicyCenterRevisionQuery {
  policyKey?: string
  scopeKey?: string
  kind?: string
  actorId?: string
  from?: string
  to?: string
  page?: number
  pageSize?: number
}

function compactQuery<T extends object>(query?: T): Partial<T> | undefined {
  if (!query) return undefined

  const compacted: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
    if (value === undefined || value === null) continue
    if (typeof value === 'string' && value.trim() === '') continue
    if (typeof value === 'number' && !Number.isFinite(value)) continue
    compacted[key] = value
  }

  return Object.keys(compacted).length > 0 ? (compacted as Partial<T>) : undefined
}

/**
 * @description policy family catalog (descriptors / boundary classes / owners / constraints)
 */
export function getPolicyCenterCatalogAPI() {
  return getAppAxios().get<PolicyCenterCatalog>({
    url: SystemEndpointRoutes.POLICY_CENTER_CATALOG satisfies ApiPath,
  })
}

/**
 * @description unified effective values with source / version / readFailed / mode
 */
export function getPolicyCenterEffectiveAPI(query?: PolicyCenterEffectiveQuery) {
  const params = compactQuery(query)
  return getAppAxios().get<PolicyCenterEffectiveResponse>({
    url: SystemEndpointRoutes.POLICY_CENTER_EFFECTIVE satisfies ApiPath,
    ...(params === undefined ? {} : { params }),
  })
}

/**
 * @description read-only time-bound exceptions with active / expired status
 */
export function getPolicyCenterExceptionsAPI() {
  return getAppAxios().get<PolicyCenterExceptionsResponse>({
    url: SystemEndpointRoutes.POLICY_CENTER_EXCEPTIONS satisfies ApiPath,
  })
}

/**
 * @description append-only policy revisions (paged, filtered)
 */
export function listPolicyCenterRevisionsAPI(query?: PolicyCenterRevisionQuery) {
  const params = compactQuery(query)
  return getAppAxios().get<PolicyCenterRevisionListResponse>({
    url: SystemEndpointRoutes.POLICY_CENTER_REVISIONS satisfies ApiPath,
    ...(params === undefined ? {} : { params }),
  })
}

/**
 * @description read one revision with computed before/after diff
 */
export function getPolicyCenterRevisionAPI(id: string) {
  return getAppAxios().get<PolicyCenterRevision>({
    url: fillRoute(SystemEndpointRoutes.POLICY_CENTER_REVISION, { id }),
  })
}

/**
 * @description dry-run draft policies against matrix / samples (no DB or cache writes)
 */
export function simulatePolicyCenterAPI(data: PolicyCenterSimulateRequest) {
  return getAppAxios().post<PolicyCenterSimulationResponse>({
    url: SystemEndpointRoutes.POLICY_CENTER_SIMULATE satisfies ApiPath,
    data,
  })
}

/**
 * @description update a bounded policy family value (schema validated + CAS + revision + audit)
 *
 * body 只含 DTO 白名单字段：key / value / expectedVersion / reason（server global whitelist）。
 */
export function updatePolicyCenterFamilyValueAPI(data: PolicyCenterFamilyUpdateRequest) {
  return getAppAxios().patch<PolicyCenterRevisionMutationResponse>({
    url: SystemEndpointRoutes.POLICY_CENTER_APP_SETTINGS satisfies ApiPath,
    data,
  })
}

/**
 * @description update observe / enforce mode for a policy family (observe requires future expiresAt)
 */
export function updatePolicyCenterModeAPI(data: PolicyCenterModeUpdateRequest) {
  return getAppAxios().patch<PolicyCenterRevisionMutationResponse>({
    url: SystemEndpointRoutes.POLICY_CENTER_MODES satisfies ApiPath,
    data,
  })
}

/**
 * @description roll back a revision (default target before = undo; same validation / CAS / audit)
 */
export function rollbackPolicyCenterAPI(data: PolicyCenterRollbackRequest) {
  return getAppAxios().post<PolicyCenterRevisionMutationResponse>({
    url: SystemEndpointRoutes.POLICY_CENTER_ROLLBACK satisfies ApiPath,
    data,
  })
}
