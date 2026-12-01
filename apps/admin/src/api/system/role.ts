import type { SystemRole } from '@walnut/api-types'
import { SystemRoutes } from '@walnut/contract'
import { BaseAPI } from '../base'

export const roleAPI = new BaseAPI<SystemRole>({
  baseAPI: SystemRoutes.ROLE,
})
