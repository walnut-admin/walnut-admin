/**
 * 隔离库验证通道（只在 `walnut_demo_*` 库上允许）：
 * - `applyDemoBundle`：事务内按 manifest 顺序写 16 表（upsert / insert-only / append-only），可重复执行；
 * - `verifyDemoDb`：行数/父子引用/CHECK 语义 + 一组真实查询（登录日志分组、操作日志分组、设备卡片排序、
 *   在线用户 join、auditor CUSTOM 与 hr DEPT_AND_CHILD 数据范围 CTE、角色权限、组织树）。
 *
 * 注意：本模块**不是** db-planes 的同步器；它只服务于 demo 数据自测与证据留痕。
 */
import type { Client } from 'pg'
import type { DemoManifest } from './manifest.ts'
import { naturalKeysOf } from '../data-planes/catalog.ts'
import { BUILTIN_ROLE_IDS, DEMO_DB_NAME_RE, DEMO_TABLES } from './constants.ts'
import { sha256Hex } from './prng.ts'

type Row = Record<string, unknown>

export function assertIsolatedDbName(database: string): void {
  if (!DEMO_DB_NAME_RE.test(database)) {
    throw new Error(
      `拒绝操作非隔离库「${database}」：只允许 walnut_demo_*（如 walnut_demo_verify）`,
    )
  }
}

export interface ApplyTableStats {
  table: string
  rows: number
  inserted: number
  updated: number
  skipped: number
}

export interface ApplyResult {
  database: string
  tables: ApplyTableStats[]
  totalInserted: number
  totalUpdated: number
  totalSkipped: number
}

interface ColumnMeta {
  name: string
  dataType: string
}

async function readColumns(client: Client, table: string): Promise<Map<string, ColumnMeta>> {
  const result = await client.query<{ column_name: string; data_type: string; udt_name: string }>(
    `SELECT column_name, data_type, udt_name
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1
      ORDER BY ordinal_position`,
    [table],
  )
  return new Map(
    result.rows.map((row) => [
      row.column_name,
      {
        name: row.column_name,
        dataType: row.data_type === 'ARRAY' ? `ARRAY:${row.udt_name}` : row.data_type,
      },
    ]),
  )
}

async function precheckBaseSeed(client: Client, tables: Record<string, Row[]>): Promise<void> {
  const menuIds = new Set<string>()
  for (const row of tables.sys_role_menu ?? []) menuIds.add(String(row.menu_id))
  const menuRes = await client.query<{ id: string }>(
    `SELECT id FROM sys_menu WHERE id = ANY($1::uuid[])`,
    [[...menuIds]],
  )
  const found = new Set(menuRes.rows.map((row) => row.id))
  const missingMenus = [...menuIds].filter((id) => !found.has(id))
  if (missingMenus.length > 0) {
    throw new Error(
      `目标库缺少 sys_menu 行（${missingMenus.length} 个，如 ${missingMenus[0]}）—— 先播 base seed：` +
        '`node tooling/scripts/bin/db-seed-pg.ts --pg-db <db> --skip-app-keys`',
    )
  }
  const builtinNames = new Set(['admin', 'developer', 'visitor', 'app-user'])
  const roleRes = await client.query<{ id: string; role_name: string }>(
    `SELECT id, role_name FROM sys_role`,
  )
  const existingRoles = new Set(roleRes.rows.map((row) => row.id))
  for (const [name, id] of Object.entries(BUILTIN_ROLE_IDS)) {
    if (builtinNames.has(name) && !existingRoles.has(id)) {
      throw new Error(`目标库缺少内置角色 ${name}（id=${id}）—— 先播 base seed`)
    }
  }
}

/** 自然键：列值任一为 null/undefined 时不参与比较（与 PG 唯一索引口径一致） */
function naturalKeyOf(row: Row, columns: readonly string[]): string | null {
  const values: string[] = []
  for (const column of columns) {
    const value = row[column]
    if (value === null || value === undefined) return null
    values.push(String(value))
  }
  return values.join('\u001F')
}

function pkKeyOf(row: Row, columns: readonly string[]): string {
  return columns.map((column) => String(row[column])).join('\u001F')
}

/**
 * 目标库自然键冲突保护：bundle 行与目标库**另一主键**的行命中同一自然键时直接失败，
 * 绝不静默覆盖（即使写入模式是 upsert / insert-only）。
 */
