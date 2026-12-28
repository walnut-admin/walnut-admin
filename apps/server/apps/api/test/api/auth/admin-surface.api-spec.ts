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
import { loginFixtureOnClient, resignAccessToken } from '../helpers/client-login'
import { createApiApp } from '../helpers/create-api-app'
import { seedSensitiveEmailAnchor } from '../helpers/sensitive-availability'

/**
 * F 段：管理面（role/menu/user/device 之外的）关键拒绝面与撤销即时性。
 * `/auth/keys`（`app:shared:vendor:keys`）与 `/app/key/current/RSA_PAIR`（`app:key:read`）未授予 → 40105；
 * 锁屏重置的身份类管理权限点（`system:user:lock:reset`）未授予 → 40105；
 * Round17：`PUT /system/user/mfa/totp/status` 已统一为双域本人自助、不再要求管理权限点；
 * 无该权限点的 admin 仍可自助启停，敏感二次验证 / 既有因子证明 / 非法 clientType 拒绝保留；
 * 角色整组替换后旧 AT 下一次请求 40120；role/menu/user/device 权限点矩阵见 authorization-matrix.api-spec。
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

  it('app:key:read / 锁屏重置权限点 admin 40105；TOTP status 已统一本人自助（保留敏感验证与准入闸）', async () => {
    const tokens = await loginFixtureOnClient(app, adminClient, matrix.accounts.admin)
    const adminUserId = matrix.accounts.admin.userId
    const permissionsRes = await adminClient.root('GET', adminClient.apiPath('/auth/permissions'))
    expectOk(permissionsRes, 'admin permissions')
    expect(
      bodyOf<{ permissionStrings: string[] }>(permissionsRes).data.permissionStrings,
      '矩阵 admin 未持有已退役的 TOTP status 管理权限点',
    ).not.toContain('system:user:mfa:totp:updateStatus')

    const keyDenied = await adminClient.root(
      'GET',
      adminClient.apiPath('/app/key/current/RSA_PAIR'),
    )
    expect(bodyOf(keyDenied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    const lockDenied = await adminClient.root(
      'PUT',
      adminClient.apiPath(`/system/user/lock/reset/${matrix.accounts.admin.userId}`),
    )
    expect(bodyOf(lockDenied).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    // Round17：矩阵 admin 角色从未授予（现已退役的）system:user:mfa:totp:updateStatus，
    // 走本人自助启停自己的 TOTP 行仍是 20000 —— 管理权限点不再是门槛。
    const statusPath = adminClient.apiPath('/system/user/mfa/totp/status')
    const totpDeviceId = `admin-surface-totp-${adminClient.deviceId}`
    await adminClient.pgDataSource.query(
      `INSERT INTO sys_user_mfa (user_id, type, device_id, name, status)
       VALUES ($1, 'totp', $2, 'admin-surface-self-service', true)`,
      [adminUserId, totpDeviceId],
    )
    try {
      // 高敏 step-up 仍是第一道闸：关闭自动 step-up 时先 40119，不因「本人自助」跳过。
      adminClient.enableSensitiveAutoStepUp(false)
      const noStepUp = await adminClient.root('PUT', statusPath, { status: false })
      expect(bodyOf(noStepUp).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      )
      adminClient.enableSensitiveAutoStepUp(true)
      const rowsAfterNoStepUp: Array<{ status: boolean }> = await adminClient.pgDataSource.query(
        'SELECT status FROM sys_user_mfa WHERE user_id = $1 AND type = $2',
        [adminUserId, 'totp'],
      )
      expect(rowsAfterNoStepUp).toEqual([{ status: true }])

      const disable = await adminClient.root('PUT', statusPath, { status: false })
      expectOk(disable, 'admin without updateStatus permission self-services own TOTP disable')
      expect(bodyOf(disable).data).toBe(true)
      const rowsAfterDisable: Array<{ status: boolean }> = await adminClient.pgDataSource.query(
        'SELECT status FROM sys_user_mfa WHERE user_id = $1 AND type = $2',
        [adminUserId, 'totp'],
      )
      expect(rowsAfterDisable).toEqual([{ status: false }])

      const enable = await adminClient.root('PUT', statusPath, { status: true })
      expectOk(enable, 'admin without updateStatus permission self-services own TOTP enable')
      expect(bodyOf(enable).data).toBe(true)
      const rowsAfterEnable: Array<{ status: boolean }> = await adminClient.pgDataSource.query(
        'SELECT status FROM sys_user_mfa WHERE user_id = $1 AND type = $2',
        [adminUserId, 'totp'],
      )
      expect(rowsAfterEnable).toEqual([{ status: true }])
    } finally {
      adminClient.enableSensitiveAutoStepUp(true)
      await adminClient.pgDataSource.query(
        'DELETE FROM sys_user_mfa WHERE user_id = $1 AND type = $2',
        [adminUserId, 'totp'],
      )
      await adminClient.pgDataSource.query('UPDATE sys_user SET mfa_setup = true WHERE id = $1', [
        adminUserId,
      ])
    }

    // 非法 clientType 的 AT 不能借「统一本人自助」放行：claims × 会话不一致 → 40121。
    const forged = await resignAccessToken(app, tokens.accessToken, { ct: 'unknown' })
    adminClient.setAuth({ ...tokens, accessToken: forged })
    const forgedRes = await adminClient.root('PUT', statusPath, { status: false })
    expect(bodyOf(forgedRes).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_MISMATCH,
    )
    adminClient.setAuth(tokens)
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
