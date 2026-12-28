import type { NestExpressApplication } from '@nestjs/platform-express'
import type { DataSource } from 'typeorm'
import type { WalnutApiClient, WalnutAuthTokens } from './api-client'
import { randomUUID } from 'node:crypto'
import { ConfigService } from '@nestjs/config'
import { AuthOpaqueCoreService } from '@walnut-server/auth'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'

import { SysUserSharedService } from '@walnut-server/identity'
import { Role } from '@walnut/contract'

import { bodyOf } from './api-client'
import { seedSensitiveEmailAnchor } from './sensitive-availability'

/**
 * 真实 opaque 注册/登录助手（API 级测试）。
 * 注册**不走 HTTP**：`/auth/opaque/user/register/{start,finish}` 的语义是已登录用户补挂口令（按 userId upsert password identity，不建用户）；测试 fixture 需要造新用户，因此走服务真实写腿：`SysUserSharedService.createForAuthUser` 落 user + junction，再 `AuthOpaqueCoreService.finishRegister(userId, record)` 补挂 password identity（@serenity-kit/opaque 客户端流程，identifiers 双端一致，serverSetup/app.name 与服务同源配置）。
 * 登录**走 HTTP**：`POST /auth/opaque/user/login/start`（单因子签名）→ 客户端 `finishLogin` → `POST /auth/opaque/user/login/finish`（passport-local strategy 消费 `{userName, finish}`）→ 响应 `{accessToken, sessionKey}` + RT_JTI cookie。
 * root 通路（ENDPOINTS.md 已核实）：permission.guard 对 `roleMode === 'combinable' && roleNames[0] === 'root'` 短路放行，无需造菜单/权限数据；
 * mfa.guard 对已登录非 visitor 用户强制 `mfa_setup = true`（AT payload 在登录时固化）+ 设备级 verified 缓存（由 api-client 的 `seedMfaVerifiedCache` 走真实缓存通道补）。
 */

/**
 * OPAQUE 客户端包惰性加载（`@serenity-kit/opaque` 是 CJS/ESM 双形态 + 内嵌 WASM）。
 *
 * 不要改回模块顶层的 `import * as opaque`：本文件被几十个 api-spec 在**收集期** import，
 * 顶层 import 会立刻实例化内嵌的 WASM，把「测试文件的收集」和这个包的加载顺序绑在一起。
 * 改成首次真正注册/登录时 `await import()`，并等 `ready` 再返回 —— 调用点行为不变
 * （仍是同一份 client API），但收集期不再触碰 WASM。
 */
let opaqueModulePromise: Promise<typeof import('@serenity-kit/opaque')> | undefined

async function loadOpaqueClient(): Promise<typeof import('@serenity-kit/opaque')> {
  opaqueModulePromise ??= import('@serenity-kit/opaque')
  const opaque = await opaqueModulePromise
  await opaque.ready
  return opaque
}

/** B7c 同款：settings 缺省时 createForAuthUser 的 visitor 兜底 role uuid（junction FK 必须有该行） */
export const WALNUT_DEFAULT_VISITOR_ROLE_UUID = 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6'

export interface WalnutRootUserFixture {
  userId: string
  userName: string
  password: string
  roleId: string
  /**
   * `roleId` 是否由**本 fixture** 创建。seed 已有 root 行时为 false ——
   * afterAll 必须用 {@link cleanupRootUserFixture}（只删自建行），
   * 否则会删掉 seed root、让后续 spec 看不到种子数据。
   */
  rootRoleCreated: boolean
}

/**
 * fixture 的角色清理：**只删本 fixture 自建、且已无 junction 引用**的 root 行。
 * 复用 seed root（`rootRoleCreated=false`）时是 no-op —— 多个 spec 的 afterAll 不再
 * 互相删种子角色，单文件重跑 / 乱序都不依赖 seed root 的存在。
 */
export async function cleanupRootUserFixture(
  pgDataSource: Pick<DataSource, 'query'>,
  fixture: Pick<WalnutRootUserFixture, 'roleId' | 'rootRoleCreated'> | null | undefined,
): Promise<void> {
  if (fixture === null || fixture === undefined || !fixture.rootRoleCreated) {
    return
  }

  await pgDataSource.query(
    'DELETE FROM sys_role WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM sys_user_role WHERE role_id = $1)',
    [fixture.roleId],
  )
}

/**
 * 服务级注册一个 root 用户（opaque 真实注册链 + PG fixture：root 角色 Junction、
 * combinable role_mode、mfa_setup = true）。返回的凭证用于 HTTP 登录。
 */
