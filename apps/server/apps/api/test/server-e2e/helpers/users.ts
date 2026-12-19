import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type { ServerE2eAuthTokens, ServerE2eHttpResponse } from './client'
import type { ServerE2EIdentity } from './const'
import { randomBytes } from 'node:crypto'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { Role, RoleMode } from '@walnut/contract'
import { ServerE2eApiClient } from './client'

/**
 * 真实 server e2e 的用户 / 角色 fixture（不是单测夹具，全部走真实 HTTP + PG）。
 *
 * - root 操作者复用 seed `admin`（口令身份由 `db:seed:pg --admin` 写好），临时换 root junction；
 *   另建 root 用户会陷入「root 才能改目标口令 / root 目标又触发 40119」的鸡生蛋问题。
 * - 口令走真实管理端改密面；先建人（无角色）后挂角色，避免改密命中受保护目标。
 * - MFA 走可信设备：登录后把 `(user_id, device_id)` 标可信再 refresh，`mfaVerified` 由服务端派生。
 */

export type MatrixUserKey = 'root' | 'admin' | 'developer' | 'visitor' | 'zero'

export interface MatrixUser {
  key: MatrixUserKey
  userId: string
  userName: string
  password: string
  roleId: string
  roleName: string
  /** 该用户专属的真实 HTTP 客户端（独立 device / realIp / cookie jar） */
  client: ServerE2eApiClient
  /** 登录 + 可信设备 refresh 之后的 AT/RT（AT.mfaVerified=true） */
  tokens: ServerE2eAuthTokens
  /** 服务端签发的 `d1_...` 设备 id（`sys_user_device` 的定位键） */
  deviceId: string
}

export interface MatrixUsers {
  root: MatrixUser
  admin: MatrixUser
  developer: MatrixUser
  visitor: MatrixUser
  /** 有角色但权限串为空（自建无菜单角色） */
  zero: MatrixUser
  /** 未登录客户端（匿名矩阵行） */
  guest: ServerE2eApiClient
  /** 还原 seed `admin` 用户被临时改成的 root junction / role_mode / mfa_setup */
  restoreRootActor: () => Promise<void>
  /** 删除本 fixture 建的用户与零权限角色（库最终由 teardown drop） */
  cleanup: () => Promise<void>
}

export interface CreateMatrixUsersOptions {
  identity: ServerE2EIdentity
  pg: Client
  redis: RedisClientType
}

interface Envelope<T = unknown> {
  code: number
  data?: T
  msg?: string
}

interface SeedUserRow {
  id: string
  role_mode: string
  current_role_id: string | null
  mfa_setup: boolean
}

interface AdminActorSnapshot {
  roleMode: string
  currentRoleId: string | null
  mfaSetup: boolean
  roleIds: string[]
}

let opaqueModulePromise: Promise<typeof import('@serenity-kit/opaque')> | undefined

async function loadOpaqueClient(): Promise<typeof import('@serenity-kit/opaque')> {
  opaqueModulePromise ??= import('@serenity-kit/opaque')
  const opaque = await opaqueModulePromise
  await opaque.ready
  return opaque
}

/** 每个客户端一个独立 realIp：device/initial 与登录限流按 `req.realIp` 分桶 */
let forwardedForCounter = 0
function nextForwardedFor(): string {
  forwardedForCounter += 1
  return `127.0.2.${forwardedForCounter}`
}

/** 业务码断言（失败信息只带端点/角色/HTTP 状态/业务码，不打印 body 原文） */
function assertBusinessOk(label: string, response: ServerE2eHttpResponse): Envelope {
  const body = (response.body ?? { code: -1 }) as Envelope
  if (response.status !== 200 || body.code !== 20000) {
    throw new Error(
      `[server-e2e][users] ${label} 失败：HTTP ${response.status} code=${String(body.code)}`,
    )
  }
  return body
}

