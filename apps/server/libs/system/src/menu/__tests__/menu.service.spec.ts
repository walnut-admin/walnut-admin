import type { ClassConstructor } from 'class-transformer'
import type { WalnutRealmWriteActor } from '../../realm-write'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { plainToInstance } from 'class-transformer'
import { describe, expect, it } from 'vitest'

import {
  SYS_MENU_META_FIELD_MAP,
  SysMenuDTOCreateRequest,
  SysMenuDTOUpdateRequest,
} from '../dto/menu.dto'
import { SysMenuService } from '../menu.service'

/**
 * menu.service.update 真 PATCH 契约（F1）：未给顶层列不进 payload；显式 null 保留；
 * meta 给了即 19 列全量产出、不给则 meta 列不动。
 * REV-ARCH-20：仅权限相关列（permission/status/show/realm）变化触发权限缓存全量失效；
 * title/icon/order/type 等只影响实时组装的菜单树、不缓存。
 * REV-SEC-04：create 也触发全量失效（visitor 只读权限来自全量可见菜单）。
 * realm-write：update/delete/create 按目标行 realm 判权。
 * 数据库级落库由 `menu.api-spec.ts` 覆盖。
 */

interface UpdateCall {
  id: string
  payload: Record<string, unknown>
}

class FakeMenuBasicRepo {
  readonly updateCalls: UpdateCall[] = []
  readonly createdPayloads: Record<string, unknown>[] = []
  readonly deletedIds: string[] = []

  constructor(private readonly row: Record<string, unknown>) {}

  async readById(_id: string) {
    return { ...this.row }
  }

  async update(id: string, payload: Record<string, unknown>) {
    this.updateCalls.push({ id, payload })
    return { ...this.row, ...payload }
  }

  async create(payload: Record<string, unknown>) {
    this.createdPayloads.push(payload)
    return { ...this.row, ...payload }
  }

  async deleteSoftById(id: string) {
    this.deletedIds.push(id)
    return { ...this.row }
  }
}

function createService(row: Record<string, unknown> = {}) {
  const repo = new FakeMenuBasicRepo({
    id: 'menu-1',
    type: 'menu',
    name: 'origin-name',
    title: 'menu.title.origin',
    path: '/origin',
    icon: 'mdi:origin',
    permission: null,
    show: true,
    status: true,
    realm: 'admin',
    ...row,
  })
  const cleared: number[] = []
  const menuShared = {
    clearAllPermissionsCache: async () => {
      cleared.push(cleared.length + 1)
    },
  }
  const service = new SysMenuService(repo as never, menuShared as never, {} as never, {} as never)
  return { repo, cleared, service }
}

/** 与全局 ValidationPipe 同口径（main.ts：transform + exposeUnsetFields: false） */
function parse<T>(dto: ClassConstructor<T>, body: Record<string, unknown>): T {
  return plainToInstance(dto, body, { exposeUnsetFields: false })
}

