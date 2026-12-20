import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutAuthTokens } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, WalnutApiClient } from '../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * controller coverage：`app/health` 五条探针的守卫/权限拒绝（真实 HTTP + 真实 OPAQUE 登录）。
 * 既有 health.api-spec 覆盖成功路径；`network` 外连 baidu 属外部依赖不测成功。本 spec 断言：
 * 未登录→40101；种子 `admin` 角色（非 root/developer）→40106（五条，含 network，不触发外网）；
 * 切回 root 重新登录→postgres 20000 对照。不 mock controller/service。
 */
const HEALTH_ENDPOINTS = [
  { endpoint: 'network', path: '/app/health/network' },
  { endpoint: 'postgres', path: '/app/health/postgres' },
  { endpoint: 'memory-heap', path: '/app/health/memory-heap' },
  { endpoint: 'memory-rss', path: '/app/health/memory-rss' },
  { endpoint: 'disk', path: '/app/health/disk' },
] as const

describe('Round12 controller coverage：app/health 守卫/权限拒绝（真实 HTTP，不触发 network 外连）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null
  let tokens: WalnutAuthTokens | null = null
  let rootRoleId = ''
  let adminRoleId = ''

  const seed8 = randomUUID().slice(0, 8)

  async function setRolesWhileLoggedOut(roleId: string): Promise<void> {
    if (fixture === null) throw new Error('fixture not ready')
    await api.pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1', [fixture.userId])
    await api.pgDataSource.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      fixture.userId,
      roleId,
    ])
    await api.pgDataSource.query('UPDATE sys_user SET current_role_id = $2 WHERE id = $1', [
      fixture.userId,
      roleId,
    ])
  }

  async function login(): Promise<WalnutAuthTokens> {
    if (fixture === null) throw new Error('fixture not ready')
    // 登录端点走单因子签名：必须先清掉上一轮登录态，否则 api.anon() 会按 this.auth 现签双因子
    // → 服务端按单因子验签失败 40112（不是权限/账号问题）。
    api.setAuth(null)
    const fresh = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(fresh)
    await api.seedMfaVerifiedCache(fixture.userId)
    return fresh
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    fixture = await registerRootUserFixture(app, api.pgDataSource, `health-guard-${seed8}`)

    const roles: Array<{ id: string; role_name: string }> = await api.pgDataSource.query(
      "SELECT id, role_name FROM sys_role WHERE realm = 'admin' AND role_name IN ('root', 'admin')",
    )
    rootRoleId = roles.find((row) => row.role_name === 'root')?.id ?? ''
    adminRoleId = roles.find((row) => row.role_name === 'admin')?.id ?? ''
    expect(rootRoleId, 'seed must provide admin-realm root role').not.toBe('')
    expect(adminRoleId, 'seed must provide admin-realm admin role').not.toBe('')

    // 降到种子 admin 角色（无 root/developer）后重新走真实 OPAQUE 登录。
    await setRolesWhileLoggedOut(adminRoleId)
    tokens = await login()
  })

  afterAll(async () => {
    if (api !== undefined && fixture !== null) {
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId, fixture.userId)
    }
    await app.close()
  })

  it('未登录（无 Authorization）→ 五条全部 40101（JWT 内核先于角色/权限门）', async () => {
    api.setAuth(null)
    for (const { path } of HEALTH_ENDPOINTS) {
      const res = await api.anon('GET', api.apiPath(path))
      expect(bodyOf(res).code, `${path} unauthenticated`).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
      )
    }
    api.setAuth(tokens)
  })

  it('已登录但非 root/developer（种子 admin 角色）→ 五条全部 40106；network 不触发外网探针', async () => {
    for (const { path } of HEALTH_ENDPOINTS) {
      const res = await api.root('GET', api.apiPath(path))
      expect(bodyOf(res).code, `${path} as admin (non root/developer)`).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_ROLE_PERMISSION,
      )
    }
  })

  it('对照：同账号切回 root 角色重新登录后 → postgres 探针 20000（证明上一条是角色门拒绝）', async () => {
    await setRolesWhileLoggedOut(rootRoleId)
    await login()

    const res = await api.root('GET', api.apiPath('/app/health/postgres'))
    expect(bodyOf(res).code, 'health postgres as root').toBe(
      WalnutAdminConstAppResponseCode.SUCCESS,
    )
    expect(bodyOf<{ postgres?: { status?: string } }>(res).data.postgres?.status).toBe('up')
  })
})
