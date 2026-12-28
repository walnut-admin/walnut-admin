import type { Client } from 'pg'
import type { RedisClientType } from 'redis'
import type {
  ScenarioBaseline,
  ScenarioSettingBaselineRow,
  SeedAdminSnapshot,
} from './auth-scenario-fixtures'
import type { ServerE2EIdentity } from './const'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import {
  buildPolicyBaselineMap,
  bumpAuthzVersion,
  SCENARIO_EMAIL_SETTING_KEY,
  SCENARIO_FUNCTIONAL_ROLE_KEY,
  SCENARIO_IDS,
  SCENARIO_MENU_NAMES,
  SCENARIO_PERMISSIONS,
  SCENARIO_PREFIX,
  userIdsOf,
} from './auth-scenario-fixtures'

/** 场景 seed 的数据库基线与清理（AU-04 拆分）：基线快照 / 授权矩阵播种 / 幂等清理 / 回滚恢复。 */
export async function captureScenarioBaseline(pg: Client): Promise<ScenarioBaseline> {
  const policyBaselineRows = await pg.query<{
    clientType: string
    allowConcurrent: boolean | null
    shareToken: boolean | null
    maxSessions: number | null
    onNewLogin: string | null
    replaceScope: string | null
    absoluteTtlSeconds: number | null
    requireDevice: boolean | null
    requireSign: boolean | null
    requireCap: boolean | null
    requireMfa: boolean | null
    status: boolean
  }>(
    `SELECT client_type AS "clientType",
            allow_concurrent AS "allowConcurrent",
            share_token AS "shareToken",
            max_sessions AS "maxSessions",
            on_new_login AS "onNewLogin",
            replace_scope AS "replaceScope",
            absolute_ttl_seconds AS "absoluteTtlSeconds",
            require_device AS "requireDevice",
            require_sign AS "requireSign",
            require_cap AS "requireCap",
            require_mfa AS "requireMfa",
            status
       FROM auth_client_policy`,
  )
  const baselineSettingsRows = await pg.query<ScenarioSettingBaselineRow>(
    `SELECT id,
            setting_key AS "settingKey",
            setting_name AS "settingName",
            setting_type AS "settingType",
            setting_value AS "settingValue",
            remark
       FROM app_setting
      WHERE setting_key = ANY($1::text[])`,
    [[SCENARIO_EMAIL_SETTING_KEY, SCENARIO_FUNCTIONAL_ROLE_KEY]],
  )
  // Policy Center 权威值基线优先于 app_setting legacy 行（迁移后真源在 sys_policy_value）
  const baselinePolicyRows = await pg.query<{
    policyKey: string
    value: unknown
  }>(
    `SELECT policy_key AS "policyKey", value
       FROM sys_policy_value
      WHERE policy_key = ANY($1::text[])`,
    [[SCENARIO_EMAIL_SETTING_KEY, SCENARIO_FUNCTIONAL_ROLE_KEY]],
  )
  const baselineSettings: Record<string, ScenarioSettingBaselineRow | null> = {
    [SCENARIO_EMAIL_SETTING_KEY]: null,
    [SCENARIO_FUNCTIONAL_ROLE_KEY]: null,
  }
  for (const row of baselineSettingsRows.rows) {
    baselineSettings[row.settingKey] = {
      id: row.id,
      settingKey: row.settingKey,
      settingName: row.settingName,
      settingType: row.settingType,
      settingValue: row.settingValue,
      remark: row.remark,
    }
  }
  for (const row of baselinePolicyRows.rows) {
    baselineSettings[row.policyKey] = {
      id: `policy:${row.policyKey}`,
      settingKey: row.policyKey,
      settingName: row.policyKey,
      settingType: row.policyKey === SCENARIO_EMAIL_SETTING_KEY ? 'auth' : 'functional',
      settingValue: JSON.stringify(row.value),
      remark: null,
    }
  }
  return {
    policies: buildPolicyBaselineMap(policyBaselineRows.rows),
    settings: baselineSettings,
  }
}

