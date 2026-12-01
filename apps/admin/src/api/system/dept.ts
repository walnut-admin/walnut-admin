import type { ApiPath, SystemDeptTree } from '@walnut/api-types'
import { SystemEndpointRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

// dept 只暴露树读取（数据权限二期批 2：角色 CUSTOM 部门勾选 + 用户所属部门选择器）。
// 部门管理页本批不做 —— 写路径继续走 server 的 system/dept CRUD。
export function getDeptTreeAPI() {
  return getAppAxios().get<SystemDeptTree[]>({
    url: SystemEndpointRoutes.DEPT_TREE satisfies ApiPath,
  })
}
