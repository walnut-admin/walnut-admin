import type { NestExpressApplication } from '@nestjs/platform-express'
import type { AccountMatrix } from '../helpers/account-matrix'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  cleanupAccountMatrix,
  loginMatrixAccount,
  seedAccountMatrix,
} from '../helpers/account-matrix'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { loginFixtureOnClient } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'
import { seedSensitiveEmailAnchor } from '../helpers/sensitive-availability'

/**
 * F 段：管理面（role/menu/user/device 之外的）关键拒绝面与撤销即时性。
 * `/auth/keys` 用独立权限点 `app:shared:vendor:keys`（不再是 root/developer 角色门）—— admin/visitor 无权限命中 40105，developer/root 20000；
 * `/app/key/current/RSA_PAIR` 是权限点 `app:key:read` —— 未授予的管理员 40105；
 * MFA status / 锁屏重置的身份类管理权限点（`system:user:mfa:totp:updateStatus` /`system:user:lock:reset`）未授予 → 40105；
 * 角色整组替换后旧 AT 下一次请求 40120（不等 AT 过期）。
 * role/menu/user/device 的权限点拒绝矩阵由 `authorization-matrix.api-spec.ts` 覆盖；
 * `40306` 在本仓不存在（4xx 段只有 40300 FORBIDDEN，且由 DataScopeContextMissing 使用）。
 */

describe('F 段：管理面 40106 / 40105 / 撤销即时性（account-matrix）', () => {
  let app: NestExpressApplication
  let matrix: AccountMatrix
  /** root 操作端 */
  let rootClient: WalnutApiClient
  /** 管理面被拒账号（admin / developer 轮换） */
  let adminClient: WalnutApiClient
  /** 被撤销角色的账号 */
  let multiClient: WalnutApiClient

  const deviceIds: string[] = []

  afterAll(async () => {
    if (matrix !== undefined) {
      await cleanupAccountMatrix(app, matrix, { deviceIds })
    }
    await app?.close()
  })

  beforeAll(async () => {
    app = await createApiApp()
    matrix = await seedAccountMatrix(app)
    // 一次性 ticket：admin 账号也会访问 MFA status 等高敏端点；挂 security email 锚点后
    // auto-step-up 才可走 40119→ticket→重放，最终命中权限拒绝 40105（不再是 40000）。
    await seedSensitiveEmailAnchor(app, matrix.accounts.admin.userId, 'admin-surface')

    rootClient = await WalnutApiClient.create(app)
    adminClient = await WalnutApiClient.create(app)
    multiClient = await WalnutApiClient.create(app)
    deviceIds.push(rootClient.deviceId, adminClient.deviceId, multiClient.deviceId)

    await loginMatrixAccount(app, rootClient, matrix.accounts.root)
    await loginMatrixAccount(app, multiClient, matrix.accounts.multiRole)
  })

  it('/auth/keys 权限门：admin 40105、developer 20000、root 20000', async () => {
    await loginFixtureOnClient(app, adminClient, matrix.accounts.admin)
    const adminDenied = await adminClient.root('GET', adminClient.apiPath('/auth/keys'))
    expect(bodyOf(adminDenied).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
    )

    await loginFixtureOnClient(app, adminClient, matrix.accounts.developer)
    expectOk(
      await adminClient.root('GET', adminClient.apiPath('/auth/keys')),
      'developer keys allowed',
    )

    expectOk(await rootClient.root('GET', rootClient.apiPath('/auth/keys')), 'root keys allowed')
  })

  it('app:key:read 权限点：admin 40105；MFA status / 锁屏重置权限点同样 40105', async () => {
    await loginFixtureOnClient(app, adminClient, matrix.accounts.admin)

    const keyDenied = await adminClient.root(
      'GET',
      adminClient.apiPath('/app/key/current/RSA_PAIR'),
    )
    expect(bodyOf(keyDenied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    const mfaDenied = await adminClient.root(
      'PUT',
      adminClient.apiPath('/system/user/mfa/totp/status'),
      { status: false },
    )
    expect(bodyOf(mfaDenied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    const lockDenied = await adminClient.root(
      'PUT',
      adminClient.apiPath(`/system/user/lock/reset/${matrix.accounts.admin.userId}`),
    )
    expect(bodyOf(lockDenied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('撤销即时性：root 替换角色整组后，目标用户旧 AT 下一次请求 40120', async () => {
    const before = await multiClient.root('GET', multiClient.apiPath('/auth/permissions'))
    expectOk(before, 'multiRole permissions before role replacement')

    // 保留 multiFirst（role_id 较小者）、移除 multiSecond —— 与 matrix 的排序口径一致
    const update = await rootClient.root(
      'PUT',
      rootClient.apiPath(`/system/user/${matrix.accounts.multiRole.userId}`),
      { roles: [matrix.roles.matrix.multiFirst] },
    )
    expectOk(update, 'root replaces multiRole roles')

    const stale = await multiClient.root('GET', multiClient.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    )

    // 普通受保护端点同样先撞版本闸（不是某个端点特有的校验）
    const staleProfile = await multiClient.root(
      'GET',
      multiClient.apiPath('/system/user/me/profile'),
    )
    expect(bodyOf(staleProfile).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE,
    )
  })
})
