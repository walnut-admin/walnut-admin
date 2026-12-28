import type { INestApplication } from '@nestjs/common'
import type { DataSource } from 'typeorm'
import { AuthClientPolicyService, PolicyCenterService } from '@walnut-server/auth'
import { ClientType } from '@walnut/contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'

/**
 * 迁移 179349 / 179360 + seed 合并后的真实 PG 准入终态（按 clientType 单维）：
 * 4 行矩阵完整、miniapp require_cap=NULL/status=true/on_new_login=replace；
 * AuthClientPolicyService 与 Policy Center effective 投影一致。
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

  it('auth_client_policy：四端单维矩阵、配置列全 NULL + status=true、miniapp on_new_login=replace', async () => {
    const rows = await adminPg.query<
      Array<{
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
      `SELECT client_type, require_cap, require_device, require_sign,
              require_mfa, on_new_login, replace_scope, status
         FROM auth_client_policy
        ORDER BY client_type`,
    )
    expect(rows.map((row) => row.client_type)).toEqual([
      'admin-desktop',
      'admin-web',
      'miniapp',
      'mobile-app',
    ])

    for (const row of rows) {
      expect(row.status, row.client_type).toBe(true)
      expect(row.require_cap, `${row.client_type}.require_cap`).toBeNull()
      expect(row.require_device, `${row.client_type}.require_device`).toBeNull()
      expect(row.require_sign, `${row.client_type}.require_sign`).toBeNull()
      expect(row.require_mfa, `${row.client_type}.require_mfa`).toBeNull()
      expect(row.replace_scope, `${row.client_type}.replace_scope`).toBeNull()
      expect(row.on_new_login, `${row.client_type}.on_new_login`).toBe(
        row.client_type === ClientType.MINIAPP ? 'replace' : null,
      )
    }
  })

  it('AuthClientPolicyService：四端默认 device/sign/cap=true、MFA 不强制；miniapp onNewLogin=replace', async () => {
    const miniapp = await policyService.resolve(ClientType.MINIAPP)
    expect(miniapp).toMatchObject({
      clientType: ClientType.MINIAPP,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: false,
      requireMfaSetup: false,
      onNewLogin: 'replace',
      status: true,
    })

    const mobileApp = await policyService.resolve(ClientType.MOBILE_APP)
    expect(mobileApp).toMatchObject({
      clientType: ClientType.MOBILE_APP,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: false,
      status: true,
    })

    const web = await policyService.resolve(ClientType.ADMIN_WEB)
    expect(web).toMatchObject({
      clientType: ClientType.ADMIN_WEB,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: false,
      allowedLoginChannels: ['otp', 'opaque', 'oauth', 'qr'],
      status: true,
    })
  })

  it('Policy Center effective（auth.client-policy）投影与真实服务解析一致（四条单维 scope）', async () => {
    const effective = await policyCenterService.getEffective({ key: 'auth.client-policy' })
    expect(effective.readFailed).toBe(false)
    expect(effective.items).toHaveLength(4)
    expect(new Set(effective.items.map((item) => String(item.scope.clientType)))).toEqual(
      new Set([
        ClientType.ADMIN_WEB,
        ClientType.ADMIN_DESKTOP,
        ClientType.MINIAPP,
        ClientType.MOBILE_APP,
      ]),
    )

    const miniapp = effective.items.find((item) => item.scope.clientType === ClientType.MINIAPP)
    expect(miniapp).toMatchObject({
      key: 'auth.client-policy',
      scope: { clientType: ClientType.MINIAPP },
      source: 'client-policy',
      readFailed: false,
    })
    expect(miniapp?.value).toMatchObject({
      clientType: ClientType.MINIAPP,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: false,
      onNewLogin: 'replace',
      status: true,
    })

    const web = effective.items.find((item) => item.scope.clientType === ClientType.ADMIN_WEB)
    expect(web?.value).toMatchObject({
      clientType: ClientType.ADMIN_WEB,
      requireDevice: true,
      requireSign: true,
      requireCap: true,
      requireMfa: false,
      allowedLoginChannels: ['otp', 'opaque', 'oauth', 'qr'],
      status: true,
    })
  })
})
