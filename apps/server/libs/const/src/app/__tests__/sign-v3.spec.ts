import { resolveSignV3Capabilities } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { SIGN_PREAUTH_KEY_TTL_SECONDS } from '../sign-v3'

/**
 * 请求签 v3-only 常量：
 * - 没有 `SIGN_V3_MODE` 四态 / `resolveSignV3Mode`（v3 是唯一协议，无 env 开关）；
 * - `signVersions` 固定能力（[3] / 3 / true，无 mode）；
 * - pre-auth `pk1-` 记录 TTL 仍为 30 天（与设备 RSA 对齐）。
 */
describe('sign v3-only const', () => {
  it('signVersions 固定为 v3-only（无 mode 字段）', () => {
    const capabilities = resolveSignV3Capabilities()
    expect(capabilities).toEqual({ accepted: [3], recommended: 3, required: true })
    expect('mode' in capabilities).toBe(false)
  })

  it('pre-auth key TTL = 30 天（不随请求滑动）', () => {
    expect(SIGN_PREAUTH_KEY_TTL_SECONDS).toBe(30 * 24 * 3600)
  })
})
