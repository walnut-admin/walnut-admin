import type { ResponseSignPort } from '@walnut/request/types'
import { isResponseSignRequired } from '@walnut/contract/response-sign'

/**
 * Sign v3 响应签 fail-closed 适配：响应签仍是 v2 信封（kResp = sessionKey + aesKey）；
 * 共享 verifier 只在 requestSignV2 时对白名单缺头 fail-closed，而 v3 请求 requestSignV2=false
 * → 对「带 X-Nonce 的非 v2 签名请求 + 白名单 + 缺响应签」补 failure='missing'（40099）；其余沿用 base。
 * LINK: apps/docs/src/zh-CN/content/adr/0055-session-p256-v3-request-signing.md
 */
export function createV3AwareResponseSignPort(base: ResponseSignPort): ResponseSignPort {
  return {
    async check(input) {
      const outcome = await base.check(input)
      if (outcome.failure !== null || outcome.verified) return outcome
      if (
        input.requestSignV2 !== true &&
        typeof input.requestNonce === 'string' &&
        input.requestNonce !== '' &&
        isResponseSignRequired(input.method, input.path)
      ) {
        return { verified: false, failure: 'missing' }
      }
      return outcome
    },
  }
}
