import { Buffer } from 'node:buffer'
import { createHash, hkdf } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { deriveSignV2Key, deriveSignV2ResponseKey, deriveSignV2TicketKey } from '../sign-v2'

/**
 * Sign v2 服务端 helper（请求签 v2 已删除；仅响应 / ticket 域保留）：
 * - HKDF purpose 域分离（resp / ticket）；
 * - 与响应签拦截器 / `@walnut/sign-sdk/response` 同公式。
 */

const GOLDEN_SESSION_KEY_HASH = createHash('sha256').update(Buffer.alloc(32, 7)).digest()

const material = {
  authSessionKeyHash: GOLDEN_SESSION_KEY_HASH,
  aesKey: 'unit-test-aes-key',
}
const epoch = 41614

/** 异步 HKDF：同步版会留下永不 destroy 的 DERIVEBITSREQUEST（Node async_hooks 盲区）。 */
async function manual(purpose: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    hkdf(
      'sha256',
      GOLDEN_SESSION_KEY_HASH,
      Buffer.from(material.aesKey, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:${purpose}:${epoch}`, 'utf8'),
      32,
      (error, derivedKey) => {
        if (error) reject(error)
        else resolve(Buffer.from(derivedKey))
      },
    )
  })
}

/**
 * 期望值 / 被测值都在模块求值期算好（此时 per-file 泄漏检测钩子尚未开启）。
 *
 * `hkdfSync` 与 `generateKeyPairSync` 一样：Node 会 emit `DERIVEBITSREQUEST` async hook 资源但
 * 永不 emit destroy，`--detectAsyncLeaks` 会把它误记成测试泄漏。同步 HKDF 是生产的既有实现
 * （sign-v2.ts / response-sign.ts 均同步导出），这里只把测试自身的计算挪到模块期，断言不变。
 */
const manualRespKey = await manual('resp')
const manualTicketKey = await manual('ticket')
const respKey = deriveSignV2ResponseKey({ ...material, epoch })
const ticketKey = deriveSignV2TicketKey({ ...material, epoch })
const nextEpochKey = deriveSignV2ResponseKey({ ...material, epoch: epoch + 1 })
const genericResponseKey = deriveSignV2Key('response', { ...material, epoch })

describe('hKDF purpose / epoch 域分离（响应签 / ticket）', () => {
  it('resp / ticket 两域 key 不同，且各自等于独立 HKDF 公式', () => {
    expect(respKey.equals(manualRespKey)).toBe(true)
    expect(ticketKey.equals(manualTicketKey)).toBe(true)
    expect(respKey.equals(ticketKey)).toBe(false)

    // 不同 epoch → 不同 key（12h 轮换）；不同 purpose 不可互用。
    expect(nextEpochKey.equals(respKey)).toBe(false)
    expect(genericResponseKey.equals(respKey)).toBe(true)
  })
})
