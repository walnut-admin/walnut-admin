import type { ApiPath, components } from '@walnut/api-types'
import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import { SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'
import { fillRoute } from '../path'

/**
 * 端级认证策略管理面（R2 批次 A）的生成 DTO 别名。
 *
 * 与 `GET/PATCH /system/auth/policy` 的 OpenAPI 响应/请求体一一对应，不手写镜像。
 * 注意 `AuthClientPolicyDTOView` 给的是每个字段的**生效值** + `sources`（row/env/default/invalid）；
 * 编辑时用 `sources[field] === 'row'` 判断该字段是否已显式配置，避免把继承值固化成行值。
 */
export type AuthClientPolicyView = components['schemas']['AuthClientPolicyDTOView']
export type AuthClientPolicyListResponse = components['schemas']['AuthClientPolicyDTOListResponse']
export type AuthClientPolicyUpdateRequest =
  components['schemas']['AuthClientPolicyDTOUpdateRequest']
export type AuthClientPolicyStatusRequest =
  components['schemas']['AuthClientPolicyDTOStatusRequest']
export type AuthClientPolicySources = components['schemas']['AuthClientPolicySourcesDTO']

/**
 * @description list all realm × clientType policies (effective values + sources + version)
 */
export function listAuthPoliciesAPI() {
  return getAppAxios().get<AuthClientPolicyListResponse>({
    url: SystemRoutes.AUTH_POLICY satisfies ApiPath,
  })
}

/**
 * @description read one (realm, clientType) policy
 */
export function getAuthPolicyAPI(realm: IWalnutAdminRealm, clientType: IWalnutAdminClientType) {
  return getAppAxios().get<AuthClientPolicyView>({
    url: fillRoute(SystemEndpointRoutes.AUTH_POLICY_ITEM, { realm, clientType }),
  })
}

/**
 * @description partially update one (realm, clientType) policy
 *
 * body 必须只含变更字段 + `expectedVersion` + `reason`（server 全局 whitelist 开启，
 * 多余字段会 40099）；`null` 表示恢复继承，缺行时 `expectedVersion = 0` 触发 upsert。
 */
export function updateAuthPolicyAPI(
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
  data: AuthClientPolicyUpdateRequest,
) {
  return getAppAxios().patch<AuthClientPolicyView>({
    url: fillRoute(SystemEndpointRoutes.AUTH_POLICY_ITEM, { realm, clientType }),
    data,
  })
}

/**
 * @description enable / disable one (realm, clientType) policy
 */
export function updateAuthPolicyStatusAPI(
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
  data: AuthClientPolicyStatusRequest,
) {
  return getAppAxios().patch<AuthClientPolicyView>({
    url: fillRoute(SystemEndpointRoutes.AUTH_POLICY_STATUS, { realm, clientType }),
    data,
  })
}
