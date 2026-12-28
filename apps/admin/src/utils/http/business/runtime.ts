import type { BusinessRuntimeOptions } from '@walnut/request/types'
import {
  createAdminCapPort,
  createAdminDeviceResetPort,
  createAdminEffectPorts,
  createAdminStepUpPort,
} from './effects'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from './overrides'
import { createAdminEnvPort, createAdminSigner, createAdminTransforms } from './request'
import { createAdminResponseSign } from './response-sign'
import { createAdminSessionPort } from './session'
import { revokeAdminServerSession } from './session-end-revoke'
import { createAdminSessionKeyPorts } from './session-key'

/**
 * admin 组合根：把所有 typed ports 接到现有 store / helper / router / message。
 * 不含任何策略表 —— 策略在 `@walnut/request/code-policy` + `./overrides`（兼容覆盖）。
 */
export function createAdminBusinessOptions(): BusinessRuntimeOptions {
  return {
    profile: 'admin-web',
    session: createAdminSessionPort(),
    env: createAdminEnvPort(),
    signer: createAdminSigner(),
    // 响应签名校验（X-Response-Sign，v3-only）：已签名 v3 会话请求的成功壳全路径缺头 / 验签失败 → fail-closed。
    // 没有 accept 模式 / 回滚开关：runtime 恒发 `X-Response-Sign-Version: 3`（服务端默认覆盖、不再读取协商头）。
    responseSign: createAdminResponseSign(),
    transforms: createAdminTransforms(),
    cap: createAdminCapPort(),
    stepUp: createAdminStepUpPort(),
    deviceReset: createAdminDeviceResetPort(),
    effects: createAdminEffectPorts(),
    revokeServerSession: revokeAdminServerSession,
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
    // 请求签 v3-only：40125 → ensure 会话 P-256 key 后重放；40126 只重签；40127 终态；
    // 40128 business；40129 reserved 不再 emit（无 v2 回退）。
    ...createAdminSessionKeyPorts(),
    // admin legacy：40112/40113 重放耗尽只提示 + 抛错，不主动清态（canonical 是终态清态）。
    signRetryExhausted: 'business',
  }
}