async function createClient(identity: ServerE2EIdentity): Promise<ServerE2eApiClient> {
  return ServerE2eApiClient.create(identity.baseUrl, {
    apiPrefix: identity.apiPrefix,
    apiVersion: identity.apiVersion,
    opaqueServerIdentifier: identity.opaqueServerIdentifier,
    forwardedFor: nextForwardedFor(),
  })
}

async function findSeedUser(pg: Client, userName: string): Promise<SeedUserRow> {
  const result = await pg.query<SeedUserRow>(
    `SELECT id, role_mode, current_role_id, mfa_setup
       FROM sys_user
      WHERE user_name = $1 AND realm = 'admin'
      LIMIT 1`,
    [userName],
  )
  const row = result.rows[0]
  if (row === undefined) {
    throw new Error(`[server-e2e][users] seed 里找不到 admin realm 用户 "${userName}"`)
  }
  return row
}

async function findSeedRoleId(pg: Client, roleName: string): Promise<string> {
  const result = await pg.query<{ id: string }>(
    `SELECT id FROM sys_role WHERE role_name = $1 AND realm = 'admin' LIMIT 1`,
    [roleName],
  )
  const id = result.rows[0]?.id
  if (id === undefined) {
    throw new Error(`[server-e2e][users] seed 里找不到 admin realm 角色 "${roleName}"`)
  }
  return id
}

async function snapshotAdminActor(pg: Client, userId: string): Promise<AdminActorSnapshot> {
  const user = await pg.query<Pick<SeedUserRow, 'role_mode' | 'current_role_id' | 'mfa_setup'>>(
    `SELECT role_mode, current_role_id, mfa_setup FROM sys_user WHERE id = $1`,
    [userId],
  )
  const row = user.rows[0]
  if (row === undefined) {
    throw new Error('[server-e2e][users] root 快照失败：seed admin 用户行不存在')
  }

  const junctions = await pg.query<{ role_id: string }>(
    `SELECT role_id FROM sys_user_role WHERE user_id = $1 ORDER BY role_id`,
    [userId],
  )

  return {
    roleMode: row.role_mode,
    currentRoleId: row.current_role_id,
    mfaSetup: row.mfa_setup,
    roleIds: junctions.rows.map((item) => item.role_id),
  }
}

/**
 * 与生产改角色同语义的授权版本 +1：旧 AT / 旧授权快照不可复用。
 * 键形与 `AppTechCacheAuthzService.getVersionKey` 同源（缓存前缀由 run 身份决定）。
 */
async function bumpAuthzVersion(
  redis: RedisClientType,
  identity: ServerE2EIdentity,
  userId: string,
): Promise<void> {
  const key = `${identity.cachePrefix}_${WalnutAdminConstAppCacheKeys.AUTH_USER_VERSION}:${userId}`
  await redis.incr(key)
}

/**
 * 真实管理端改密：`password/update/start` → 客户端 `finishRegistration` → `finish`。
 * 目标无角色时不会触发 40119 step-up；若真被 step-up 挡住，把业务码写进错误信息。
 */
export async function changePasswordAsAdmin(
  adminClient: ServerE2eApiClient,
  identity: ServerE2EIdentity,
  target: { userId: string; userName: string; password: string },
): Promise<void> {
  const opaque = await loadOpaqueClient()
  const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
    password: target.password,
  })

  const start = await adminClient.root('POST', '/auth/opaque/admin/password/update/start', {
    id: target.userId,
    start: registrationRequest,
  })
  const startBody = assertBusinessOk(`password/update/start（target=${target.userName}）`, start)
  if (typeof startBody.data !== 'string' || startBody.data === '') {
    throw new Error(
      `[server-e2e][users] password/update/start 响应缺少 registrationResponse（target=${target.userName}）`,
    )
  }

  const { registrationRecord } = opaque.client.finishRegistration({
    clientRegistrationState,
    registrationResponse: startBody.data,
    password: target.password,
    identifiers: { client: target.userName, server: identity.opaqueServerIdentifier },
  })

  const finish = await adminClient.root('POST', '/auth/opaque/admin/password/update/finish', {
    id: target.userId,
    finish: registrationRecord,
  })
  assertBusinessOk(`password/update/finish（target=${target.userName}）`, finish)
}