export async function seedScenarioAuthorizationMatrix(pg: Client): Promise<void> {
  await pg.query(
    `INSERT INTO sys_dept (id, parent_id, dept_code, dept_name, sort_order, status)
     VALUES ($1, NULL, $2, $3, 0, 'enabled')`,
    [SCENARIO_IDS.depts.root, `${SCENARIO_PREFIX}-dept-root`, 'Se2e Scenario Root'],
  )
  await pg.query(
    `INSERT INTO sys_dept (id, parent_id, dept_code, dept_name, sort_order, status)
     VALUES ($1, $2, $3, $4, 1, 'enabled')`,
    [SCENARIO_IDS.depts.a, SCENARIO_IDS.depts.root, `${SCENARIO_PREFIX}-dept-a`, 'Se2e Dept A'],
  )
  await pg.query(
    `INSERT INTO sys_dept (id, parent_id, dept_code, dept_name, sort_order, status)
     VALUES ($1, $2, $3, $4, 2, 'enabled')`,
    [SCENARIO_IDS.depts.b, SCENARIO_IDS.depts.root, `${SCENARIO_PREFIX}-dept-b`, 'Se2e Dept B'],
  )
  await pg.query(
    `INSERT INTO sys_dept (id, parent_id, dept_code, dept_name, sort_order, status)
     VALUES ($1, $2, $3, $4, 1, 'enabled')`,
    [SCENARIO_IDS.depts.a1, SCENARIO_IDS.depts.a, `${SCENARIO_PREFIX}-dept-a1`, 'Se2e Dept A1'],
  )

  const customRoles: Array<{
    id: string
    roleName: string
    description: string
    dataScope: number
    status?: boolean
  }> = [
    {
      id: SCENARIO_IDS.roles.delegated,
      roleName: `${SCENARIO_PREFIX}-delegated`,
      description: 'server-e2e 受限委派管理员（权限子集）',
      dataScope: 1,
    },
    {
      id: SCENARIO_IDS.roles.business,
      roleName: `${SCENARIO_PREFIX}-business`,
      description: 'server-e2e 业务角色（仅自助资料 + 设置只读）',
      dataScope: 5,
    },
    {
      id: SCENARIO_IDS.roles.zeroPermission,
      roleName: `${SCENARIO_PREFIX}-zero`,
      description: 'server-e2e 零权限角色',
      dataScope: 1,
    },
    {
      id: SCENARIO_IDS.roles.disabled,
      roleName: `${SCENARIO_PREFIX}-disabled-role`,
      description: 'server-e2e 停用角色（不得贡献权限）',
      dataScope: 1,
      status: false,
    },
    {
      id: SCENARIO_IDS.roles.scopeDept,
      roleName: `${SCENARIO_PREFIX}-scope-dept`,
      description: 'server-e2e 数据权限 DEPT',
      dataScope: 3,
    },
    {
      id: SCENARIO_IDS.roles.scopeSelf,
      roleName: `${SCENARIO_PREFIX}-scope-self`,
      description: 'server-e2e 数据权限 SELF',
      dataScope: 5,
    },
    {
      id: SCENARIO_IDS.roles.scopeCustom,
      roleName: `${SCENARIO_PREFIX}-scope-custom`,
      description: 'server-e2e 数据权限 CUSTOM(deptB)',
      dataScope: 2,
    },
  ]
  for (const role of customRoles) {
    await pg.query(
      `INSERT INTO sys_role (id, role_name, description, sort_order, status, data_scope)
       VALUES ($1, $2, $3, 0, $4, $5)`,
      [role.id, role.roleName, role.description, role.status ?? true, role.dataScope],
    )
  }

  const elementMenuDefs = [
    ['elementPolicyRead', SCENARIO_PERMISSIONS.policyRead],
    ['elementUserList', SCENARIO_PERMISSIONS.userList],
    ['elementUserRead', SCENARIO_PERMISSIONS.userRead],
    ['elementUserUpdateProfile', SCENARIO_PERMISSIONS.userUpdateProfile],
    ['elementAppSettingList', SCENARIO_PERMISSIONS.appSettingList],
    ['elementAppSettingRead', SCENARIO_PERMISSIONS.appSettingRead],
    ['elementRoleCreate', SCENARIO_PERMISSIONS.roleCreate],
  ] as const
  // Round18 起 sys_menu.permission 全局唯一：server-e2e 库带完整 seed，场景权限点多数已在
  // seed 中。已存在的权限串复用 seed 行（不重复建 element，清理只按固定 SCENARIO_IDS 删自建
  // 行，绝不误删 seed）；只有新权限串才以固定 ID 自建。
  const existingElementMenus = await pg.query<{ id: string; permission: string }>(
    'SELECT id, permission FROM sys_menu WHERE permission = ANY($1::text[])',
    [elementMenuDefs.map(([, permission]) => permission)],
  )
  const existingElementMenuIdByPermission = new Map(
    existingElementMenus.rows.map((row) => [row.permission, row.id]),
  )
  const elementMenuIdByKey = new Map<string, string>(
    elementMenuDefs.map(([key, permission]) => [
      key,
      existingElementMenuIdByPermission.get(permission) ?? SCENARIO_IDS.menus[key],
    ]),
  )
  const elementMenuOf = (key: (typeof elementMenuDefs)[number][0]): string => {
    const id = elementMenuIdByKey.get(key)
    if (id === undefined) throw new Error(`[auth-scenario] 未登记的场景菜单键：${key}`)
    return id
  }

  const menuRows: Array<{
    id: string
    pid: string | null
    type: 'catalog' | 'menu' | 'element'
    name: string | null
    path: string | null
    component: string | null
    title: string | null
    permission: string | null
    isShow: boolean
    status: boolean
    cache: boolean
  }> = [
    {
      id: SCENARIO_IDS.menus.catalog,
      pid: null,
      type: 'catalog',
      name: SCENARIO_MENU_NAMES.catalog,
      path: 'se2e-scenario',
      component: null,
      title: 'Se2e scenario catalog',
      permission: null,
      isShow: true,
      status: true,
      cache: false,
    },
    {
      id: SCENARIO_IDS.menus.visible,
      pid: SCENARIO_IDS.menus.catalog,
      type: 'menu',
      name: SCENARIO_MENU_NAMES.visible,
      path: 'se2e-visible',
      component: 'demo/features/maskUrl',
      title: 'Se2e visible page',
      permission: null,
      isShow: true,
      status: true,
      cache: true,
    },
    {
      id: SCENARIO_IDS.menus.hidden,
      pid: SCENARIO_IDS.menus.catalog,
      type: 'menu',
      name: SCENARIO_MENU_NAMES.hidden,
      path: 'se2e-hidden',
      component: 'demo/features/maskUrl',
      title: 'Se2e hidden page',
      permission: null,
      isShow: false,
      status: true,
      cache: false,
    },
    {
      id: SCENARIO_IDS.menus.disabled,
      pid: SCENARIO_IDS.menus.catalog,
      type: 'menu',
      name: SCENARIO_MENU_NAMES.disabled,
      path: 'se2e-disabled',
      component: 'demo/features/maskUrl',
      title: 'Se2e disabled page',
      permission: null,
      isShow: true,
      status: false,
      cache: false,
    },
    ...elementMenuDefs
      .filter(([, permission]) => !existingElementMenuIdByPermission.has(permission))
      .map(([key, permission]) => ({
        id: SCENARIO_IDS.menus[key],
        pid: SCENARIO_IDS.menus.catalog,
        type: 'element' as const,
        name: null,
        path: null,
        component: null,
        title: null,
        permission,
        isShow: true,
        status: true,
        cache: false,
      })),
  ]
  for (const menu of menuRows) {
    await pg.query(
      `INSERT INTO sys_menu
       (id, pid, type, path, name, component, title, sort_order, is_show, status, cache, permission)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, $10, $11)`,
      [
        menu.id,
        menu.pid,
        menu.type,
        menu.path,
        menu.name,
        menu.component,
        menu.title,
        menu.isShow,
        menu.status,
        menu.cache,
        menu.permission,
      ],
    )
  }

  const assignMenus = async (roleId: string, menuIds: string[]): Promise<void> => {
    for (const menuId of menuIds) {
      await pg.query(
        'INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [roleId, menuId],
      )
    }
  }

  await assignMenus(SCENARIO_IDS.roles.delegated, [
    SCENARIO_IDS.menus.visible,
    SCENARIO_IDS.menus.hidden,
    SCENARIO_IDS.menus.disabled,
    elementMenuOf('elementPolicyRead'),
    elementMenuOf('elementUserList'),
    elementMenuOf('elementUserRead'),
    elementMenuOf('elementAppSettingList'),
  ])
  await assignMenus(SCENARIO_IDS.roles.business, [
    elementMenuOf('elementUserUpdateProfile'),
    elementMenuOf('elementAppSettingList'),
    elementMenuOf('elementAppSettingRead'),
  ])
  await assignMenus(SCENARIO_IDS.roles.disabled, [elementMenuOf('elementRoleCreate')])
  for (const roleId of [
    SCENARIO_IDS.roles.scopeDept,
    SCENARIO_IDS.roles.scopeSelf,
    SCENARIO_IDS.roles.scopeCustom,
  ]) {
    await assignMenus(roleId, [elementMenuOf('elementUserList'), elementMenuOf('elementUserRead')])
  }
  await pg.query(
    'INSERT INTO sys_role_dept (role_id, dept_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [SCENARIO_IDS.roles.scopeCustom, SCENARIO_IDS.depts.b],
  )
}

