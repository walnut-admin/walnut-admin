import type { NestExpressApplication } from '@nestjs/platform-express'
import type { DataSource } from 'typeorm'
import type { WalnutApiClient, WalnutAuthTokens } from './api-client'
import * as process from 'node:process'
import { ConfigService } from '@nestjs/config'
import * as opaque from '@serenity-kit/opaque'
import { AuthOpaqueCoreService } from '@walnut-server/auth'
import { AppTechCacheDeviceService, AppTechRedisService } from '@walnut-server/cache'
import { AppTechCryptoService } from '@walnut-server/crypto'
import { AppPermissions, Role, RoleMode, SystemPermissions } from '@walnut/contract'
import { generateSecret } from 'otplib'

import { getWalnutPgAdminDataSource } from '../../integration/helpers/create-integration-app'
import { walnutCachePrefix } from './api-client'
import { performHttpOpaqueLogin } from './auth-login'

/**
 * 仿生产账号矩阵（integration / api spec 共用夹具）。
 *
 * 目标：让「权限接口全流程」的用例不必每次自己拼用户 / 角色 / 菜单 / MFA，
 * 而是拿到一组固定 UUID、行为可预期的账号：
 *
 * | key              | 角色 / 状态                                     | 预期                               |
 * |------------------|--------------------------------------------------|------------------------------------|
 * | root             | root（COMBINE 短路）                             | 全权限                              |
 * | developer        | developer（seed 角色）                           | seed 授予的 app:setting:* 等        |
 * | delegatedAdmin   | 受限委派管理员（system:user:update，无授安全角色）| 能改用户，不能授 root/developer      |
 * | admin            | 普通管理员（用户/角色只读 + setting 读）           | 常规管理只读                        |
 * | visitorOnly      | visitor（SWITCH）                                | 仅 visitor 白名单（:list / :read）  |
 * | visitorBusiness  | visitor + 业务角色（COMBINE）                     | 业务权限按角色合并                  |
 * | multiRole        | 两个业务角色（按 role_id ASC 排序）               | 验证多角色顺序                      |
 * | disabled         | status=false                                     | 登录被拒（40103 UserBannedToSignin）|
 * | totp             | 已启用 TOTP（secret 可现算验证码）                | 登录后需 MFA 验证                   |
 * | webauthn         | 已启用 WebAuthn（注册态）                         | 需真实浏览器凭证，脚本只做形状/负路径 |
 * | locked           | 锁屏密码退避锁定（sys_user_lock）                 | unlock/verify 进入退避（40000 + meta）|
 *
 * 设计约束：
 * - **固定 UUID**：同一 run 内可重复调用（upsert + 删后重建 junction/MFA/lock），
 *   跨 run 由独立库隔离；
 * - **用户名带 run 后缀**：`it-matrix-<key>-<runId>` —— 风险缓存（`risk:user:<userName>`）
 *   不经过 `WALNUT_CACHE_` 前缀，带 run 后缀避免并发 run 互相读取登录失败计数；
 * - **不进 globalSetup**：库级 seed 只灌参考数据；账号矩阵由用例 beforeAll 显式创建、
 *   afterAll 调 `cleanupAccountMatrix` 清理（含 Redis 键与可选的设备行）；
 * - **密码走真实 OPAQUE 注册链**：口令身份与生产同一条写腿（`AuthOpaqueCoreService.finishRegister`），
 *   不是往 `sys_user_identity` 里塞假记录。
 */

export type MatrixAccountKey =
  | 'root'
  | 'developer'
  | 'delegatedAdmin'
  | 'admin'
  | 'visitorOnly'
  | 'visitorBusiness'
  | 'multiRole'
  | 'disabled'
  | 'totp'
  | 'webauthn'
  | 'locked'