export async function assertNoNaturalKeyConflicts(
  client: Client,
  manifest: DemoManifest,
  tables: Record<string, Row[]>,
): Promise<void> {
  for (const spec of manifest.tables) {
    const rows = tables[spec.name] ?? []
    const naturalKeys = naturalKeysOf(spec.name).filter((key) =>
      key.columns.every((column) => spec.columns.includes(column)),
    )
    if (rows.length === 0 || naturalKeys.length === 0) continue

    const sourceOwner = new Map<string, string>()
    for (const row of rows) {
      const pk = pkKeyOf(row, spec.primaryKey)
      for (const key of naturalKeys) {
        const value = naturalKeyOf(row, key.columns)
        if (value !== null) sourceOwner.set(`${key.columns.join(',')}\u0000${value}`, pk)
      }
    }
    if (sourceOwner.size === 0) continue

    const targetColumns = [
      ...new Set([...spec.primaryKey, ...naturalKeys.flatMap((key) => [...key.columns])]),
    ]
    const result = await client.query(
      `SELECT ${targetColumns.map((column) => `"${column}"`).join(', ')} FROM "${spec.name}"`,
    )
    for (const targetRow of result.rows as Row[]) {
      const targetPk = pkKeyOf(targetRow, spec.primaryKey)
      for (const key of naturalKeys) {
        const value = naturalKeyOf(targetRow, key.columns)
        if (value === null) continue
        const sourcePk = sourceOwner.get(`${key.columns.join(',')}\u0000${value}`)
        if (sourcePk !== undefined && sourcePk !== targetPk) {
          throw new Error(
            `${spec.name}: 自然键 (${key.columns.join(', ')}) 冲突 —— 目标库已存在另一行` +
              `（PK=${targetPk}，来源行 PK=${sourcePk}）；bundle 宁可失败也不静默覆盖`,
          )
        }
      }
    }
  }
}

/** 建 SQL：返回 sql + params；jsonb 列先 JSON.stringify */
function buildInsert(
  table: string,
  rows: readonly Row[],
  columns: readonly string[],
  writeMode: 'upsert' | 'insert' | 'append',
  primaryKey: readonly string[],
  jsonbColumns: Set<string>,
): { sql: string; params: unknown[] } {
  const placeholders: string[] = []
  const params: unknown[] = []
  for (const row of rows) {
    const cells: string[] = []
    for (const column of columns) {
      const value = row[column]
      let prepared: unknown = value
      if (jsonbColumns.has(column) && value !== null && typeof value === 'object') {
        prepared = JSON.stringify(value)
      }
      params.push(prepared)
      cells.push(`$${params.length}`)
    }
    placeholders.push(`(${cells.join(', ')})`)
  }
  const quotedCols = columns.map((col) => `"${col}"`).join(', ')
  const quotedPk = primaryKey.map((col) => `"${col}"`).join(', ')
  let conflict: string
  if (writeMode === 'upsert') {
    const nonPk = columns.filter((col) => !primaryKey.includes(col))
    conflict =
      nonPk.length === 0
        ? `ON CONFLICT (${quotedPk}) DO NOTHING`
        : `ON CONFLICT (${quotedPk}) DO UPDATE SET ${nonPk
            .map((col) => `"${col}" = EXCLUDED."${col}"`)
            .join(', ')} WHERE ${nonPk
            .map((col) => `"${table}"."${col}" IS DISTINCT FROM EXCLUDED."${col}"`)
            .join(' OR ')}`
  } else if (writeMode === 'insert') {
    conflict = 'ON CONFLICT DO NOTHING'
  } else {
    conflict = `ON CONFLICT (${quotedPk}) DO NOTHING`
  }
  return {
    sql: `INSERT INTO "${table}" (${quotedCols}) VALUES ${placeholders.join(', ')} ${conflict} RETURNING (xmax = 0) AS inserted`,
    params,
  }
}