export async function cleanupScenarioDbRows(pg: Client): Promise<void> {
  const fixedIds = userIdsOf(Object.values(SCENARIO_IDS.users))
  const scenarioUsers = await pg.query<{ id: string }>(
    `SELECT id FROM sys_user WHERE id = ANY($1::uuid[]) OR user_name LIKE $2`,
    [fixedIds, `${SCENARIO_PREFIX}-%`],
  )
  const scenarioUserIds = scenarioUsers.rows.map((row) => row.id)
  if (scenarioUserIds.length > 0) {
    const deviceRows = await pg.query<{ deviceId: string | null }>(
      `SELECT DISTINCT device_id AS "deviceId"
         FROM (
           SELECT device_id FROM sys_user_device WHERE user_id = ANY($1::uuid[])
           UNION
           SELECT device_id FROM auth_refresh_token WHERE user_id = ANY($1::uuid[])
           UNION
           SELECT device_id FROM sys_log_auth
            WHERE user_id = ANY($1::uuid[])
               OR identifier LIKE $2
               OR user_name LIKE $2
         ) device_ids
        WHERE device_id IS NOT NULL AND device_id <> ''`,
      [scenarioUserIds, `${SCENARIO_PREFIX}-%`],
    )
    const deviceIds = deviceRows.rows
      .map((row) => row.deviceId)
      .filter((deviceId): deviceId is string => typeof deviceId === 'string' && deviceId !== '')
    await pg.query(
      `DELETE FROM sys_log_auth
        WHERE user_id = ANY($1::uuid[])
           OR identifier LIKE $2
           OR user_name LIKE $2
           OR device_id = ANY($3::text[])`,
      [scenarioUserIds, `${SCENARIO_PREFIX}-%`, deviceIds],
    )
    if (deviceIds.length > 0) {
      await pg.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
    }
  } else {
    await pg.query('DELETE FROM sys_log_auth WHERE identifier LIKE $1 OR user_name LIKE $1', [
      `${SCENARIO_PREFIX}-%`,
    ])
  }
  await pg.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[]) OR user_name LIKE $2', [
    fixedIds,
    `${SCENARIO_PREFIX}-%`,
  ])
  await pg.query('DELETE FROM sys_role WHERE id = ANY($1::uuid[]) OR role_name LIKE $2', [
    userIdsOf(Object.values(SCENARIO_IDS.roles)),
    `${SCENARIO_PREFIX}-%`,
  ])
  await pg.query(
    `DELETE FROM sys_menu
      WHERE id = ANY($1::uuid[]) AND pid IS NOT NULL`,
    [userIdsOf(Object.values(SCENARIO_IDS.menus))],
  )
  await pg.query('DELETE FROM sys_menu WHERE id = ANY($1::uuid[])', [
    userIdsOf(Object.values(SCENARIO_IDS.menus)),
  ])
  for (const deptId of [
    SCENARIO_IDS.depts.a1,
    SCENARIO_IDS.depts.a,
    SCENARIO_IDS.depts.b,
    SCENARIO_IDS.depts.root,
  ]) {
    await pg.query('DELETE FROM sys_dept WHERE id = $1', [deptId])
  }
}

