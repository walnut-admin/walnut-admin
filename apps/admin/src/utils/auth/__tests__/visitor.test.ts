import { describe, expect, it } from 'vitest'
import { isVisitorOnlyUser, isVisitorReadOnlyPermission } from '@/utils/auth/visitor'

const visitorRole = { id: 'role-visitor', roleName: 'visitor', status: true }
const adminRole = { id: 'role-admin', roleName: 'admin', status: true }

describe('visitor-only 判定（CL-06）', () => {
  it('角色集合仅 visitor → visitor-only', () => {
    expect(
      isVisitorOnlyUser({
        roles_list: [visitorRole],
        currentRole: visitorRole.id,
      }),
    ).toBe(true)
  })

  it('当前角色是 visitor 且权限只有只读后缀（SWITCH 生效集合仅 visitor）→ visitor-only', () => {
    expect(
      isVisitorOnlyUser(
        {
          roles_list: [visitorRole, adminRole],
          currentRole: visitorRole.id,
        },
        ['system:user:list', 'system:menu:read', 'app:shared:ali:sts'],
      ),
    ).toBe(true)
  })

  it('combine visitor + 业务角色带写权限 → 不是 visitor-only', () => {
    expect(
      isVisitorOnlyUser(
        {
          roles_list: [visitorRole, adminRole],
          currentRole: visitorRole.id,
        },
        ['system:menu:list', 'system:user:create'],
      ),
    ).toBe(false)
  })

  it('当前角色不是 visitor / 无角色 / profile 为空 → false', () => {
    expect(
      isVisitorOnlyUser(
        {
          roles_list: [visitorRole, adminRole],
          currentRole: adminRole.id,
        },
        ['system:menu:list'],
      ),
    ).toBe(false)
    expect(isVisitorOnlyUser({ roles_list: [], currentRole: null })).toBe(false)
    expect(isVisitorOnlyUser(undefined)).toBe(false)
  })

  it('权限串为空（尚未加载）时不误判为 visitor-only', () => {
    expect(
      isVisitorOnlyUser(
        {
          roles_list: [visitorRole, adminRole],
          currentRole: visitorRole.id,
        },
        [],
      ),
    ).toBe(false)
  })

  it('只读后缀口径与 server 一致（含 ALI STS，不含写动作）', () => {
    expect(isVisitorReadOnlyPermission('system:menu:list')).toBe(true)
    expect(isVisitorReadOnlyPermission('app:monitor:server:cpu')).toBe(true)
    expect(isVisitorReadOnlyPermission('app:shared:ali:sts')).toBe(true)
    expect(isVisitorReadOnlyPermission('system:user:create')).toBe(false)
    expect(isVisitorReadOnlyPermission('system:user:updateProfile')).toBe(false)
  })
})
