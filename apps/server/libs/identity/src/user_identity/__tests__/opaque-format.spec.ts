import { describe, expect, it } from 'vitest'
import {
  isOpaquePasswordMetadataCompatible,
  LEGACY_APP_PASSWORD_IDENTITY_FORMAT,
  resolveOpaquePasswordStatus,
} from '../opaque-format'

describe('opaque 口令身份 format 兼容门禁', () => {
  it.each([
    ['无 metadata', undefined, true],
    ['null', null, true],
    ['空对象（存量 admin OPAQUE）', {}, true],
    ['空 format 字符串', { format: '' }, true],
    ['opaque-v1', { format: 'opaque-v1', algo: 'opaque', version: 1 }, true],
    ['legacy app-password-v1', { format: LEGACY_APP_PASSWORD_IDENTITY_FORMAT }, false],
    ['未知显式 format', { format: 'future-v9' }, false],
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

  it('存量 admin OPAQUE（metadata={}）：同样可用', () => {
    expect(resolveOpaquePasswordStatus({ metadata: {}, status: true, verified: true })).toEqual({
      set: true,
      usable: true,
      resetRequired: false,
    })
  })

  it('legacy app-password-v1 行：set=true / usable=false / resetRequired=true', () => {
    expect(
      resolveOpaquePasswordStatus({
        metadata: { format: 'app-password-v1', algo: 'argon2id' },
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
