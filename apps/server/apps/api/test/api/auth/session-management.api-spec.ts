import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutApiClient } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AuthClientPolicyService } from '@walnut-server/auth'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient as WalnutApiClientClass } from '../helpers/api-client'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * F 段：会话管理边界（真实 HTTP + PG/Redis）。
 * 在 `auth-p1.api-spec.ts` 的基线（list / current / clientType 过滤 / 按 sid 踢 / revoke-all 两态）之上补：
 * realm / deviceId 过滤；
 * legacy 行（`session_id = NULL`）在列表里的形态（sid=null、current=false）与被踢的边界（无法按 sid 定位 → 40401；`revoke-all keepCurrent=true` 对当前设备的 legacy 行保守保留）；
 * 按 sid 踢只撤该端：同设备另一端的 RT 行仍现役，被踢端的旧 AT 下一次请求 40101；
 * `revoke-all keepCurrent=false`：当前设备全部会话（含 legacy）撤销，旧 AT 40101。
 * 用例顺序有依赖（vitest 按声明序执行）：共享 fixture 全部在 beforeAll 建好（不在 it 之间互相写）；但 `revoke-all keepCurrent=false` 会撤销当前设备全部会话，必须排在其他读/踢用例之后，不要重排。
 */

interface SessionItem {
  sid: string | null
  deviceId: string
  deviceName: string | null
  clientType: string
  realm: string
  lastActiveAt: string | null
  current: boolean
}