export async function restoreSeedAdminSnapshot(input: {
  pg: Client
  redis: RedisClientType
  identity: ServerE2EIdentity
  snapshot: SeedAdminSnapshot
  bootstrapDeviceId: string | null
}): Promise<void> {
  const { pg, redis, identity, snapshot, bootstrapDeviceId } = input
  await pg.query('DELETE FROM sys_user_role WHERE user_id = $1', [snapshot.id])
  for (const roleId of snapshot.roleIds) {
    await pg.query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
      snapshot.id,
      roleId,
    ])
  }
  await pg.query(
    `UPDATE sys_user
        SET role_mode = $2, current_role_id = $3, mfa_setup = $4, updated_at = now()
      WHERE id = $1`,
    [snapshot.id, snapshot.roleMode, snapshot.currentRoleId, snapshot.mfaSetup],
  )
  await pg.query(
    `UPDATE auth_refresh_token
        SET revoked = true, revoke_reason = 'forceQuitOffline'
      WHERE user_id = $1 AND client_type = 'admin-web' AND revoked = false`,
    [snapshot.id],
  )
  await bumpAuthzVersion(redis, identity, snapshot.id)
  if (bootstrapDeviceId !== null) {
    await pg.query('DELETE FROM sys_log_auth WHERE user_id = $1 AND device_id = $2', [
      snapshot.id,
      bootstrapDeviceId,
    ])
    await pg.query('DELETE FROM sys_device WHERE device_id = $1', [bootstrapDeviceId])
  }
}

