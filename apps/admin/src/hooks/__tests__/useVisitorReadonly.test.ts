import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  profile: {} as {
    roles_list?: Array<{ id?: string | null; roleName?: string | null; status?: boolean }>
    currentRole?: string | null
  },
  permissions: [] as string[],
}))

vi.mock('@/store/modules/user/user-profile', () => ({
  useAppStoreUserProfile: () => ({ profile: mocks.profile }),
}))

vi.mock('@/store/modules/user/user-permission', () => ({
  useAppStoreUserPermission: () => ({ permissions: mocks.permissions }),
}))

const { useVisitorReadonly } = await import('../useVisitorReadonly')

const visitorRole = { id: 'role-visitor', roleName: 'visitor', status: true }
const adminRole = { id: 'role-admin', roleName: 'admin', status: true }

describe('useVisitorReadonly 页面级访客门禁（REV-CLIENT-03/05）', () => {
  beforeEach(() => {
    mocks.profile = { roles_list: [adminRole], currentRole: adminRole.id }
    mocks.permissions = ['system:user:list', 'system:user:create']
  })

  it('普通用户：visitorOnly=false 且 canAccess=true', () => {
    const { visitorOnly, canAccess } = useVisitorReadonly()

    expect(visitorOnly.value).toBe(false)
    expect(canAccess.value).toBe(true)
  })

  it('仅 visitor 角色：visitorOnly=true 且 canAccess=false', () => {
    mocks.profile = { roles_list: [visitorRole], currentRole: visitorRole.id }
    mocks.permissions = ['system:user:list', 'system:device:list']

    const { visitorOnly, canAccess } = useVisitorReadonly()

    expect(visitorOnly.value).toBe(true)
    expect(canAccess.value).toBe(false)
  })

  it('当前角色 visitor 但合并了业务写权限（COMBINE）：不误判为 visitor-only', () => {
    mocks.profile = { roles_list: [visitorRole, adminRole], currentRole: visitorRole.id }
    mocks.permissions = ['system:user:list', 'system:user:create']

    const { visitorOnly, canAccess } = useVisitorReadonly()

    expect(visitorOnly.value).toBe(false)
    expect(canAccess.value).toBe(true)
  })
})
