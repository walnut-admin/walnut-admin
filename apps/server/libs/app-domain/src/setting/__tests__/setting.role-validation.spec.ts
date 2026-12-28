import { WalnutAdminConstSafeRoleId } from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { describe, expect, it, vi } from 'vitest'
import {
  assertDefaultRoleAssignable,
  isSafeDefaultRoleId,
  parseDefaultRoleFromSettingValue,
} from '../setting.role-validation'

/**
 * `app.functional.role.defaultRole` 的写通道判据。
 * 这里只测纯校验（角色查询用桩），设置 service / repo 的接线在各自 spec 里钉。
 */
const VALID_ROLE_ID = 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6'

function valueOf(defaultRole: string) {
  return JSON.stringify({ scope: 'global', globalValue: 'combinable', defaultRole })
}

function roleRepoOf(
  role: {
    id: string
    roleName: string
    status: boolean
    isSuper?: boolean
    isProtected?: boolean
  } | null,
) {
  return { findById: vi.fn(async () => role) }
}

describe('parseDefaultRoleFromSettingValue', () => {
  it('合法 JSON 取出 defaultRole 原值', () => {
    expect(parseDefaultRoleFromSettingValue(valueOf(VALID_ROLE_ID))).toBe(VALID_ROLE_ID)
  })

  it.each(['not-json', '[]', 'null', '{"defaultRole":""}', '{"defaultRole":1}', '{}'])(
    '非法形态 %s → 40099',
    (raw) => {
      expect(() => parseDefaultRoleFromSettingValue(raw)).toThrow(
        WalnutAdminExceptionRequestDataError,
      )
    },
  )
})

describe('isSafeDefaultRoleId', () => {
  it('safe role id 大小写 / 连字符归一后命中', () => {
    const safeRoleId = WalnutAdminConstSafeRoleId[0]
    if (safeRoleId === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')

    expect(isSafeDefaultRoleId(safeRoleId)).toBe(true)
    expect(isSafeDefaultRoleId(safeRoleId.toUpperCase())).toBe(true)
    // 去连字符形态同样归一命中（PG 接受 32 位无连字符 uuid；宁可多拦不可漏拦）
    expect(isSafeDefaultRoleId(safeRoleId.replaceAll('-', ''))).toBe(true)
  })
})

describe('assertDefaultRoleAssignable', () => {
  it('active / 非 super / 非 protected / 非 safe 角色 → 放行', async () => {
    await expect(
      assertDefaultRoleAssignable(
        valueOf(VALID_ROLE_ID),
        roleRepoOf({
          id: VALID_ROLE_ID,
          roleName: 'operator',
          status: true,
          isSuper: false,
          isProtected: false,
        }) as never,
      ),
    ).resolves.toBeUndefined()
  })

  it('defaultRole 命中 safe role id → 40000（即使角色行是普通角色）', async () => {
    const safeRoleId = WalnutAdminConstSafeRoleId[0]
    if (safeRoleId === undefined) throw new Error('WalnutAdminConstSafeRoleId 不应为空')
    const repo = roleRepoOf({
      id: safeRoleId,
      roleName: 'operator',
      status: true,
      isSuper: false,
      isProtected: false,
    })

    await expect(
      assertDefaultRoleAssignable(valueOf(safeRoleId.toUpperCase()), repo as never),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(repo.findById).not.toHaveBeenCalled()
  })

  it('super / protected 角色 → 40000（按显式属性，不按角色名）', async () => {
    await expect(
      assertDefaultRoleAssignable(
        valueOf('11111111-1111-4111-8111-111111111111'),
        roleRepoOf({
          id: VALID_ROLE_ID,
          roleName: 'operator',
          status: true,
          isSuper: true,
        }) as never,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    await expect(
      assertDefaultRoleAssignable(
        valueOf('11111111-1111-4111-8111-111111111111'),
        roleRepoOf({
          id: VALID_ROLE_ID,
          roleName: 'operator',
          status: true,
          isProtected: true,
        }) as never,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
  })

  it('角色不存在 / 停用 → 40000', async () => {
    await expect(
      assertDefaultRoleAssignable(valueOf(VALID_ROLE_ID), roleRepoOf(null) as never),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    await expect(
      assertDefaultRoleAssignable(
        valueOf(VALID_ROLE_ID),
        roleRepoOf({
          id: VALID_ROLE_ID,
          roleName: 'operator',
          status: false,
        }) as never,
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
  })
})