export async function registerRootUserFixture(
  app: NestExpressApplication,
  pgDataSource: DataSource,
  userNamePrefix: string,
  options: { seedSecurityEmail?: boolean } = {},
): Promise<WalnutRootUserFixture> {
  const configService = app.get(ConfigService)
  const opaqueCore = app.get(AuthOpaqueCoreService)
  const userShared = app.get(SysUserSharedService)
  const opaque = await loadOpaqueClient()

  const userName = `${userNamePrefix}-${randomUUID().slice(0, 8)}`
  const password = `Pwd-${randomUUID().slice(0, 12)}#42`

  // —— opaque 客户端注册流程（与服务真实用法同构：identifiers 双端一致）——
  const appName = configService.get<string>('app.name')!
  const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
    password,
  })
  const registrationResponse = await opaqueCore.startRegister(userName, registrationRequest)
  const { registrationRecord } = opaque.client.finishRegistration({
    clientRegistrationState,
    registrationResponse,
    password,
    identifiers: { client: userName, server: appName },
  })

  // createForAuthUser 会给 junction 写 visitor 兜底 role uuid —— 先确保该行存在，FK 才不炸；
  // 随后 finishRegister 按新 userId 补挂 password identity（语义：不建用户）
  await pgDataSource.query(
    'INSERT INTO sys_role (id, role_name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
    [WALNUT_DEFAULT_VISITOR_ROLE_UUID, `${userNamePrefix}-visitor-${randomUUID().slice(0, 8)}`],
  )
  const newUser = await userShared.createForAuthUser({ userName }, pgDataSource.manager)
  await opaqueCore.finishRegister(newUser.id, registrationRecord, pgDataSource.manager)

  const userId = newUser.id

  // root 角色（is_super 全量权限 + 越过显式角色名门）+ MFA setup（mfa.guard 看登录时固化的 AT payload）。
  // seed 已有 root 行时**复用但不拥有**（rootRoleCreated=false）：只清理本 fixture 自建行。
  const insertedRoleRows: Array<{ id: string }> = await pgDataSource.query(
    `INSERT INTO sys_role (role_name, is_super, is_protected, require_mfa) VALUES ($1, true, true, true)
     ON CONFLICT (role_name) DO NOTHING
     RETURNING id`,
    [Role.ROOT],
  )
  let roleId = insertedRoleRows[0]?.id
  const rootRoleCreated = roleId !== undefined
  if (roleId === undefined) {
    const roleRows: Array<{ id: string }> = await pgDataSource.query(
      `SELECT id FROM sys_role WHERE role_name = $1 LIMIT 1`,
      [Role.ROOT],
    )
    roleId = roleRows[0]?.id
  }
  if (roleId === undefined) {
    throw new Error('sys_role 里应有 root 角色（INSERT ... ON CONFLICT 后必有一行）')
  }
  await pgDataSource.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
    userId,
    roleId,
  ])
  // 只保留 root junction（finishRegister 会挂 visitor 兜底 junction 且排在前）并把
  // current_role_id 一并对齐，AT payload 才是 { roleMode: 'combinable', roleNames: ['root'] }，
  // 实时鉴权由 root 的 is_super 属性放行。
  await pgDataSource.query('DELETE FROM sys_user_role WHERE user_id = $1 AND role_id <> $2', [
    userId,
    roleId,
  ])
  await pgDataSource.query(
    'UPDATE sys_user SET mfa_setup = true, role_mode = $2, current_role_id = $3 WHERE id = $1',
    [userId, WalnutAdminConstRoleMode.COMBINE, roleId],
  )
  // 一次性 ticket 夹具：root 用例普遍会触发高敏写；默认挂一条 security email 锚点，
  // 让既有测试可通过 auto-step-up 拿 ticket。显式测「无验证方式 → 40000」的用例 opt-out。
  if (options.seedSecurityEmail !== false) {
    await seedSensitiveEmailAnchor(app, userId, `${userNamePrefix}-anchor`)
  }

  return { userId, userName, password, roleId, rootRoleCreated }
}

/**
 * HTTP 真实 opaque 登录（不抛业务错误版）：login/start → 客户端 finishLogin →
 * login/finish，只返回最终业务码（供「登录被受控拒绝」类用例断言，如恢复用户后
 * roles_list 为空 → 40104）。客户端侧协议错误仍抛（那是 fixture 问题，不是业务面）。
 */
export interface WalnutOpaqueLoginAttempt {
  code: number
  data: { accessToken: string; sessionKey: string } | null
}