/** 把 `(user_id, device_id)` 标为可信设备（MFA guard 的 mfaVerified 由它派生） */
async function trustCurrentDevice(pg: Client, userId: string, deviceId: string): Promise<void> {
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
      `[server-e2e][users] 信任设备失败：sys_user_device 没有 (userId=${userId}, deviceId=${deviceId}) 行`,
    )
  }
}

/**
 * 登录 + 可信设备 refresh：返回的 AT 由服务端按真实设备信任状态派生
 * `mfaVerified=true`（不是测试侧写缓存）。
 */
async function loginAsFixtureUser(
  identity: ServerE2EIdentity,
  pg: Client,
  input: { userId: string; userName: string; password: string },
): Promise<{ client: ServerE2eApiClient; tokens: ServerE2eAuthTokens; deviceId: string }> {
  const client = await createClient(identity)
  await client.loginWithOpaque({ userName: input.userName, password: input.password })

  const deviceId = client.serverDeviceId
  await trustCurrentDevice(pg, input.userId, deviceId)
  await client.refresh()

  const tokens = client.authTokens
  if (tokens === null) {
    throw new Error(`[server-e2e][users] ${input.userName} 登录后缺少 tokens`)
  }

  return { client, tokens, deviceId }
}

async function insertFixtureUser(
  pg: Client,
  input: { userName: string; roleMode: string },
): Promise<string> {
  const result = await pg.query<{ id: string }>(
    `INSERT INTO sys_user (user_name, nick_name, status, role_mode, current_role_id, mfa_setup, realm)
     VALUES ($1, $2, true, $3, NULL, true, 'admin')
     RETURNING id`,
    [input.userName, input.userName, input.roleMode],
  )
  const id = result.rows[0]?.id
  if (id === undefined) {
    throw new Error(`[server-e2e][users] 创建用户 "${input.userName}" 未返回 id`)
  }
  return id
}

async function attachRole(pg: Client, userId: string, roleId: string): Promise<void> {
  await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [userId, roleId])
  await pg.query('UPDATE sys_user SET current_role_id = $2, updated_at = now() WHERE id = $1', [
    userId,
    roleId,
  ])
}