/** 重置策略键到「无行」：连 revision / mode 一起清，避免下次 version=1 撞历史唯一键 */
export async function resetPolicySettingRow(pg: Client, key: string): Promise<void> {
  await pg.query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [key])
  await pg.query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [key])
  await pg.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [key])
  await pg.query('DELETE FROM app_setting WHERE setting_key = $1', [key])
}

export async function restoreSettingsBaselineDirect(input: {
  pg: Client
  redis: RedisClientType
  identity: ServerE2EIdentity
  baseline: ScenarioBaseline
}): Promise<void> {
  const { pg, redis, identity, baseline } = input
  for (const key of [SCENARIO_FUNCTIONAL_ROLE_KEY, SCENARIO_EMAIL_SETTING_KEY]) {
    // 迁移键：清掉 Policy Center 权威值 / 历史与 legacy 影子行；有基线则回填 sys_policy_value
    await resetPolicySettingRow(pg, key)
    const baselineRow = baseline.settings[key]
    if (baselineRow !== null && baselineRow !== undefined) {
      await pg.query(
        `INSERT INTO sys_policy_value (policy_key, value, version)
         VALUES ($1, $2::jsonb, 1)`,
        [key, baselineRow.settingValue],
      )
    }
  }
  await redis.del(`${identity.cachePrefix}_${WalnutAdminConstAppCacheKeys.APP_SETTING}`)
}