export interface MatrixAccountMfa {
  type: 'totp' | 'webauthn'
  /** TOTP：otplib secret（可 `generate({ strategy: 'totp', secret })` 现算 6 位码） */
  secret?: string
  /** WebAuthn：凭据 id（注册态占位，真实验签仍需浏览器） */
  credentialId?: string
}

export interface MatrixAccount {
  key: MatrixAccountKey
  userId: string
  userName: string
  password: string
  status: boolean
  roleMode: 'switchable' | 'combinable'
  roleIds: string[]
  /** 与登录后 `roleNames` 一致的顺序（role_id ASC；COMBINE 下服务端按 junction 排序） */
  roleNames: string[]
  currentRoleId: string
  mfaSetup: boolean
  /** 该账号在矩阵里被授予的权限串（管理员/业务角色） */
  grantedPermissions: string[]
  /** 明确不给的权限串（用于负路径断言） */
  deniedPermissions: string[]
  mfa: MatrixAccountMfa | null
  /** 锁屏密码退避锁定（sys_user_lock.lock_pwd_locked_until） */
  locked: boolean
}

export interface AccountMatrix {
  runIdSuffix: string
  accounts: Record<MatrixAccountKey, MatrixAccount>
  roles: {
    /** 种子角色（root / developer / admin / visitor）的 id */
    seeded: Record<'root' | 'developer' | 'admin' | 'visitor', string>
    /** 本夹具自建的角色 */
    matrix: {
      delegatedAdmin: string
      admin: string
      business: string
      multiFirst: string
      multiSecond: string
    }
  }
  menuIds: string[]
}

/** 矩阵固定 UUID（同 run 内可重复调用；跨 run 走独立库/独立用户名后缀） */
const MATRIX_IDS = {
  root: '10000000-0000-4000-8000-000000000001',
  developer: '10000000-0000-4000-8000-000000000002',
  delegatedAdmin: '10000000-0000-4000-8000-000000000003',
  admin: '10000000-0000-4000-8000-000000000004',
  visitorOnly: '10000000-0000-4000-8000-000000000005',
  visitorBusiness: '10000000-0000-4000-8000-000000000006',
  multiRole: '10000000-0000-4000-8000-000000000007',
  disabled: '10000000-0000-4000-8000-000000000008',
  totp: '10000000-0000-4000-8000-000000000009',
  webauthn: '10000000-0000-4000-8000-000000000010',
  locked: '10000000-0000-4000-8000-000000000011',
} as const

const MATRIX_ROLE_IDS = {
  delegatedAdmin: '20000000-0000-4000-8000-000000000001',
  admin: '20000000-0000-4000-8000-000000000002',
  business: '20000000-0000-4000-8000-000000000003',
  multiFirst: '20000000-0000-4000-8000-000000000004',
  multiSecond: '20000000-0000-4000-8000-000000000005',
} as const

const MATRIX_MENU_IDS = {
  root: '30000000-0000-4000-8000-000000000001',
  userRead: '30000000-0000-4000-8000-000000000002',
  userUpdate: '30000000-0000-4000-8000-000000000003',
  userCreate: '30000000-0000-4000-8000-000000000004',
  userDelete: '30000000-0000-4000-8000-000000000005',
  roleRead: '30000000-0000-4000-8000-000000000006',
  settingRead: '30000000-0000-4000-8000-000000000007',
  loggerList: '30000000-0000-4000-8000-000000000008',
} as const

const MATRIX_MFA_IDS = {
  totp: '40000000-0000-4000-8000-000000000001',
  webauthn: '40000000-0000-4000-8000-000000000002',
} as const

/** 矩阵统一口令（够长、含大小写/数字/符号；仅测试库使用） */
export const MATRIX_PASSWORD = 'It-Matrix#2026!'

/** 矩阵业务权限（业务角色 / 多角色场景共用） */
const BUSINESS_PERMISSIONS = [AppPermissions.SETTING.READ, AppPermissions.LOGGER.LIST] as const