/** 事务内按 manifest 顺序写 16 表；返回 inserted/updated/skipped 统计。重复执行幂等。 */
export async function applyDemoBundle(
  client: Client,
  manifest: DemoManifest,
  tables: Record<string, Row[]>,
): Promise<ApplyResult> {
  const database = (await client.query<{ db: string }>('SELECT current_database() AS db')).rows[0]
    ?.db
  if (database === undefined) throw new Error('无法读取 current_database()')
  assertIsolatedDbName(database)

  // 预检：目标库已迁移（16 表列齐）+ base seed 已播（menu/内置角色）
  for (const spec of manifest.tables) {
    const columns = await readColumns(client, spec.name)
    if (columns.size === 0) {
      throw new Error(`目标库缺表 ${spec.name} —— 先跑 migration:run 建结构`)
    }
    const missing = spec.columns.filter((col) => !columns.has(col))
    if (missing.length > 0) {
      throw new Error(
        `表 ${spec.name} 缺列 ${missing.join(', ')} —— schema 与 bundle 不一致，先跑 migration`,
      )
    }
  }
  await precheckBaseSeed(client, tables)

  const stats: ApplyTableStats[] = []
  await client.query('BEGIN')
  try {
    await assertNoNaturalKeyConflicts(client, manifest, tables)
    for (const spec of manifest.tables) {
      const rows = tables[spec.name] ?? []
      if (rows.length === 0) {
        stats.push({ table: spec.name, rows: 0, inserted: 0, updated: 0, skipped: 0 })
        continue
      }
      const colMeta = await readColumns(client, spec.name)
      const jsonbColumns = new Set(
        [...colMeta.values()].filter((col) => col.dataType === 'jsonb').map((col) => col.name),
      )
      const { sql, params } = buildInsert(
        spec.name,
        rows,
        spec.columns,
        spec.writeMode,
        spec.primaryKey,
        jsonbColumns,
      )
      const result = await client.query<{ inserted: boolean }>(sql, params)
      const inserted = result.rows.filter((row) => row.inserted === true).length
      const updated = result.rows.filter((row) => row.inserted === false).length
      const skipped = rows.length - result.rows.length
      stats.push({ table: spec.name, rows: rows.length, inserted, updated, skipped })
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }

  return {
    database,
    tables: stats,
    totalInserted: stats.reduce((sum, item) => sum + item.inserted, 0),
    totalUpdated: stats.reduce((sum, item) => sum + item.updated, 0),
    totalSkipped: stats.reduce((sum, item) => sum + item.skipped, 0),
  }
}

export interface DbCheck {
  name: string
  ok: boolean
  detail: string
}

export interface DbVerification {
  database: string
  checks: DbCheck[]
  queries: Record<string, Row[]>
  summary: {
    tables: number
    manifestRows: number
    auth: { success: number; failure: number; clients: number; types: number; users: number }
    operate: { success: number; failure: number; operations: number; actors: number }
    business: { total: number; auditorVisible: number; hrVisible: number }
    devices: { total: number; active: number; locked: number; banned: number }
  }
}

async function scalar(client: Client, sql: string, params: unknown[] = []): Promise<number> {
  const result = await client.query<{ n: string | number }>(sql, params)
  return Number(result.rows[0]?.n ?? 0)
}

/** 只读校验 + 真实查询；需要已经 apply 过 bundle */
export async function verifyDemoDb(
  client: Client,
  manifest: DemoManifest,
  tables: Record<string, Row[]>,
): Promise<DbVerification> {
  const database = (await client.query<{ db: string }>('SELECT current_database() AS db')).rows[0]
    ?.db
  if (database === undefined) throw new Error('无法读取 current_database()')
  assertIsolatedDbName(database)

  const checks: DbCheck[] = []
  const addCheck = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail })
  }

  // 1) 逐表：manifest 中每个主键都能在库里找到（不要求整表行数，因为 sys_user/sys_role 有 base seed 行）
  for (const spec of manifest.tables) {
    const rows = tables[spec.name] ?? []
    let present: number
    if (spec.primaryKey.length === 1 && spec.primaryKey[0] === 'id') {
      present = await scalar(
        client,
        `SELECT count(*) AS n FROM "${spec.name}" WHERE id = ANY($1::uuid[])`,
        [rows.map((row) => String(row.id))],
      )
    } else if (spec.name === 'sys_user_role') {
      present = await scalar(
        client,
        `SELECT count(*) AS n FROM sys_user_role WHERE (user_id, role_id) IN (${rows
          .map((_, i) => `($${i * 2 + 1}::uuid, $${i * 2 + 2}::uuid)`)
          .join(', ')})`,
        rows.flatMap((row) => [String(row.user_id), String(row.role_id)]),
      )
    } else if (spec.name === 'sys_role_menu') {
      present = await scalar(
        client,
        `SELECT count(*) AS n FROM sys_role_menu WHERE (role_id, menu_id) IN (${rows
          .map((_, i) => `($${i * 2 + 1}::uuid, $${i * 2 + 2}::uuid)`)
          .join(', ')})`,
        rows.flatMap((row) => [String(row.role_id), String(row.menu_id)]),
      )
    } else if (spec.name === 'sys_role_dept') {
      present = await scalar(
        client,
        `SELECT count(*) AS n FROM sys_role_dept WHERE (role_id, dept_id) IN (${rows
          .map((_, i) => `($${i * 2 + 1}::uuid, $${i * 2 + 2}::uuid)`)
          .join(', ')})`,
        rows.flatMap((row) => [String(row.role_id), String(row.dept_id)]),
      )
    } else {
      throw new Error(`verifyDemoDb: 未支持的 PK 形态 ${spec.name}`)
    }
    addCheck(`rows:${spec.name}`, present === rows.length, `${present}/${rows.length} 行存在`)
  }

  // 2) 引用完整性（孤儿计数；全部应为 0）
  const orphanQueries: Array<[string, string]> = [
    [
      'orphan:user.dept',
      `SELECT count(*) AS n FROM sys_user u WHERE u.dept_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_dept d WHERE d.id = u.dept_id)`,
    ],
    [
      'orphan:user.current_role',
      `SELECT count(*) AS n FROM sys_user u WHERE u.current_role_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_role r WHERE r.id = u.current_role_id)`,
    ],
    [
      'orphan:employee',
      `SELECT count(*) AS n FROM sys_employee e WHERE NOT EXISTS (SELECT 1 FROM sys_dept d WHERE d.id = e.dept_id) OR NOT EXISTS (SELECT 1 FROM sys_post p WHERE p.id = e.post_id) OR (e.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_user u WHERE u.id = e.user_id))`,
    ],
    [
      'orphan:role_menu',
      `SELECT count(*) AS n FROM sys_role_menu rm WHERE NOT EXISTS (SELECT 1 FROM sys_role r WHERE r.id = rm.role_id) OR NOT EXISTS (SELECT 1 FROM sys_menu m WHERE m.id = rm.menu_id)`,
    ],
    [
      'orphan:role_dept',
      `SELECT count(*) AS n FROM sys_role_dept rd WHERE NOT EXISTS (SELECT 1 FROM sys_role r WHERE r.id = rd.role_id) OR NOT EXISTS (SELECT 1 FROM sys_dept d WHERE d.id = rd.dept_id)`,
    ],
    [
      'orphan:user_role',
      `SELECT count(*) AS n FROM sys_user_role ur WHERE NOT EXISTS (SELECT 1 FROM sys_user u WHERE u.id = ur.user_id) OR NOT EXISTS (SELECT 1 FROM sys_role r WHERE r.id = ur.role_id)`,
    ],
    [
      'orphan:user_device',
      `SELECT count(*) AS n FROM sys_user_device ud WHERE NOT EXISTS (SELECT 1 FROM sys_user u WHERE u.id = ud.user_id) OR NOT EXISTS (SELECT 1 FROM sys_device d WHERE d.device_id = ud.device_id)`,
    ],
    [
      'orphan:preference',
      `SELECT count(*) AS n FROM sys_user_preference p WHERE NOT EXISTS (SELECT 1 FROM sys_user u WHERE u.id = p.user_id)`,
    ],
    [
      'orphan:app_demo',
      `SELECT count(*) AS n FROM app_demo a WHERE (a.created_by IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_user u WHERE u.id = a.created_by)) OR (a.dept_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_dept d WHERE d.id = a.dept_id))`,
    ],
    [
      'orphan:log_auth.user',
      `SELECT count(*) AS n FROM sys_log_auth l WHERE l.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_user u WHERE u.id = l.user_id)`,
    ],
    [
      'orphan:log_auth.device',
      `SELECT count(*) AS n FROM sys_log_auth l WHERE l.device_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_device d WHERE d.device_id = l.device_id)`,
    ],
    [
      'orphan:log_operate.user',
      `SELECT count(*) AS n FROM sys_log_operate l WHERE l.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_user u WHERE u.id = l.user_id)`,
    ],
    [
      'orphan:log_operate.device',
      `SELECT count(*) AS n FROM sys_log_operate l WHERE l.device_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_device d WHERE d.device_id = l.device_id)`,
    ],
    [
      'orphan:monitor',
      `SELECT count(*) AS n FROM app_monitor_user m WHERE (m.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_user u WHERE u.id = m.user_id)) OR (m.device_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_device d WHERE d.device_id = m.device_id))`,
    ],
    [
      'orphan:app_error.user',
      `SELECT count(*) AS n FROM app_error e WHERE e.user_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys_user u WHERE u.id = e.user_id)`,
    ],
  ]
  for (const [name, sql] of orphanQueries) {
    const count = await scalar(client, sql)
    addCheck(name, count === 0, `孤儿 ${count} 行`)
  }

  // 3) CHECK / 语义不变量（由真实 PG 数据算出）
  const semanticChecks: Array<[string, string, number]> = [
    [
      'semantic:device_id_form',
      `SELECT count(*) AS n FROM sys_device WHERE device_id !~ '^d1_[0-9a-f]{32}$'`,
      0,
    ],
    [
      'semantic:device_active_stale',
      `SELECT count(*) AS n FROM sys_device WHERE active AND stale`,
      0,
    ],
    [
      'semantic:device_active_locked',
      `SELECT count(*) AS n FROM sys_device WHERE active AND (locked OR banned)`,
      0,
    ],
    // 状态自洽（不是「这些状态一律不许出现」）：active 不能带 disabled 标记；inactive 必须有 locked/banned/stale 之一；locked 与 banned 互斥。
    // private 是隐私设备开关，允许 active（如宋清和）；四种状态本身必须出现由 validateDataset 的场景覆盖断言。
    [
      'semantic:device_states',
      `SELECT count(*) AS n FROM sys_device WHERE (active AND (locked OR banned OR stale)) OR (locked AND banned) OR (NOT active AND NOT (locked OR banned OR stale))`,
      0,
    ],
    [
      'semantic:auth_success_user',
      `SELECT count(*) AS n FROM sys_log_auth WHERE success AND user_id IS NULL`,
      0,
    ],
    [
      'semantic:auth_success_msg',
      `SELECT count(*) AS n FROM sys_log_auth WHERE success AND msg <> '成功'`,
      0,
    ],
    [
      'semantic:auth_fail_msg',
      `SELECT count(*) AS n FROM sys_log_auth WHERE NOT success AND msg = '成功'`,
      0,
    ],
    [
      'semantic:auth_status',
      `SELECT count(*) AS n FROM sys_log_auth WHERE success <> (msg = '成功')`,
      0,
    ],
    [
      'semantic:auth_identifier_masked',
      `SELECT count(*) AS n FROM sys_log_auth WHERE identifier !~ '^(len=[0-9]+,sha256:[0-9a-f]{12}|otp:(email|sms):[0-9a-f]{12}|(qr|device):[a-z0-9_:-]+|wechat-miniapp)$'`,
      0,
    ],
    [
      'semantic:operate_status_200',
      `SELECT count(*) AS n FROM sys_log_operate WHERE status_code IS DISTINCT FROM 200`,
      0,
    ],
    [
      'semantic:operate_success_code',
      `SELECT count(*) AS n FROM sys_log_operate WHERE success AND (response_data->>'code')::int <> 20000`,
      0,
    ],
    [
      'semantic:operate_fail_code',
      `SELECT count(*) AS n FROM sys_log_operate WHERE NOT success AND (response_data->>'code')::int = 20000`,
      0,
    ],
    [
      'semantic:operate_raw_null',
      `SELECT count(*) AS n FROM sys_log_operate WHERE raw_request_data IS NOT NULL OR raw_response_data IS NOT NULL`,
      0,
    ],
    [
      'semantic:monitor_auth_user',
      `SELECT count(*) AS n FROM app_monitor_user WHERE auth AND user_id IS NULL`,
      0,
    ],
    [
      'semantic:monitor_anon_user',
      `SELECT count(*) AS n FROM app_monitor_user WHERE NOT auth AND user_id IS NOT NULL`,
      0,
    ],
    [
      'semantic:error_status_200',
      `SELECT count(*) AS n FROM app_error WHERE status_code IS DISTINCT FROM 200`,
      0,
    ],
    [
      'semantic:preference_per_user',
      `SELECT count(*) AS n FROM (SELECT user_id FROM sys_user_preference GROUP BY user_id HAVING count(*) <> 1) x`,
      0,
    ],
  ]
  for (const [name, sql, expected] of semanticChecks) {
    const count = await scalar(client, sql)
    addCheck(name, count === expected, `不满足条件的行 ${count}（期望 ${expected}）`)
  }

  // app_demo 的 DTO 历史约束（数组含 '1'/不含 '2'、含 -1/不含 -2）在 PG 上实测
  const demoConstraintViolations = await scalar(
    client,
    `SELECT count(*) AS n FROM app_demo
      WHERE NOT (demo_string_array @> ARRAY['1']::text[])
         OR demo_string_array @> ARRAY['2']::text[]
         OR NOT (demo_number_array @> ARRAY[-1]::int[])
         OR demo_number_array @> ARRAY[-2]::int[]`,
  )
  addCheck(
    'semantic:app_demo_dto_arrays',
    demoConstraintViolations === 0,
    `违反 DTO 数组约束 ${demoConstraintViolations} 行`,
  )

  // 角色菜单不含硬闸门页面
  const hardGatedCount = await scalar(
    client,
    `SELECT count(*) AS n FROM sys_role_menu rm
       JOIN sys_menu m ON m.id = rm.menu_id
       JOIN sys_role r ON r.id = rm.role_id
      WHERE r.role_name IN ('ops-engineer','auditor','hr-specialist')
        AND (m.permission LIKE 'system:device:%' OR m.permission LIKE 'app:logger:%'
             OR m.permission LIKE 'app:monitor:server:%' OR m.permission LIKE 'app:monitor:cache:%'
             OR m.name IN ('Device','AppLogger','AppMonitorCache','AppMonitorServer'))`,
  )
  addCheck(
    'semantic:demo_roles_no_hard_gated',
    hardGatedCount === 0,
    `硬闸门菜单命中 ${hardGatedCount}`,
  )

  // 4) 真实查询（演示页/数据权限取数口径）
  const authByClient = (
    await client.query(
      `SELECT client_type, success, count(*)::int AS n
         FROM sys_log_auth GROUP BY client_type, success ORDER BY client_type, success DESC`,
    )
  ).rows as Row[]

  const authFailures = (
    await client.query(
      `SELECT msg, count(*)::int AS n
         FROM sys_log_auth WHERE NOT success
        GROUP BY msg ORDER BY n DESC, msg`,
    )
  ).rows as Row[]

  const authRecent = (
    await client.query(
      `SELECT to_char(authenticated_at AT TIME ZONE 'Asia/Shanghai', 'MM-DD HH24:MI') AS t,
              client_type, type, success, user_name, identifier, location, msg
         FROM sys_log_auth ORDER BY authenticated_at DESC LIMIT 10`,
    )
  ).rows as Row[]

  const linRecent = (
    await client.query(
      `SELECT to_char(a.authenticated_at AT TIME ZONE 'Asia/Shanghai', 'MM-DD HH24:MI') AS t,
              a.client_type, a.type, a.success, a.msg, d.device_name, a.location
         FROM sys_log_auth a JOIN sys_user u ON u.id = a.user_id
         LEFT JOIN sys_device d ON d.device_id = a.device_id
        WHERE u.user_name = 'demo.lin.yue' AND a.authenticated_at >= now() - interval '30 days'
        ORDER BY a.authenticated_at DESC LIMIT 6`,
    )
  ).rows as Row[]

  const operateByAction = (
    await client.query(
      `SELECT action_type, success, count(*)::int AS n
         FROM sys_log_operate GROUP BY action_type, success ORDER BY action_type, success DESC`,
    )
  ).rows as Row[]

  const operateByOperation = (
    await client.query(
      `SELECT coalesce(operation, '(CRUD · operation=null)') AS operation, count(*)::int AS n
         FROM sys_log_operate GROUP BY operation ORDER BY n DESC, operation`,
    )
  ).rows as Row[]

  const operateTopActors = (
    await client.query(
      `SELECT user_name, count(*)::int AS n
         FROM sys_log_operate GROUP BY user_name ORDER BY n DESC, user_name LIMIT 10`,
    )
  ).rows as Row[]

  const deviceCards = (
    await client.query(
      `SELECT device_name, active, locked, banned, risk_score,
              location_info->>'city' AS city,
              hardware_info->>'cpuCores' AS cpu_cores,
              hardware_info->>'memory' AS memory_gb,
              device_info->>'netType' AS net_type,
              sr_width || '×' || sr_height AS screen
         FROM sys_device
        ORDER BY active DESC, locked DESC, banned DESC, device_name
        LIMIT 8`,
    )
  ).rows as Row[]

  const onlineUsers = (
    await client.query(
      `SELECT u.user_name, d.device_name, d.ip,
              d.location_info->>'country' AS country,
              d.device_info->>'browser' AS browser,
              d.device_info->>'os' AS os,
              m.current_router AS router, m.focus, m.is_left,
              to_char(m.last_active_at AT TIME ZONE 'Asia/Shanghai', 'HH24:MI') AS last_active
         FROM app_monitor_user m
         LEFT JOIN sys_device d ON d.device_id = m.device_id
         LEFT JOIN sys_user u ON u.id = m.user_id
        ORDER BY m.last_active_at DESC LIMIT 8`,
    )
  ).rows as Row[]

  // 数据范围：auditor CUSTOM(2) → 指定部门清单；hr-specialist DEPT_AND_CHILD(4) → 本部门及子树
  const auditorDeptIds = (
    await client.query<{ dept_id: string }>(
      `SELECT rd.dept_id FROM sys_role_dept rd JOIN sys_role r ON r.id = rd.role_id WHERE r.role_name = 'auditor'`,
    )
  ).rows.map((row) => row.dept_id)

  const auditorVisible = await scalar(
    client,
    `SELECT count(*) AS n FROM app_demo WHERE dept_id = ANY($1::uuid[])`,
    [auditorDeptIds],
  )

  const hrVisible = await scalar(
    client,
    `WITH RECURSIVE scope AS (
        SELECT d.id FROM sys_dept d
         WHERE d.id = (SELECT u.dept_id FROM sys_user u WHERE u.user_name = 'demo.jiang.ruoxi')
        UNION ALL
        SELECT c.id FROM sys_dept c JOIN scope s ON c.parent_id = s.id
     )
     SELECT count(*) AS n FROM app_demo a WHERE a.dept_id IN (SELECT id FROM scope)`,
  )

  const scopeSample = (
    await client.query(
      `SELECT a.demo_string, d.dept_name, u.nick_name AS owner
         FROM app_demo a JOIN sys_dept d ON d.id = a.dept_id JOIN sys_user u ON u.id = a.created_by
        WHERE a.dept_id = ANY($1::uuid[]) ORDER BY a.demo_string`,
      [auditorDeptIds],
    )
  ).rows as Row[]

  const orgTree = (
    await client.query(
      `WITH RECURSIVE tree AS (
         SELECT id, dept_name, dept_code, parent_id, 1 AS depth, dept_name::text AS path
           FROM sys_dept WHERE parent_id IS NULL
         UNION ALL
         SELECT d.id, d.dept_name, d.dept_code, d.parent_id, t.depth + 1, t.path || ' / ' || d.dept_name
           FROM sys_dept d JOIN tree t ON d.parent_id = t.id
       )
       SELECT max(depth)::int AS max_depth, count(*)::int AS depts FROM tree`,
    )
  ).rows as Row[]

  const orgStaffing = (
    await client.query(
      `SELECT d.dept_name, count(e.id)::int AS employees,
              string_agg(DISTINCT p.post_name, ' / ') AS posts
         FROM sys_dept d
         LEFT JOIN sys_employee e ON e.dept_id = d.id
         LEFT JOIN sys_post p ON p.id = e.post_id
        GROUP BY d.id, d.dept_name, d.sort_order ORDER BY d.sort_order`,
    )
  ).rows as Row[]

  const rolePermissions = (
    await client.query(
      `SELECT r.role_name, count(*)::int AS grants
         FROM sys_role_menu rm JOIN sys_role r ON r.id = rm.role_id
        WHERE r.role_name IN ('ops-engineer','auditor','hr-specialist')
        GROUP BY r.role_name ORDER BY r.role_name`,
    )
  ).rows as Row[]

  const demoProjects = (
    await client.query(
      `SELECT a.demo_string, a.demo_number AS health, a.demo_enum AS tier,
              d.dept_name, u.nick_name AS owner, a.demo_date
         FROM app_demo a JOIN sys_dept d ON d.id = a.dept_id JOIN sys_user u ON u.id = a.created_by
        ORDER BY a.demo_date LIMIT 6`,
    )
  ).rows as Row[]

  const summaryRow = (
    await client.query(
      `SELECT
         (SELECT count(*)::int FROM sys_log_auth WHERE success) AS auth_ok,
         (SELECT count(*)::int FROM sys_log_auth WHERE NOT success) AS auth_fail,
         (SELECT count(DISTINCT client_type)::int FROM sys_log_auth) AS auth_clients,
         (SELECT count(DISTINCT type)::int FROM sys_log_auth) AS auth_types,
         (SELECT count(DISTINCT user_id)::int FROM sys_log_auth WHERE user_id IS NOT NULL) AS auth_users,
         (SELECT count(*)::int FROM sys_log_operate WHERE success) AS op_ok,
         (SELECT count(*)::int FROM sys_log_operate WHERE NOT success) AS op_fail,
         (SELECT count(DISTINCT operation)::int FROM sys_log_operate WHERE operation IS NOT NULL) AS op_ops,
         (SELECT count(DISTINCT user_id)::int FROM sys_log_operate) AS op_actors,
         (SELECT count(*)::int FROM app_demo) AS demo_total,
         (SELECT count(*)::int FROM sys_device) AS dev_total,
         (SELECT count(*)::int FROM sys_device WHERE active) AS dev_active,
         (SELECT count(*)::int FROM sys_device WHERE locked) AS dev_locked,
         (SELECT count(*)::int FROM sys_device WHERE banned) AS dev_banned`,
    )
  ).rows[0] as Row

  const authTotal = Number(summaryRow.auth_ok) + Number(summaryRow.auth_fail)
  const manifestRows = manifest.summary.rows
  addCheck(
    'coverage:auth_all_users',
    Number(summaryRow.auth_users) === 21,
    `登录日志覆盖 ${String(summaryRow.auth_users)} 个用户（期望 21）`,
  )
  addCheck(
    'coverage:auth_failure_ratio',
    Number(summaryRow.auth_fail) / Math.max(1, authTotal) >= 0.08,
    `失败占比 ${((Number(summaryRow.auth_fail) / Math.max(1, authTotal)) * 100).toFixed(1)}%`,
  )
  addCheck(
    'coverage:operate_operations',
    Number(summaryRow.op_ops) === 11,
    `operation 覆盖 ${String(summaryRow.op_ops)}/11`,
  )
  addCheck(
    'coverage:business_scope',
    auditorVisible > 0 && hrVisible > 0 && auditorVisible < Number(summaryRow.demo_total),
    `auditor 可见 ${auditorVisible} / hr 可见 ${hrVisible} / 总数 ${String(summaryRow.demo_total)}`,
  )
  addCheck(
    'coverage:org_depth',
    Number((orgTree[0] ?? {}).max_depth) >= 3,
    `组织树最大深度 ${String((orgTree[0] ?? {}).max_depth)}`,
  )

  const queries: Record<string, Row[]> = {
    authByClient,
    authFailures,
    authRecent,
    linRecent,
    operateByAction,
    operateByOperation,
    operateTopActors,
    deviceCards,
    onlineUsers,
    auditorScopeSample: scopeSample,
    orgTree,
    orgStaffing,
    rolePermissions,
    demoProjects,
  }

  return {
    database,
    checks,
    queries,
    summary: {
      tables: manifest.tables.length,
      manifestRows,
      auth: {
        success: Number(summaryRow.auth_ok),
        failure: Number(summaryRow.auth_fail),
        clients: Number(summaryRow.auth_clients),
        types: Number(summaryRow.auth_types),
        users: Number(summaryRow.auth_users),
      },
      operate: {
        success: Number(summaryRow.op_ok),
        failure: Number(summaryRow.op_fail),
        operations: Number(summaryRow.op_ops),
        actors: Number(summaryRow.op_actors),
      },
      business: {
        total: Number(summaryRow.demo_total),
        auditorVisible,
        hrVisible,
      },
      devices: {
        total: Number(summaryRow.dev_total),
        active: Number(summaryRow.dev_active),
        locked: Number(summaryRow.dev_locked),
        banned: Number(summaryRow.dev_banned),
      },
    },
  }
}

