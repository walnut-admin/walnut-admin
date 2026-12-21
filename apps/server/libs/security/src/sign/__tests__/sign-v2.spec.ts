import { Buffer } from 'node:buffer'
import { createHash, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { deriveSignV2Key, deriveSignV2ResponseKey, deriveSignV2TicketKey } from '../sign-v2'

/**
 * Sign v2 服务端 helper（请求签 v2 已删除；仅响应 / ticket 域保留）：
 * - HKDF purpose 域分离（resp / ticket）；
 * - 与响应签拦截器 / `@walnut/sign-sdk/response` 同公式。
 */

const GOLDEN_SESSION_KEY_HASH = createHash('sha256').update(Buffer.alloc(32, 7)).digest()

describe('hKDF purpose / epoch 域分离（响应签 / ticket）', () => {
  const material = {
    authSessionKeyHash: GOLDEN_SESSION_KEY_HASH,
    aesKey: 'unit-test-aes-key',
  }

  it('resp / ticket 两域 key 不同，且各自等于独立 HKDF 公式', () => {
    const epoch = 41614
    const manual = (purpose: string) =>
      Buffer.from(
        hkdfSync(
          'sha256',
          GOLDEN_SESSION_KEY_HASH,
          Buffer.from(material.aesKey, 'utf8'),
          Buffer.from(`walnut-reqsign-v2:${purpose}:${epoch}`, 'utf8'),
          32,
        ),
      )

    const respKey = deriveSignV2ResponseKey({ ...material, epoch })
    const ticketKey = deriveSignV2TicketKey({ ...material, epoch })

    expect(respKey.equals(manual('resp'))).toBe(true)
    expect(ticketKey.equals(manual('ticket'))).toBe(true)
    expect(respKey.equals(ticketKey)).toBe(false)

    // 不同 epoch → 不同 key（12h 轮换）；不同 purpose 不可互用。
    const nextEpochKey = deriveSignV2ResponseKey({ ...material, epoch: epoch + 1 })
    expect(nextEpochKey.equals(respKey)).toBe(false)
    expect(deriveSignV2Key('response', { ...material, epoch }).equals(respKey)).toBe(true)
  })
})