interface MatrixAccountSpec {
  key: MatrixAccountKey
  id: string
  /** 角色 id（固定或种子角色 name 解析后的 id） */
  roleIds: string[]
  roleMode: 'switchable' | 'combinable'
  status?: boolean
  mfaSetup?: boolean
  mfa?: 'totp' | 'webauthn'
  locked?: boolean
  grantedPermissions?: readonly string[]
  deniedPermissions?: readonly string[]
}

function userNameOf(key: MatrixAccountKey, runIdSuffix: string): string {
  return `it-matrix-${key}${runIdSuffix}`
}

function runIdSuffixOf(): string {
  const runId = process.env.WALNUT_IT_RUN_ID
  return runId === undefined || runId === '' ? '' : `-${runId}`
}

async function upsertRole(
  ds: DataSource,
  role: { id: string; name: string; description: string; dataScope?: number },
): Promise<void> {
  await ds.query(
    `INSERT INTO sys_role (id, role_name, description, data_scope, status, sort_order)
     VALUES ($1, $2, $3, $4, true, 0)
     ON CONFLICT (id) DO UPDATE
       SET role_name = EXCLUDED.role_name,
           description = EXCLUDED.description,
           data_scope = EXCLUDED.data_scope,
           status = true`,
    [role.id, role.name, role.description, role.dataScope ?? 1],
  )
}

async function upsertMenu(
  ds: DataSource,
  menu: {
    id: string
    pid: string | null
    type: 'catalog' | 'element'
    name: string
    title: string
    permission: string | null
  },
): Promise<void> {
  await ds.query(
    `INSERT INTO sys_menu (id, pid, type, name, title, sort_order, permission, status)
     VALUES ($1, $2, $3, $4, $5, 0, $6, true)
     ON CONFLICT (id) DO UPDATE
       SET pid = EXCLUDED.pid,
           type = EXCLUDED.type,
           name = EXCLUDED.name,
           title = EXCLUDED.title,
           permission = EXCLUDED.permission,
           status = true`,
    [menu.id, menu.pid, menu.type, menu.name, menu.title, menu.permission],
  )
}

async function replaceRoleMenus(ds: DataSource, roleId: string, menuIds: string[]): Promise<void> {
  await ds.query('DELETE FROM sys_role_menu WHERE role_id = $1', [roleId])
  for (const menuId of menuIds) {
    await ds.query(
      'INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [roleId, menuId],
    )
  }
}

async function replaceUserRoles(ds: DataSource, userId: string, roleIds: string[]): Promise<void> {
  await ds.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
  for (const roleId of roleIds) {
    await ds.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [userId, roleId])
  }
}

async function registerMatrixPassword(
  app: NestExpressApplication,
  ds: DataSource,
  userId: string,
  userName: string,
): Promise<void> {
  const configService = app.get(ConfigService)
  const opaqueCore = app.get(AuthOpaqueCoreService)
  const appName = configService.get<string>('app.name')!
  const password = MATRIX_PASSWORD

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

  // P1-14 语义：按 userId upsert password identity（重复调用是「重设同一口令」）
  await opaqueCore.finishRegister(userId, registrationRecord, ds.manager)
}

async function upsertMatrixUser(
  ds: DataSource,
  account: MatrixAccountSpec,
  userName: string,
  currentRoleId: string,
): Promise<void> {
  await ds.query(
    `INSERT INTO sys_user (id, user_name, nick_name, status, role_mode, current_role_id, mfa_setup)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (id) DO UPDATE
       SET user_name = EXCLUDED.user_name,
           nick_name = EXCLUDED.nick_name,
           status = EXCLUDED.status,
           role_mode = EXCLUDED.role_mode,
           current_role_id = EXCLUDED.current_role_id,
           mfa_setup = EXCLUDED.mfa_setup`,
    [
      account.id,
      userName,
      userName,
      account.status ?? true,
      account.roleMode,
      currentRoleId,
      account.mfaSetup ?? true,
    ],
  )
}

