import { SecurityRoutes } from '@walnut/contract'
import { resolveEndpointPolicy } from '@walnut/request/endpoints'
import { describe, expect, it } from 'vitest'
import { MOBILE_ENDPOINT_RULES } from './policy'

describe('mobile R2-B reset endpoint policy', () => {
  it('reset 免签、不 step-up 自动重试（旧私钥丢失时签名通道可能正坏着；40119 无 challengeId）', () => {
    expect(
      resolveEndpointPolicy('POST', SecurityRoutes.SIGN_RESET, MOBILE_ENDPOINT_RULES),
    ).toMatchObject({
      sign: 'none',
      signRetry: 'none',
      stepUpRetry: 'none',
      notify: 'none',
    })
  })

  it('其他已登录业务端点仍签名', () => {
    expect(resolveEndpointPolicy('GET', '/auth/permissions', MOBILE_ENDPOINT_RULES)).toMatchObject(
      { sign: 'auto' },
    )
  })
})
