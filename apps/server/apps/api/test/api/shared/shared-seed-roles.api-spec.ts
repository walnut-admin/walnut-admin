import type { NestExpressApplication } from '@nestjs/platform-express'
import type { DataSource } from 'typeorm'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AppPermissions, ClientType, SystemPermissions } from '@walnut/contract'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { cleanupRootUserFixture, registerRootUserFixture } from '../helpers/auth-login'
import { performHttpOpaqueLoginWithClient } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'
import { decryptAesKeyEnvelope } from '../helpers/sign-handshake'

/**
 * Round17 任务 186：**seed 内置角色的共享能力默认授权**行为验证（真实 HTTP，隔离 integration 栈）。
 *
 * 覆盖用户裁决「共享能力向应用端开放」后的五行矩阵：
 * - admin（admin realm）：area children/feedback + STS 可访问；vendor keys 仍 40105（admin 角色没授）；
 * - developer：四个 shared 端点全可访问（`/auth/keys` RSA 信封可解）；
 * - app-user（app realm，seed 默认授权）：area children/feedback + vendor keys + STS 全部 20000
 *   （STS 外部依赖两态 20000 / 50000；其 policy 收窄到 `u/<userId>/` 由 ali service 单测断言）；
 * - visitor（admin realm）：只读派生 → area children/feedback + STS；vendor keys 不在只读白名单 → 40105；
 * - 无权限（app / admin 各自的自定义零授权角色）：四个端点全部 40105（权限点默认拒绝不回归）。
 *
 * 本 spec 必须跑 `vitest.config.integration.ts`（隔离 PG 库 + Redis 逻辑库租约，不碰 default 栈）。
 * 只建 **1 个** `WalnutApiClient`（一次 device initial）并在各角色之间重新登录 —— device/initial
 * 有 IP 级 4 次/60s 限流，多客户端夹具会撞 42900（尤其与其他 run 并发时）。
 */

const SHARED_PERMISSIONS = [
  AppPermissions.SHARED.ALI.STS,
  AppPermissions.SHARED.AREA.CHILDREN_LIST,
  AppPermissions.SHARED.AREA.FEEDBACK_LIST,
  AppPermissions.SHARED.VENDOR.KEYS,
] as const

interface ISeedRoleActor {
  fixture: WalnutRootUserFixture
}

interface IRoleReading {
  role: string
  permissionCount: number
  areaChildren: number
  areaFeedback: number
  vendorKeys: number
  sts: number
}