async function seedMatrixMfa(
  app: NestExpressApplication,
  ds: DataSource,
  account: MatrixAccountSpec,
  userName: string,
): Promise<MatrixAccountMfa | null> {
  if (account.mfa === undefined) {
    return null
  }

  const cryptoService = app.get(AppTechCryptoService)
  await ds.query('DELETE FROM sys_user_mfa WHERE user_id = $1', [account.id])

  if (account.mfa === 'totp') {
    const secret = generateSecret()

    await ds.query(
      `INSERT INTO sys_user_mfa
         (id, user_id, type, device_id, name, totp_secret_ciphertext, status, last_used_at)
       VALUES ($1, $2, 'totp', 'it-matrix-totp-device', $3, $4, true, now())`,
      [
        MATRIX_MFA_IDS.totp,
        account.id,
        `it-matrix-totp-${userName}`,
        cryptoService.encrypt(secret, 'crypto.mfaKey'),
      ],
    )

    return { type: 'totp', secret }
  }

  const credentialId = `it-matrix-webauthn-${userName}`

  await ds.query(
    `INSERT INTO sys_user_mfa
       (id, user_id, type, device_id, name, webauthn_credential_id, webauthn_public_key,
        webauthn_counter, webauthn_transports, status)
     VALUES ($1, $2, 'webauthn', 'it-matrix-webauthn-device', $3, $4, $5, 0, ARRAY['internal'], true)`,
    [
      MATRIX_MFA_IDS.webauthn,
      account.id,
      `it-matrix-webauthn-${userName}`,
      credentialId,
      cryptoService.encrypt('it-matrix-webauthn-public-key', 'crypto.mfaKey'),
    ],
  )

  return { type: 'webauthn', credentialId }
}

async function seedMatrixLock(
  ds: DataSource,
  account: MatrixAccountSpec,
  userName: string,
): Promise<void> {
  await ds.query('DELETE FROM sys_user_lock WHERE user_id = $1', [account.id])

  if (account.locked !== true) {
    return
  }

  await ds.query(
    `INSERT INTO sys_user_lock
       (user_id, lock_mode, lock_pwd_fail_count, lock_pwd_locked_until)
     VALUES ($1, 'security', 5, now() + interval '1 hour')`,
    [account.id],
  )

  // 让锁屏偏好可辨认（排障时能看出是矩阵夹具）
  await ds.query('UPDATE sys_user_lock SET lock_route = $2::jsonb WHERE user_id = $1', [
    account.id,
    JSON.stringify({ name: `it-matrix-locked-${userName}` }),
  ])
}

/**
 * 创建（或刷新）整套账号矩阵。返回句柄；同一 run 可重复调用。
 *
 * 前置：本轮集成库已跑过 migration + seed（`seed` 提供 root/developer/admin/visitor
 * 四个基础角色）。
 */
