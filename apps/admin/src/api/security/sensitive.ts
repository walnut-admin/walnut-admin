import type { ApiPath, components } from '@walnut/api-types'
import { SecurityRoutes } from '@walnut/contract'
import { getAppAxios } from '@/utils/http/instance'

/**
 * @description 完成敏感操作二次验证（POST /security/sensitive/verify）
 *
 * Round7 P0：成功响应返回**一次性 step-up ticket**（`{ ticket, expiresAt }`，TTL 45s）——
 * 服务端把它绑定到 40119 challenge 记录的 user/device/sid/realm/action/resource/bodyHash，
 * 客户端把它放进 `X-Sign-Ticket` 重放原请求一次；目标守卫原子消费（消费即焚）。
 * 不再写 15 分钟设备级授权键，也不再靠「同一设备 + 同一 level 重新打一次」放行。
 */
export interface VerifySensitiveResult {
  ticket: string
  expiresAt: number
}

export function verifySensitiveAPI(
  data: components['schemas']['SecuritySensitiveVerifyRequestDTO'],
) {
  return getAppAxios().post<VerifySensitiveResult>({
    url: SecurityRoutes.SENSITIVE_VERIFY satisfies ApiPath,
    data: {
      level: data.level,
      operationType: data.operationType,
      method: data.method,
      credential: data.credential,
      challengeId: data.challengeId,
    },
  })
}
