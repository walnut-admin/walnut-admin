import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { AppPermissions, ClientType } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { registerRootUserFixture } from '../helpers/auth-login'
import { performHttpOpaqueLoginWithClient } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'
import { decryptAesKeyEnvelope } from '../helpers/sign-handshake'

/**
 * Round6 方案 A · 同一 controller 多端复用 + realm 内权限默认拒绝（真实 HTTP 全链）。
 * 无权限 app 用户：keys / STS / area → 40105（不再是 admin-only 的 40122）；显式授予 app realm
 * 菜单/角色后（admin-web RSA 客户端）：keys 20000 可解密、area 20000、STS 受控两态。
 * native 无客户端 RSA，即使有权限也在 EncryptResponse 撞 40012（能力未就绪），本 spec 不覆盖。
 */

const SHARED_PERMISSIONS = [
  AppPermissions.SHARED.ALI.STS,
  AppPermissions.SHARED.AREA.CHILDREN_LIST,
  AppPermissions.SHARED.AREA.FEEDBACK_LIST,
  AppPermissions.SHARED.VENDOR.KEYS,
] as const

describe('Round6 方案 A：shared / vendor-keys 跨 realm 授权（默认拒绝 → 显式授予）', () => {
  let app: NestExpressApplication
  let clientAllowed: WalnutApiClient
  let clientDenied: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  const createdUserIds: string[] = []
  const createdRoleIds: string[] = []
  const deviceIds: string[] = []
  let allowedUser: WalnutRootUserFixture
  let deniedUser: WalnutRootUserFixture

  async function createAppRealmUser(
    fixture: WalnutRootUserFixture,
    granted: boolean,
  ): Promise<void> {
    const ds = clientAllowed.pgDataSource
    const roleId = randomUUID()
    createdRoleIds.push(roleId)

    await ds.query(
      `INSERT INTO sys_role (id, role_name, realm, status, data_scope)
       VALUES ($1, $2, 'app', true, 5)`,
      [roleId, `shared-realm-${granted ? 'granted' : 'denied'}-${seed8}`],
    )

    if (granted) {
      const menuRows: Array<{ id: string }> = await ds.query(
        `SELECT id FROM sys_menu
          WHERE realm = 'app' AND permission = ANY($1::text[])`,
        [[...SHARED_PERMISSIONS]],
      )

      expect(
        menuRows.map((row) => row.id).length,
        'app realm 应预置 shared / vendor-keys 可授予菜单（is_show=false，不自动授）',
      ).toBe(SHARED_PERMISSIONS.length)

      for (const menu of menuRows) {
        await ds.query('INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2)', [
          roleId,
          menu.id,
        ])
      }
    }

    // app realm 用户：角色轴也必须落在 app realm（同 client-account.api-spec 夹具口径）。
    await ds.query('DELETE FROM sys_user_role WHERE user_id = $1', [fixture.userId])
    await ds.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      fixture.userId,
      roleId,
    ])
    await ds.query(
      `UPDATE sys_user
          SET realm = 'app', role_mode = 'combinable', current_role_id = $2, mfa_setup = true
        WHERE id = $1`,
      [fixture.userId, roleId],
    )
  }

  async function loginWebAppUser(
    client: WalnutApiClient,
    fixture: WalnutRootUserFixture,
  ): Promise<void> {
    const tokens = await performHttpOpaqueLoginWithClient(
      client,
      app,
      fixture,
      { 'x-client-type': ClientType.ADMIN_WEB },
      { endpoint: 'unified' },
    )
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(fixture.userId)
  }

  beforeAll(async () => {
    app = await createApiApp()
    clientAllowed = await WalnutApiClient.create(app)
    clientDenied = await WalnutApiClient.create(app)
    deviceIds.push(clientAllowed.deviceId, clientDenied.deviceId)

    allowedUser = await registerRootUserFixture(
      app,
      clientAllowed.pgDataSource,
      `shared-realm-ok-${seed8}`,
    )
    deniedUser = await registerRootUserFixture(
      app,
      clientAllowed.pgDataSource,
      `shared-realm-deny-${seed8}`,
    )
    createdUserIds.push(allowedUser.userId, deniedUser.userId)

    await createAppRealmUser(allowedUser, true)
    await createAppRealmUser(deniedUser, false)

    await loginWebAppUser(clientAllowed, allowedUser)
    await loginWebAppUser(clientDenied, deniedUser)
  })

  afterAll(async () => {
    if (clientAllowed !== undefined) {
      const ds = clientAllowed.pgDataSource
      if (createdRoleIds.length > 0) {
        await ds.query('DELETE FROM sys_role_menu WHERE role_id = ANY($1::uuid[])', [
          createdRoleIds,
        ])
      }
      if (createdUserIds.length > 0) {
        await ds.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [createdUserIds])
      }
      if (createdRoleIds.length > 0) {
        await ds.query('DELETE FROM sys_role WHERE id = ANY($1::uuid[])', [createdRoleIds])
      }
      if (deviceIds.length > 0) {
        await ds.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      }
      await clientAllowed.cleanupWalnutCacheKeys(seed8, ...deviceIds, ...createdUserIds)
    }
    await app?.close()
  })

  it('app realm 无权限用户：keys / STS / area 均为 40105（不再是 admin-only 的 40122）', async () => {
    for (const path of [
      '/auth/keys',
      '/shared/ali/sts',
      '/shared/area/children?pcode=0',
      '/shared/area/feedback?codes=110000',
    ]) {
      const res = await clientDenied.root('GET', clientDenied.apiPath(path))
      expect(bodyOf(res).code, `${path} 应对无权限 app 用户 40105`).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
      )
    }
  })

  it('app realm 获得 app realm 菜单/角色授权后：keys 20000（RSA 信封可解）、area 20000', async () => {
    const keysRes = await clientAllowed.root('GET', clientAllowed.apiPath('/auth/keys'))
    expectOk(keysRes, 'app realm granted /auth/keys')

    const keysData = bodyOf<{ B: string }>(keysRes).data
    expect(typeof keysData.B).toBe('string')
    const vendorBaiduPlain = app.get(ConfigService).get<string>('vendor.baidu')
    if (vendorBaiduPlain !== undefined) {
      expect(decryptAesKeyEnvelope(clientAllowed.clientRsaPrivateKeyPem, keysData.B)).toBe(
        vendorBaiduPlain,
      )
    }

    // area：app realm 授权后通过准入 + 权限守卫（共享区划表为空时返回空数组仍是 20000）。
    const areaRes = await clientAllowed.root(
      'GET',
      clientAllowed.apiPath('/shared/area/children?pcode=0'),
    )
    expectOk(areaRes, 'app realm granted /shared/area/children')
  })

  it('app realm 获得 app realm 菜单/角色授权后：STS 通过准入 + 权限门（外部依赖两态 20000 / 50000）', async () => {
    const stsRes = await clientAllowed.root('GET', clientAllowed.apiPath('/shared/ali/sts'))
    const code = bodyOf(stsRes).code

    // 证明不是 40122/40105/40012：授权已通过，进入外部 STS 调用；成功态三字段为 RSA 信封。
    expect(
      [
        WalnutAdminConstAppResponseCode.SUCCESS,
        WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR,
      ],
      `STS code=${code}`,
    ).toContain(code)

    if (code === WalnutAdminConstAppResponseCode.SUCCESS) {
      const data = bodyOf<{
        accessKeyId: string
        accessKeySecret: string
        stsToken: string
      }>(stsRes).data
      for (const field of ['accessKeyId', 'accessKeySecret', 'stsToken'] as const) {
        expect(typeof data[field]).toBe('string')
        expect(
          decryptAesKeyEnvelope(clientAllowed.clientRsaPrivateKeyPem, data[field]).length,
        ).toBeGreaterThan(0)
      }
    }
  })
})