export async function createMatrixUsers(options: CreateMatrixUsersOptions): Promise<MatrixUsers> {
  const { identity, pg, redis } = options
  const suffix = identity.runId.slice(-8)

  // ── 1. root 操作者：seed admin → root（口令身份由 seed CLI 写好） ──
  const seedAdmin = await findSeedUser(pg, identity.adminUserName)
  const rootRoleId = await findSeedRoleId(pg, Role.ROOT)
  const adminSnapshot = await snapshotAdminActor(pg, seedAdmin.id)

  await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [seedAdmin.id])
  await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
    seedAdmin.id,
    rootRoleId,
  ])
  await pg.query(
    `UPDATE sys_user
        SET role_mode = $2, current_role_id = $3, mfa_setup = true, updated_at = now()
      WHERE id = $1`,
    [seedAdmin.id, RoleMode.COMBINE, rootRoleId],
  )
  await bumpAuthzVersion(redis, identity, seedAdmin.id)

  // 一次性 ticket：root 需有可用验证方式才能拿 40119 challenge（见 sensitive-ticket 夹具注释）。
  {
    const { seedServerE2eSecurityEmailAnchor } = await import('./sensitive-ticket')
    await seedServerE2eSecurityEmailAnchor(pg, seedAdmin.id)
  }

  const rootLogin = await loginAsFixtureUser(identity, pg, {
    userId: seedAdmin.id,
    userName: identity.adminUserName,
    password: identity.adminPassword,
  })
  const root: MatrixUser = {
    key: 'root',
    userId: seedAdmin.id,
    userName: identity.adminUserName,
    password: identity.adminPassword,
    roleId: rootRoleId,
    roleName: Role.ROOT,
    client: rootLogin.client,
    tokens: rootLogin.tokens,
    deviceId: rootLogin.deviceId,
  }

  // ── 2. 零权限角色（有角色、无任何菜单 → permissionStrings = []） ──
  const zeroRoleName = `se2e-zero-role-${suffix}`
  const zeroRole = await pg.query<{ id: string }>(
    `INSERT INTO sys_role (role_name, realm, description, sort_order, status, data_scope)
     VALUES ($1, 'admin', $2, 0, true, 1)
     RETURNING id`,
    [zeroRoleName, `server-e2e 零权限角色（run ${suffix}）`],
  )
  const zeroRoleId = zeroRole.rows[0]?.id
  if (zeroRoleId === undefined) {
    throw new Error('[server-e2e][users] 零权限角色创建未返回 id')
  }

  // ── 3. seed 角色 id（admin / developer / visitor） ──
  const roleIds = {
    admin: await findSeedRoleId(pg, Role.ADMIN),
    developer: await findSeedRoleId(pg, Role.DEVELOPER),
    visitor: await findSeedRoleId(pg, Role.VISITOR),
  }

  const createdUserIds: string[] = []

  /**
   * 建人（无角色）→ root 真实改密 → 挂角色 → 真实登录 + 可信设备 refresh。
   * 「先建人后挂角色」保证 root 改密时目标不是受保护账号（不会 40119）。
   */
  async function createFixture(
    key: Exclude<MatrixUserKey, 'root'>,
    roleId: string,
    roleName: string,
  ): Promise<MatrixUser> {
    const userName = `se2e-${key}-${suffix}`
    const password = `Se2e-${key}-${randomBytes(9).toString('hex')}`
    const userId = await insertFixtureUser(pg, { userName, roleMode: RoleMode.COMBINE })
    createdUserIds.push(userId)

    await changePasswordAsAdmin(root.client, identity, { userId, userName, password })
    await attachRole(pg, userId, roleId)
    // 挂角色 = 授权输入变化：版本 +1，登录读到的 av 与快照都基于新 junction
    await bumpAuthzVersion(redis, identity, userId)

    const login = await loginAsFixtureUser(identity, pg, { userId, userName, password })
    return {
      key,
      userId,
      userName,
      password,
      roleId,
      roleName,
      client: login.client,
      tokens: login.tokens,
      deviceId: login.deviceId,
    }
  }

  const admin = await createFixture('admin', roleIds.admin, Role.ADMIN)
  const developer = await createFixture('developer', roleIds.developer, Role.DEVELOPER)
  const visitor = await createFixture('visitor', roleIds.visitor, Role.VISITOR)
  const zero = await createFixture('zero', zeroRoleId, zeroRoleName)

  // ── 4. 匿名客户端（未登录矩阵行） ──
  const guest = await createClient(identity)

  return {
    root,
    admin,
    developer,
    visitor,
    zero,
    guest,

    async restoreRootActor(): Promise<void> {
      await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [seedAdmin.id])
      for (const roleId of adminSnapshot.roleIds) {
        await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
          seedAdmin.id,
          roleId,
        ])
      }
      await pg.query(
        `UPDATE sys_user
            SET role_mode = $2, current_role_id = $3, mfa_setup = $4, updated_at = now()
          WHERE id = $1`,
        [seedAdmin.id, adminSnapshot.roleMode, adminSnapshot.currentRoleId, adminSnapshot.mfaSetup],
      )
      await bumpAuthzVersion(redis, identity, seedAdmin.id)
    },

    async cleanup(): Promise<void> {
      await pg.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [createdUserIds])
      await pg.query('DELETE FROM sys_role WHERE id = $1', [zeroRoleId])
    },
  }
}

/** 只读解码 AT 并取主体 id（AT 没有 `sub` claim，主体是 `userId`） */
export function subjectOfAccessToken(accessToken: string): string {
  const payload = ServerE2eApiClient.decodeAccessToken(accessToken)
  const userId = payload.userId
  return typeof userId === 'string' ? userId : ''
}
