import type { INestApplication } from '@nestjs/common'
import type { DataSource } from 'typeorm'
import { AuthClientPolicyService, PolicyCenterService } from '@walnut-server/auth'
import { ClientType, Realm } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'

/**
 * 迁移 179349 / 179360 + seed 合并后的真实 PG 准入终态：
 * 8 行矩阵完整、miniapp require_cap=NULL/status=true、app×miniapp replace；
 * AuthClientPolicyService 与 Policy Center effective 投影一致（不依赖会被历史重放改写的 admin onNewLogin）。
 */

describe('miniapp 准入策略终态（迁移 + seed 的真实 PG 状态）', () => {
  let app: INestApplication
  let adminPg: DataSource
  let policyService: AuthClientPolicyService
  let policyCenterService: PolicyCenterService

  beforeAll(async () => {
    app = await createIntegrationApp()
    adminPg = getWalnutPgAdminDataSource(app)
    policyService = app.get(AuthClientPolicyService)
    policyCenterService = app.get(PolicyCenterService)
  })

  afterAll(async () => {
    await app.close()
  })

  it('auth_client_policy：8 行矩阵、miniapp 两行 require_cap=NULL + status=true + 其它配置 NULL', async () => {
    const rows = await adminPg.query<
      Array<{
        realm: string
        client_type: string
        require_cap: boolean | null
        require_device: boolean | null
        require_sign: boolean | null
        require_mfa: boolean | null
        on_new_login: string | null
        replace_scope: string | null
        status: boolean
      }>
    >(
      `SELECT realm, client_type, require_cap, require_device, require_sign,
              require_mfa, on_new_login, replace_scope, status
         FROM auth_client_policy
        ORDER BY realm, client_type`,
    )
    expect(rows.map((row) => `${row.realm}:${row.client_type}`)).toEqual([
      'admin:admin-desktop',
      'admin:admin-web',
      'admin:miniapp',
      'admin:mobile-app',
      'app:admin-desktop',
      'app:admin-web',
      'app:miniapp',
      'app:mobile-app',
    ])

    for (const row of rows) {
      expect(row.status, `${row.realm}:${row.client_type}`).toBe(true)
      // 179359/179360 归一：所有内置行配置列 NULL（继承 contract / env 默认）
      expect(row.require_cap, `${row.realm}:${row.client_type}.require_cap`).toBeNull()
      expect(row.require_device, `${row.realm}:${row.client_type}.require_device`).toBeNull()
      expect(row.require_sign, `${row.realm}:${row.client_type}.require_sign`).toBeNull()
      expect(row.require_mfa, `${row.realm}:${row.client_type}.require_mfa`).toBeNull()
      expect(row.replace_scope, `${row.realm}:${row.client_type}.replace_scope`).toBeNull()
    }

    const appMini = rows.find(
      (row) => row.realm === Realm.APP && row.client_type === ClientType.MINIAPP,
    )
    expect(appMini?.on_new_login).toBe('replace')
  })

  it('AuthClientPolicyService：miniapp 有效档位 requireCap/Device/Sign=true；admin miniapp 受 MFA floor', async () => {
    const appMini = await policyService.resolve(Realm.APP, ClientType.MINIAPP)
    expect(appMini).toMatchObject({
      realm: Realm.APP,
      clientType: ClientType.MINIAPP,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: false,
      onNewLogin: 'replace',
      status: true,
    })

    const adminMini = await policyService.resolve(Realm.ADMIN, ClientType.MINIAPP)
    expect(adminMini).toMatchObject({
      realm: Realm.ADMIN,
      clientType: ClientType.MINIAPP,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: true,
      status: true,
    })

    const mobileApp = await policyService.resolve(Realm.APP, ClientType.MOBILE_APP)
    expect(mobileApp).toMatchObject({
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      status: true,
    })
  })

  it('Policy Center effective（auth.client-policy）投影与真实服务解析一致', async () => {
    const effective = await policyCenterService.getEffective({ key: 'auth.client-policy' })
    expect(effective.readFailed).toBe(false)
    expect(effective.items).toHaveLength(8)

    const appMini = effective.items.find(
      (item) => item.scope.realm === Realm.APP && item.scope.clientType === ClientType.MINIAPP,
    )
    expect(appMini).toMatchObject({
      key: 'auth.client-policy',
      scope: { realm: Realm.APP, clientType: ClientType.MINIAPP },
      source: 'client-policy',
      readFailed: false,
    })
    expect(appMini?.value).toMatchObject({
      realm: Realm.APP,
      clientType: ClientType.MINIAPP,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: false,
      onNewLogin: 'replace',
      status: true,
    })

    const adminMini = effective.items.find(
      (item) => item.scope.realm === Realm.ADMIN && item.scope.clientType === ClientType.MINIAPP,
    )
    expect(adminMini?.value).toMatchObject({
      realm: Realm.ADMIN,
      clientType: ClientType.MINIAPP,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: true,
      status: true,
    })
  })
})