export async function attemptHttpOpaqueLogin(
  api: WalnutApiClient,
  app: NestExpressApplication,
  fixture: { userName: string; password: string; userId: string },
): Promise<WalnutOpaqueLoginAttempt> {
  const configService = app.get(ConfigService)
  const appName = configService.get<string>('app.name')!
  const opaque = await loadOpaqueClient()

  // 1. login/start
  const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
    password: fixture.password,
  })
  const startRes = await api.anon('POST', api.apiPath('/auth/opaque/user/login/start'), {
    userName: fixture.userName,
    start: startLoginRequest,
  })
  const startBody = bodyOf<string>(startRes)

  if (startBody.code !== 20000) {
    return { code: startBody.code, data: null }
  }

  // 2. 客户端 finishLogin
  const loginResult = opaque.client.finishLogin({
    clientLoginState,
    loginResponse: startBody.data,
    password: fixture.password,
    identifiers: { client: fixture.userName, server: appName },
  })
  if (!loginResult) {
    throw new Error('[auth-login] opaque client finishLogin returned falsy')
  }

  // 3. login/finish（passport-local AuthOpaqueUserGuard 消费 userName/finish；
  // 签名仍为单因子 —— sign guard 在 jwt guard 之后跑，此时 req.user 还未挂）
  const finishRes = await api.anon('POST', api.apiPath('/auth/opaque/user/login/finish'), {
    userName: fixture.userName,
    finish: loginResult.finishLoginRequest,
  })
  const finishBody = bodyOf<{ accessToken: string; sessionKey: string }>(finishRes)

  if (finishBody.code !== 20000 || finishBody.data === undefined) {
    return { code: finishBody.code, data: null }
  }

  return { code: finishBody.code, data: finishBody.data }
}

/**
 * HTTP 真实 opaque 登录：login/start → 客户端 finishLogin → login/finish。
 * 请求都由 api-client 的 anon() 发出（单因子签名 + 引导期拿到的 cookie）。
 * 成功后调用方需把返回的 tokens `api.setAuth()`，并按需 `api.seedMfaVerifiedCache(userId)`。
 */
export async function performHttpOpaqueLogin(
  api: WalnutApiClient,
  app: NestExpressApplication,
  fixture: { userName: string; password: string; userId: string },
): Promise<WalnutAuthTokens> {
  const attempt = await attemptHttpOpaqueLogin(api, app, fixture)

  if (attempt.code !== 20000 || attempt.data === null) {
    throw new Error(`[auth-login] login failed: code=${attempt.code}`)
  }

  return {
    userId: fixture.userId,
    userName: fixture.userName,
    accessToken: attempt.data.accessToken,
    sessionKey: attempt.data.sessionKey,
  }
}

/**
 * 走真实 HTTP 取一枚一次性再认证 ticket（OPAQUE 旧口令，scope=reauth）。
 * 按真实客户端路径取票（start → 客户端 finishLogin → finish），不直接写 Redis；
 * 票据绑定当前 AT 的 userId + deviceId + sid，finish 腿原子消费。
 */
export async function obtainOpaqueReauthTicket(
  api: WalnutApiClient,
  app: NestExpressApplication,
  fixture: { userName: string; password: string },
): Promise<string> {
  const appName = app.get(ConfigService).get<string>('app.name')!
  const opaque = await loadOpaqueClient()
  const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
    password: fixture.password,
  })

  const startRes = await api.root('POST', api.apiPath('/auth/opaque/user/reauth/start'), {
    start: startLoginRequest,
  })
  const startBody = bodyOf<string>(startRes)
  if (startBody.code !== 20000) {
    throw new Error(`[auth-login] reauth start failed: code=${startBody.code}`)
  }

  const loginResult = opaque.client.finishLogin({
    clientLoginState,
    loginResponse: startBody.data,
    password: fixture.password,
    identifiers: { client: fixture.userName, server: appName },
  })
  if (loginResult === undefined || loginResult === null) {
    throw new Error('[auth-login] reauth client finishLogin returned falsy')
  }

  const finishRes = await api.root('POST', api.apiPath('/auth/opaque/user/reauth/finish'), {
    finish: loginResult.finishLoginRequest,
  })
  const finishBody = bodyOf<{ reauthToken: string }>(finishRes)
  if (finishBody.code !== 20000 || finishBody.data === undefined) {
    throw new Error(`[auth-login] reauth finish failed: code=${finishBody.code}`)
  }

  return finishBody.data.reauthToken
}
