import type { ApiPath, components } from '@walnut/api-types'
import { SecurityRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * @description 完成敏感操作二次验证（POST /security/sensitive/verify）
 *
 * 成功后服务端把授权写进 Redis（`sensitive_op:<userId>:<deviceId>:<level>`，15 分钟），
 * **没有返回凭证** —— 放行原操作靠「同一设备 + 同一 level 重新打一次」，这正是 40119 接线的
 */
export function verifySensitiveAPI(
  data: components['schemas']['SecuritySensitiveVerifyRequestDTO'],
) {
  return getAppAxios().post<boolean>({
    url: SecurityRoutes.SENSITIVE_VERIFY satisfies ApiPath,
    data: {
      level: data.level,
      operationType: data.operationType,
      method: data.method,
      credential: data.credential,
    },
  })
}
