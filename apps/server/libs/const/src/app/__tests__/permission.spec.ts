import { describe, expect, it } from 'vitest'

import { isWalnutAdminVisitorReadOnlyPermission } from '../permission'

/**
 * visitor 只读后缀白名单（产品语义）。
 *
 * visitor = 所有页面可见 + 只读；写权限只能来自其他角色。这里钉住「哪些后缀算只读」，
 * 防止后续把 `:create` / `:recover:mine` 之类误并入 visitor 权限串（回归）。
 */
describe('visitor 只读权限后缀', () => {
  it.each([
    'system:user:list',
    'system:user:read',
    'system:menu:tree',
    'system:user:detail',
    'system:user:export',
    'system:user:download',
    'system:log:operate:getDevice',
    'app:monitor:server:cpu',
    'app:monitor:server:memory',
    'app:health:postgres',
    'app:shared:ali:sts',
  ])('%s 属于 visitor 只读', (permission) => {
    expect(isWalnutAdminVisitorReadOnlyPermission(permission)).toBe(true)
  })

  it.each([
    'system:user:create',
    'system:user:update',
    'system:user:delete',
    'system:user:deleteMany',
    'system:deleted:recover',
    'system:deleted:recover:mine',
    'system:user:pass:clear',
    'system:device:getCurrentUser',
    'system:device:getHistoryUsers',
    'system:device:ban',
    'system:device:unban',
    'system:device:unlock',
    'system:user:device:unlock',
    'app:monitor:cache:clear',
    'system:locale:refresh',
    'system:user:reset',
    'system:user:lock',
    'system:dict:type:update',
    'system:setting:create',
  ])('%s 不属于 visitor 只读（写/清/重置/锁定/设备隐私反查）', (permission) => {
    expect(isWalnutAdminVisitorReadOnlyPermission(permission)).toBe(false)
  })
})
