import type {
  AuthScenarioMatrix,
  ScenarioAccount,
  ScenarioAccountKey,
  ScenarioBaseline,
  SeedAdminSnapshot,
  SeedAuthScenarioOptions,
} from './auth-scenario-fixtures'
import { Realm, Role, RoleMode } from '@walnut/contract'
import { clearOtpAbuseKeys } from './app-users'
import { seedScenarioAccounts } from './auth-scenario-accounts'
import {
  captureScenarioBaseline,
  cleanupScenarioDbRows,
  restoreSeedAdminSnapshot,
  seedScenarioAuthorizationMatrix,
} from './auth-scenario-db'
import {
  bumpAuthzVersion,
  SCENARIO_IDS,
  SCENARIO_PREFIX,
  trustDeviceRow,
} from './auth-scenario-fixtures'
import { createScenarioPolicyManager } from './auth-scenario-policies'
import { ScenarioSettingsManager } from './auth-scenario-settings'
import { ServerE2eApiClient } from './client'
import { seedServerE2eSecurityEmailAnchor } from './sensitive-ticket'

export * from './auth-scenario-fixtures'
export * from './auth-scenario-native-login'

/**
 * 真实认证/权限场景矩阵种子（AU-04 拆分后只剩编排 + try/catch/cleanup 生命周期；
 * fixtures / db / settings / policies / accounts / native-login 各自独立）。独立使用：
 * `seedAuthScenario({ identity, pg, redis })` → `matrix.cleanup()`；公共导出面不变。
 */
