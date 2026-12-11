import { Global, Module } from '@nestjs/common'
import { SysUserRepositoryModule } from '@walnut-server/identity'
import { SharedScopeResolverModule } from '@walnut-server/scope-resolver'
import { DataScopeModule, SysMenuRepositoryModule, SysRoleRepoModule } from '@walnut-server/system'
import { WALNUT_ADMIN_AUTHORIZATION_PROVIDER } from './authorization.port'
import { RbacAuthorizationProvider } from './rbac-authorization.provider'

/**
 * 授权端口绑定（P2-1，2026-12-11）。
 *
 * `@Global`：消费方横跨多个模块 —— `permission.guard`（被任意 controller 的
 * `@HasPermission` 经 `UseGuards` 实例化）、`roles.guard`、`AppKeyCurrentGuard`
 * （app-domain 的 key 模块），以及后续 `DataScope` 消费方。绑定跟随实现所在层
 * （guards 装配层），app 组合根只 import 本模块一次。
 *
 * 无循环依赖：guards → system / identity / scope-resolver 都是允许的单向依赖。
 */
@Global()
@Module({
  imports: [
    SysUserRepositoryModule,
    SysRoleRepoModule,
    SysMenuRepositoryModule,
    DataScopeModule,
    SharedScopeResolverModule,
  ],
  providers: [
    RbacAuthorizationProvider,
    {
      provide: WALNUT_ADMIN_AUTHORIZATION_PROVIDER,
      useExisting: RbacAuthorizationProvider,
    },
  ],
  exports: [WALNUT_ADMIN_AUTHORIZATION_PROVIDER, RbacAuthorizationProvider],
})
export class WalnutAdminAuthorizationModule {}