describe('menu service update：只写调用方提供的列（真 PATCH）', () => {
  it('只给 name ⇒ payload 只有 name，title/path/icon 等未给列不出现（更不写 null）', async () => {
    const { repo, cleared, service } = createService()
    const dto = parse(SysMenuDTOUpdateRequest, { name: 'only-name' })

    await service.update('menu-1', dto)

    expect(repo.updateCalls).toHaveLength(1)
    const [updateCall] = repo.updateCalls
    if (!updateCall) throw new Error('应有一次 update 调用')
    const payload = updateCall.payload
    expect(payload).toEqual({ name: 'only-name' })
    expect(Object.keys(payload)).not.toContain('title')
    expect(Object.keys(payload)).not.toContain('path')
    expect(Object.keys(payload).every((key) => payload[key] !== null)).toBe(true)
    // name 只影响菜单树 / 路由派生（实时组装），不进入权限缓存 → 不触发全清
    expect(cleared).toEqual([])
  })

  it('只给 meta.permission ⇒ 19 个拍平列整体产出（缺省键回默认值），顶层 name/title 不进 payload', async () => {
    const { repo, cleared, service } = createService()
    const dto = parse(SysMenuDTOUpdateRequest, { meta: { permission: 'system:menu:probe' } })

    await service.update('menu-1', dto)

    const [updateCall] = repo.updateCalls
    if (!updateCall) throw new Error('应有一次 update 调用')
    const payload = updateCall.payload
    expect(payload.permission).toBe('system:menu:probe')
    expect(Object.keys(payload).sort()).toEqual(
      SYS_MENU_META_FIELD_MAP.map(([, columnKey]) => columnKey).sort(),
    )
    expect(Object.keys(payload)).not.toContain('name')
    expect(Object.keys(payload)).not.toContain('title')
    // permission 真变化 ⇒ 全量清权限缓存（F3）
    expect(cleared).toHaveLength(1)
  })

  it('显式传 null（清空 title）⇒ 原样进 payload', async () => {
    const { repo, service } = createService()
    const dto = parse(SysMenuDTOUpdateRequest, { title: null })

    await service.update('menu-1', dto)

    expect(repo.updateCalls[0]?.payload).toEqual({ title: null })
  })

  it('不给 meta ⇒ meta 列一个都不进 payload', async () => {
    const { repo, service } = createService()
    const dto = parse(SysMenuDTOUpdateRequest, { icon: 'mdi:updated' })

    await service.update('menu-1', dto)

    const [updateCall] = repo.updateCalls
    if (!updateCall) throw new Error('应有一次 update 调用')
    const payload = updateCall.payload
    expect(payload).toEqual({ icon: 'mdi:updated' })
    for (const [, columnKey] of SYS_MENU_META_FIELD_MAP) {
      expect(Object.keys(payload)).not.toContain(columnKey)
    }
  })

  it('meta 全量替换仅非权限列（order）变化 → 不清权限缓存', async () => {
    const { cleared, service } = createService()
    const dto = parse(SysMenuDTOUpdateRequest, { meta: { status: true, order: 3 } })

    await service.update('menu-1', dto)

    expect(cleared).toEqual([])
  })

  it('同值 no-op update 不清权限缓存', async () => {
    const { cleared, service } = createService()
    const dto = parse(SysMenuDTOUpdateRequest, { title: 'menu.title.origin' })

    await service.update('menu-1', dto)

    expect(cleared).toEqual([])
  })

  it.each([
    ['permission', { meta: { permission: 'system:menu:probe' } }],
    ['status', { meta: { status: false } }],
    ['visibility(show)', { meta: { show: false } }],
    ['realm', { realm: 'app' }],
  ])('rev-arch-20：权限相关列 %s 变化触发权限缓存全量失效', async (_label, body) => {
    const { cleared, service } = createService()
    const dto = parse(SysMenuDTOUpdateRequest, body)

    await service.update('menu-1', dto)

    expect(cleared).toEqual([1])
  })

  it.each([
    ['title', { title: 'menu.title.updated' }],
    ['icon', { icon: 'mdi:updated' }],
    ['type', { type: 'catalog' }],
    ['name', { name: 'renamed' }],
    ['meta.order', { meta: { order: 3 } }],
  ])(
    'rev-arch-20：非权限列 %s 变化不清权限缓存（菜单树实时组装，不缓存）',
    async (_label, body) => {
      const { cleared, service } = createService()
      const dto = parse(SysMenuDTOUpdateRequest, body)

      await service.update('menu-1', dto)

      expect(cleared).toEqual([])
    },
  )
})

describe('menu service：create 失效权限派生缓存（REV-SEC-04）', () => {
  it('create 可见只读菜单 → 触发全量失效（visitor 只读权限从全量可见菜单派生）', async () => {
    const { repo, cleared, service } = createService()
    const dto = parse(SysMenuDTOCreateRequest, {
      type: 'menu',
      name: 'visitor-readable',
      title: 'menu.title.visitor-readable',
      meta: { permission: 'app:setting:read', show: true, status: true },
    })

    await service.create(dto)

    expect(repo.createdPayloads).toHaveLength(1)
    expect(repo.createdPayloads[0]).toMatchObject({
      name: 'visitor-readable',
      permission: 'app:setting:read',
      show: true,
      status: true,
      realm: 'admin',
    })
    expect(cleared).toEqual([1])
  })
})

describe('menu service：update/delete realm-write 判据（BE-09）', () => {
  const nonRootActor: WalnutRealmWriteActor = {
    roleMode: 'switchable',
    roleNames: ['admin'],
    currentRoleName: 'admin',
  }
  const rootActor: WalnutRealmWriteActor = {
    roleMode: 'switchable',
    roleNames: ['root'],
    currentRoleName: 'root',
  }

  it('非 root 更新 app realm 菜单 → 40000；root / 系统通道放行', async () => {
    const appCtx = createService({ realm: 'app' })
    const dto = parse(SysMenuDTOUpdateRequest, { title: 'app-title' })

    await expect(appCtx.service.update('menu-1', dto, nonRootActor)).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(appCtx.repo.updateCalls).toHaveLength(0)

    await expect(appCtx.service.update('menu-1', dto, rootActor)).resolves.toBeDefined()
    // 系统通道（无 actor）保持内部调用能力
    const systemCtx = createService({ realm: 'app' })
    await expect(systemCtx.service.update('menu-1', dto)).resolves.toBeDefined()
  })

  it('非 root 把 admin 菜单改成 app realm → 40000；root 放行', async () => {
    const ctx = createService({ realm: 'admin' })
    const dto = parse(SysMenuDTOUpdateRequest, { realm: 'app' })

    await expect(ctx.service.update('menu-1', dto, nonRootActor)).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )
    expect(ctx.repo.updateCalls).toHaveLength(0)
  })

  it('非 root 删除 app realm 菜单 → 40000；root 放行', async () => {
    const appCtx = createService({ realm: 'app' })

    await expect(
      appCtx.service.delete('menu-1', 'actor-1', 0, undefined, nonRootActor),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect(appCtx.repo.deletedIds).toHaveLength(0)

    await expect(
      appCtx.service.delete('menu-1', 'actor-1', 0, undefined, rootActor),
    ).resolves.toBeDefined()
    expect(appCtx.repo.deletedIds).toEqual(['menu-1'])
    expect(appCtx.cleared).toEqual([1])
  })
})