export async function seedAuthScenario(
  options: SeedAuthScenarioOptions,
): Promise<AuthScenarioMatrix> {
  const { identity, pg, redis } = options
  const suffix = identity.runId.slice(-8)
  const userNameOf = (key: string): string => `${SCENARIO_PREFIX}-${key}-${suffix}`
  let forwardedCounter = 0
  const nextForwardedFor = (): string => {
    forwardedCounter += 1
    return `127.0.9.${forwardedCounter}`
  }

  const createWebClient = async (): Promise<ServerE2eApiClient> =>
    ServerE2eApiClient.create(identity.baseUrl, {
      apiPrefix: identity.apiPrefix,
      apiVersion: identity.apiVersion,
      opaqueServerIdentifier: identity.opaqueServerIdentifier,
      forwardedFor: nextForwardedFor(),
    })

  // ── 0. 基线快照（策略 / 设置）────────────────────────────────────────────
  const baseline: ScenarioBaseline = await captureScenarioBaseline(pg)

  // ── 1. seed admin 快照 + 临时提升为 root（作为建档口令引导通道）───────────
  const seedAdminRows = await pg.query<{
    id: string
    roleMode: string
    currentRoleId: string | null
    mfaSetup: boolean
  }>(
    `SELECT id, role_mode AS "roleMode", current_role_id AS "currentRoleId", mfa_setup AS "mfaSetup"
       FROM sys_user
      WHERE user_name = $1 AND realm = 'admin'
      LIMIT 1`,
    [identity.adminUserName],
  )
  const seedRow = seedAdminRows.rows[0]
  if (seedRow === undefined) {
    throw new Error(`[auth-scenario][seed] seed 里找不到 admin 用户 "${identity.adminUserName}"`)
  }
  const seedJunctions = await pg.query<{ roleId: string }>(
    'SELECT role_id AS "roleId" FROM sys_user_role WHERE user_id = $1 ORDER BY role_id',
    [seedRow.id],
  )
  const seedSnapshot: SeedAdminSnapshot = {
    id: seedRow.id,
    roleMode: seedRow.roleMode,
    currentRoleId: seedRow.currentRoleId,
    mfaSetup: seedRow.mfaSetup,
    roleIds: seedJunctions.rows.map((row) => row.roleId),
  }

  const seedRoleRows = await pg.query<{ id: string; roleName: string }>(
    `SELECT id, role_name AS "roleName"
       FROM sys_role
      WHERE realm = 'admin' AND role_name = ANY($1::text[])`,
    [[Role.ROOT, Role.DEVELOPER, Role.ADMIN, Role.VISITOR]],
  )
  const seedRoles = new Map(seedRoleRows.rows.map((row) => [row.roleName, row.id]))
  for (const name of [Role.ROOT, Role.DEVELOPER, Role.ADMIN, Role.VISITOR]) {
    if (!seedRoles.has(name)) {
      throw new Error(`[auth-scenario][seed] seed 里找不到 admin realm 角色 "${name}"`)
    }
  }
  const rootRoleId = seedRoles.get(Role.ROOT)!
  const developerRoleId = seedRoles.get(Role.DEVELOPER)!
  const adminRoleId = seedRoles.get(Role.ADMIN)!
  const visitorRoleId = seedRoles.get(Role.VISITOR)!

  const appUserRoleRows = await pg.query<{ id: string }>(
    `SELECT id FROM sys_role WHERE realm = 'app' AND role_name = 'app-user' LIMIT 1`,
  )
  const appUserRoleId = appUserRoleRows.rows[0]?.id
  if (appUserRoleId === undefined) {
    throw new Error('[auth-scenario][seed] seed 里找不到 app realm 角色 "app-user"')
  }

  let bootstrapDeviceId: string | null = null
  let seedAdminElevated = false
  let activeRootClient: ServerE2eApiClient | null = null
  const getActiveRootClient = (): ServerE2eApiClient => {
    if (activeRootClient === null) {
      throw new Error('[auth-scenario][seed] root bootstrap client 尚未就绪')
    }
    return activeRootClient
  }

  const settings = new ScenarioSettingsManager({
    pg,
    redis,
    identity,
    baseline,
    visitorRoleId,
    getActiveRootClient,
  })

  try {
    // 幂等清理：同固定 ID / 同前缀旧数据先删（日志/设备 → 用户 → 角色 → 菜单 → 部门）
    await cleanupScenarioDbRows(pg)

    // 临时提升 seed admin 为 root 并登录
    seedAdminElevated = true
    await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [seedSnapshot.id])
    await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      seedSnapshot.id,
      rootRoleId,
    ])
    await pg.query(
      `UPDATE sys_user
        SET role_mode = $2, current_role_id = $3, mfa_setup = true, updated_at = now()
      WHERE id = $1`,
      [seedSnapshot.id, RoleMode.COMBINE, rootRoleId],
    )
    await pg.query(
      `UPDATE auth_refresh_token
        SET revoked = true, revoke_reason = 'forceQuitOffline'
      WHERE user_id = $1 AND client_type = 'admin-web' AND revoked = false`,
      [seedSnapshot.id],
    )
    await bumpAuthzVersion(redis, identity, seedSnapshot.id)

    const bootstrapClient = await createWebClient()
    bootstrapDeviceId = bootstrapClient.serverDeviceId
    await bootstrapClient.loginWithOpaque({
      userName: identity.adminUserName,
      password: identity.adminPassword,
    })
    await trustDeviceRow(pg, seedSnapshot.id, bootstrapClient.serverDeviceId)
    await bootstrapClient.refresh()
    activeRootClient = bootstrapClient
    // 临时提升的 seed admin 也在 seed 阶段执行 policy-center 写入（一次性 ticket 需可用验证方式）。
    await seedServerE2eSecurityEmailAnchor(pg, seedSnapshot.id)

    // ── 2. 部门 / 自定义角色 / 菜单 矩阵 ───────────────────────────────────────
    await seedScenarioAuthorizationMatrix(pg)

    // ── 3-4. 固定账号矩阵 + 真实 OTP 链账号 ───────────────────────────────────
    const accountSeed = await seedScenarioAccounts({
      pg,
      redis,
      identity,
      suffix,
      userNameOf,
      getActiveRootClient,
      nextForwardedFor,
      roleIds: {
        root: rootRoleId,
        developer: developerRoleId,
        admin: adminRoleId,
        visitor: visitorRoleId,
        appUser: appUserRoleId,
      },
      settings,
    })
    settings.setScenarioEmailBaseline(accountSeed.emailSettingRow)

    // ── 5. 还原 seed admin 快照（测试期使用独立 root 账号）────────────────────
    await restoreSeedAdminSnapshot({
      pg,
      redis,
      identity,
      snapshot: seedSnapshot,
      bootstrapDeviceId,
    })
    seedAdminElevated = false

    // ── 6. 独立 root 账号登录（测试期所有 root 操作的通道）─────────────────────
    // 一次性 ticket：root 需有可用验证方式才能拿 40119 challenge；既有场景用例不测身份绑定，
    // 以最小 security email 锚点 + sensitiveAutoStepUp 夹具补票（真实验证流由 API spec 覆盖）。
    await seedServerE2eSecurityEmailAnchor(pg, SCENARIO_IDS.users.root)
    const rootClient = await createWebClient()
    await rootClient.loginWithOpaque({
      userName: userNameOf('root'),
      password: accountSeed.passwords.root,
    })
    await trustDeviceRow(pg, SCENARIO_IDS.users.root, rootClient.serverDeviceId)
    await rootClient.refresh()
    const rootDeviceId = rootClient.serverDeviceId
    activeRootClient = rootClient

    const accounts = Object.fromEntries(
      accountSeed.accountSpecs.map((spec) => [
        spec.key,
        {
          key: spec.key,
          userId: spec.userId,
          userName: userNameOf(spec.key),
          password: accountSeed.passwords[spec.key],
          realm: Realm.ADMIN,
          roleIds: spec.roleIds,
          roleNames: spec.roleNames,
          roleMode: spec.roleMode,
          currentRoleId: spec.currentRoleId,
          mfaSetup: spec.mfaSetup,
          status: spec.status,
          deptId: spec.deptId,
        } satisfies ScenarioAccount,
      ]),
    ) as Record<ScenarioAccountKey, ScenarioAccount>
    accounts.visitorOnly = accountSeed.otpAccounts.visitorOnly
    accounts.visitorBusiness = accountSeed.otpAccounts.visitorBusiness
    accounts.multiCombine = accountSeed.otpAccounts.multiCombine
    accounts.multiSwitch = accountSeed.otpAccounts.multiSwitch
    accounts.zeroPermission = accountSeed.otpAccounts.zeroPermission
    accounts.disabledRoleUser = accountSeed.otpAccounts.disabledRoleUser
    accounts.scopeSwitch = accountSeed.otpAccounts.scopeSwitch
    accounts.policyUser = accountSeed.otpAccounts.policyUser

    const targets = {
      targetA: {
        userId: SCENARIO_IDS.users.targetA,
        userName: userNameOf('targetA'),
        deptId: SCENARIO_IDS.depts.a,
      },
      targetA1: {
        userId: SCENARIO_IDS.users.targetA1,
        userName: userNameOf('targetA1'),
        deptId: SCENARIO_IDS.depts.a1,
      },
      targetB: {
        userId: SCENARIO_IDS.users.targetB,
        userName: userNameOf('targetB'),
        deptId: SCENARIO_IDS.depts.b,
      },
      targetNone: {
        userId: SCENARIO_IDS.users.targetNone,
        userName: userNameOf('targetNone'),
        deptId: null,
      },
    }

    // ── 7. 策略 API 包装（乐观锁安全，自动读取当前 version）────────────────────
    const policy = createScenarioPolicyManager({
      pg,
      baseline,
      getRootClient: () => rootClient,
    })

    let cleaned = false
    const cleanup = async (): Promise<void> => {
      if (cleaned) {
        return
      }
      cleaned = true
      const failures: string[] = []

      try {
        await policy.restorePolicies()
      } catch (error) {
        failures.push(`还原策略失败：${error instanceof Error ? error.message : String(error)}`)
      }

      try {
        await settings.restoreOriginalSettings()
      } catch (error) {
        failures.push(`还原设置失败：${error instanceof Error ? error.message : String(error)}`)
      }

      try {
        await cleanupScenarioDbRows(pg)
      } catch (error) {
        failures.push(`清理矩阵数据失败：${error instanceof Error ? error.message : String(error)}`)
      }

      try {
        await clearOtpAbuseKeys(redis, identity)
        const otpEmails = [
          accountSeed.appUser.email,
          accountSeed.adminNative.email,
          ...Object.values(accountSeed.otpAccounts)
            .map((account) => account.email)
            .filter((email): email is string => typeof email === 'string' && email !== ''),
        ]
        for (const identifier of otpEmails) {
          await redis.del(`${identity.cachePrefix}_AUTH:VERIFY_CODE:visitor:login:${identifier}`)
        }
      } catch (error) {
        failures.push(
          `清理 Redis OTP 键失败：${error instanceof Error ? error.message : String(error)}`,
        )
      }

      if (failures.length > 0) {
        throw new Error(`[auth-scenario] cleanup 失败：\n- ${failures.join('\n- ')}`)
      }
    }

    return {
      accounts,
      appUser: {
        userId: accountSeed.appUser.userId,
        userName: accountSeed.appUser.userName,
        email: accountSeed.appUser.email,
        realm: Realm.APP,
        roleIds: [appUserRoleId],
        roleNames: ['app-user'],
        mfaSetup: false,
      },
      adminNative: {
        userId: accountSeed.adminNative.userId,
        userName: accountSeed.adminNative.userName,
        email: accountSeed.adminNative.email,
        realm: Realm.ADMIN,
        roleIds: [adminRoleId],
        roleNames: [Role.ADMIN],
        mfaSetup: true,
        totpSecret: accountSeed.adminNative.totpSecret,
      },
      roles: {
        root: rootRoleId,
        developer: developerRoleId,
        admin: adminRoleId,
        visitor: visitorRoleId,
        delegated: SCENARIO_IDS.roles.delegated,
        business: SCENARIO_IDS.roles.business,
        zeroPermission: SCENARIO_IDS.roles.zeroPermission,
        disabled: SCENARIO_IDS.roles.disabled,
        scopeDept: SCENARIO_IDS.roles.scopeDept,
        scopeSelf: SCENARIO_IDS.roles.scopeSelf,
        scopeCustom: SCENARIO_IDS.roles.scopeCustom,
      },
      menus: SCENARIO_IDS.menus,
      depts: SCENARIO_IDS.depts,
      targets,
      baseline,
      rootClient,
      rootDeviceId,
      nextForwardedFor,
      trustDevice: trustDeviceRow.bind(null, pg),
      readPolicy: policy.readPolicy,
      patchPolicy: policy.patchPolicy,
      setPolicyStatus: policy.setPolicyStatus,
      resetPolicy: policy.resetPolicy,
      restorePolicies: policy.restorePolicies,
      setFunctionalRoleScope: async (scope, globalValue) =>
        settings.setFunctionalRoleScope(scope, globalValue),
      restoreSettings: async () => settings.restoreSettings(),
      cleanup,
    }
  } catch (error) {
    const rollbackFailures: string[] = []
    if (seedAdminElevated) {
      try {
        await restoreSeedAdminSnapshot({
          pg,
          redis,
          identity,
          snapshot: seedSnapshot,
          bootstrapDeviceId,
        })
      } catch (rollbackError) {
        rollbackFailures.push(
          `还原 seed admin 快照失败：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
        )
      }
    }
    if (settings.hasMutated()) {
      try {
        await settings.restoreBaselineDirect()
      } catch (rollbackError) {
        rollbackFailures.push(
          `还原设置基线失败：${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`,
        )
      }
    }
    try {
      await cleanupScenarioDbRows(pg)
    } catch (cleanupError) {
      rollbackFailures.push(
        `回滚清理场景数据失败：${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
      )
    }
    if (rollbackFailures.length > 0) {
      const original = error instanceof Error ? error.message : String(error)
      throw new Error(
        `[auth-scenario][seed] 初始化失败且回滚不完整：${original}\n- ${rollbackFailures.join('\n- ')}`,
        { cause: error },
      )
    }
    throw error
  }
}
