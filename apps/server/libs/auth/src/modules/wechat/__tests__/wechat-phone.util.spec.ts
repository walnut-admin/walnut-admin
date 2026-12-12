import { describe, expect, it } from 'vitest'
import { maskWechatIdentifier, normalizeWechatPhone } from '../wechat-phone.util'

/**
 * 手机号规范化：`86` → 11 位 pure；非 86 → `+区号+pure`。
 * 双端（微信返回 / identity 查找键）必须同一形态，否则查重永远 miss。
 */
describe('normalizeWechatPhone', () => {
  it('大陆 86：用 purePhoneNumber（不带 +86）', () => {
    expect(
      normalizeWechatPhone({
        phoneNumber: '+8613800138000',
        purePhoneNumber: '13800138000',
        countryCode: '86',
      }),
    ).toEqual({ loginValue: '13800138000', countryCode: '86' })
  })

  it('非 86：`+{countryCode}{purePhoneNumber}`', () => {
    expect(
      normalizeWechatPhone({
        phoneNumber: '+14155550123',
        purePhoneNumber: '4155550123',
        countryCode: '1',
      }),
    ).toEqual({ loginValue: '+14155550123', countryCode: '1' })
  })

  it('trim 区号与号码（不改数字本身）', () => {
    expect(
      normalizeWechatPhone({
        phoneNumber: '+86 13800138000',
        purePhoneNumber: ' 13800138000 ',
        countryCode: ' 86 ',
      }),
    ).toEqual({ loginValue: '13800138000', countryCode: '86' })
  })
})

describe('maskWechatIdentifier', () => {
  it('保留首尾 4 位，中间掩码；长度不足 8 时整体掩码', () => {
    expect(maskWechatIdentifier('openid-1234567890')).toBe('open*********7890')
    expect(maskWechatIdentifier('short')).toBe('*****')
  })
})
