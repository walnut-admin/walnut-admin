import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { buildSignV2Raw, SIGN_V2_EPOCH_MS } from '@walnut/utils/sign-raw'
import { describe, expect, it } from 'vitest'

import {
  deriveSignV2AnonymousRequestKey,
  deriveSignV2Key,
  deriveSignV2RequestKey,
  deriveSignV2ResponseKey,
  deriveSignV2TicketKey,
} from '../sign-v2'

/**
 * Sign v2 服务端 helper：
 * - 与客户端 sign-sdk 的 golden vector 逐字节对拍（同一组固定值在 `sdk/sign/src/sign-v2.test.ts` 也断言）；
 * - HKDF purpose 域分离（req / resp / ticket / anon）；
 * - v2 是 v3 全量前唯一回退版本：`SIGN_V2_MODE` 灰度档位（dual/observe/off）与高敏清单已删除。
 */

const GOLDEN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36'
const GOLDEN_RAW =
  'v2\n4:POST\n12:/system/demo\n24:page=1&keyword=%E4%B8%AD\n16:application/json\n' +
  '64:db1e1d174330db0f00974178407b16d090326f28edd3798338fe91c275dc5466\n' +
  '13:1797744000000\n32:0123456789abcdef0123456789abcdef\n6:e41614\n7:st_unit\n' +
  '72:Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36\n'

const GOLDEN_SESSION_KEY_HASH = createHash('sha256').update(Buffer.alloc(32, 7)).digest()

describe('sign v2 golden vector（与 sign-sdk 同值）', () => {
  it('canonical / body hash / kid / HMAC 与客户端固定向量逐字节一致', () => {
    const timestamp = 1797744000000
    const epoch = Math.floor(timestamp / SIGN_V2_EPOCH_MS)
    expect(epoch).toBe(41614)
    expect(`e${epoch}`).toBe('e41614')

    const bodySha256Hex = createHash('sha256').update('{"a":1,"b":"中文"}', 'utf8').digest('hex')
    expect(bodySha256Hex).toBe('db1e1d174330db0f00974178407b16d090326f28edd3798338fe91c275dc5466')

    const raw = buildSignV2Raw({
      method: 'POST',
      path: '/system/demo',
      query: 'page=1&keyword=%E4%B8%AD',
      contentType: 'application/json',
      bodySha256Hex,
      timestamp,
      nonce: '0123456789abcdef0123456789abcdef',
      kid: 'e41614',
      ticketId: 'st_unit',
      ua: GOLDEN_UA,
    })
    expect(raw).toBe(GOLDEN_RAW)

    const key = deriveSignV2RequestKey({
      authSessionKeyHash: GOLDEN_SESSION_KEY_HASH,
      aesKey: 'unit-test-aes-key',
      epoch: 41614,
    })
    const signature = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
    expect(signature).toBe('741ca71803f1396477f7d0e81b6e56e9fc5cd99cd1e5c306ccd2e9cba7d3a3fd')
  })
})

describe('hKDF purpose / epoch 域分离', () => {
  const material = {
    authSessionKeyHash: GOLDEN_SESSION_KEY_HASH,
    aesKey: 'unit-test-aes-key',
  }

  it('req / resp / ticket 三域 key 两两不同，且各自等于独立 HKDF 公式', () => {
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

    const reqKey = deriveSignV2RequestKey({ ...material, epoch })
    const respKey = deriveSignV2ResponseKey({ ...material, epoch })
    const ticketKey = deriveSignV2TicketKey({ ...material, epoch })

    expect(reqKey.equals(manual('req'))).toBe(true)
    expect(respKey.equals(manual('resp'))).toBe(true)
    expect(ticketKey.equals(manual('ticket'))).toBe(true)
    expect(
      new Set([reqKey.toString('hex'), respKey.toString('hex'), ticketKey.toString('hex')]).size,
    ).toBe(3)

    // 不同 epoch → 不同 key（12h 轮换）；不同 purpose 不可互用。
    const nextEpochKey = deriveSignV2RequestKey({ ...material, epoch: epoch + 1 })
    expect(nextEpochKey.equals(reqKey)).toBe(false)
    expect(deriveSignV2Key('request', { ...material, epoch }).equals(reqKey)).toBe(true)
  })

  it('匿名单因子：ikm=sha256(UTF8(aesKey)) / salt=UTf8(aesKey) / info=anon:req:<epoch>；与双因子域隔离', () => {
    const epoch = 41614
    const aesKeyBytes = Buffer.from(material.aesKey, 'utf8')
    const manual = Buffer.from(
      hkdfSync(
        'sha256',
        createHash('sha256').update(aesKeyBytes).digest(),
        aesKeyBytes,
        Buffer.from(`walnut-reqsign-v2:anon:req:${epoch}`, 'utf8'),
        32,
      ),
    )
    const anonKey = deriveSignV2AnonymousRequestKey(material.aesKey, epoch)
    expect(anonKey.equals(manual)).toBe(true)

    const dualKey = deriveSignV2RequestKey({ ...material, epoch })
    expect(anonKey.equals(dualKey)).toBe(false)
    // 也不是 v1 单因子 HMAC key = aesKey 原文
    expect(anonKey.equals(aesKeyBytes)).toBe(false)
  })
})
