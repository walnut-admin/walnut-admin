import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { assertServerE2eExpectedMode } from './helpers/sentinels'
import { createHarnessPgClient } from './helpers/setup'

/**
 * K4 · `AUTH_ADMISSION_MODE=all` 真实 e2e（真实子进程 + 真实 TCP/HTTP）。
 * 覆盖 root admin-web / admin-desktop 登录后的受保护端点 20000、无 token 40101，
 * 以及 app-only 端点对 admin AT 的 40122。app realm token 的真实登录链待 B2，
 * 本套不手搓 JWT；app realm 准入矩阵留 T2/B2 用真实登录补齐。
 */

const identity = serverE2eIdentity()
const IS_ALL = identity.authAdmissionMode === 'all'

// 专用 run sentinel：期望 all 时实际模式不匹配 → 直接抛，而不是 skipIf 整组静默跳过。
assertServerE2eExpectedMode({ specMode: 'all', actualMode: identity.authAdmissionMode })

interface Envelope {
  code?: number
  data?: unknown
}

function codeOf(response: { status: number; body: unknown }): number {
  const body = response.body as Envelope | null
  return typeof body?.code === 'number' ? body.code : response.status
}

describe.skipIf(!IS_ALL)('server-e2e all（AUTH_ADMISSION_MODE=all）', () => {
  let web: ServerE2eApiClient
  let desktop: ServerE2eApiClient
  let pg: Client
  const observed: Record<string, number | string> = {}
  /** 本 spec 会把 seed admin 临时改为 root + MFA；afterAll 必须还原，避免污染同 run 其它 spec */
  let seedUserId = ''
  let seedUserBaseline: {
    mfa_setup: boolean
    role_mode: string
    current_role_id: string | null
  } | null = null
  let seedRoleIds: string[] = []

  /**
   * 登录后把当前设备标为可信并 refresh：MFA guard 的 `mfaVerified` 由服务端按真实
   * 设备信任状态派生（不是测试侧写缓存）。root 用户在 seed 里 mfa_setup=true。
   */
  async function trustCurrentDevice(client: ServerE2eApiClient): Promise<void> {
    const user = await pg.query<{ id: string }>('SELECT id FROM sys_user WHERE user_name = $1', [
      identity.adminUserName,
    ])
    const userId = user.rows[0]?.id
    expect(userId).toBeTruthy()

    const result = await pg.query(
      `UPDATE sys_user_device
          SET trusted = true,
              trusted_expired_at = now() + interval '7 days',
              last_active_at = COALESCE(last_active_at, now()),
              updated_at = now()
        WHERE user_id = $1 AND device_id = $2`,
      [userId, client.serverDeviceId],
    )
    expect(result.rowCount).toBe(1)

    await client.refresh()
  }

  beforeAll(async () => {
    pg = await createHarnessPgClient()
    // seed 的演示 admin 默认不是 root，也未开 MFA。本套验证 all 模式准入：
    // 先把 seed admin 临时改成 root（junction + current_role）+ 开启 MFA 基线，
    // 登录后把设备标可信（refresh 派生 mfaVerified=true）。
    const rootRole = await pg.query<{ id: string }>(
      `SELECT id FROM sys_role WHERE role_name = 'root' AND realm = 'admin' LIMIT 1`,
    )
    const rootRoleId = rootRole.rows[0]?.id
    expect(rootRoleId).toBeTruthy()

    const seedUser = await pg.query<{ id: string }>(
      'SELECT id FROM sys_user WHERE user_name = $1 LIMIT 1',
      [identity.adminUserName],
    )
    seedUserId = seedUser.rows[0]?.id ?? ''
    expect(seedUserId).toBeTruthy()
    const baseline = await pg.query<{
      mfa_setup: boolean
      role_mode: string
      current_role_id: string | null
    }>('SELECT mfa_setup, role_mode, current_role_id FROM sys_user WHERE id = $1', [seedUserId])
    seedUserBaseline = baseline.rows[0] ?? null
    seedRoleIds = (
      await pg.query<{ role_id: string }>('SELECT role_id FROM sys_user_role WHERE user_id = $1', [
        seedUserId,
      ])
    ).rows.map((row) => row.role_id)

    await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [seedUserId])
    await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      seedUserId,
      rootRoleId,
    ])
    await pg.query(
      `UPDATE sys_user
          SET mfa_setup = true, role_mode = 'combinable', current_role_id = $2, updated_at = now()
        WHERE id = $1`,
      [seedUserId, rootRoleId],
    )

    web = await ServerE2eApiClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      opaqueServerIdentifier: identity.opaqueServerIdentifier,
    })
    desktop = await ServerE2eApiClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      opaqueServerIdentifier: identity.opaqueServerIdentifier,
    })
  })

  afterAll(async () => {
    // 还原 seed admin：后续 spec（miniapp / mobile-app / obligations / matrix）共用同一个 server 进程。
    if (seedUserId !== '' && seedUserBaseline !== null) {
      await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [seedUserId])
      for (const roleId of seedRoleIds) {
        await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
          seedUserId,
          roleId,
        ])
      }
      await pg.query(
        'UPDATE sys_user SET mfa_setup = $2, role_mode = $3, current_role_id = $4, updated_at = now() WHERE id = $1',
        [
          seedUserId,
          seedUserBaseline.mfa_setup,
          seedUserBaseline.role_mode,
          seedUserBaseline.current_role_id,
        ],
      )
    }

    await pg?.end()
    console.log(`[server-e2e][all] observed: ${JSON.stringify(observed)}`)
  })

  it('root admin-web 登录 -> /system/user/list、/auth/permissions 均 20000', async () => {
    await web.loginWithOpaque({
      userName: identity.adminUserName,
      password: identity.adminPassword,
    })
    await trustCurrentDevice(web)

    const userList = await web.root('POST', '/system/user/list', {})
    observed['admin-web.user.list'] = codeOf(userList)
    expect(userList.status).toBe(200)
    expect(codeOf(userList)).toBe(20000)

    const permissions = await web.root('GET', '/auth/permissions')
    observed['admin-web.permissions'] = codeOf(permissions)
    expect(permissions.status).toBe(200)
    expect(codeOf(permissions)).toBe(20000)
  })

  it('admin-desktop 登录 -> 受保护 admin 端点 20000（admin realm 双端不被误拒）', async () => {
    const tokens = await desktop.loginWithOpaque({
      userName: identity.adminUserName,
      password: identity.adminPassword,
      clientTypeHeader: 'admin-desktop',
    })
    const payload = ServerE2eApiClient.decodeAccessToken(tokens.accessToken)
    observed['admin-desktop.ct'] = String(payload.ct)
    expect(payload.ct).toBe('admin-desktop')
    await trustCurrentDevice(desktop)

    const userList = await desktop.root('POST', '/system/user/list', {})
    observed['admin-desktop.user.list'] = codeOf(userList)
    expect(userList.status).toBe(200)
    expect(codeOf(userList)).toBe(20000)

    const permissions = await desktop.root('GET', '/auth/permissions')
    observed['admin-desktop.permissions'] = codeOf(permissions)
    expect(permissions.status).toBe(200)
    expect(codeOf(permissions)).toBe(20000)
  })

  it('无 token 访问 /system/user/list -> 40101（未认证码，JWT 先拒）', async () => {
    // 复用已握手设备（device / CAP / 签名 cookie 都还在），只摘掉 Authorization；
    // 不新建 client，避免 device/initial 的 4/60s 限流桶把同一个 IP 打满。
    web.setAuth(null)

    const response = await web.request({
      method: 'POST',
      path: '/system/user/list',
      body: {},
      sign: false,
    })
    observed['anonymous.user.list'] = codeOf(response)

    expect([40101, 40102]).toContain(codeOf(response))
  })

  it('admin-desktop AT 打 app-only 受保护端点 -> 40122（端点 realm metadata 生效）', async () => {
    // 说明：现有受保护端点里没有「只允许 admin-web」的 metadata（admin 端点只声明
    // @RequireRealm(admin)，双浏览器端都允许），所以用 app-only 端点反证 access enforce：
    // `/auth/wechat/status` 是类级 @RequireRealm(app) + @RequireClientType(miniapp)。
    const response = await desktop.root('GET', '/auth/wechat/status')
    observed['admin-desktop.wechat.status'] = codeOf(response)

    expect(response.status).toBe(200)
    expect(codeOf(response)).toBe(40122)
  })
})