describe('F 段：会话管理边界（list 过滤 / 按 sid 踢 / legacy NULL / revoke-all）', () => {
  let app: NestExpressApplication
  /** 当前会话设备（device1） */
  let api: WalnutApiClient
  /** 被踢设备（device2） */
  let other: WalnutApiClient
  let fixture: WalnutRootUserFixture

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []
  const device1Name = `Session Device ${seed8}`
  const device1LastActiveAt = new Date('2026-12-16T09:00:00.000Z')
  let legacyOnDevice1Jti = ''
  let legacyOnDevice2Jti = ''

  async function listSessions(query = ''): Promise<SessionItem[]> {
    const res = await api.root('GET', api.apiPath(`/auth/sessions${query}`))
    expectOk(res, `list sessions ${query}`)
    return bodyOf<{ items: SessionItem[] }>(res).data.items
  }

  async function insertLegacyRow(deviceId: string, clientType: string, jti: string): Promise<void> {
    await api.pgDataSource.query(
      `INSERT INTO auth_refresh_token
         (jti, user_id, device_id, encrypted_token, expired_at, session_id, client_type, realm, absolute_expires_at)
       VALUES ($1, $2, $3, 'legacy-encrypted', now() + interval '1 hour', NULL, $4, 'admin', now() + interval '7 days')`,
      [jti, fixture.userId, deviceId, clientType],
    )
  }

  afterAll(async () => {
    if (api !== undefined) {
      // 恢复策略基线（NULL 继承 contract 默认）：本 spec 为「两台设备并存」临时设为 allow。
      await api.pgDataSource.query(
        `UPDATE auth_client_policy SET on_new_login = NULL, max_sessions = NULL, updated_at = now()
          WHERE realm = 'admin' AND client_type = 'admin-web'`,
      )
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = $1', [fixture.userId])
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        deviceIds,
      ])
      await api.cleanupWalnutCacheKeys(seed8, ...deviceIds, fixture.userId)
    }
    await app?.close()
  })

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClientClass.create(app)
    other = await WalnutApiClientClass.create(app)
    deviceIds.push(api.deviceId, other.deviceId)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `session-${seed8}`)

    // 默认 on_new_login=replace（同端新设备会替换旧设备）；本 spec 需要
    // 同一 admin-web 的两台设备并存来覆盖会话管理，因此显式使用 allow（旧选项仍保留）。
    await api.pgDataSource.query(
      `UPDATE auth_client_policy SET on_new_login = 'allow', max_sessions = 5, updated_at = now()
        WHERE realm = 'admin' AND client_type = 'admin-web'`,
    )
    app.get(AuthClientPolicyService).invalidate('admin', 'admin-web')

    api.setAuth(await performHttpOpaqueLogin(api, app, fixture))
    await api.seedMfaVerifiedCache(fixture.userId)
    other.setAuth(await performHttpOpaqueLogin(other, app, fixture))
    await other.seedMfaVerifiedCache(fixture.userId)

    // 设备名 / 最后活跃来自 sys_user_device（登录已绑定设备行；这里覆写以钉装配口径）
    await api.pgDataSource.query(
      'UPDATE sys_user_device SET device_name = $2, last_active_at = $3 WHERE user_id = $1 AND device_id = $4',
      [fixture.userId, device1Name, device1LastActiveAt, api.deviceId],
    )

    // legacy 行：滚动升级窗口里的 stock RT（session_id 未回填）。同设备不同端可以并存
    // （三列唯一索引 `(user_id, device_id, client_type)`）。
    legacyOnDevice1Jti = `legacy1-${randomUUID()}`
    legacyOnDevice2Jti = `legacy2-${randomUUID()}`
    await insertLegacyRow(api.deviceId, 'miniapp', legacyOnDevice1Jti)
    await insertLegacyRow(other.deviceId, 'mobile-app', legacyOnDevice2Jti)
  })

  it('list：当前设备/当前端 current=true；realm / clientType / deviceId 过滤生效', async () => {
    const all = await listSessions()
    expect(all).toHaveLength(4)

    const current = all.filter((item) => item.current)
    expect(current).toHaveLength(1)
    expect(current[0]).toMatchObject({
      deviceId: api.deviceId,
      deviceName: device1Name,
      clientType: 'admin-web',
      realm: 'admin',
      lastActiveAt: AppDayjs(device1LastActiveAt).format('YYYY-MM-DD HH:mm:ss'),
    })

    // legacy 行：sid=null、current=false（没有 sid 无法证明它是当前会话）
    const legacy = all.filter((item) => item.sid === null)
    expect(legacy).toHaveLength(2)
    expect(legacy.every((item) => item.current === false)).toBe(true)

    expect(await listSessions('?clientType=miniapp')).toHaveLength(1)
    expect((await listSessions('?clientType=miniapp'))[0]?.sid).toBeNull()

    const device2Rows = await listSessions(`?deviceId=${other.deviceId}`)
    expect(device2Rows).toHaveLength(2)
    expect(new Set(device2Rows.map((item) => item.clientType))).toEqual(
      new Set(['admin-web', 'mobile-app']),
    )

    expect(await listSessions('?realm=admin')).toHaveLength(4)
    expect(await listSessions('?realm=app')).toEqual([])

    // 枚举外过滤值 → 40099（ParamEnum），不静默忽略
    const invalid = await api.root('GET', api.apiPath('/auth/sessions?clientType=smart-fridge'))
    expect(bodyOf(invalid).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
  })

  it('按 sid 踢：未知 sid / legacy NULL 行不可寻址 → 40401', async () => {
    const unknown = await api.root(
      'DELETE',
      api.apiPath(`/auth/sessions/${encodeURIComponent(randomUUID())}`),
    )
    expect(bodyOf(unknown).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)

    // legacy 行的 sid 是 NULL：任何 sid 都不是它 —— 用「看起来像 sid」的随机串仍 40401
    const legacySid = legacyOnDevice1Jti.replace('legacy1-', '').replaceAll('-', '')
    const legacyTarget = await api.root(
      'DELETE',
      api.apiPath(`/auth/sessions/${encodeURIComponent(legacySid)}`),
    )
    expect(bodyOf(legacyTarget).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)
  })

  it('按 sid 踢只撤该端：device2 的 admin-web 失效，其 mobile-app legacy 行与 device1 不受影响', async () => {
    const device2Web = (await listSessions(`?deviceId=${other.deviceId}`)).find(
      (item) => item.clientType === 'admin-web',
    )
    if (device2Web?.sid === null || device2Web?.sid === undefined) {
      throw new Error('device2 admin-web session must have a sid')
    }

    expectOk(
      await api.root('DELETE', api.apiPath(`/auth/sessions/${encodeURIComponent(device2Web.sid)}`)),
      'revoke device2 admin-web by sid',
    )

    // 被踢端旧 AT 下一次请求即失败
    const stale = await other.root('GET', other.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
    // 当前端不受影响
    expectOk(await api.root('GET', api.apiPath('/auth/permissions')), 'device1 still alive')

    const rows: Array<{ client_type: string; revoked: boolean; revoke_reason: string | null }> =
      await api.pgDataSource.query(
        `SELECT client_type, revoked, revoke_reason
           FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2 AND client_type <> 'admin-web'
          ORDER BY client_type`,
        [fixture.userId, other.deviceId],
      )
    // 同设备另一端（mobile-app legacy）仍现役
    expect(rows.every((row) => row.client_type === 'mobile-app')).toBe(true)
    expect(rows.every((row) => row.revoked === false)).toBe(true)

    const revokedWeb: Array<{ revoked: boolean; revoke_reason: string | null }> =
      await api.pgDataSource.query(
        `SELECT revoked, revoke_reason FROM auth_refresh_token
          WHERE user_id = $1 AND device_id = $2 AND client_type = 'admin-web'`,
        [fixture.userId, other.deviceId],
      )
    expect(revokedWeb.every((row) => row.revoked)).toBe(true)
    expect(revokedWeb.some((row) => row.revoke_reason === 'userKickOther')).toBe(true)

    expect(await listSessions()).toHaveLength(3)
  })

  it('revoke-all keepCurrent=true：当前会话与当前设备的 legacy 行保留，其他设备 legacy 撤销', async () => {
    const res = await api.root('POST', api.apiPath('/auth/sessions/revoke-all'), {
      keepCurrent: true,
    })
    expectOk(res, 'revoke-all keepCurrent')
    // 只剩 device2 的 mobile-app legacy 行可撤（device2 web / device1 会话保留）
    expect(bodyOf<{ revoked: number }>(res).data.revoked).toBe(1)

    expectOk(
      await api.root('GET', api.apiPath('/auth/permissions')),
      'current session survives keepCurrent',
    )

    const rows: Array<{ device_id: string; client_type: string; revoked: boolean }> =
      await api.pgDataSource.query(
        `SELECT device_id, client_type, revoked FROM auth_refresh_token
          WHERE user_id = $1 ORDER BY device_id, client_type`,
        [fixture.userId],
      )
    expect(
      rows.find((row) => row.device_id === api.deviceId && row.client_type === 'miniapp')?.revoked,
      'legacy row on current device is conservatively kept',
    ).toBe(false)
    expect(
      rows.find((row) => row.device_id === other.deviceId && row.client_type === 'mobile-app')
        ?.revoked,
      'legacy row on another device is revoked',
    ).toBe(true)

    expect(await listSessions()).toHaveLength(2)
  })

  it('revoke-all keepCurrent=false：当前设备全部会话撤销，旧 AT 下一次请求 40101', async () => {
    const res = await api.root('POST', api.apiPath('/auth/sessions/revoke-all'), {
      keepCurrent: false,
    })
    expectOk(res, 'revoke-all all')
    expect(bodyOf<{ revoked: number }>(res).data.revoked).toBe(2)

    const stale = await api.root('GET', api.apiPath('/auth/permissions'))
    expect(bodyOf(stale).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )

    const rows: Array<{ revoked: boolean }> = await api.pgDataSource.query(
      'SELECT revoked FROM auth_refresh_token WHERE user_id = $1',
      [fixture.userId],
    )
    expect(rows.length).toBeGreaterThanOrEqual(4)
    expect(rows.every((row) => row.revoked)).toBe(true)
  })
})
