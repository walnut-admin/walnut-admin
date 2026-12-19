import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * AU-03 / REV-ARCH-07 架构锁：
 * - 有效角色解析统一经 `EffectiveRoleLoaderService`（authorization provider /
 *   data-scope / target protection / role shared 不再各自读 `app.functional.role` 或
 *   复制 junction+realm+status 过滤）；
 * - 请求级 memo 由 `AuthContextMemo` 统一承载：VisitorDeny 与 ALS 拦截器也走同一
 *   memo（不再绕过 memo 直调 provider 造成同请求重复计算）。
 */

const SERVER_ROOT = process.cwd()

function source(relativePath: string): string {
  return readFileSync(resolve(SERVER_ROOT, relativePath), 'utf8')
}

const CALL_SITES = [
  'libs/guards/src/authorization/rbac-authorization.provider.ts',
  'libs/system/src/data-scope/data-scope.service.ts',
  'libs/system/src/role/shared/role.shared.service.ts',
] as const

describe('effective role loader drift：单一 loader + 请求级 memo', () => {
  it.each(CALL_SITES)('%s 经 EffectiveRoleLoaderService 解析有效角色/绑定', (file) => {
    const code = source(file)
    expect(code).toContain('EffectiveRoleLoaderService')
    expect(code).not.toContain('getFunctionalRole()')
    expect(code).not.toContain('resolveWalnutEffectiveRoles(')
  })

  it('数据权限服务不再重复手写 user/junction/role 加载与 functionalRole 解析', () => {
    const code = source('libs/system/src/data-scope/data-scope.service.ts')
    expect(code).not.toContain('loadUserAndBoundRoles')
    expect(code).not.toContain('this.scopeResolverService')
    expect(code).toContain('effectiveRoleLoader.loadUserRoleContext(')
    expect(code).toContain('effectiveRoleLoader.resolveEffectiveRoles(')
  })

  it('authorization provider 不再注入/直读 userRepo/roleRepo/functionalRole', () => {
    const code = source('libs/guards/src/authorization/rbac-authorization.provider.ts')
    expect(code).not.toContain('SysUserRepositoryService')
    expect(code).not.toContain('SharedScopeResolverService')
    expect(code).not.toContain('AppTechCacheAppSettingsService')
    expect(code).toContain('effectiveRoleLoader.loadUserRoleContext(')
  })

  it('visitor guard 与 ALS 拦截器共用 AuthContextMemo（同请求单次计算）', () => {
    expect(source('libs/guards/src/guards/visitor.guard.ts')).toContain(
      'getWalnutAdminAuthContextMemo',
    )
    expect(source('libs/guards/src/interceptors/request/als.interceptor.ts')).toContain(
      'getWalnutAdminAuthContextMemo',
    )
  })
})