export async function seedAccountMatrix(app: NestExpressApplication): Promise<AccountMatrix> {
  const ds = getWalnutPgAdminDataSource(app)
  const runIdSuffix = runIdSuffixOf()

  /**
   * 按角色名取 admin realm 的角色；不存在就重建。
   *
   * 为什么不能只 SELECT：`registerRootUserFixture` 的 afterAll 会删它复用的 root 角色
   * （id 来自 `SELECT ... WHERE role_name = 'root'`），同轮稍后的 spec 就可能看不到
   * seed root。这里按名幂等兜底（realm 内唯一索引保证并发/重复调用收敛）。
   */
  async function ensureSeededRole(roleName: string): Promise<string> {
    const existing: Array<{ id: string }> = await ds.query(
      `SELECT id FROM sys_role
        WHERE role_name = $1 AND realm = 'admin'
        ORDER BY created_at
        LIMIT 1`,
      [roleName],
    )
    if (existing[0] !== undefined) {
      return existing[0].id
    }

    const created: Array<{ id: string }> = await ds.query(
      `INSERT INTO sys_role (role_name, realm) VALUES ($1, 'admin')
       ON CONFLICT (realm, role_name) DO UPDATE SET role_name = EXCLUDED.role_name
       RETURNING id`,
      [roleName],
    )
    const id = created[0]?.id
    if (id === undefined) {
      throw new Error(`[account-matrix] 无法创建/读取角色 "${roleName}"`)
    }
    return id
  }

  const seeded = {
    root: await ensureSeededRole(Role.ROOT),
    developer: await ensureSeededRole(Role.DEVELOPER),
    admin: await ensureSeededRole(Role.ADMIN),
    visitor: await ensureSeededRole(Role.VISITOR),
  }

  // —— 权限菜单：一根 CATALOG 根 + 每权限一个 element（与 seed-permissions 同形）——
  await upsertMenu(ds, {
    id: MATRIX_MENU_IDS.root,
    pid: null,
    type: 'catalog',
    name: 'it-matrix-permissions',
    title: 'it.matrix.permissions',
    permission: null,
  })
  const permissionMenus: Array<{ id: string; permission: string }> = [
    { id: MATRIX_MENU_IDS.userRead, permission: SystemPermissions.USER.READ },
    { id: MATRIX_MENU_IDS.userUpdate, permission: SystemPermissions.USER.UPDATE },
    { id: MATRIX_MENU_IDS.userCreate, permission: SystemPermissions.USER.CREATE },
    { id: MATRIX_MENU_IDS.userDelete, permission: SystemPermissions.USER.DELETE },
    { id: MATRIX_MENU_IDS.roleRead, permission: SystemPermissions.ROLE.READ },
    { id: MATRIX_MENU_IDS.settingRead, permission: AppPermissions.SETTING.READ },
    { id: MATRIX_MENU_IDS.loggerList, permission: AppPermissions.LOGGER.LIST },
  ]
  for (const menu of permissionMenus) {
    await upsertMenu(ds, {
      id: menu.id,
      pid: MATRIX_MENU_IDS.root,
      type: 'element',
      name: `it-matrix-${menu.permission.replaceAll(':', '-')}`,
      title: `it.matrix.${menu.permission}`,
      permission: menu.permission,
    })
  }

  // —— 角色：受限委派 / 普通管理员 / 业务 / 多角色两枚 ——
  await upsertRole(ds, {
    id: MATRIX_ROLE_IDS.delegatedAdmin,
    name: 'it-matrix-delegated-admin',
    description: '受限委派管理员：可改用户，不可授安全角色',
  })
  await upsertRole(ds, {
    id: MATRIX_ROLE_IDS.admin,
    name: 'it-matrix-admin',
    description: '普通管理员：常规用户/角色只读 + setting 读',
  })
  await upsertRole(ds, {
    id: MATRIX_ROLE_IDS.business,
    name: 'it-matrix-business',
    description: '业务角色：app:setting:read / app:logger:list',
  })
  await upsertRole(ds, {
    id: MATRIX_ROLE_IDS.multiFirst,
    name: 'it-matrix-multi-first',
    description: '多角色顺序 1（role_id 较小）',
  })
  await upsertRole(ds, {
    id: MATRIX_ROLE_IDS.multiSecond,
    name: 'it-matrix-multi-second',
    description: '多角色顺序 2（role_id 较大）',
  })

  const delegatorPermissions = [
    SystemPermissions.USER.READ,
    SystemPermissions.USER.UPDATE,
    SystemPermissions.ROLE.READ,
  ] as const
  const adminPermissions = [
    SystemPermissions.USER.READ,
    SystemPermissions.USER.UPDATE,
    SystemPermissions.USER.CREATE,
    SystemPermissions.USER.DELETE,
    SystemPermissions.ROLE.READ,
    AppPermissions.SETTING.READ,
  ] as const
  const menuIdOf = new Map(permissionMenus.map((menu) => [menu.permission, menu.id]))

  async function menusFor(permissions: readonly string[]): Promise<string[]> {
    return permissions.map((permission) => {
      const menuId = menuIdOf.get(permission)
      if (menuId === undefined)
        throw new Error(`[account-matrix] 没有为权限 "${permission}" 建菜单`)
      return menuId
    })
  }

  await replaceRoleMenus(ds, MATRIX_ROLE_IDS.delegatedAdmin, await menusFor(delegatorPermissions))
  await replaceRoleMenus(ds, MATRIX_ROLE_IDS.admin, await menusFor(adminPermissions))
  await replaceRoleMenus(ds, MATRIX_ROLE_IDS.business, await menusFor(BUSINESS_PERMISSIONS))
  await replaceRoleMenus(
    ds,
    MATRIX_ROLE_IDS.multiFirst,
    await menusFor([AppPermissions.SETTING.READ]),
  )
  await replaceRoleMenus(
    ds,
    MATRIX_ROLE_IDS.multiSecond,
    await menusFor([AppPermissions.LOGGER.LIST]),
  )

  const sortedRoleNames = (roleIds: string[], nameById: Map<string, string>): string[] =>
    [...roleIds].sort().map((roleId) => nameById.get(roleId) ?? roleId)

  const roleNameById = new Map<string, string>([
    [seeded.root, Role.ROOT],
    [seeded.developer, Role.DEVELOPER],
    [seeded.admin, Role.ADMIN],
    [seeded.visitor, Role.VISITOR],
    [MATRIX_ROLE_IDS.delegatedAdmin, 'it-matrix-delegated-admin'],
    [MATRIX_ROLE_IDS.admin, 'it-matrix-admin'],
    [MATRIX_ROLE_IDS.business, 'it-matrix-business'],
    [MATRIX_ROLE_IDS.multiFirst, 'it-matrix-multi-first'],
    [MATRIX_ROLE_IDS.multiSecond, 'it-matrix-multi-second'],
  ])

  const specs: MatrixAccountSpec[] = [
    {
      key: 'root',
      id: MATRIX_IDS.root,
      roleIds: [seeded.root],
      roleMode: RoleMode.COMBINE,
      grantedPermissions: [],
      deniedPermissions: [],
    },
    {
      key: 'developer',
      id: MATRIX_IDS.developer,
      roleIds: [seeded.developer],
      roleMode: RoleMode.COMBINE,
      grantedPermissions: [],
      deniedPermissions: [],
    },
    {
      key: 'delegatedAdmin',
      id: MATRIX_IDS.delegatedAdmin,
      roleIds: [MATRIX_ROLE_IDS.delegatedAdmin],
      roleMode: RoleMode.COMBINE,
      grantedPermissions: [...delegatorPermissions],
      deniedPermissions: [SystemPermissions.ROLE.UPDATE, SystemPermissions.USER.PASS.UPDATE],
    },
    {
      key: 'admin',
      id: MATRIX_IDS.admin,
      roleIds: [MATRIX_ROLE_IDS.admin],
      roleMode: RoleMode.COMBINE,
      grantedPermissions: [...adminPermissions],
      deniedPermissions: [SystemPermissions.ROLE.UPDATE, SystemPermissions.MENU.UPDATE],
    },
    {
      key: 'visitorOnly',
      id: MATRIX_IDS.visitorOnly,
      roleIds: [seeded.visitor],
      roleMode: RoleMode.SWITCH,
      grantedPermissions: [],
      deniedPermissions: [SystemPermissions.USER.UPDATE],
    },
    {
      key: 'visitorBusiness',
      id: MATRIX_IDS.visitorBusiness,
      roleIds: [seeded.visitor, MATRIX_ROLE_IDS.business],
      roleMode: RoleMode.COMBINE,
      grantedPermissions: [...BUSINESS_PERMISSIONS],
      deniedPermissions: [SystemPermissions.USER.UPDATE],
    },
    {
      key: 'multiRole',
      id: MATRIX_IDS.multiRole,
      roleIds: [MATRIX_ROLE_IDS.multiSecond, MATRIX_ROLE_IDS.multiFirst],
      roleMode: RoleMode.COMBINE,
      grantedPermissions: [...BUSINESS_PERMISSIONS],
      deniedPermissions: [SystemPermissions.USER.UPDATE],
    },
    {
      key: 'disabled',
      id: MATRIX_IDS.disabled,
      roleIds: [MATRIX_ROLE_IDS.business],
      roleMode: RoleMode.COMBINE,
      status: false,
      grantedPermissions: [...BUSINESS_PERMISSIONS],
      deniedPermissions: [],
    },
    {
      key: 'totp',
      id: MATRIX_IDS.totp,
      roleIds: [MATRIX_ROLE_IDS.business],
      roleMode: RoleMode.COMBINE,
      mfa: 'totp',
      grantedPermissions: [...BUSINESS_PERMISSIONS],
      deniedPermissions: [],
    },
    {
      key: 'webauthn',
      id: MATRIX_IDS.webauthn,
      roleIds: [MATRIX_ROLE_IDS.business],
      roleMode: RoleMode.COMBINE,
      mfa: 'webauthn',
      grantedPermissions: [...BUSINESS_PERMISSIONS],
      deniedPermissions: [],
    },
    {
      key: 'locked',
      id: MATRIX_IDS.locked,
      roleIds: [MATRIX_ROLE_IDS.business],
      roleMode: RoleMode.COMBINE,
      locked: true,
      grantedPermissions: [...BUSINESS_PERMISSIONS],
      deniedPermissions: [],
    },
  ]

  // 清掉所有矩阵用户的从属行，保证重复调用收敛（user CASCADE 会带走 identity / mfa / lock）
  const userIds = specs.map((spec) => spec.id)
  await ds.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])

  const accounts = {} as Record<MatrixAccountKey, MatrixAccount>

  for (const spec of specs) {
    const userName = userNameOf(spec.key, runIdSuffix)
    const sortedRoleIds = [...spec.roleIds].sort()
    const currentRoleId = sortedRoleIds[0]!

    await upsertMatrixUser(ds, spec, userName, currentRoleId)
    await replaceUserRoles(ds, spec.id, sortedRoleIds)
    await registerMatrixPassword(app, ds, spec.id, userName)
    const mfa = await seedMatrixMfa(app, ds, spec, userName)
    await seedMatrixLock(ds, spec, userName)

    accounts[spec.key] = {
      key: spec.key,
      userId: spec.id,
      userName,
      password: MATRIX_PASSWORD,
      status: spec.status ?? true,
      roleMode: spec.roleMode,
      roleIds: sortedRoleIds,
      roleNames: sortedRoleNames(sortedRoleIds, roleNameById),
      currentRoleId,
      mfaSetup: spec.mfaSetup ?? true,
      grantedPermissions: [...(spec.grantedPermissions ?? [])],
      deniedPermissions: [...(spec.deniedPermissions ?? [])],
      mfa,
      locked: spec.locked === true,
    }
  }

  return {
    runIdSuffix,
    accounts,
    roles: {
      seeded,
      matrix: { ...MATRIX_ROLE_IDS },
    },
    menuIds: Object.values(MATRIX_MENU_IDS),
  }
}

