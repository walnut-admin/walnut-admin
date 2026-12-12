import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { Controller, Get, Module } from '@nestjs/common'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * K5 · `AUTH_ADMISSION_MODE=default-deny` 运行期断言（真实 PG/Redis + 完整 AppModule）：
 * 缺准入元数据的非 Public handler → 40122；有权限元数据但零权限 → 40105；
 * @AuthenticatedOnly / @Public 不被误杀；AppKeyCurrent 的 AES / RSA 两条分支。
 */

const MISSING_METADATA_ROUTE = '/__k5_fixture/missing-metadata'
const PUBLIC_PROBE_ROUTE = '/system/lang/list/public'
const DEMO_LIST_ROUTE = '/app/demo/list'
const PERMISSIONS_ROUTE = '/auth/permissions'
const KEY_AES_ROUTE = '/app/key/current/AES_KEY_URL'
const KEY_RSA_ROUTE = '/app/key/current/RSA_PAIR'

@Controller('__k5_fixture')
class K5MissingMetadataController {
  /** 故意不声明任何准入 / 资源元数据：default-deny 的负向 fixture */
  @Get('missing-metadata')
  missingMetadata() {
    return { ok: true }
  }
}

@Module({ controllers: [K5MissingMetadataController] })
class K5FixtureModule {}

describe('K5 · default-deny：缺元数据 40122 / 资源权限 40105 / AppKeyCurrent 双分支', () => {
  let app: NestExpressApplication
  let client: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null
  let bareRoleId = ''

  const seed8 = randomUUID().slice(0, 8)
  const previousAdmissionMode = process.env.AUTH_ADMISSION_MODE

  beforeAll(async () => {
    process.env.AUTH_ADMISSION_MODE = 'default-deny'

    app = await createApiApp([], [K5FixtureModule])
    client = await WalnutApiClient.create(app)

    // root 注册链建用户，然后换成「有角色但没有任何权限 / 菜单」的 COMBINE 用户：
    // 既不是 visitor（不走只读白名单），也拿不到任何 permission 点。
    fixture = await registerRootUserFixture(app, client.pgDataSource, `k5-${seed8}`)
    bareRoleId = randomUUID()
    await client.pgDataSource.query(
      `INSERT INTO sys_role (id, role_name, description, data_scope, status, sort_order)
       VALUES ($1, $2, $3, 1, true, 0)`,
      [bareRoleId, `k5-bare-${seed8}`, 'K5 default-deny：零权限角色'],
    )
    await client.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [
      fixture.userId,
    ])
    await client.pgDataSource.query(
      'INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)',
      [fixture.userId, bareRoleId],
    )
    await client.pgDataSource.query(
      `UPDATE sys_user SET role_mode = 'combinable', current_role_id = $2, mfa_setup = true
        WHERE id = $1`,
      [fixture.userId, bareRoleId],
    )

    const tokens = await performHttpOpaqueLogin(client, app, fixture)
    client.setAuth(tokens)
    await client.seedMfaVerifiedCache(fixture.userId)
  })

  afterAll(async () => {
    if (client !== undefined) {
      if (fixture !== null) {
        await client.pgDataSource
          .query('DELETE FROM sys_user_role WHERE user_id = $1', [fixture.userId])
          .catch(() => undefined)
        await client.pgDataSource
          .query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
          .catch(() => undefined)
      }
      if (bareRoleId !== '') {
        await client.pgDataSource
          .query('DELETE FROM sys_role WHERE id = $1', [bareRoleId])
          .catch(() => undefined)
      }
      await cleanupRootUserFixture(client.pgDataSource, fixture)
      await client.cleanupWalnutCacheKeys(seed8, client.deviceId, fixture?.userId ?? '')
    }

    await app?.close()

    if (previousAdmissionMode === undefined) {
      delete process.env.AUTH_ADMISSION_MODE
    } else {
      process.env.AUTH_ADMISSION_MODE = previousAdmissionMode
    }
  })

  it('无准入元数据的非 Public handler → 40122（default-deny 运行期 fail-closed）', async () => {
    const response = await client.root('GET', client.apiPath(MISSING_METADATA_ROUTE))

    expect(bodyOf(response).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
    )
  })

  it('同一 fixture 匿名访问 → 40101（JWT 先于准入，仍由认证层拒绝）', async () => {
    const response = await client.anonWithHeaders('GET', client.apiPath(MISSING_METADATA_ROUTE))

    expect([40101, 40102]).toContain(bodyOf(response).code)
  })

  it('有权限元数据但零权限 actor → 40105（资源授权，不是 40122）', async () => {
    const response = await client.root('POST', client.apiPath(DEMO_LIST_ROUTE), {})

    expect(bodyOf(response).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('@AuthenticatedOnly 端点仍进入资源授权且不被 40122 误杀 → 20000', async () => {
    const response = await client.root('GET', client.apiPath(PERMISSIONS_ROUTE))

    expectOk(response, 'authenticated-only /auth/permissions under default-deny')
  })

  it('@Public 端点匿名 20000（不跑资源授权、不触发 default-deny）', async () => {
    const response = await client.unsigned('GET', client.apiPath(PUBLIC_PROBE_ROUTE))

    expectOk(response, 'public probe under default-deny')
  })

  it('AppKeyCurrent：AES_KEY_URL 登录即可读（动态豁免）→ 20000', async () => {
    const response = await client.root('GET', client.apiPath(KEY_AES_ROUTE))

    expectOk(response, 'AES_KEY_URL is login-only under default-deny')
  })

  it('AppKeyCurrent：RSA_PAIR 仍判 app:key:read → 零权限 actor 40105', async () => {
    const response = await client.root('GET', client.apiPath(KEY_RSA_ROUTE))

    expect(bodyOf(response).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })
})
