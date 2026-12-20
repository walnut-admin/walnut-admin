import { RequestMethod } from '@nestjs/common'
import {
  GUARDS_METADATA,
  HEADERS_METADATA,
  INTERCEPTORS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants'
import { WalnutAdminConstDecoratorAuthMetadataKey } from '@walnut-server/const/decorator/auth'
import { WalnutAdminConstDecoratorPermissionMetadataKey } from '@walnut-server/const/decorator/permissions'
import {
  WalnutAdminConstDecoratorRoleMetadataKey,
  WalnutAdminConstDecoratorRoleMode,
} from '@walnut-server/const/decorator/role'
import {
  WALNUT_ADMIN_CONST_DECORATOR_VISITOR_DENY_KEY,
  WalnutAdminGuardVisitorDeny,
  WalnutAdminInterceptorResponseLooseSerializer,
} from '@walnut-server/guards'
import { AppPermissions, AppRoutes, Realm, Role } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { AppMonitorOpsController } from '../ops.controller'

/**
 * 运维总览 controller 的静态元数据门禁（不起 HTTP / 不连 DB）：
 * admin realm + root/developer OR + VisitorDeny + 复用 app:monitor:server:system；
 * 唯一路由 GET overview（无写方法）、no-store、loose serializer、不新增 guard / 不 Public。
 */

const controller = AppMonitorOpsController
const handler = Object.getOwnPropertyDescriptor(AppMonitorOpsController.prototype, 'getOverview')
  ?.value as (this: AppMonitorOpsController) => Promise<unknown>

describe('appMonitorOpsController：只读路由与权限元数据', () => {
  it('类级：admin realm + root/developer OR + VisitorDeny + loose serializer', () => {
    expect(Reflect.getMetadata(WalnutAdminConstDecoratorAuthMetadataKey.REALM, controller)).toEqual(
      [Realm.ADMIN],
    )
    expect(Reflect.getMetadata(WalnutAdminConstDecoratorRoleMetadataKey.ROLE, controller)).toEqual([
      Role.ROOT,
      Role.DEVELOPER,
    ])
    expect(
      Reflect.getMetadata(WalnutAdminConstDecoratorRoleMetadataKey.ROLE_MODE, controller),
    ).toBe(WalnutAdminConstDecoratorRoleMode.OR)
    expect(Reflect.getMetadata(WALNUT_ADMIN_CONST_DECORATOR_VISITOR_DENY_KEY, controller)).toBe(
      true,
    )
    expect(Reflect.getMetadata(INTERCEPTORS_METADATA, controller)).toContain(
      WalnutAdminInterceptorResponseLooseSerializer,
    )
  })

  it('方法级：复用 app:monitor:server:system 权限（零新权限 / 零 seed）', () => {
    expect(
      Reflect.getMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION, handler),
    ).toBe(AppPermissions.MONITOR.SERVER.SYSTEM)
    expect(
      Reflect.getMetadata(WalnutAdminConstDecoratorPermissionMetadataKey.PERMISSION_MODE, handler),
    ).toBe('and')
    // 权限点必须是现有 app/monitor/server/sys 同款的 app:monitor:server:system
    expect(AppPermissions.MONITOR.SERVER.SYSTEM).toBe('app:monitor:server:system')
  })

  it('唯一 handler 是 GET overview，挂在 /app/monitor/ops 下；无写路由', () => {
    expect(Reflect.getMetadata(PATH_METADATA, controller)).toBe(AppRoutes.MONITOR_OPS)
    expect(AppRoutes.MONITOR_OPS).toBe('/app/monitor/ops')
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('overview')
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET)

    const handlerNames = Object.getOwnPropertyNames(AppMonitorOpsController.prototype).filter(
      (name) => name !== 'constructor',
    )
    expect(handlerNames).toEqual(['getOverview'])
  })

  it('响应头 Cache-Control: no-store（实时运维数据禁止浏览器 / 代理缓存）', () => {
    expect(Reflect.getMetadata(HEADERS_METADATA, handler)).toEqual([
      { name: 'Cache-Control', value: 'no-store' },
    ])
  })

  it('不新增 guard / 不 Public（走全局 14 元 guard 链 + 正常成功壳，不挂 @FreeResponse）', () => {
    // @VisitorDeny 组合了 UseGuards(WalnutAdminGuardVisitorDeny)（现有 monitor/server 同款）；
    // 除此之外不得再绑任何 controller / handler 级 guard
    expect(Reflect.getMetadata(GUARDS_METADATA, controller)).toEqual([WalnutAdminGuardVisitorDeny])
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toBeUndefined()
    expect(
      Reflect.getMetadata(WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC, controller),
    ).toBeUndefined()
    expect(
      Reflect.getMetadata(WalnutAdminConstDecoratorAuthMetadataKey.PUBLIC, handler),
    ).toBeUndefined()
    expect(
      Reflect.getMetadata(WalnutAdminConstDecoratorAuthMetadataKey.AUTHENTICATED_ONLY, controller),
    ).toBeUndefined()
  })

  it('getOverview 原样返回 service 的只读快照', async () => {
    const snapshot = { generatedAt: '2026-12-21T00:00:00.000Z', cached: false }
    const getOverview = vi.fn(async () => snapshot)
    const controllerInstance = new AppMonitorOpsController({
      getOverview,
    } as unknown as ConstructorParameters<typeof AppMonitorOpsController>[0])

    await expect(controllerInstance.getOverview()).resolves.toBe(snapshot)
    expect(getOverview).toHaveBeenCalledTimes(1)
  })
})
