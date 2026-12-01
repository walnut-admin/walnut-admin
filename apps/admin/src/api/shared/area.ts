import type { ApiPath, EndpointQuery, SharedArea } from '@walnut/api-types'
import type { TreeNodeItem } from 'easy-fns-ts'
import { SharedRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

// get area children by pcode, default will return province info
// pcode 在 server 侧是必填（WalnutAdminPipeAreaPcode），顶层树传 '0'（service 缺省根）
export function getAreaChildrenByPcodeAPI(pcode: string) {
  return getAppAxios().get<SharedArea[]>({
    url: SharedRoutes.AREA_CHILDREN satisfies ApiPath,
    params: { pcode } satisfies EndpointQuery<typeof SharedRoutes.AREA_CHILDREN, 'GET'>,
    _cache: true,
  })
}

// area feedback, single (server 按 ',' 切分，qs 的 arrayFormat: 'comma' 与之一致)
export function getAreaFeedbackByCodeAPI(codes: string[]) {
  return getAppAxios().get<TreeNodeItem<SharedArea>[]>({
    url: SharedRoutes.AREA_FEEDBACK satisfies ApiPath,
    params: { codes } satisfies EndpointQuery<typeof SharedRoutes.AREA_FEEDBACK, 'GET'>,
  })
}
