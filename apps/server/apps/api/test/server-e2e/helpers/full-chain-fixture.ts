import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2EIdentity } from './const'
import { randomBytes } from 'node:crypto'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { Role, RoleMode } from '@walnut/contract'
import { ServerE2eApiClient } from './client'
import { changePasswordAsAdmin } from './users'

/**
 * 全链路 spec 的专用 actor 夹具（与 `createMatrixUsers` 刻意分开）：seed admin → root
 * 只用于设置刷新 / admin-web 准入负路径；确认端用本轮专属 admin 用户（独立 device /
 * 独立口令），避免跨 spec 的 admin-web 现役会话撞 `maxSessions=5` 的 40109。
 * 客户端 IP 走 127.0.7.x，与 users（127.0.2.x）/ b4（127.0.4.x）/ 本 spec（127.0.5-6.x）分开，
 * 也不复用 matrix 夹具在同一进程里建的 5 个 127.0.2.x device/initial 桶（4/60s 42900 风险）。
 */

export interface FullChainActor {
  /** seed admin 的 root 会话（admin-web；用于 setting/cache/refresh 与 admin-web 负路径） */
  rootClient: ServerE2eApiClient
  rootUserId: string
  /** 本轮专属确认端（admin realm；QR 确认 / device key / device intent 共用） */
  confirmerUserId: string
  confirmerUserName: string
  confirmerPassword: string
  /** 还原 seed admin 的 root junction / role_mode / mfa_setup，并删掉专属确认端 */
  restore: () => Promise<void>
}

export interface CreateFullChainActorOptions {
  identity: ServerE2EIdentity
  pg: Client
  redis: RedisClientType
}

interface SeedActorSnapshot {
  roleMode: string
  currentRoleId: string | null
  mfaSetup: boolean
  roleIds: string[]
}

let fixtureForwardedCounter = 0

function nextFixtureForwardedFor(): string {
  fixtureForwardedCounter += 1
  return `127.0.7.${fixtureForwardedCounter}`
}

async function createActorClient(identity: ServerE2EIdentity): Promise<ServerE2eApiClient> {
  return ServerE2eApiClient.create(identity.baseUrl, {
    apiPrefix: identity.apiPrefix,
    apiVersion: identity.apiVersion,
    opaqueServerIdentifier: identity.opaqueServerIdentifier,
    forwardedFor: nextFixtureForwardedFor(),
  })
}

/** 与生产改角色同语义的授权版本 +1（键形与 `AppTechCacheAuthzService.getVersionKey` 同源） */
async function bumpAuthzVersion(
  redis: RedisClientType,
  identity: ServerE2EIdentity,
  userId: string,
): Promise<void> {
  const key = `${identity.cachePrefix}_${WalnutAdminConstAppCacheKeys.AUTH_USER_VERSION}:${userId}`
  await redis.incr(key)
}

async function trustDevice(pg: Client, userId: string, deviceId: string): Promise<void> {
  const result = await pg.query(
    `UPDATE sys_user_device
        SET trusted = true,
            trusted_expired_at = now() + interval '7 days',
            last_active_at = COALESCE(last_active_at, now()),
            updated_at = now()
      WHERE user_id = $1 AND device_id = $2`,
    [userId, deviceId],
  )

  if ((result.rowCount ?? 0) !== 1) {
    throw new Error(
      `[server-e2e][full-chain-fixture] 信任设备失败：sys_user_device 没有 ` +
        `(userId=${userId}, deviceId=${deviceId}) 行`,
    )
  }
}

