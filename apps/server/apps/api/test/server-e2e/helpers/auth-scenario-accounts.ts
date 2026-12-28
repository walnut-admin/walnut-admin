import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type {
  ScenarioAccount,
  ScenarioAccountKey,
  ScenarioOtpAccount,
  ScenarioSettingBaselineRow,
} from './auth-scenario-fixtures'
import type { ScenarioSettingsManager } from './auth-scenario-settings'
import type { ServerE2eApiClient } from './client'
import type { ServerE2EIdentity } from './const'
import { randomBytes } from 'node:crypto'
import { Role, RoleMode } from '@walnut/contract'
import { generateSecret } from 'otplib'
import { loginAppUserWithOtp } from './app-users'
import {
  buildScenarioEmailSettingValue,
  bumpAuthzVersion,
  encryptMfaSecret,
  SCENARIO_EMAIL_SETTING_KEY,
  SCENARIO_EMAIL_SETTING_NAME,
  SCENARIO_IDS,
  SCENARIO_PREFIX,
} from './auth-scenario-fixtures'
import { changePasswordAsAdmin } from './users'

export interface ScenarioFixedAccountSpec {
  key: keyof ScenarioPasswords
  userId: string
  roleIds: string[]
  roleNames: string[]
  roleMode: typeof RoleMode.SWITCH | typeof RoleMode.COMBINE
  currentRoleId: string | null
  mfaSetup: boolean
  status: boolean
  deptId: string | null
}

export interface ScenarioPasswords {
  root: string
  developer: string
  admin: string
  delegated: string
  noRole: string
  disabled: string
}

export interface ScenarioTargetDef {
  key: 'targetA' | 'targetA1' | 'targetB' | 'targetNone'
  id: string
  deptId: string | null
}

export interface ScenarioAccountsSeedResult {
  passwords: ScenarioPasswords
  accountSpecs: ScenarioFixedAccountSpec[]
  targetDefs: ScenarioTargetDef[]
  emailSettingRow: ScenarioSettingBaselineRow
  appUser: {
    userId: string
    userName: string
    email: string
  }
  adminNative: {
    userId: string
    userName: string
    email: string
    totpSecret: string
  }
  otpAccounts: Record<
    | 'visitorOnly'
    | 'visitorBusiness'
    | 'multiCombine'
    | 'multiSwitch'
    | 'disabledRoleUser'
    | 'zeroPermission'
    | 'scopeSwitch'
    | 'policyUser',
    ScenarioAccount
  >
}

export interface ScenarioAccountsContext {
  pg: Client
  redis: RedisClientType
  identity: ServerE2EIdentity
  suffix: string
  userNameOf: (key: string) => string
  getActiveRootClient: () => ServerE2eApiClient
  nextForwardedFor: () => string
  roleIds: {
    root: string
    developer: string
    admin: string
    visitor: string
    appUser: string
  }
  settings: ScenarioSettingsManager
}

/**
 * 固定账号矩阵 + OTP-only 账号（AU-04 拆分关注点，执行顺序与旧内联一致）：
 * 1. 固定账号先建人无角色 → 真实管理端改密 → 再挂角色 / 行状态 / 授权版本；
 * 2. 激活邮箱 OTP 设置后经真实 OTP 链建 app 用户 / admin-native 账号 / OTP-only 角色矩阵。
 */