/**
 * 登录矩阵账号：真实 OPAQUE 握手 + HTTP 登录；默认按需种 MFA verified 缓存。
 *
 * - `totp` / `webauthn` 账号默认 **不** 种 verified 缓存（留给用例验证 MFA 链路）；
 * - 其他账号默认种缓存（否则受保护端点会被 40115/40114 拦住），可用
 *   `{ seedMfaVerified: false }` 关掉。
 */
export async function loginMatrixAccount(
  app: NestExpressApplication,
  api: WalnutApiClient,
  account: MatrixAccount,
  options: { seedMfaVerified?: boolean } = {},
): Promise<WalnutAuthTokens> {
  const tokens = await performHttpOpaqueLogin(api, app, account)
  api.setAuth(tokens)

  const seedByDefault = account.mfa === null && account.mfaSetup
  if (options.seedMfaVerified ?? seedByDefault) {
    await api.seedMfaVerifiedCache(account.userId)
  }

  return tokens
}

/**
 * 把矩阵账号在指定设备上置锁/解锁（`sys_user_device.locked`），并清设备缓存让下一次
 * guard 回源 DB。用于「设备锁定 → 40118」一类用例；设备 id 用登录后的 `api.deviceId`。
 */
export async function setMatrixDeviceLocked(
  app: NestExpressApplication,
  account: MatrixAccount,
  deviceId: string,
  locked: boolean,
): Promise<void> {
  const ds = getWalnutPgAdminDataSource(app)

  await ds.query('UPDATE sys_user_device SET locked = $3 WHERE user_id = $1 AND device_id = $2', [
    account.userId,
    deviceId,
    locked,
  ])
  await app.get(AppTechCacheDeviceService).delSysDeviceCache(deviceId)
}

