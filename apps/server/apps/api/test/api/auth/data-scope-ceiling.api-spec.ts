import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import * as opaque from '@serenity-kit/opaque'
import { SystemPermissions } from '@walnut/contract'
import { DataScope } from '@walnut/contract/data-scope'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * F 段：数据权限天花板（`DataScopeService.assertUserInScope`）的真实 HTTP 验证。
 * RLS 只拦「行级读写」，而管理端「按 id 操作用户」的端点（admin password update/clear、锁屏重置）操作的是 RLS 豁免表 / 先读后写，必须靠应用层收口。这里用 SELF 档位（`sys_role.data_scope = 5`）的最小权限管理员验证：
 * 对**别人** id 的 password update/start、password/clear → 40105（越界），且请求体带的是合法 OPAQUE registrationRequest —— 拒绝发生在口令材料生成之前；
 * 对**自己** id 的 update/start → 20000（SELF 允许本人行）；
 * 对自己 clear → 20000，并触发 security-policy 全端下线（旧 AT 40101）。
 */

describe('F 段：数据权限天花板 —— 受限管理员按 id 操作用户越界 40105', () => {
  let app: NestExpressApplication
  let actor: WalnutApiClient
  let actorFixture: WalnutRootUserFixture
  let targetFixture: WalnutRootUserFixture

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []
  const userIds: string[] = []
  let actorRoleId = ''
  let menuRootId = ''
  const menuIds: string[] = []

  async function insertPermissionMenu(permission: string) {
    // Round18 起 sys_menu.permission 全局唯一：seed 已带该权限时复用该行，不复用
    // 行不进入 menuIds（afterAll 只清理自建行，绝不误删 seed 菜单）。
    const existing: Array<{ id: string }> = await actor.pgDataSource.query(
      'SELECT id FROM sys_menu WHERE permission = $1 LIMIT 1',
      [permission],
    )
    if (existing[0]?.id !== undefined) return existing[0].id

    const id = randomUUID()
    await actor.pgDataSource.query(
      `INSERT INTO sys_menu (id, pid, type, name, title, sort_order, permission, status)
       VALUES ($1, $2, 'element', $3, $4, 0, $5, true)`,
      [
        id,
        menuRootId,
        `it-ceiling-${permission.replaceAll(':', '-')}`,
        `it.ceiling.${permission}`,
        permission,
      ],
    )
    menuIds.push(id)
    return id
  }

  function registrationRequest(): string {
    return opaque.client.startRegistration({ password: `Ceiling-${randomUUID()}#71` })
      .registrationRequest
  }

  afterAll(async () => {
    if (actor !== undefined) {
      await actor.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
      await actor.pgDataSource.query('DELETE FROM sys_role_menu WHERE role_id = $1', [actorRoleId])
      await actor.pgDataSource.query('DELETE FROM sys_role WHERE id = $1', [actorRoleId])
      await actor.pgDataSource.query(
        'DELETE FROM sys_menu WHERE id = ANY($1::uuid[]) AND pid IS NOT NULL',
        [[...menuIds, menuRootId]],
      )
      await actor.pgDataSource.query('DELETE FROM sys_menu WHERE id = $1', [menuRootId])
      await actor.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        deviceIds,
      ])
      await actor.cleanupWalnutCacheKeys(seed8, ...deviceIds, ...userIds)
    }
    await app?.close()
  })

  beforeAll(async () => {
    app = await createApiApp()
    actor = await WalnutApiClient.create(app)
    deviceIds.push(actor.deviceId)

    actorFixture = await registerRootUserFixture(app, actor.pgDataSource, `ceiling-actor-${seed8}`)
    targetFixture = await registerRootUserFixture(
      app,
      actor.pgDataSource,
      `ceiling-target-${seed8}`,
    )
    userIds.push(actorFixture.userId, targetFixture.userId)

    // 最小权限管理员：只有口令管理两个权限点 + SELF 数据档位
    actorRoleId = randomUUID()
    await actor.pgDataSource.query(
      `INSERT INTO sys_role (id, role_name, description, data_scope, status, sort_order)
       VALUES ($1, $2, $3, $4, true, 0)`,
      [
        actorRoleId,
        `it-ceiling-admin-${seed8}`,
        'F 段数据天花板：SELF 档位的最小白名单',
        DataScope.SELF,
      ],
    )

    menuRootId = randomUUID()
    await actor.pgDataSource.query(
      `INSERT INTO sys_menu (id, pid, type, name, title, sort_order, permission, status)
       VALUES ($1, NULL, 'catalog', $2, $3, 0, NULL, true)`,
      [menuRootId, `it-ceiling-root-${seed8}`, 'it.ceiling.root'],
    )
    const updateMenuId = await insertPermissionMenu(SystemPermissions.USER.PASS.UPDATE)
    const clearMenuId = await insertPermissionMenu(SystemPermissions.USER.PASS.CLEAR)
    await actor.pgDataSource.query(
      'INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2), ($1, $3)',
      [actorRoleId, updateMenuId, clearMenuId],
    )

    await actor.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [
      actorFixture.userId,
    ])
    await actor.pgDataSource.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      actorFixture.userId,
      actorRoleId,
    ])
    await actor.pgDataSource.query(
      `UPDATE sys_user SET role_mode = 'combinable', current_role_id = $2, mfa_setup = true WHERE id = $1`,
      [actorFixture.userId, actorRoleId],
    )

    actor.setAuth(null)
    actor.setAuth(await performHttpOpaqueLogin(actor, app, actorFixture))
    await actor.seedMfaVerifiedCache(actorFixture.userId)
  })

  it('越界 password update/start → 40105（合法 registrationRequest 也不生成口令材料）', async () => {
    const res = await actor.root(
      'POST',
      actor.apiPath('/auth/opaque/admin/password/update/start'),
      { id: targetFixture.userId, start: registrationRequest() },
    )
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('越界 password clear → 40105', async () => {
    const res = await actor.root('POST', actor.apiPath('/auth/opaque/admin/password/clear'), {
      id: targetFixture.userId,
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('SELF 允许本人行：password update/start 对自己 → 20000', async () => {
    const res = await actor.root(
      'POST',
      actor.apiPath('/auth/opaque/admin/password/update/start'),
      { id: actorFixture.userId, start: registrationRequest() },
    )
    expectOk(res, 'self password update start')
    expect(typeof bodyOf<string>(res).data).toBe('string')
  })

  it('SELF 允许本人行：password clear 对自己 → 20000，并触发全端下线（旧 AT 40101）', async () => {
    const tokens = actor.getAuth()
    if (tokens === null) throw new Error('actor must be logged in')

    const res = await actor.root('POST', actor.apiPath('/auth/opaque/admin/password/clear'), {
      id: actorFixture.userId,
    })
    expectOk(res, 'self password clear')
    expect(bodyOf<boolean>(res).data).toBe(true)

    // security-policy：清密与改密同口径 —— 全端下线
    const rtRows: Array<{ revoked: boolean; revoke_reason: string | null }> =
      await actor.pgDataSource.query(
        'SELECT revoked, revoke_reason FROM auth_refresh_token WHERE user_id = $1',
        [actorFixture.userId],
      )
    expect(rtRows.length).toBeGreaterThan(0)
    expect(rtRows.every((row) => row.revoked)).toBe(true)
    expect(rtRows.some((row) => row.revoke_reason === 'updatePass')).toBe(true)

    actor.setAuth(tokens)
    const stale = await actor.root('GET', actor.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
  })
})
