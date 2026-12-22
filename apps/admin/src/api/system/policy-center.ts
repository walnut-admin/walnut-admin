import type { ApiPath, components, EndpointQuery } from '@walnut/api-types'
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
 * 响应面直接用 `@walnut/contract` 跨端 wire 类型（server DTO 对 FieldAny 生成 unknown；contract 收敛精确结构）；
 * 请求 DTO 复用生成类型避免手写镜像。simulate 字段集 / 可选性以 `PolicyCenterDTOSimulateRequest`
 * 为准（全部可选，含 `observation`），数组元素类型保留更精确的本地面向 UI 结构；query 由
 * `EndpointQuery` 从 OpenAPI 生成物推导，字段缺失 / 改名编译期即红。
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

/** POST /system/policy-center/simulate 请求体（全部可选；matrix 缺省 true；字段集与 `PolicyCenterDTOSimulateRequest` 对齐） */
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
  /** 只读评估窗口事实（server `IPolicyCenterSimulateInput['observation']`）；缺省 = 无窗口事实 */
  observation?: unknown
}

/** GET /system/policy-center/effective 的 query（字段由 OpenAPI 生成物推导） */
export type PolicyCenterEffectiveQuery = EndpointQuery<
  typeof SystemEndpointRoutes.POLICY_CENTER_EFFECTIVE,
  'GET'
>

/**
 * GET /system/policy-center/revisions 的 query：除分页外的过滤字段由 `EndpointQuery` 推导；
 * `page` / `pageSize` 在 OpenAPI query 里是 string（HTTP query 原样），admin 侧以 number 构造
 * 并交由 axios 序列化，故覆盖为 number。
 */
export type PolicyCenterRevisionQuery = Omit<
  EndpointQuery<typeof SystemEndpointRoutes.POLICY_CENTER_REVISIONS, 'GET'>,
  'page' | 'pageSize'
> & {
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