describe('Round17 shared 能力：seed 内置角色默认授权矩阵（admin / developer / app-user / visitor / 无权限）', () => {
  let app: NestExpressApplication
  let client: WalnutApiClient
  let admin: ISeedRoleActor
  let developer: ISeedRoleActor
  let appUser: ISeedRoleActor
  let visitor: ISeedRoleActor
  let appZero: ISeedRoleActor
  let adminZero: ISeedRoleActor

  const seed8 = randomUUID().slice(0, 8)
  const createdUserIds: string[] = []
  const createdRoleIds: string[] = []
  const rootFixtures: WalnutRootUserFixture[] = []
  const readings: IRoleReading[] = []

  function record(
    role: string,
    permissionCount: number,
    area: { children: number; feedback: number },
    vendorKeys: number,
    sts: number,
  ): void {
    readings.push({
      role,
      permissionCount,
      areaChildren: area.children,
      areaFeedback: area.feedback,
      vendorKeys,
      sts,
    })
  }

  async function seededRoleId(
    ds: DataSource,
    roleName: string,
    realm: 'admin' | 'app',
  ): Promise<string> {
    const rows: Array<{ id: string }> = await ds.query(
      'SELECT id FROM sys_role WHERE role_name = $1 AND realm = $2 LIMIT 1',
      [roleName, realm],
    )
    if (rows[0] === undefined) {
      throw new Error(`[shared-seed-roles] seed 缺少 ${realm} realm 角色 ${roleName}`)
    }
    return rows[0].id
  }

  async function createZeroRole(
    ds: DataSource,
    roleName: string,
    realm: 'admin' | 'app',
  ): Promise<string> {
    const id = randomUUID()
    createdRoleIds.push(id)
    await ds.query(
      `INSERT INTO sys_role (id, role_name, realm, status, data_scope)
       VALUES ($1, $2, $3, true, 5)`,
      [id, roleName, realm],
    )
    return id
  }

  /** 注册 fixture 并把 root 绑定换成目标角色（app realm 同时改用户行 realm）；登录留到各用例内按需做 */
  async function actorOf(
    label: string,
    roleId: string,
    realm: 'admin' | 'app',
  ): Promise<ISeedRoleActor> {
    const ds = client.pgDataSource
    const fixture = await registerRootUserFixture(app, ds, `shared-seed-${label}-${seed8}`)
    rootFixtures.push(fixture)
    createdUserIds.push(fixture.userId)

    await ds.query('DELETE FROM sys_user_role WHERE user_id = $1', [fixture.userId])
    await ds.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      fixture.userId,
      roleId,
    ])
    await ds.query(
      `UPDATE sys_user
          SET realm = $2, role_mode = 'combinable', current_role_id = $3, mfa_setup = true
        WHERE id = $1`,
      [fixture.userId, realm, roleId],
    )

    return { fixture }
  }

  /** 同一个 client 切换账号（同设备重新登录），返回当前 AT 对应的权限串 */
  async function loginAs(actor: ISeedRoleActor): Promise<string[]> {
    // opaque 登录 helper 要求匿名 client：先清上一角色留下的 AT（设备 cookie / 签名材料保留）
    client.setAuth(null)
    const tokens = await performHttpOpaqueLoginWithClient(
      client,
      app,
      actor.fixture,
      { 'x-client-type': ClientType.ADMIN_WEB },
      { endpoint: 'unified' },
    )
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(actor.fixture.userId)

    const res = await client.root('GET', client.apiPath('/auth/permissions'))
    expectOk(res, 'GET /auth/permissions')
    return bodyOf<{ permissionStrings: string[] }>(res).data.permissionStrings
  }

  async function expectDenied(path: string): Promise<number> {
    const res = await client.root('GET', client.apiPath(path))
    const code = bodyOf(res).code
    expect(code, `${path} 应 40105（权限点默认拒绝）`).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )
    return code
  }

  async function expectAreaOk(): Promise<{ children: number; feedback: number }> {
    const childrenRes = await client.root('GET', client.apiPath('/shared/area/children?pcode=0'))
    expectOk(childrenRes, '/shared/area/children?pcode=0')
    const feedbackRes = await client.root(
      'GET',
      client.apiPath('/shared/area/feedback?codes=110000'),
    )
    expectOk(feedbackRes, '/shared/area/feedback?codes=110000')
    return { children: bodyOf(childrenRes).code, feedback: bodyOf(feedbackRes).code }
  }

  async function expectVendorKeysOk(): Promise<number> {
    const res = await client.root('GET', client.apiPath('/auth/keys'))
    expectOk(res, 'GET /auth/keys')
    const data = bodyOf<{ B: string }>(res).data
    expect(typeof data.B).toBe('string')
    expect(decryptAesKeyEnvelope(client.clientRsaPrivateKeyPem, data.B).length).toBeGreaterThan(0)
    return bodyOf(res).code
  }

  /** STS 依赖外部阿里云：成功（20000，三敏感字段为可解 RSA 信封）或 SDK 异常兜底（50000）两态 */
  async function expectStsReachesVendor(): Promise<number> {
    const res = await client.root('GET', client.apiPath('/shared/ali/sts'))
    const code = bodyOf(res).code
    expect(
      [
        WalnutAdminConstAppResponseCode.SUCCESS,
        WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR,
      ],
      `STS code=${code}（应已越过 40122/40105 进入外部 STS 调用）`,
    ).toContain(code)

    if (code === WalnutAdminConstAppResponseCode.SUCCESS) {
      const data = bodyOf<{ accessKeyId: string; accessKeySecret: string; stsToken: string }>(
        res,
      ).data
      for (const field of ['accessKeyId', 'accessKeySecret', 'stsToken'] as const) {
        expect(typeof data[field], `${field} 应为 RSA 信封字符串`).toBe('string')
        expect(
          decryptAesKeyEnvelope(client.clientRsaPrivateKeyPem, data[field]).length,
        ).toBeGreaterThan(0)
      }
    }

    return code
  }

  beforeAll(async () => {
    app = await createApiApp()
    client = await WalnutApiClient.create(app)
    const ds = client.pgDataSource

    admin = await actorOf('admin', await seededRoleId(ds, 'admin', 'admin'), 'admin')
    developer = await actorOf('developer', await seededRoleId(ds, 'developer', 'admin'), 'admin')
    visitor = await actorOf('visitor', await seededRoleId(ds, 'visitor', 'admin'), 'admin')
    appUser = await actorOf('app-user', await seededRoleId(ds, 'app-user', 'app'), 'app')

    appZero = await actorOf(
      'app-zero',
      await createZeroRole(ds, `shared-zero-app-${seed8}`, 'app'),
      'app',
    )
    adminZero = await actorOf(
      'admin-zero',
      await createZeroRole(ds, `shared-zero-admin-${seed8}`, 'admin'),
      'admin',
    )
  })

  afterAll(async () => {
    process.stdout.write(`[shared-seed-roles] readings=${JSON.stringify(readings)}\n`)
    if (client !== undefined) {
      const ds = client.pgDataSource
      for (const fixture of rootFixtures) {
        await cleanupRootUserFixture(ds, fixture)
      }
      if (createdUserIds.length > 0) {
        await ds.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [createdUserIds])
      }
      if (createdRoleIds.length > 0) {
        await ds.query('DELETE FROM sys_role WHERE id = ANY($1::uuid[])', [createdRoleIds])
      }
      await ds.query('DELETE FROM sys_device WHERE device_id = $1', [client.deviceId])
      await client.cleanupWalnutCacheKeys(seed8, client.deviceId, ...createdUserIds)
    }
    await app?.close()
  })

  it('admin（admin realm）：area + STS 可访问；vendor keys 未授予 → 40105', async () => {
    const permissions = await loginAs(admin)

    expect(permissions).toEqual(
      expect.arrayContaining([
        AppPermissions.SHARED.AREA.CHILDREN_LIST,
        AppPermissions.SHARED.AREA.FEEDBACK_LIST,
        AppPermissions.SHARED.ALI.STS,
      ]),
    )
    expect(permissions).not.toContain(AppPermissions.SHARED.VENDOR.KEYS)

    const area = await expectAreaOk()
    const vendorKeys = await expectDenied('/auth/keys')
    const sts = await expectStsReachesVendor()
    record('admin', permissions.length, area, vendorKeys, sts)
  })

  it('developer（admin realm）：四个 shared 端点全部可访问（keys 信封可解）', async () => {
    const permissions = await loginAs(developer)

    for (const permission of SHARED_PERMISSIONS) {
      expect(permissions, `developer 缺 ${permission}`).toContain(permission)
    }

    const area = await expectAreaOk()
    const vendorKeys = await expectVendorKeysOk()
    const sts = await expectStsReachesVendor()
    record('developer', permissions.length, area, vendorKeys, sts)
  })

  it('app-user（app realm，seed 默认授权）：area / keys / STS 全部可访问，且只拿到 app realm 权限', async () => {
    const permissions = await loginAs(appUser)

    // app-user 的默认授权 = 自助 updateProfile + 4 个 shared 权限（不夹带任何 admin realm 管理权限）
    expect([...permissions].sort()).toEqual(
      [
        SystemPermissions.USER.UPDATE_PROFILE,
        AppPermissions.SHARED.ALI.STS,
        AppPermissions.SHARED.AREA.CHILDREN_LIST,
        AppPermissions.SHARED.AREA.FEEDBACK_LIST,
        AppPermissions.SHARED.VENDOR.KEYS,
      ].sort(),
    )

    const area = await expectAreaOk()
    const vendorKeys = await expectVendorKeysOk()
    const sts = await expectStsReachesVendor()
    record('app-user', permissions.length, area, vendorKeys, sts)
  })

  it('visitor（admin realm）：只读派生 → area + STS；vendor keys 不在只读白名单 → 40105', async () => {
    const permissions = await loginAs(visitor)

    expect(permissions).toEqual(
      expect.arrayContaining([
        AppPermissions.SHARED.AREA.CHILDREN_LIST,
        AppPermissions.SHARED.AREA.FEEDBACK_LIST,
        AppPermissions.SHARED.ALI.STS,
      ]),
    )
    expect(permissions).not.toContain(AppPermissions.SHARED.VENDOR.KEYS)

    const area = await expectAreaOk()
    const vendorKeys = await expectDenied('/auth/keys')
    const sts = await expectStsReachesVendor()
    record('visitor', permissions.length, area, vendorKeys, sts)
  })

  it('无权限 app 角色：四个 shared 端点全部 40105（默认拒绝不回归）', async () => {
    const permissions = await loginAs(appZero)
    for (const permission of SHARED_PERMISSIONS) {
      expect(permissions).not.toContain(permission)
    }
    const area = {
      children: await expectDenied('/shared/area/children?pcode=0'),
      feedback: await expectDenied('/shared/area/feedback?codes=110000'),
    }
    const vendorKeys = await expectDenied('/auth/keys')
    const sts = await expectDenied('/shared/ali/sts')
    record('app-zero', permissions.length, area, vendorKeys, sts)
  })

  it('无权限 admin 角色：四个 shared 端点全部 40105（admin realm 也不是一律放开）', async () => {
    const permissions = await loginAs(adminZero)
    for (const permission of SHARED_PERMISSIONS) {
      expect(permissions).not.toContain(permission)
    }
    const area = {
      children: await expectDenied('/shared/area/children?pcode=0'),
      feedback: await expectDenied('/shared/area/feedback?codes=110000'),
    }
    const vendorKeys = await expectDenied('/auth/keys')
    const sts = await expectDenied('/shared/ali/sts')
    record('admin-zero', permissions.length, area, vendorKeys, sts)
  })
})
