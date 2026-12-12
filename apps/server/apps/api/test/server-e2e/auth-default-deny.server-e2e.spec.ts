import type { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { assertServerE2eExpectedMode } from './helpers/sentinels'
import { createHarnessPgClient } from './helpers/setup'

/**
 * K5 · `AUTH_ADMISSION_MODE=default-deny` 真实 e2e（真实子进程 + 真实 TCP/HTTP）。
 *
 * 覆盖：
 * - 资源授权全局执行：seed admin（admin 角色，无 `system:user:list`）→ 40105；
 * - 切到 root 后同一端点 20000（Permission/Role 由全局 Authorization 执行）；
 * - `@AuthenticatedOnly` / `@Public` 不被 default-deny 误杀；
 * - `AppKeyCurrent` 两条分支：AES_KEY_URL 登录即可读、RSA_PAIR 判 `app:key:read`；
 * - 跨 realm 端点对 admin AT → 40122（RealmGuard access enforce）。
 */

const identity = serverE2eIdentity()
const IS_DEFAULT_DENY = identity.authAdmissionMode === 'default-deny'

// 专用 run sentinel：期望 default-deny 时实际模式不匹配 → 直接抛，而不是 skipIf 整组静默跳过。
assertServerE2eExpectedMode({
  specMode: 'default-deny',
  actualMode: identity.authAdmissionMode,
})

interface Envelope {
  code?: number
  data?: unknown
}

function codeOf(response: { status: number; body: unknown }): number {
  const body = response.body as Envelope | null
  return typeof body?.code === 'number' ? body.code : response.status
}

describe.skipIf(!IS_DEFAULT_DENY)(
  'server-e2e default-deny（AUTH_ADMISSION_MODE=default-deny）',
  () => {
    let web: ServerE2eApiClient
    let desktop: ServerE2eApiClient
    let pg: Client
    const observed: Record<string, number | string> = {}

    /**
     * 登录后把当前设备标为可信并 refresh：MFA guard 的 `mfaVerified` 由服务端按真实
     * 设备信任状态派生（不是测试侧写缓存）。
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

    async function elevateSeedAdminToRoot(): Promise<void> {
      const rootRole = await pg.query<{ id: string }>(
        `SELECT id FROM sys_role WHERE role_name = 'root' AND realm = 'admin' LIMIT 1`,
      )
      const rootRoleId = rootRole.rows[0]?.id
      expect(rootRoleId).toBeTruthy()

      const seedUser = await pg.query<{ id: string }>(
        'SELECT id FROM sys_user WHERE user_name = $1 LIMIT 1',
        [identity.adminUserName],
      )
      const seedUserId = seedUser.rows[0]?.id
      expect(seedUserId).toBeTruthy()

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
    }

    beforeAll(async () => {
      pg = await createHarnessPgClient()
      // seed 的演示 admin 默认不是 root（admin 角色）；保留该状态做 40105 断言。
      // 开启 mfa_setup 只是让它通过浏览器端 MFA 基线（已配置 → 依赖设备信任刷新）。
      const seedUser = await pg.query<{ id: string }>(
        `UPDATE sys_user SET mfa_setup = true, updated_at = now()
          WHERE user_name = $1
          RETURNING id`,
        [identity.adminUserName],
      )
      expect(seedUser.rows[0]?.id).toBeTruthy()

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
      await pg?.end()
      console.log(`[server-e2e][default-deny] observed: ${JSON.stringify(observed)}`)
    })

    it('seed admin（非 root、无 system:user:list）→ /system/user/list 40105', async () => {
      await web.loginWithOpaque({
        userName: identity.adminUserName,
        password: identity.adminPassword,
      })
      await trustCurrentDevice(web)

      const userList = await web.root('POST', '/system/user/list', {})
      observed['non-root.user.list'] = codeOf(userList)
      expect(codeOf(userList)).toBe(40105)
    })

    it('密钥端点：AES_KEY_URL 登录即可读（20000）；RSA_PAIR 无 app:key:read → 40105', async () => {
      const aes = await web.root('GET', '/app/key/current/AES_KEY_URL')
      observed['non-root.key.aes'] = codeOf(aes)
      expect(aes.status).toBe(200)
      expect(codeOf(aes)).toBe(20000)

      const rsa = await web.root('GET', '/app/key/current/RSA_PAIR')
      observed['non-root.key.rsa'] = codeOf(rsa)
      expect(rsa.status).toBe(200)
      expect(codeOf(rsa)).toBe(40105)
    })

    it('@AuthenticatedOnly / @Public 不被 default-deny 误杀：/auth/permissions 20000、公开探针 20000', async () => {
      const permissions = await web.root('GET', '/auth/permissions')
      observed['authenticated-only.permissions'] = codeOf(permissions)
      expect(permissions.status).toBe(200)
      expect(codeOf(permissions)).toBe(20000)

      const publicProbe = await web.request({ method: 'GET', path: '/system/lang/list/public' })
      observed['public.lang.list'] = codeOf(publicProbe)
      expect(publicProbe.status).toBe(200)
      expect(codeOf(publicProbe)).toBe(20000)
    })

    it('切到 root 后：/system/user/list 20000（全局 Authorization 的 root 短路）', async () => {
      await elevateSeedAdminToRoot()
      await trustCurrentDevice(web)

      const userList = await web.root('POST', '/system/user/list', {})
      observed['root.user.list'] = codeOf(userList)
      expect(userList.status).toBe(200)
      expect(codeOf(userList)).toBe(20000)
    })

    it('跨 realm：admin-desktop AT 打 app-only 端点 → 40122', async () => {
      const tokens = await desktop.loginWithOpaque({
        userName: identity.adminUserName,
        password: identity.adminPassword,
        clientTypeHeader: 'admin-desktop',
      })
      const payload = ServerE2eApiClient.decodeAccessToken(tokens.accessToken)
      observed['admin-desktop.ct'] = String(payload.ct)
      expect(payload.ct).toBe('admin-desktop')
      await trustCurrentDevice(desktop)

      const response = await desktop.root('GET', '/auth/wechat/status')
      observed['admin-desktop.wechat.status'] = codeOf(response)
      expect(response.status).toBe(200)
      expect(codeOf(response)).toBe(40122)
    })

    it('无 token 访问 /system/user/list → 40101（JWT 先于准入）', async () => {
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
  },
)
