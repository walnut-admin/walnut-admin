import { WalnutAdminConstDecoratorRoleMetadataKey } from '@walnut-server/const/decorator/role'
import { Role } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { WalnutAdminDecoratorHasRole } from '../hasRole.decorator'

/**
 * `@HasRole` 的**类型面**收口：签名从 `RoleType | RoleType[]` 收窄为
 * `RoleType | [RoleType, ...RoleType[]]` —— 空数组在编译期就被拒，运行期
 * `roles.guard` 的「空数组 fail-closed」判据保留（防运行期元数据伪造 / 动态注入）。
 * `@ts-expect-error` 是本文件参与 `types:check` 时的机械断言：签名若退回数组，
 * 指令会变成 unused 并直接红。
 */
class ProbeController {
  @WalnutAdminDecoratorHasRole([Role.ADMIN, Role.ROOT], 'or')
  handler() {}

  @WalnutAdminDecoratorHasRole(Role.ROOT)
  single() {}
}

describe('walnutAdminDecoratorHasRole 非空元组签名', () => {
  function metadataOf(propertyKey: 'handler' | 'single'): unknown {
    const descriptor = Object.getOwnPropertyDescriptor(ProbeController.prototype, propertyKey)
    // 方法装饰器把元数据挂在 descriptor.value（函数对象）上
    const target = descriptor?.value as object
    return Reflect.getMetadata(WalnutAdminConstDecoratorRoleMetadataKey.ROLE, target)
  }

  it('数组形态照常写入元数据（调用方零改动）', () => {
    expect(metadataOf('handler')).toEqual([Role.ADMIN, Role.ROOT])
  })

  it('单角色形态照常写入元数据', () => {
    expect(metadataOf('single')).toBe(Role.ROOT)
  })

  it('空数组在类型层被拒（运行期判据仍由 roles.guard 兜底）', () => {
    // @ts-expect-error 空数组不满足 [RoleType, ...RoleType[]]
    const decorate = () => WalnutAdminDecoratorHasRole([])

    expect(decorate).toBeTypeOf('function')
  })
})