export async function createFullChainActor(
  options: CreateFullChainActorOptions,
): Promise<FullChainActor> {
  const { identity, pg, redis } = options
  const suffix = identity.runId.slice(-8)

  const seed = await pg.query<{
    id: string
    role_mode: string
    current_role_id: string | null
    mfa_setup: boolean
  }>(
    `SELECT id, role_mode, current_role_id, mfa_setup
       FROM sys_user
      WHERE user_name = $1 AND realm = 'admin'
      LIMIT 1`,
    [identity.adminUserName],
  )
  const seedUserId = seed.rows[0]?.id
  if (seedUserId === undefined) {
    throw new Error(`[server-e2e][full-chain-fixture] seed 里找不到 "${identity.adminUserName}"`)
  }

  const seedJunctions = await pg.query<{ role_id: string }>(
    'SELECT role_id FROM sys_user_role WHERE user_id = $1 ORDER BY role_id',
    [seedUserId],
  )
  const snapshot: SeedActorSnapshot = {
    roleMode: seed.rows[0]?.role_mode ?? 'combinable',
    currentRoleId: seed.rows[0]?.current_role_id ?? null,
    mfaSetup: seed.rows[0]?.mfa_setup ?? false,
    roleIds: seedJunctions.rows.map((row) => row.role_id),
  }

  const rootRole = await pg.query<{ id: string }>(
    `SELECT id FROM sys_role WHERE role_name = $1 AND realm = 'admin' LIMIT 1`,
    [Role.ROOT],
  )
  const rootRoleId = rootRole.rows[0]?.id
  if (rootRoleId === undefined) {
    throw new Error('[server-e2e][full-chain-fixture] seed 里找不到 root 角色')
  }

  const adminRole = await pg.query<{ id: string }>(
    `SELECT id FROM sys_role WHERE role_name = $1 AND realm = 'admin' LIMIT 1`,
    [Role.ADMIN],
  )
  const adminRoleId = adminRole.rows[0]?.id
  if (adminRoleId === undefined) {
    throw new Error('[server-e2e][full-chain-fixture] seed 里找不到 admin 角色')
  }

  // 同进程其它 spec 可能留下 seed admin 的 admin-web 现役会话（maxSessions=5）；
  // 本 fixture 先按「全端下线」语义撤销，再登录 root，避免 40109。
  await pg.query(
    `UPDATE auth_refresh_token
        SET revoked = true, revoke_reason = 'forceQuitOffline'
      WHERE user_id = $1 AND client_type = 'admin-web' AND revoked = false`,
    [seedUserId],
  )

  await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [seedUserId])
  await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
    seedUserId,
    rootRoleId,
  ])
  await pg.query(
    `UPDATE sys_user
        SET role_mode = $2, current_role_id = $3, mfa_setup = true, updated_at = now()
      WHERE id = $1`,
    [seedUserId, RoleMode.COMBINE, rootRoleId],
  )
  await bumpAuthzVersion(redis, identity, seedUserId)

  // 一次性 ticket：root 需有可用验证方式才能拿 40119 challenge；既有用例不测身份绑定，
  // 用最小 security email 锚点 + sensitive-ticket 测试夹具补票（真实 verify 由 API spec 覆盖）。
  const { seedServerE2eSecurityEmailAnchor } = await import('./sensitive-ticket')
  await seedServerE2eSecurityEmailAnchor(pg, seedUserId)

  const rootClient = await createActorClient(identity)
  await rootClient.loginWithOpaque({
    userName: identity.adminUserName,
    password: identity.adminPassword,
  })
  await trustDevice(pg, seedUserId, rootClient.serverDeviceId)
  await rootClient.refresh()

  // 专属确认端：先建人（无角色）→ root 真实改密 → 挂 admin 角色 → 授权版本 +1
  const confirmerUserName = `se2e-confirmer-${suffix}`
  const confirmerPassword = `Se2e-${randomBytes(9).toString('hex')}`
  const confirmer = await pg.query<{ id: string }>(
    `INSERT INTO sys_user (user_name, nick_name, status, role_mode, current_role_id, mfa_setup, realm)
     VALUES ($1, $2, true, $3, NULL, true, 'admin')
     RETURNING id`,
    [confirmerUserName, confirmerUserName, RoleMode.COMBINE],
  )
  const confirmerUserId = confirmer.rows[0]?.id
  if (confirmerUserId === undefined) {
    throw new Error('[server-e2e][full-chain-fixture] 创建确认端用户未返回 id')
  }

  await changePasswordAsAdmin(rootClient, identity, {
    userId: confirmerUserId,
    userName: confirmerUserName,
    password: confirmerPassword,
  })
  await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
    confirmerUserId,
    adminRoleId,
  ])
  await pg.query('UPDATE sys_user SET current_role_id = $2, updated_at = now() WHERE id = $1', [
    confirmerUserId,
    adminRoleId,
  ])
  await bumpAuthzVersion(redis, identity, confirmerUserId)

  return {
    rootClient,
    rootUserId: seedUserId,
    confirmerUserId,
    confirmerUserName,
    confirmerPassword,

    async restore(): Promise<void> {
      // 专属确认端：先清会话 / 设备 / junction，再删用户
      await pg.query(
        `DELETE FROM auth_device_key
          WHERE device_id IN (SELECT device_id FROM sys_user_device WHERE user_id = $1)`,
        [confirmerUserId],
      )
      await pg.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [confirmerUserId])
      await pg.query('DELETE FROM sys_user_device WHERE user_id = $1', [confirmerUserId])
      await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [confirmerUserId])
      await pg.query('DELETE FROM sys_user WHERE id = $1', [confirmerUserId])

      // seed admin 回滚到快照
      await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [seedUserId])
      for (const roleId of snapshot.roleIds) {
        await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
          seedUserId,
          roleId,
        ])
      }
      await pg.query(
        `UPDATE sys_user
            SET role_mode = $2, current_role_id = $3, mfa_setup = $4, updated_at = now()
          WHERE id = $1`,
        [seedUserId, snapshot.roleMode, snapshot.currentRoleId, snapshot.mfaSetup],
      )
      await bumpAuthzVersion(redis, identity, seedUserId)

      // 本 fixture 的 root 会话也撤掉，给后续 spec 留干净现场
      await pg.query(
        `UPDATE auth_refresh_token
            SET revoked = true, revoke_reason = 'forceQuitOffline'
          WHERE user_id = $1 AND client_type = 'admin-web' AND revoked = false`,
        [seedUserId],
      )
    },
  }
}
