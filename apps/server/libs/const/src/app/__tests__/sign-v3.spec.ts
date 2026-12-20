import {
  resolveSignV3Capabilities,
  WalnutAdminConstSignV3Mode,
} from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { resolveSignV3Mode } from '../sign-v3'

/**
 * `SIGN_V3_MODE` 服务端解析单测（ADR 0055 §5.4 / §8.1）：
 * 缺省 / 非法 → off（fail-closed，不意外开启 v3）；`SIGN_V2_MODE=off` → 强制 v3 off。
 */
describe('resolveSignV3Mode', () => {
  it('缺省 / 空串 / 非法值 → off', () => {
    expect(resolveSignV3Mode(undefined, 'required')).toBe('off')
    expect(resolveSignV3Mode(null, 'required')).toBe('off')
    expect(resolveSignV3Mode('', 'required')).toBe('off')
    expect(resolveSignV3Mode('requird', 'required')).toBe('off')
    expect(resolveSignV3Mode('on', 'required')).toBe('off')
  })

  it('四态透传（大小写 / 空白归一）', () => {
    expect(resolveSignV3Mode('off', 'required')).toBe('off')
    expect(resolveSignV3Mode('observe', 'required')).toBe('observe')
    expect(resolveSignV3Mode(' prefer ', 'required')).toBe('prefer')
    expect(resolveSignV3Mode('REQUIRED', 'required')).toBe('required')
  })

  it('sign v2 off（仅 v1 回滚）→ 强制 v3 off（组合不可解释）', () => {
    expect(resolveSignV3Mode('observe', 'off')).toBe('off')
    expect(resolveSignV3Mode('prefer', 'off')).toBe('off')
    expect(resolveSignV3Mode('required', 'off')).toBe('off')
    expect(resolveSignV3Mode(undefined, 'off')).toBe('off')
  })

  it('v2 mode 大小写/空白归一（V3R-05）：" OFF " / "Off" 与 "off" 同口径强制 v3 off', () => {
    for (const rawV2 of [' OFF ', 'Off', ' off ', 'off']) {
      expect(resolveSignV3Mode('required', rawV2)).toBe('off')
      expect(resolveSignV3Mode('observe', rawV2)).toBe('off')
    }
    // 未知 v2 mode 不触发强制 off（由 resolveSignV2Config 归 required；v1 由 guard required 封堵）
    expect(resolveSignV3Mode('required', 'bogus')).toBe('required')
  })

  it('非 off 的 v2 模式不影响 v3 解析', () => {
    expect(resolveSignV3Mode('observe', 'dual')).toBe('observe')
    expect(resolveSignV3Mode('prefer', 'observe')).toBe('prefer')
    expect(resolveSignV3Mode('required', undefined)).toBe('required')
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
