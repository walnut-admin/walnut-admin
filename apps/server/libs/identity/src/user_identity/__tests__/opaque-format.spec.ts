import { describe, expect, it } from 'vitest'
import { isOpaquePasswordMetadataCompatible, resolveOpaquePasswordStatus } from '../opaque-format'

describe('opaque 口令身份 format 门禁', () => {
  it.each([
    ['无 metadata', undefined, false],
    ['null', null, false],
    ['空对象（缺 format）', {}, false],
    ['空 format 字符串', { format: '' }, false],
    ['opaque-v1', { format: 'opaque-v1', algo: 'opaque', version: 1 }, true],
    ['未知显式 format', { format: 'future-format-v9' }, false],
  ] as const)('%s → %s', (_label, metadata, expected) => {
    expect(isOpaquePasswordMetadataCompatible(metadata)).toBe(expected)
  })
})

describe('resolveOpaquePasswordStatus', () => {
  it('无行：set=false / usable=false / resetRequired=false', () => {
    expect(resolveOpaquePasswordStatus(null)).toEqual({
      set: false,
      usable: false,
      resetRequired: false,
    })
  })

  it('可用 opaque-v1 行：set=true / usable=true / resetRequired=false', () => {
    expect(
      resolveOpaquePasswordStatus({
        metadata: { format: 'opaque-v1', algo: 'opaque', version: 1 },
        status: true,
        verified: true,
      }),
    ).toEqual({ set: true, usable: true, resetRequired: false })
  })

  it('缺 format / 未知 format 行：set=true / usable=false / resetRequired=true', () => {
    expect(resolveOpaquePasswordStatus({ metadata: {}, status: true, verified: true })).toEqual({
      set: true,
      usable: false,
      resetRequired: true,
    })

    expect(
      resolveOpaquePasswordStatus({
        metadata: { format: 'future-format-v9' },
        status: true,
        verified: true,
      }),
    ).toEqual({ set: true, usable: false, resetRequired: true })
  })

  it('格式兼容但 status/verified 不可用：resetRequired=true', () => {
    expect(
      resolveOpaquePasswordStatus({
        metadata: { format: 'opaque-v1' },
        status: true,
        verified: false,
      }),
    ).toEqual({ set: true, usable: false, resetRequired: true })

    expect(
      resolveOpaquePasswordStatus({
        metadata: { format: 'opaque-v1' },
        status: false,
        verified: true,
      }),
    ).toEqual({ set: true, usable: false, resetRequired: true })
  })
})