/** 生成给 --report 的 Markdown（证据留痕）；查询结果用小表格原样呈现 */
export function renderVerificationReport(
  manifest: DemoManifest,
  verification: DbVerification,
  applied?: ApplyResult,
): string {
  const lines: string[] = []
  lines.push('# Demo 模板数据 · 隔离库验证报告')
  lines.push('')
  lines.push(`- 数据库：\`${verification.database}\`（仅 walnut_demo_*）`)
  lines.push(`- 生成器：\`${manifest.generator}\` / dataset \`${manifest.datasetVersion}\``)
  lines.push(`- seed：\`${manifest.seed}\` / asOf：\`${manifest.asOf}\``)
  lines.push(`- manifest：${manifest.tables.length} 表 / ${manifest.summary.rows} 行`)
  lines.push(
    `- 校验：${verification.checks.filter((c) => c.ok).length}/${verification.checks.length} 通过`,
  )
  lines.push('')
  if (applied !== undefined) {
    lines.push('## 写入（事务内，按 manifest 顺序）')
    lines.push('')
    lines.push('| 表 | 行数 | inserted | updated | skipped |')
    lines.push('|---|---:|---:|---:|---:|')
    for (const item of applied.tables) {
      lines.push(
        `| ${item.table} | ${item.rows} | ${item.inserted} | ${item.updated} | ${item.skipped} |`,
      )
    }
    lines.push('')
    lines.push(
      `合计：inserted ${applied.totalInserted} / updated ${applied.totalUpdated} / skipped ${applied.totalSkipped}`,
    )
    lines.push('')
  }
  lines.push('## 校验项')
  lines.push('')
  const failed = verification.checks.filter((c) => !c.ok)
  if (failed.length === 0) lines.push('全部通过 ✅')
  else {
    for (const item of failed) lines.push(`- ❌ ${item.name}：${item.detail}`)
  }
  lines.push('')
  lines.push('## 摘要')
  lines.push('')
  lines.push('```json')
  lines.push(JSON.stringify(verification.summary, null, 2))
  lines.push('```')
  lines.push('')
  lines.push('## 真实查询抽样')
  lines.push('')
  for (const [name, rows] of Object.entries(verification.queries)) {
    lines.push(`### ${name}`)
    lines.push('')
    if (rows.length === 0) {
      lines.push('（空）')
    } else {
      const columns = Object.keys(rows[0] as Row)
      lines.push(`| ${columns.join(' | ')} |`)
      lines.push(`| ${columns.map(() => '---').join(' | ')} |`)
      for (const row of rows.slice(0, 12)) {
        lines.push(`| ${columns.map((col) => escapeCell(row[col])).join(' | ')} |`)
      }
    }
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}

function escapeCell(value: unknown): string {
  if (value === null || value === undefined) return '—'
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  return text.replaceAll('|', '\\|').replaceAll('\n', ' ')
}

/** 供测试/命令行引用：内容稳定哈希（用于「重复运行不变」断言） */
export function demoRowSetDigest(tables: Record<string, Row[]>): string {
  return sha256Hex(JSON.stringify(DEMO_TABLES.map((table) => [table, tables[table] ?? []])))
}