/**
 * 清理矩阵夹具：PG 行按 FK 依赖序删除，Redis 只按当前 run 前缀 + 账号片段清理。
 * `options.deviceIds` 传用例登录过的设备（sys_device 行不随 user 级联）。
 */
export async function cleanupAccountMatrix(
  app: NestExpressApplication,
  matrix: AccountMatrix,
  options: { deviceIds?: string[] } = {},
): Promise<void> {
  const ds = getWalnutPgAdminDataSource(app)
  const accounts = Object.values(matrix.accounts)
  const userIds = accounts.map((account) => account.userId)
  const matrixRoleIds = Object.values(matrix.roles.matrix)

  // user CASCADE：identity / mfa / lock / oauth / preference / user_device 一并清
  await ds.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])

  await ds.query('DELETE FROM sys_role_menu WHERE role_id = ANY($1::uuid[])', [matrixRoleIds])
  await ds.query('DELETE FROM sys_role WHERE id = ANY($1::uuid[])', [matrixRoleIds])

  // pid FK RESTRICT：element 子行先删，CATALOG 根后删
  await ds.query('DELETE FROM sys_menu WHERE pid = $1', [MATRIX_MENU_IDS.root])
  await ds.query('DELETE FROM sys_menu WHERE id = $1', [MATRIX_MENU_IDS.root])

  if (options.deviceIds !== undefined && options.deviceIds.length > 0) {
    await ds.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [options.deviceIds])
  }

  // Redis：本 run 的缓存键带 `WALNUT_CACHE_IT_<runId>_` 前缀；风险键按 run 后缀用户名清。
  // 两段 pattern 都带 run 身份，不按裸 userId 全库扫（并发 run 的矩阵账号 UUID 相同）。
  const redis = app.get(AppTechRedisService).getClient()
  const cachePrefix = walnutCachePrefix()

  for (const userId of userIds) {
    const keys: string[] = []
    for await (const key of redis.scanIterator({
      MATCH: `${cachePrefix}_*${userId}*`,
      COUNT: 200,
    })) {
      keys.push(...key)
    }
    if (keys.length > 0) {
      await redis.del(keys)
    }
  }

  // 风险键（risk:user / risk:failed_login）不经过缓存前缀，用户名带 run 后缀
  for (const account of accounts) {
    const keys: string[] = []
    for await (const key of redis.scanIterator({
      MATCH: `risk:*${account.userName}*`,
      COUNT: 200,
    })) {
      keys.push(...key)
    }
    if (keys.length > 0) {
      await redis.del(keys)
    }
  }
}
