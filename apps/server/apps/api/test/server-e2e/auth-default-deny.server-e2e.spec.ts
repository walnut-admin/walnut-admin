import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { MatrixUsers } from './helpers/users'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ServerE2eApiClient } from './helpers/client'
import { serverE2eIdentity } from './helpers/const'
import { assertServerE2eExpectedMode } from './helpers/sentinels'
import { createHarnessPgClient, createHarnessRedisClient } from './helpers/setup'
import { createMatrixUsers } from './helpers/users'

/**
 * K5 · `AUTH_ADMISSION_MODE=default-deny` 真实 e2e（真实子进程 + 真实 TCP/HTTP）。
 *
 * 覆盖：
 * - 资源授权全局执行：专用低权限 fixture（零权限角色，无 `system:user:list`）→ 40105；
 * - root（seed admin 临时提升）同一端点 20000（Permission/Role 由全局 Authorization 执行）；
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
    let desktop: ServerE2eApiClient
    let pg: Client
    let redis: RedisClientType
    let users: MatrixUsers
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

    beforeAll(async () => {
      pg = await createHarnessPgClient()
      redis = await createHarnessRedisClient()
      // 低权限断言使用独立 fixture 的零权限角色用户（无 system:user:list）；
      // 同时把 seed admin 临时提升为 root，提供 root 短路与跨 realm 对照。
      users = await createMatrixUsers({ identity, pg, redis })

      desktop = await ServerE2eApiClient.create(identity.baseUrl, {
        apiPrefix: identity.apiPrefix,
        apiVersion: identity.apiVersion,
        opaqueServerIdentifier: identity.opaqueServerIdentifier,
      })
    })

    afterAll(async () => {
      const failures: string[] = []

      try {
        await users?.cleanup()
      } catch (error) {
        failures.push(
          `清理 fixture 用户失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }

      try {
        await users?.restoreRootActor()
      } catch (error) {
        failures.push(
          `还原 seed admin 角色失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }

      await pg?.end()
      await redis?.quit()
      console.log(`[server-e2e][default-deny] observed: ${JSON.stringify(observed)}`)

      if (failures.length > 0) {
        throw new Error(`[server-e2e][default-deny] afterAll 失败：\n- ${failures.join('\n- ')}`)
      }
    })

    it('非 root 低权限 fixture（零权限角色，无 system:user:list）→ /system/user/list 40105', async () => {
      const userList = await users.zero.client.root('POST', '/system/user/list', {})
      observed['non-root.user.list'] = codeOf(userList)
      expect(userList.status).toBe(200)
      expect(codeOf(userList)).toBe(40105)
    })

    it('密钥端点：AES_KEY_URL 登录即可读（20000）；RSA_PAIR 无 app:key:read → 40105', async () => {
      const aes = await users.zero.client.root('GET', '/app/key/current/AES_KEY_URL')
      observed['non-root.key.aes'] = codeOf(aes)
      expect(aes.status).toBe(200)
      expect(codeOf(aes)).toBe(20000)

      const rsa = await users.zero.client.root('GET', '/app/key/current/RSA_PAIR')
      observed['non-root.key.rsa'] = codeOf(rsa)
      expect(rsa.status).toBe(200)
      expect(codeOf(rsa)).toBe(40105)
    })

    it('@AuthenticatedOnly / @Public 不被 default-deny 误杀：/auth/permissions 20000、公开探针 20000', async () => {
      const permissions = await users.zero.client.root('GET', '/auth/permissions')
      observed['authenticated-only.permissions'] = codeOf(permissions)
      expect(permissions.status).toBe(200)
      expect(codeOf(permissions)).toBe(20000)

      const publicProbe = await users.guest.request({
        method: 'GET',
        path: '/system/lang/list/public',
      })
      observed['public.lang.list'] = codeOf(publicProbe)
      expect(publicProbe.status).toBe(200)
      expect(codeOf(publicProbe)).toBe(20000)
    })

    it('root 账号：/system/user/list 20000（全局 Authorization 的 root 短路）', async () => {
      const userList = await users.root.client.root('POST', '/system/user/list', {})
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
      const response = await users.guest.request({
        method: 'POST',
        path: '/system/user/list',
        body: {},
        sign: true,
      })
      observed['anonymous.user.list'] = codeOf(response)

      expect([40101, 40102]).toContain(codeOf(response))
    })
  },
)