export async function seedScenarioAccounts(
  ctx: ScenarioAccountsContext,
): Promise<ScenarioAccountsSeedResult> {
  const { pg, redis, identity, suffix, userNameOf, settings } = ctx
  const {
    root: rootRoleId,
    developer: developerRoleId,
    admin: adminRoleId,
    visitor: visitorRoleId,
    appUser: appUserRoleId,
  } = ctx.roleIds

  // ── 3. 固定账号（先建人无角色 → 真实管理端改密 → 再挂角色）────────────────
  const passwords: ScenarioPasswords = {
    root: `Se2e-root-${randomBytes(8).toString('hex')}`,
    developer: `Se2e-dev-${randomBytes(8).toString('hex')}`,
    admin: `Se2e-admin-${randomBytes(8).toString('hex')}`,
    delegated: `Se2e-delegated-${randomBytes(8).toString('hex')}`,
    noRole: `Se2e-norole-${randomBytes(8).toString('hex')}`,
    disabled: `Se2e-disabled-${randomBytes(8).toString('hex')}`,
  }

  const accountSpecs: ScenarioFixedAccountSpec[] = [
    {
      key: 'root',
      userId: SCENARIO_IDS.users.root,
      roleIds: [rootRoleId],
      roleNames: [Role.ROOT],
      roleMode: RoleMode.COMBINE,
      currentRoleId: rootRoleId,
      mfaSetup: true,
      status: true,
      deptId: null,
    },
    {
      key: 'developer',
      userId: SCENARIO_IDS.users.developer,
      roleIds: [developerRoleId],
      roleNames: [Role.DEVELOPER],
      roleMode: RoleMode.COMBINE,
      currentRoleId: developerRoleId,
      mfaSetup: true,
      status: true,
      deptId: null,
    },
    {
      key: 'admin',
      userId: SCENARIO_IDS.users.admin,
      roleIds: [adminRoleId],
      roleNames: [Role.ADMIN],
      roleMode: RoleMode.COMBINE,
      currentRoleId: adminRoleId,
      mfaSetup: true,
      status: true,
      deptId: null,
    },
    {
      key: 'delegated',
      userId: SCENARIO_IDS.users.delegated,
      roleIds: [SCENARIO_IDS.roles.delegated],
      roleNames: [`${SCENARIO_PREFIX}-delegated`],
      roleMode: RoleMode.COMBINE,
      currentRoleId: SCENARIO_IDS.roles.delegated,
      mfaSetup: true,
      status: true,
      deptId: null,
    },
    {
      key: 'noRole',
      userId: SCENARIO_IDS.users.noRole,
      roleIds: [],
      roleNames: [],
      roleMode: RoleMode.SWITCH,
      currentRoleId: null,
      mfaSetup: false,
      status: true,
      deptId: null,
    },
    {
      key: 'disabled',
      userId: SCENARIO_IDS.users.disabled,
      roleIds: [visitorRoleId],
      roleNames: [Role.VISITOR],
      roleMode: RoleMode.SWITCH,
      currentRoleId: visitorRoleId,
      mfaSetup: false,
      status: false,
      deptId: null,
    },
  ]

  const userNameOfKey = (key: ScenarioAccountKey): string => userNameOf(key)
  for (const spec of accountSpecs) {
    await pg.query(
      `INSERT INTO sys_user
       (id, user_name, nick_name, status, role_mode, current_role_id, mfa_setup, dept_id)
     VALUES ($1, $2, $3, true, 'switchable', NULL, $4, $5)`,
      [spec.userId, userNameOfKey(spec.key), userNameOfKey(spec.key), spec.mfaSetup, spec.deptId],
    )
  }

  // 数据权限靶用户（无登录凭据/无角色；仅用于列表与详情数据范围断言）
  const targetDefs: ScenarioTargetDef[] = [
    {
      key: 'targetA',
      id: SCENARIO_IDS.users.targetA,
      deptId: SCENARIO_IDS.depts.a,
    },
    {
      key: 'targetA1',
      id: SCENARIO_IDS.users.targetA1,
      deptId: SCENARIO_IDS.depts.a1,
    },
    {
      key: 'targetB',
      id: SCENARIO_IDS.users.targetB,
      deptId: SCENARIO_IDS.depts.b,
    },
    {
      key: 'targetNone',
      id: SCENARIO_IDS.users.targetNone,
      deptId: null,
    },
  ]
  for (const target of targetDefs) {
    const name = userNameOf(target.key)
    await pg.query(
      `INSERT INTO sys_user
       (id, user_name, nick_name, status, role_mode, current_role_id, mfa_setup, dept_id)
     VALUES ($1, $2, $3, true, 'switchable', NULL, false, $4)`,
      [target.id, name, name, target.deptId],
    )
  }

  // 真实管理端改密：目标此刻均无角色 → 不会命中受保护目标 step-up
  for (const spec of accountSpecs) {
    await changePasswordAsAdmin(ctx.getActiveRootClient(), identity, {
      userId: spec.userId,
      userName: userNameOfKey(spec.key),
      password: passwords[spec.key],
    })
  }

  // 挂角色 / 行状态 / 授权版本
  for (const spec of accountSpecs) {
    await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [spec.userId])
    for (const roleId of spec.roleIds) {
      await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
        spec.userId,
        roleId,
      ])
    }
    await pg.query(
      `UPDATE sys_user
        SET role_mode = $2,
            current_role_id = $3,
            mfa_setup = $4,
            status = $5,
            dept_id = $6,
            updated_at = now()
      WHERE id = $1`,
      [spec.userId, spec.roleMode, spec.currentRoleId, spec.mfaSetup, spec.status, spec.deptId],
    )
    await bumpAuthzVersion(redis, identity, spec.userId)
  }

  // ── 4. 激活邮箱 OTP 设置，并用真实 OTP 链创建 app / admin-native 账号 ──────
  await settings.upsertSetting(
    SCENARIO_EMAIL_SETTING_KEY,
    SCENARIO_EMAIL_SETTING_NAME,
    'auth',
    buildScenarioEmailSettingValue(),
  )
  // 场景运行期邮箱设置快照：测试间重置时若原始基线无该行，恢复到这份启用配置
  const emailSettingRow = await settings.readSettingRow(SCENARIO_EMAIL_SETTING_KEY)
  if (emailSettingRow === undefined) {
    throw new Error('[auth-scenario][seed] 场景邮箱设置写入后读取不到 app.auth.email 行')
  }

  const otpEmails: string[] = []

  /** 用真实 OTP 自动注册建账号 → 改挂指定角色（OTP-only 账号；全局账号不再有类别字段） */
  async function createOtpAdminAccount(input: {
    key: ScenarioAccountKey
    emailTag: string
    roleIds: string[]
    roleNames: string[]
    roleMode: typeof RoleMode.SWITCH | typeof RoleMode.COMBINE
    currentRoleId: string | null
    mfaSetup: boolean
    deptId: string | null
  }): Promise<ScenarioAccount> {
    const email = `${SCENARIO_PREFIX}-${input.emailTag}-${suffix}@example.com`
    otpEmails.push(email)
    const bootstrap = await loginAppUserWithOtp({
      identity,
      redis,
      identifier: email,
      forwardedFor: ctx.nextForwardedFor(),
    })
    const userId = bootstrap.userId
    const userName = `${SCENARIO_PREFIX}-${input.key}-${suffix}`
    await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
    for (const roleId of input.roleIds) {
      await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
        userId,
        roleId,
      ])
    }
    await pg.query(
      `UPDATE sys_user
        SET user_name = $2, nick_name = $2, role_mode = $3,
            current_role_id = $4, mfa_setup = $5, status = true, dept_id = $6,
            updated_at = now()
      WHERE id = $1`,
      [userId, userName, input.roleMode, input.currentRoleId, input.mfaSetup, input.deptId],
    )
    await pg.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [userId])
    await bumpAuthzVersion(redis, identity, userId)
    return {
      key: input.key,
      userId,
      userName,
      password: '',
      email,
      roleIds: input.roleIds,
      roleNames: input.roleNames,
      roleMode: input.roleMode,
      currentRoleId: input.currentRoleId,
      mfaSetup: input.mfaSetup,
      status: true,
      deptId: input.deptId,
    }
  }

  const appUserEmail = `${SCENARIO_PREFIX}-app-${suffix}@example.com`
  const appOtpAccount = await loginAppUserWithOtp({
    identity,
    redis,
    identifier: appUserEmail,
    forwardedFor: ctx.nextForwardedFor(),
  })
  const appUserId = appOtpAccount.userId
  const appUserName = `${SCENARIO_PREFIX}-appuser-${suffix}`
  await pg.query(
    `UPDATE sys_user
      SET user_name = $2, nick_name = $2, role_mode = $3,
          current_role_id = $4, mfa_setup = false, status = true, updated_at = now()
    WHERE id = $1`,
    [appUserId, appUserName, RoleMode.SWITCH, appUserRoleId],
  )
  await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [appUserId])
  await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
    appUserId,
    appUserRoleId,
  ])
  await bumpAuthzVersion(redis, identity, appUserId)

  const adminNativeEmail = `${SCENARIO_PREFIX}-adminnative-${suffix}@example.com`
  const adminNativeBootstrap = await loginAppUserWithOtp({
    identity,
    redis,
    identifier: adminNativeEmail,
    forwardedFor: ctx.nextForwardedFor(),
  })
  const adminNativeUserId = adminNativeBootstrap.userId
  const adminNativeUserName = `${SCENARIO_PREFIX}-adminnative-${suffix}`
  const totpSecret = generateSecret()
  await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [adminNativeUserId])
  await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
    adminNativeUserId,
    adminRoleId,
  ])
  await pg.query(
    `UPDATE sys_user
      SET user_name = $2, nick_name = $2, role_mode = $3,
          current_role_id = $4, mfa_setup = true, status = true, updated_at = now()
    WHERE id = $1`,
    [adminNativeUserId, adminNativeUserName, RoleMode.COMBINE, adminRoleId],
  )
  await pg.query('DELETE FROM auth_refresh_token WHERE user_id = $1', [adminNativeUserId])
  await pg.query(
    `INSERT INTO sys_user_mfa (user_id, type, device_id, name, totp_secret_ciphertext, status)
   VALUES ($1, 'totp', $2, $3, $4, true)`,
    [
      adminNativeUserId,
      adminNativeBootstrap.client.serverDeviceId,
      `${SCENARIO_PREFIX}-adminnative-mfa-${suffix}`,
      encryptMfaSecret(totpSecret),
    ],
  )
  await bumpAuthzVersion(redis, identity, adminNativeUserId)

  const otpAccounts = {
    visitorOnly: await createOtpAdminAccount({
      key: 'visitorOnly',
      emailTag: 'visitor',
      roleIds: [visitorRoleId],
      roleNames: [Role.VISITOR],
      roleMode: RoleMode.SWITCH,
      currentRoleId: visitorRoleId,
      // Round18：visitor 角色 require_mfa=true（统一模型下角色自带 MFA 底线），场景账号
      // 必须具备已绑定 MFA 的安全前提；否则所有已登录请求都会被 MFA guard 40114 拦住。
      mfaSetup: true,
      deptId: null,
    }),
    visitorBusiness: await createOtpAdminAccount({
      key: 'visitorBusiness',
      emailTag: 'vbiz',
      roleIds: [visitorRoleId, SCENARIO_IDS.roles.business],
      roleNames: [Role.VISITOR, `${SCENARIO_PREFIX}-business`],
      roleMode: RoleMode.COMBINE,
      currentRoleId: SCENARIO_IDS.roles.business,
      mfaSetup: true,
      deptId: null,
    }),
    multiCombine: await createOtpAdminAccount({
      key: 'multiCombine',
      emailTag: 'mcombine',
      roleIds: [SCENARIO_IDS.roles.delegated, SCENARIO_IDS.roles.business],
      roleNames: [`${SCENARIO_PREFIX}-delegated`, `${SCENARIO_PREFIX}-business`],
      roleMode: RoleMode.COMBINE,
      currentRoleId: SCENARIO_IDS.roles.delegated,
      mfaSetup: true,
      deptId: null,
    }),
    multiSwitch: await createOtpAdminAccount({
      key: 'multiSwitch',
      emailTag: 'mswitch',
      roleIds: [rootRoleId, visitorRoleId],
      roleNames: [Role.ROOT, Role.VISITOR],
      roleMode: RoleMode.SWITCH,
      currentRoleId: visitorRoleId,
      mfaSetup: true,
      deptId: null,
    }),
    disabledRoleUser: await createOtpAdminAccount({
      key: 'disabledRoleUser',
      emailTag: 'druser',
      roleIds: [SCENARIO_IDS.roles.business, SCENARIO_IDS.roles.disabled],
      roleNames: [`${SCENARIO_PREFIX}-business`, `${SCENARIO_PREFIX}-disabled-role`],
      roleMode: RoleMode.COMBINE,
      currentRoleId: SCENARIO_IDS.roles.business,
      mfaSetup: true,
      deptId: null,
    }),
    zeroPermission: await createOtpAdminAccount({
      key: 'zeroPermission',
      emailTag: 'zero',
      roleIds: [SCENARIO_IDS.roles.zeroPermission],
      roleNames: [`${SCENARIO_PREFIX}-zero`],
      roleMode: RoleMode.COMBINE,
      currentRoleId: SCENARIO_IDS.roles.zeroPermission,
      mfaSetup: true,
      deptId: null,
    }),
    scopeSwitch: await createOtpAdminAccount({
      key: 'scopeSwitch',
      emailTag: 'scope',
      roleIds: [
        SCENARIO_IDS.roles.scopeDept,
        SCENARIO_IDS.roles.scopeSelf,
        SCENARIO_IDS.roles.scopeCustom,
      ],
      roleNames: [
        `${SCENARIO_PREFIX}-scope-dept`,
        `${SCENARIO_PREFIX}-scope-self`,
        `${SCENARIO_PREFIX}-scope-custom`,
      ],
      roleMode: RoleMode.SWITCH,
      currentRoleId: SCENARIO_IDS.roles.scopeDept,
      mfaSetup: true,
      deptId: SCENARIO_IDS.depts.a,
    }),
    policyUser: await createOtpAdminAccount({
      key: 'policyUser',
      emailTag: 'policy',
      roleIds: [visitorRoleId],
      roleNames: [Role.VISITOR],
      roleMode: RoleMode.SWITCH,
      currentRoleId: visitorRoleId,
      // 同 visitorOnly：visitor 角色 require_mfa=true，策略/会话场景需先具备 MFA 绑定。
      mfaSetup: true,
      deptId: null,
    }),
  }

  return {
    passwords,
    accountSpecs,
    targetDefs,
    emailSettingRow,
    appUser: { userId: appUserId, userName: appUserName, email: appUserEmail },
    adminNative: {
      userId: adminNativeUserId,
      userName: adminNativeUserName,
      email: adminNativeEmail,
      totpSecret,
    },
    otpAccounts,
  }
}

export type { ScenarioOtpAccount }
