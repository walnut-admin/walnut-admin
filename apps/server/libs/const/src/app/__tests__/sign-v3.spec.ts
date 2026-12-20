import { resolveSignV3Capabilities, WalnutAdminConstSignV3Mode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { resolveSignV3Mode } from '../sign-v3'

/**
 * `SIGN_V3_MODE` 服务端解析单测（ADR 0055 §5.4 / §8.1）：
 * 缺省 / 非法 → off（fail-closed，不意外开启 v3）；`SIGN_V2_MODE` 已删除（v2 恒为回退版）。
 */
describe('resolveSignV3Mode', () => {
  it('缺省 / 空串 / 非法值 → off', () => {
    expect(resolveSignV3Mode(undefined)).toBe('off')
    expect(resolveSignV3Mode(null)).toBe('off')
    expect(resolveSignV3Mode('')).toBe('off')
    expect(resolveSignV3Mode('requird')).toBe('off')
    expect(resolveSignV3Mode('on')).toBe('off')
  })

  it('四态透传（大小写 / 空白归一）', () => {
    expect(resolveSignV3Mode('off')).toBe('off')
    expect(resolveSignV3Mode('observe')).toBe('observe')
    expect(resolveSignV3Mode(' prefer ')).toBe('prefer')
    expect(resolveSignV3Mode('REQUIRED')).toBe('required')
  })
})

describe('resolveSignV3Capabilities（status.signVersions 真源）', () => {
  it('off → [2] / 2 / false；observe → [2,3] / 2 / false', () => {
    expect(resolveSignV3Capabilities('off')).toEqual({
      mode: 'off',
      accepted: [2],
      recommended: 2,
      required: false,
    })
    expect(resolveSignV3Capabilities('observe')).toEqual({
      mode: 'observe',
      accepted: [2, 3],
      recommended: 2,
      required: false,
    })
  })

  it('prefer → [2,3] / 3 / false；required → [3] / 3 / true', () => {
    expect(resolveSignV3Capabilities('prefer')).toEqual({
      mode: 'prefer',
      accepted: [2, 3],
      recommended: 3,
      required: false,
    })
    expect(resolveSignV3Capabilities('required')).toEqual({
      mode: 'required',
      accepted: [3],
      recommended: 3,
      required: true,
    })
  })

  it('非法 mode → off（与 server resolver 同口径）', () => {
    expect(resolveSignV3Capabilities('bogus').mode).toBe(WalnutAdminConstSignV3Mode.OFF)
  })
})
