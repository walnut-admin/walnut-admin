import type { BusinessRuntimeOptions, SessionEndInput } from '@walnut/request/types'
import type { AxiosRequestConfig } from 'axios'
import { signoutAPI } from '@/api/auth'
import {
  createAdminCapPort,
  createAdminDeviceResetPort,
  createAdminEffectPorts,
  createAdminStepUpPort,
} from './effects'
import { ADMIN_CODE_OVERRIDES, ADMIN_ENDPOINTS } from './overrides'
import { createAdminEnvPort, createAdminSigner, createAdminTransforms } from './request'
import { ADMIN_RESPONSE_SIGN_V3_MODE, createAdminResponseSign } from './response-sign'
import { createAdminSessionPort } from './session'
import { createAdminSessionKeyPorts } from './session-key'

/**
 * 撤服务端会话（endSession revoke）：signoutAPI（cookie RT + 当前 AT，等价旧 Signout(true)）；
 * `_duplicateAuthRetried` 兼容；`endSession:'none'` 防 40102 重入等待自己（死锁）；
 * `notify:'none'` 撤会话失败不 toast（best-effort）。
 */
async function revokeAdminServerSession(_input: SessionEndInput): Promise<void> {
  await signoutAPI({
    _duplicateAuthRetried: true,
    _walnut: {
      policy: {
        endSession: 'none',
        notify: 'none',
      },
    },
  } as AxiosRequestConfig)
}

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
    // 高价值响应签名校验（X-Response-Sign）：白名单 v2 dual-factor 成功响应缺头 / 验签失败 → fail-closed。
    responseSign: createAdminResponseSign(),
    // 响应签 v3 协商（默认 off；灰度时改常量 / 注入）：发 accept 3 → 服务端按 policy 签 resp-v3。
    responseSignAccept: ADMIN_RESPONSE_SIGN_V3_MODE,
    transforms: createAdminTransforms(),
    cap: createAdminCapPort(),
    stepUp: createAdminStepUpPort(),
    deviceReset: createAdminDeviceResetPort(),
    effects: createAdminEffectPorts(),
    revokeServerSession: revokeAdminServerSession,
    codeOverrides: ADMIN_CODE_OVERRIDES,
    endpoints: ADMIN_ENDPOINTS,
    // Round12 Sign v3：40125 → ensure 会话 P-256 key 后重放；40129 → 仅 auto 查 status 回 v2。
    // 40126 / 40127 / 40128 的恢复与终态在 @walnut/request 策略层；40127 非 rotation → clearSession。
    ...createAdminSessionKeyPorts(),
    // admin legacy：40112/40113 重放耗尽只提示 + 抛错，不主动清态（canonical 是终态清态）。
    signRetryExhausted: 'business',
  }
}
