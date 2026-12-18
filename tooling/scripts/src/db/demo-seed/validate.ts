import type { DemoManifest } from './manifest.ts'
/**
 * Demo bundle 的纯校验（不连库、不写盘）：
 * - 结构：manifest v1 字段、16 表顺序、列序、行数、sha256、主键/自然键唯一；
 * - 约束：枚举 / CHECK 值域、日期合法性、布尔/整数类型、逻辑关系（current_role ∈ roles、employee↔user↔dept 一致…）；
 * - FK 闭包（含 base seed 的 menu / 内置 role 引用）；
 * - 场景覆盖：多端、多角色、成功/失败/异常、时间段、设备状态、数据范围可见性；
 * - 安全：无 PEM/JWT/真实邮箱域/非占位手机号/非文档 IP/明文凭据；
 * - 与 base seed 对账：demo 角色引用的 menu id / permission 必须真实存在，且不授予带 @HasRole 硬闸门的页面。
 *
 * 返回值 errors 为空 = 通过。CLI `--check` 在字节级比对后调用它。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CITY_META,
  DEMO_PROJECTS,
  DEMO_ROLE_DEPTS,
  DEMO_ROLE_MENU_GRANTS,
  DEPT_SEEDS,
  DEVICE_SEEDS,
  PEOPLE,
  POST_SEEDS,
  PRIMARY_DEVICE,
  ROLE_SEEDS,
  SEED_MENU_IDS,
  SEED_PERMISSION_IDS,
} from './catalog.ts'
import {
  BASELINE_SEED_TABLES,
  BUILTIN_ROLE_IDS,
  FORBIDDEN_TABLES,
  TABLE_SPECS,
  tableSpec,
  DEMO_DB_NAME_RE,
} from './constants.ts'
import { composeBundle, expectedTableHashes, tableFileName } from './manifest.ts'
import { sha256Hex } from './prng.ts'
import { beijingParts, iso } from './time.ts'

type Row = Record<string, unknown>

export interface BaseSeedRefs {
  seedDir: string
  menuIds: Set<string>
  menuNameById: Map<string, string>
  permissionToId: Map<string, string>
  roleIdByName: Map<string, string>
  /** 带 @HasRole([root,developer,admin]) 硬闸门的菜单/权限点（自定义角色不可授予） */
  hardGatedMenuIds: Set<string>
}

function readJsonRows(file: string): Row[] {
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
  if (!Array.isArray(parsed)) throw new Error(`${file} 不是行数组`)
  return parsed as Row[]
}

/** 读 base seed（apps/server/db/seed）只读引用；不复制行 */
export function loadBaseSeedRefs(seedDir: string): BaseSeedRefs {
  const menu = readJsonRows(join(seedDir, 'sys_menu.json'))
  const roles = readJsonRows(join(seedDir, 'sys_role.json'))
  const menuIds = new Set(menu.map((row) => String(row.id)))
  const menuNameById = new Map(menu.map((row) => [String(row.id), String(row.name ?? '')]))
  const permissionToId = new Map<string, string>()
  const hardGatedMenuIds = new Set<string>()
  const hardPermissions = [
    'system:device:',
    'app:logger:',
    'app:monitor:server:',
    'app:monitor:cache:',
  ]
  const hardNames = new Set(['Device', 'AppLogger', 'AppMonitorCache', 'AppMonitorServer'])
  for (const row of menu) {
    const id = String(row.id)
    const permission = typeof row.permission === 'string' ? row.permission : ''
    // 同一 permission 可能对应多个元素（如 updateProfile 在 Me 与 AppSelfService 各有一行）；
    // 保留首次出现的 id（与 catalog 引用一致），不静默覆盖。
    if (permission !== '' && !permissionToId.has(permission)) permissionToId.set(permission, id)
    if (hardPermissions.some((prefix) => permission.startsWith(prefix))) hardGatedMenuIds.add(id)
    if (hardNames.has(String(row.name ?? ''))) hardGatedMenuIds.add(id)
  }
  const roleIdByName = new Map(roles.map((row) => [String(row.role_name), String(row.id)]))
  return { seedDir, menuIds, menuNameById, permissionToId, roleIdByName, hardGatedMenuIds }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const DEVICE_ID_RE = /^d1_[0-9a-f]{32}$/
const VISITOR_ID_RE = /^[0-9a-f]{32}$/
const HEX32 = /^[0-9a-f]{32}$/
const APP_DIGEST_RE = /^len=\d+,sha256:[0-9a-f]{12}$/
const APP_OTP_RE = /^app-otp:(email|phone):[0-9a-f]{12}$/
const DOC_IP_RE = /^(203\.0\.113|198\.51\.100|192\.0\.2)\.(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-5])$/

const AUTH_TYPES = new Set([
  'opaque',
  'qrcode',
  'otp',
  'emailAddress',
  'phoneNumber',
  'github',
  'gitee',
  'googleFedCM',
  'wechat',
  'device',
  'password',
])
const AUTH_CLIENT_TYPES = new Set([
  'admin-web',
  'admin-desktop',
  'admin-mobile',
  'miniapp',
  'mobile-app',
])
const OPERATE_ACTIONS = new Set([
  'OTHER',
  'CREATE',
  'UPDATE',
  'DELETE',
  'DELETE_MANY',
  'IMPORT',
  'EXPORT',
  'CLEAR',
  'REFRESH',
  'AUTH',
])
const OPERATE_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'])
const OPERATE_OPERATIONS = new Set([
  'deleted.recover',
  'appMonitorUser.forceQuit',
  'user.updatePassword',
  'user.clearPassword',
  'device.lock',
  'device.unlock',
  'device.ban',
  'device.unban',
  'appSetting.refreshCache',
  'auth.opaque.changePassword',
  'user.lock.reset',
])
const ERROR_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'])
const ERROR_ENVS = new Set(['development', 'stage', 'production'])
const COLOR_MODES = new Set([
  'default',
  'cafe',
  'contrast',
  'grayscale',
  'grayscale-inverted',
  'inverted',
])
const CVD_MODES = new Set(['default', 'protanopia', 'deuteranopia', 'tritanopia', 'achromatopsia'])
const FONT_SIZES = new Set([10, 12, 14, 16, 20])
const LAYOUT_MODES = new Set(['left-menu', 'top-menu'])

function isObj(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'number')
}

function isoMs(value: unknown): number | null {
  const text = asString(value)
  if (text === null || !ISO_RE.test(text)) return null
  const ms = Date.parse(text)
  if (Number.isNaN(ms)) return null
  if (new Date(ms).toISOString() !== text) return null
  return ms
}

export interface ValidationResult {
  ok: boolean
  errors: string[]
  stats: {
    tables: number
    rows: number
    auth: {
      total: number
      success: number
      failure: number
      users: number
      days: number
      clients: number
    }
    operate: {
      total: number
      success: number
      failure: number
      actors: number
      operations: number
      titles: number
    }
    devices: { total: number; active: number; locked: number; banned: number; cities: number }
    monitor: { total: number; online: number; anon: number }
    errors: number
    business: { total: number; auditorVisible: number; hrVisible: number }
  }
}

export function validateDataset(
  tables: Record<string, Row[]>,
  manifest: DemoManifest,
  refs: BaseSeedRefs,
): ValidationResult {
  const errors: string[] = []
  const fail = (message: string): void => {
    errors.push(message)
  }

  // -------------------------------------------------------------------------
  // 1. manifest / 表结构 / 列序 / 哈希
  // -------------------------------------------------------------------------
  if (manifest.formatVersion !== 1) fail('manifest.formatVersion 必须为 1')
  if (manifest.kind !== 'demo-dataset') fail('manifest.kind 必须为 demo-dataset')
  if (manifest.tables.length !== TABLE_SPECS.length) {
    fail(`manifest.tables 数量 ${manifest.tables.length} ≠ ${TABLE_SPECS.length}`)
  }
  const anchorMs = isoMs(manifest.asOf)
  if (anchorMs === null) fail(`manifest.asOf 不是合法 UTC ISO：${String(manifest.asOf)}`)
  const anchor = anchorMs === null ? new Date(0) : new Date(anchorMs)
  if (manifest.timeRange.to !== manifest.asOf) fail('manifest.timeRange.to 必须等于 asOf')

  const expectedNames = TABLE_SPECS.map((spec) => spec.name)
  if (manifest.tables.map((t) => t.name).join(',') !== expectedNames.join(',')) {
    fail('manifest.tables 顺序/集合与 TABLE_SPECS 不一致')
  }
  if (manifest.summary.tables !== manifest.tables.length) fail('manifest.summary.tables 不一致')
  const total = manifest.tables.reduce((sum, t) => sum + t.rowCount, 0)
  if (manifest.summary.rows !== total)
    fail(`manifest.summary.rows=${manifest.summary.rows} ≠ ${total}`)
  for (const [name, count] of Object.entries(manifest.summary.byTable)) {
    if (manifest.tables.find((t) => t.name === name)?.rowCount !== count) {
      fail(`summary.byTable.${name} 与 tables[].rowCount 不一致`)
    }
  }
  for (const forbidden of FORBIDDEN_TABLES) {
    if (tables[forbidden] !== undefined) fail(`禁止入 bundle 的表出现在数据里：${forbidden}`)
  }
  for (const baseline of BASELINE_SEED_TABLES) {
    if (tables[baseline] !== undefined && !expectedNames.includes(baseline)) {
      fail(`基线 seed 表不应由 demo bundle 重复提供：${baseline}`)
    }
  }
  if (Object.keys(tables).length !== TABLE_SPECS.length) {
    fail(`tables 数量 ${Object.keys(tables).length} ≠ ${TABLE_SPECS.length}`)
  }
  const declaredFiles: Record<string, string> = {}
  for (const item of manifest.tables) {
    const spec = tableSpec(item.name)
    const rows = tables[item.name]
    if (rows === undefined) {
      fail(`缺少表 ${item.name} 的数据`)
      continue
    }
    if (item.rowCount !== rows.length)
      fail(`${item.name}: manifest.rowCount=${item.rowCount} ≠ 实际 ${rows.length}`)
    if (item.file !== tableFileName(item.name))
      fail(`${item.name}: file 名称应为 ${tableFileName(item.name)}`)
    if (item.primaryKey.join(',') !== spec.primaryKey.join(','))
      fail(`${item.name}: primaryKey 与 TABLE_SPECS 不一致`)
    if (item.writeMode !== spec.writeMode) fail(`${item.name}: writeMode 与 TABLE_SPECS 不一致`)
    if (item.conflictKeys.join(',') !== spec.primaryKey.join(','))
      fail(`${item.name}: conflictKeys 应与 primaryKey 一致`)
    if (item.dependsOn.join(',') !== spec.dependsOn.join(','))
      fail(`${item.name}: dependsOn 与 TABLE_SPECS 不一致`)
    if (!Array.isArray(item.columns) || item.columns.length === 0)
      fail(`${item.name}: columns 为空`)
    if (item.sha256 !== sha256Hex(`${JSON.stringify(rows, null, 2)}\n`)) {
      fail(`${item.name}: manifest.sha256 与行数组重新序列化后的 SHA-256 不一致`)
    }
    if (rows.length > 0) {
      const first = rows[0] as Row
      if (Object.keys(first).join(',') !== item.columns.join(',')) {
        fail(`${item.name}: 首行列序与 manifest.columns 不一致`)
      }
      for (const [index, row] of rows.entries()) {
        if (Object.keys(row).join(',') !== item.columns.join(',')) {
          fail(`${item.name} 第 ${index} 行：列集/列序与 columns 不一致`)
          break
        }
      }
    }
  }
  // 重新生成 bundle 的哈希校验（与 composeBundle 同源；避免 manifest 与 validate 各自漂移）
  try {
    const recomposed = composeBundle({
      seed: manifest.seed,
      anchor,
      asOf: manifest.asOf,
      tables,
      columns: Object.fromEntries(manifest.tables.map((t) => [t.name, t.columns])),
      rowCounts: manifest.summary.byTable,
      totalRows: manifest.summary.rows,
    })
    for (const [name, hash] of Object.entries(expectedTableHashes(recomposed.files))) {
      if (hash !== manifest.tables.find((t) => t.name === name)?.sha256) {
        fail(`${name}: recompose 哈希与 manifest 不一致`)
      }
    }
    const declared = expectedTableHashes(recomposed.files)
    Object.assign(declaredFiles, declared)
  } catch (error) {
    fail(`composeBundle 重算失败：${error instanceof Error ? error.message : String(error)}`)
  }

  // -------------------------------------------------------------------------
  // 2. 基础结构：UUID、主键唯一、自然键唯一
  // -------------------------------------------------------------------------
  const byId: Record<string, Map<string, Row>> = {}
  for (const spec of TABLE_SPECS) {
    const rows = tables[spec.name] ?? []
    const seen = new Set<string>()
    for (const [index, row] of rows.entries()) {
      const pkParts = spec.primaryKey.map((key) => String(row[key]))
      const pk = pkParts.join('|')
      if (seen.has(pk)) fail(`${spec.name}: 主键重复 ${pk}（第 ${index} 行）`)
      seen.add(pk)
      if (spec.primaryKey.includes('id')) {
        const id = asString(row.id)
        if (id === null || !UUID_RE.test(id)) {
          fail(`${spec.name} 第 ${index} 行：id 不是小写 UUID：${String(row.id)}`)
        }
      }
    }
    if (spec.primaryKey.length === 1 && spec.primaryKey[0] === 'id') {
      byId[spec.name] = new Map(rows.map((row) => [String(row.id), row]))
    } else if (spec.name === 'sys_user_role') {
      byId[spec.name] = new Map(
        rows.map((row) => [`${String(row.user_id)}|${String(row.role_id)}`, row]),
      )
    } else if (spec.name === 'sys_role_menu') {
      byId[spec.name] = new Map(
        rows.map((row) => [`${String(row.role_id)}|${String(row.menu_id)}`, row]),
      )
    } else if (spec.name === 'sys_role_dept') {
      byId[spec.name] = new Map(
        rows.map((row) => [`${String(row.role_id)}|${String(row.dept_id)}`, row]),
      )
    }
  }

  function uniqueNatural(table: string, columns: string[]): void {
    const rows = tables[table] ?? []
    const seen = new Set<string>()
    for (const [index, row] of rows.entries()) {
      const key = columns.map((col) => String(row[col])).join('|')
      if (seen.has(key))
        fail(`${table}: 自然键 (${columns.join(', ')}) 重复：${key}（第 ${index} 行）`)
      seen.add(key)
    }
  }
  uniqueNatural('sys_user', ['user_name'])
  uniqueNatural('sys_dept', ['dept_code'])
  uniqueNatural('sys_post', ['post_code'])
  uniqueNatural('sys_employee', ['employee_no'])
  uniqueNatural('sys_employee', ['user_id'])
  uniqueNatural('sys_device', ['device_name'])
  uniqueNatural('sys_device', ['device_id'])
  uniqueNatural('sys_user_device', ['user_id', 'device_id'])
  uniqueNatural('sys_user_preference', ['user_id'])
  uniqueNatural('sys_role', ['realm', 'role_name'])
  uniqueNatural('app_demo', ['demo_string'])
  uniqueNatural('app_demo', ['demo_phone_number'])
  uniqueNatural('app_monitor_user', ['visitor_id'])
  void declaredFiles

  const depts = byId.sys_dept ?? new Map<string, Row>()
  const posts = byId.sys_post ?? new Map<string, Row>()
  const roles = byId.sys_role ?? new Map<string, Row>()
  const users = byId.sys_user ?? new Map<string, Row>()
  const employees = byId.sys_employee ?? new Map<string, Row>()
  const devices = byId.sys_device ?? new Map<string, Row>()
  const devicesByNatural = new Map((tables.sys_device ?? []).map((d) => [String(d.device_id), d]))
  const usersByName = new Map((tables.sys_user ?? []).map((u) => [String(u.user_name), u]))
  const allRoleIds = new Set([...roles.keys(), ...Object.values(BUILTIN_ROLE_IDS)])
  const allMenuIds = refs.menuIds

  // base seed 引用对账
  for (const [key, id] of Object.entries(SEED_MENU_IDS)) {
    if (!refs.menuIds.has(id)) fail(`catalog.SEED_MENU_IDS.${key}=${id} 不在 base seed sys_menu 里`)
    if (refs.menuNameById.get(id) === undefined) fail(`catalog.SEED_MENU_IDS.${key} 无对应菜单`)
  }
  for (const [permission, id] of Object.entries(SEED_PERMISSION_IDS)) {
    if (!refs.menuIds.has(id))
      fail(`catalog.SEED_PERMISSION_IDS['${permission}']=${id} 不在 base seed sys_menu 里`)
    if (refs.permissionToId.get(permission) !== id) {
      fail(
        `catalog.SEED_PERMISSION_IDS['${permission}'] 与 base seed 不匹配（seed 里是 ${String(refs.permissionToId.get(permission))}）`,
      )
    }
  }
  for (const [name, id] of Object.entries(BUILTIN_ROLE_IDS)) {
    if (refs.roleIdByName.get(name) !== id) fail(`内置角色 ${name} 的 id 与 base seed 不一致`)
  }

  // -------------------------------------------------------------------------
  // 3. 组织 / 角色 / 人员 / 偏好
  // -------------------------------------------------------------------------
  const deptParents = new Map<string, string | null>()
  for (const dept of tables.sys_dept ?? []) {
    const id = String(dept.id)
    const parent = dept.parent_id === null ? null : String(dept.parent_id)
    deptParents.set(id, parent)
    if (parent !== null && !depts.has(parent)) fail(`sys_dept ${dept.dept_code}: parent_id 悬空`)
    if (parent === id) fail(`sys_dept ${dept.dept_code}: 自引用`)
    if (!['enabled', 'disabled'].includes(String(dept.status)))
      fail(`sys_dept ${dept.dept_code}: 非法 status`)
    if (!/^DEMO-[A-Z0-9-]+$/.test(String(dept.dept_code)))
      fail(`sys_dept: dept_code 必须是 DEMO-*：${String(dept.dept_code)}`)
    if (!String(dept.email).endsWith('@demo.example.com'))
      fail(`sys_dept ${dept.dept_code}: email 必须是 @demo.example.com`)
    if (dept.email !== null && !/^[a-z0-9.-]+@demo\.example\.com$/.test(String(dept.email)))
      fail(`sys_dept ${dept.dept_code}: email 形态异常`)
    const created = isoMs(dept.created_at)
    const updated = isoMs(dept.updated_at)
    if (created === null || updated === null) fail(`sys_dept ${dept.dept_code}: 时间不是 ISO`)
    else if (updated < created) fail(`sys_dept ${dept.dept_code}: updated_at < created_at`)
  }
  // 树：无环、单根
  const roots: string[] = []
  for (const id of deptParents.keys()) {
    if (deptParents.get(id) === null) roots.push(id)
    const seen = new Set<string>()
    let cur: string | null | undefined = id
    while (cur !== null && cur !== undefined) {
      if (seen.has(cur)) {
        fail(`sys_dept 存在环：${cur}`)
        break
      }
      seen.add(cur)
      cur = deptParents.get(cur)
    }
  }
  if (roots.length !== 1) fail(`sys_dept 应单根，实际 ${roots.length}`)
  if (deptParents.size !== 17) fail(`sys_dept 期望 17 行，实际 ${deptParents.size}`)
  // 4 层：HQ → center → dept → (none) / LAB at depth 2; 深度至少 3（root=1）
  let maxDepth = 0
  for (const id of deptParents.keys()) {
    let depth = 1
    let cur = deptParents.get(id)
    while (cur !== null && cur !== undefined) {
      depth += 1
      cur = deptParents.get(cur)
    }
    maxDepth = Math.max(maxDepth, depth)
  }
  if (maxDepth < 3) fail(`sys_dept 树深 ${maxDepth} < 3`)

  const postCodes = new Set<string>()
  for (const post of tables.sys_post ?? []) {
    if (!/^DEMO-POST-[A-Z0-9-]+$/.test(String(post.post_code)))
      fail(`sys_post ${String(post.post_code)}: post_code 必须是 DEMO-POST-*`)
    if (!['enabled', 'disabled'].includes(String(post.status)))
      fail(`sys_post ${String(post.post_code)}: 非法 status`)
    if (postCodes.has(String(post.post_code)))
      fail(`sys_post: post_code 重复 ${String(post.post_code)}`)
    postCodes.add(String(post.post_code))
    if (isoMs(post.created_at) === null || isoMs(post.updated_at) === null)
      fail(`sys_post ${String(post.post_code)}: 时间非法`)
  }
  if ((tables.sys_post ?? []).length !== POST_SEEDS.length)
    fail(`sys_post 期望 ${POST_SEEDS.length} 行`)

  const demoRoleKeys = ROLE_SEEDS.map((role) => role.roleName)
  const demoRoleIds = new Set<string>()
  for (const role of tables.sys_role ?? []) {
    const id = String(role.id)
    demoRoleIds.add(id)
    if (role.realm !== 'admin') fail(`demo 角色 ${String(role.role_name)} 必须 realm=admin`)
    if (!demoRoleKeys.includes(String(role.role_name)))
      fail(`sys_role 出现未登记的 demo 角色 ${String(role.role_name)}`)
    if (![1, 2, 3, 4, 5, 6].includes(Number(role.data_scope)))
      fail(`sys_role ${String(role.role_name)}: data_scope 越界`)
    if (isoMs(role.created_at) === null || isoMs(role.updated_at) === null)
      fail(`sys_role ${String(role.role_name)}: 时间非法`)
  }
  if (demoRoleIds.size !== 3) fail(`demo sys_role 期望 3 行，实际 ${demoRoleIds.size}`)

  // role_menu / role_dept / user_role
  const grantsByRole = new Map<string, Set<string>>()
  const menuIdToRole = new Map<string, Set<string>>()
  const roleMenuRows = tables.sys_role_menu ?? []
  for (const row of roleMenuRows) {
    const roleId = String(row.role_id)
    const menuId = String(row.menu_id)
    if (!demoRoleIds.has(roleId)) fail(`sys_role_menu 引用了非 demo 角色 ${roleId}`)
    if (!allMenuIds.has(menuId))
      fail(`sys_role_menu 引用了目标库不存在的 base seed menu：${menuId}`)
    if (!grantsByRole.has(roleId)) grantsByRole.set(roleId, new Set())
    if (grantsByRole.get(roleId)?.has(menuId)) fail(`sys_role_menu 重复 pair ${roleId}|${menuId}`)
    grantsByRole.get(roleId)?.add(menuId)
    if (!menuIdToRole.has(menuId)) menuIdToRole.set(menuId, new Set())
    menuIdToRole.get(menuId)?.add(roleId)
    if (refs.hardGatedMenuIds.has(menuId)) {
      fail(
        `demo 角色被授予带 @HasRole 硬闸门的菜单 ${menuId}（${refs.menuNameById.get(menuId) ?? '?'}）`,
      )
    }
  }
  // 与 DEMO_ROLE_MENU_GRANTS 精确一致
  for (const role of ROLE_SEEDS) {
    const roleId = [...roles.entries()].find(([, row]) => row.role_name === role.roleName)?.[0]
    if (roleId === undefined) continue
    const expected = new Set<string>(
      (DEMO_ROLE_MENU_GRANTS[role.key] ?? []).map((grant) =>
        grant.startsWith('menu:')
          ? ((SEED_MENU_IDS as Record<string, string>)[grant.slice(5)] as string)
          : ((SEED_PERMISSION_IDS as Record<string, string>)[grant] as string),
      ),
    )
    const actual = grantsByRole.get(roleId) ?? new Set<string>()
    if (actual.size !== expected.size || [...expected].some((id) => !actual.has(id))) {
      fail(`sys_role_menu 与 DEMO_ROLE_MENU_GRANTS[${role.key}] 不一致`)
    }
    // 自定义角色不得拥有删除/角色/菜单/设置写权限
    for (const menuId of actual) {
      const name = refs.menuNameById.get(menuId) ?? ''
      const perm = [...refs.permissionToId.entries()].find(([, id]) => id === menuId)?.[0] ?? ''
      if (/(:delete|:deleteMany|:clear)$/.test(perm) && role.key !== 'auditor') {
        fail(`demo 角色 ${role.key} 不应有删除/清空权限：${perm || name}`)
      }
      if (/^(system:(role|menu):|app:setting:(create|update))/.test(perm)) {
        fail(`demo 角色 ${role.key} 不应有角色/菜单/设置写权限：${perm}`)
      }
    }
  }
  const roleDeptRows = tables.sys_role_dept ?? []
  const auditorRoleId = ROLE_SEEDS.find((r) => r.key === 'auditor')?.key
    ? [...roles.entries()].find(([, row]) => row.role_name === 'auditor')?.[0]
    : undefined
  for (const row of roleDeptRows) {
    if (String(row.role_id) !== auditorRoleId) fail('sys_role_dept 目前只应给 auditor 角色')
    if (!depts.has(String(row.dept_id)))
      fail(`sys_role_dept 引用了不存在的部门 ${String(row.dept_id)}`)
  }
  if (auditorRoleId !== undefined) {
    const actual = new Set(
      roleDeptRows.filter((r) => String(r.role_id) === auditorRoleId).map((r) => String(r.dept_id)),
    )
    const expected = new Set(
      DEMO_ROLE_DEPTS.auditor?.map(
        (key) => [...depts.entries()].find(([, d]) => d.dept_code === `DEMO-${key}`)?.[0],
      ),
    )
    if (
      actual.size !== expected.size ||
      [...expected].some((id) => id === undefined || !actual.has(id))
    ) {
      fail('sys_role_dept 与 DEMO_ROLE_DEPTS.auditor 不一致')
    }
  }

  const userRoleRows = tables.sys_user_role ?? []
  const rolesByUser = new Map<string, Set<string>>()
  for (const row of userRoleRows) {
    const userId = String(row.user_id)
    const roleId = String(row.role_id)
    if (!users.has(userId)) fail(`sys_user_role 引用未知用户 ${userId}`)
    if (!allRoleIds.has(roleId)) fail(`sys_user_role 引用未知角色 ${roleId}`)
    if (!rolesByUser.has(userId)) rolesByUser.set(userId, new Set())
    rolesByUser.get(userId)?.add(roleId)
  }
  if (userRoleRows.length !== 26) fail(`sys_user_role 期望 26 行，实际 ${userRoleRows.length}`)
  if ((tables.sys_user ?? []).length !== PEOPLE.length)
    fail(`sys_user 期望 ${PEOPLE.length} 行，实际 ${(tables.sys_user ?? []).length}`)

  let adminUsers = 0
  let appUsers = 0
  for (const person of PEOPLE) {
    const row = [...users.values()].find((u) => u.user_name === person.userName)
    if (row === undefined) {
      fail(`缺少演示用户 ${person.userName}`)
      continue
    }
    const id = String(row.id)
    if (row.realm !== person.realm) fail(`sys_user ${person.userName}: realm 不一致`)
    if (person.realm === 'admin') {
      adminUsers += 1
      if (row.dept_id === null || !depts.has(String(row.dept_id)))
        fail(`sys_user ${person.userName}: 缺少合法 dept_id`)
      if (row.status !== person.status) fail(`sys_user ${person.userName}: status 与目录定义不一致`)
      const emp = [...employees.values()].find((e) => e.user_id === id)
      if (emp === undefined) fail(`admin 用户 ${person.userName} 缺 sys_employee 行`)
      else if (emp.dept_id !== row.dept_id)
        fail(`sys_employee ${String(emp.employee_no)}: dept_id 与用户部门不一致`)
      if (!postCodes.has(String((emp ?? {}).post_id ?? '')) && Object.keys(posts).length > 0) {
        // post_id 是 uuid；校验它指向的 post 存在
        const empPost = emp === undefined ? undefined : posts.get(String(emp.post_id))
        if (empPost === undefined) fail(`sys_employee ${String(emp?.employee_no)}: post_id 悬空`)
      }
    } else {
      appUsers += 1
      if (row.dept_id !== null) fail(`app 用户 ${person.userName}: dept_id 应为 null`)
      if ([...employees.values()].some((e) => e.user_id === id))
        fail(`app 用户 ${person.userName}: 不应有职工行`)
      if (!/^demo\.app\./.test(String(row.user_name)))
        fail(`app 用户 ${person.userName}: user_name 应以 demo.app. 开头`)
    }
    if (!/^demo\./.test(String(row.user_name)))
      fail(`sys_user ${String(row.user_name)}: user_name 应以 demo. 开头`)
    if (!(Number(row.age) > 0)) fail(`sys_user ${person.userName}: age 必须 > 0`)
    if (![0, 1, 2, 9].includes(Number(row.gender))) fail(`sys_user ${person.userName}: gender 非法`)
    if (!['switchable', 'combinable'].includes(String(row.role_mode)))
      fail(`sys_user ${person.userName}: role_mode 非法`)
    if (!String(row.description).includes('无登录凭证'))
      fail(`sys_user ${person.userName}: description 应标明「无登录凭证」`)
    if (row.avatar !== null) fail(`sys_user ${person.userName}: avatar 应为 null（不外链）`)
    if (row.mfa_setup !== false)
      fail(`sys_user ${person.userName}: mfa_setup 必须 false（无 MFA 行）`)
    if (isoMs(row.created_at) === null || isoMs(row.updated_at) === null)
      fail(`sys_user ${person.userName}: 时间非法`)
    else if (Date.parse(String(row.updated_at)) < Date.parse(String(row.created_at)))
      fail(`sys_user ${person.userName}: updated_at < created_at`)
    // current_role ∈ 该用户 roles
    const assigned = rolesByUser.get(id) ?? new Set<string>()
    if (assigned.size === 0) fail(`sys_user ${person.userName}: 没有任何 sys_user_role`)
    if (row.current_role_id === null || !assigned.has(String(row.current_role_id))) {
      fail(`sys_user ${person.userName}: current_role_id 不在其角色集合内`)
    }
    if (
      person.realm === 'admin' &&
      ![...assigned].some(
        (rid) =>
          demoRoleIds.has(rid) ||
          rid === BUILTIN_ROLE_IDS.admin ||
          rid === BUILTIN_ROLE_IDS.developer ||
          rid === BUILTIN_ROLE_IDS.visitor,
      )
    ) {
      fail(`sys_user ${person.userName}: admin 用户的角色不在允许集合`)
    }
    if (person.realm === 'app' && !assigned.has(BUILTIN_ROLE_IDS['app-user'])) {
      fail(`app 用户 ${person.userName}: 必须绑定 app-user 内置角色`)
    }
    if (person.roleMode === 'combinable' && assigned.size < 2) {
      fail(`combinable 用户 ${person.userName}: 角色数应 ≥ 2`)
    }
    if (person.key === 'wen.shuyan' && row.status !== false) fail('温书言必须 disabled')
    if (person.key === 'fang.yian' && row.status !== true)
      fail('方以安应为 active 状态（仅试用期）')
  }
  if (adminUsers !== 19 || appUsers !== 2)
    fail(`人员分布期望 19 admin + 2 app，实际 ${adminUsers} + ${appUsers}`)
  const employeeRows = tables.sys_employee ?? []
  if (employeeRows.length !== 19) fail(`sys_employee 期望 19 行，实际 ${employeeRows.length}`)
  const employeeStatuses = new Set(employeeRows.map((e) => String(e.status)))
  if (
    !employeeStatuses.has('probation') ||
    !employeeStatuses.has('resigned') ||
    !employeeStatuses.has('active')
  ) {
    fail('sys_employee 应覆盖 active / probation / resigned 三种状态')
  }
  for (const emp of employeeRows) {
    if (!depts.has(String(emp.dept_id)))
      fail(`sys_employee ${String(emp.employee_no)}: dept_id 悬空`)
    if (!posts.has(String(emp.post_id)))
      fail(`sys_employee ${String(emp.employee_no)}: post_id 悬空`)
    if (!users.has(String(emp.user_id)))
      fail(`sys_employee ${String(emp.employee_no)}: user_id 悬空`)
    if (!/^DEMO-EMP-\d{4}$/.test(String(emp.employee_no)))
      fail(`sys_employee: employee_no 形态异常 ${String(emp.employee_no)}`)
    if (typeof emp.employee_name !== 'string' || emp.employee_name.length < 2)
      fail(`sys_employee ${String(emp.employee_no)}: employee_name 异常`)
    const entry = isoMs(emp.entry_date)
    if (entry === null || entry > anchorMs!)
      fail(`sys_employee ${String(emp.employee_no)}: entry_date 非法或晚于锚点`)
    if (isoMs(emp.created_at) === null || isoMs(emp.updated_at) === null)
      fail(`sys_employee ${String(emp.employee_no)}: 时间非法`)
    else if (Date.parse(String(emp.updated_at)) < Date.parse(String(emp.created_at)))
      fail(`sys_employee ${String(emp.employee_no)}: updated_at < created_at`)
  }

  // 偏好：每个演示用户一行、枚举合法
  const prefs = tables.sys_user_preference ?? []
  if (prefs.length !== PEOPLE.length)
    fail(`sys_user_preference 期望 ${PEOPLE.length} 行，实际 ${prefs.length}`)
  for (const pref of prefs) {
    if (!users.has(String(pref.user_id)))
      fail(`sys_user_preference: user_id 悬空 ${String(pref.user_id)}`)
    if (!FONT_SIZES.has(Number(pref.font_size)))
      fail(`sys_user_preference: font_size 非法 ${String(pref.font_size)}`)
    if (typeof pref.dark !== 'boolean' || typeof pref.reduced_motion !== 'boolean')
      fail('sys_user_preference: 布尔列类型非法')
    if (!COLOR_MODES.has(String(pref.color_mode)))
      fail(`sys_user_preference: color_mode 非法 ${String(pref.color_mode)}`)
    if (pref.cvd !== null && !CVD_MODES.has(String(pref.cvd)))
      fail(`sys_user_preference: cvd 非法 ${String(pref.cvd)}`)
    if (!LAYOUT_MODES.has(String(pref.layout_mode)))
      fail(`sys_user_preference: layout_mode 非法 ${String(pref.layout_mode)}`)
    if (!['zh_CN', 'en_US'].includes(String(pref.locale)))
      fail(`sys_user_preference: locale 非法 ${String(pref.locale)}`)
    if (!isObj(pref.layout)) fail('sys_user_preference: layout 必须是对象（jsonb）')
  }

  // -------------------------------------------------------------------------
  // 4. 设备 & 用户设备绑定
  // -------------------------------------------------------------------------
  if ((tables.sys_device ?? []).length !== DEVICE_SEEDS.length)
    fail(`sys_device 期望 ${DEVICE_SEEDS.length} 行`)
  const citySet = new Set<string>()
  for (const device of tables.sys_device ?? []) {
    const name = String(device.device_name)
    if (!/^demo-/.test(name)) fail(`sys_device ${name}: device_name 应以 demo- 开头`)
    if (!DEVICE_ID_RE.test(String(device.device_id)))
      fail(`sys_device ${name}: device_id 不满足 ^d1_[0-9a-f]{32}$`)
    if (device.device_name === device.device_id) fail(`sys_device ${name}: name 与 id 不应相同`)
    if (!isObj(device.device_info)) fail(`sys_device ${name}: device_info 必须是对象`)
    else {
      for (const key of ['browser', 'os', 'type', 'platform', 'netType', 'isp']) {
        if (typeof device.device_info[key] !== 'string')
          fail(`sys_device ${name}: device_info.${key} 缺失`)
      }
    }
    if (!isObj(device.location_info)) fail(`sys_device ${name}: location_info 必须是对象`)
    else {
      const loc = device.location_info
      for (const key of ['country', 'region', 'city']) {
        if (typeof loc[key] !== 'string') fail(`sys_device ${name}: location_info.${key} 缺失`)
      }
      const anyCity = Object.values(CITY_META).some(
        (meta) => meta.country === loc.country && meta.city === loc.city,
      )
      if (!anyCity) fail(`sys_device ${name}: location_info 不在城市表`)
      citySet.add(`${String(loc.country)}|${String(loc.city)}`)
    }
    if (!Array.isArray(device.location_history) || device.location_history.length === 0) {
      fail(`sys_device ${name}: location_history 必须是非空数组`)
    } else if (device.location_history.length > 5)
      fail(`sys_device ${name}: location_history 超过 5 条（上限 5）`)
    if (!isStringArray(device.ip_history) || device.ip_history.length === 0)
      fail(`sys_device ${name}: ip_history 必须是非空 text[]`)
    if (device.ip !== null && !DOC_IP_RE.test(String(device.ip)))
      fail(`sys_device ${name}: ip 不在文档地址段 ${String(device.ip)}`)
    for (const ip of isStringArray(device.ip_history) ? device.ip_history : []) {
      if (!DOC_IP_RE.test(String(ip)))
        fail(`sys_device ${name}: ip_history 出现非文档 IP ${String(ip)}`)
    }
    const risk = asNumber(device.risk_score)
    if (risk === null || risk < 0 || risk > 100 || !Number.isInteger(risk))
      fail(`sys_device ${name}: risk_score 越界`)
    if (
      typeof device.active !== 'boolean' ||
      typeof device.locked !== 'boolean' ||
      typeof device.banned !== 'boolean'
    )
      fail(`sys_device ${name}: active/locked/banned 必须布尔`)
    if (device.active === true && device.stale === true)
      fail(`sys_device ${name}: active=true 时 stale 不应为 true`)
    if (device.active === true && (device.locked === true || device.banned === true))
      fail(`sys_device ${name}: 被锁/封禁设备不应 active=true`)
    if (device.locked === true && device.banned === true)
      fail(`sys_device ${name}: 不应同时 locked 与 banned`)
    const created = isoMs(device.created_at)
    const updated = isoMs(device.updated_at)
    const lastActive = Array.isArray(device.location_history)
      ? Math.max(...device.location_history.map((h) => Number((h as Row).timestamp)))
      : null
    if (created === null || updated === null) fail(`sys_device ${name}: created/updated 时间非法`)
    else if (updated < created) fail(`sys_device ${name}: updated_at < created_at`)
    if (lastActive === null || !Number.isFinite(lastActive))
      fail(`sys_device ${name}: location_history.timestamp 非法`)
    else if (created !== null && lastActive < created)
      fail(`sys_device ${name}: location_history 早于创建时间`)
    if (lastActive !== null && lastActive > anchorMs!)
      fail(`sys_device ${name}: location_history 晚于锚点`)
    if (lastActive !== null && updated !== null && updated < lastActive)
      fail(`sys_device ${name}: updated_at < 最近活跃`)
    if (device.sr_width !== null && device.sr_height !== null) {
      if (Number(device.sr_width) <= 0 || Number(device.sr_height) <= 0)
        fail(`sys_device ${name}: 分辨率非法`)
    }
    if (
      device.geo_longitude !== null &&
      (Number(device.geo_longitude) < -180 || Number(device.geo_longitude) > 180)
    )
      fail(`sys_device ${name}: 经度越界`)
    if (
      device.geo_latitude !== null &&
      (Number(device.geo_latitude) < -90 || Number(device.geo_latitude) > 90)
    )
      fail(`sys_device ${name}: 纬度越界`)
    if (device.hardware_info !== null && !isObj(device.hardware_info))
      fail(`sys_device ${name}: hardware_info 必须是对象/null`)
    if (!Array.isArray(device.ip_history) || device.ip_history[0] !== device.ip)
      fail(`sys_device ${name}: ip_history[0] 应为当前 ip`)
  }
  if (citySet.size < 6) fail(`sys_device 城市覆盖不足：${citySet.size}`)
  const deviceState = {
    active: (tables.sys_device ?? []).filter((d) => d.active === true).length,
    locked: (tables.sys_device ?? []).filter((d) => d.locked === true).length,
    banned: (tables.sys_device ?? []).filter((d) => d.banned === true).length,
    private: (tables.sys_device ?? []).filter((d) => d.private === true).length,
    stale: (tables.sys_device ?? []).filter((d) => d.stale === true).length,
  }
  if (
    deviceState.locked < 1 ||
    deviceState.banned < 1 ||
    deviceState.private < 1 ||
    deviceState.stale < 1
  ) {
    fail('sys_device 应覆盖 locked / banned / private / stale 状态')
  }
  if (deviceState.active < 15) fail('sys_device 在线设备过少')

  // 用户设备绑定
  const userDeviceRows = tables.sys_user_device ?? []
  if (userDeviceRows.length !== 22)
    fail(`sys_user_device 期望 22 行，实际 ${userDeviceRows.length}`)
  const boundByUser = new Map<string, Set<string>>()
  for (const link of userDeviceRows) {
    if (!users.has(String(link.user_id)))
      fail(`sys_user_device: user_id 悬空 ${String(link.user_id)}`)
    if (!devicesByNatural.has(String(link.device_id)))
      fail(`sys_user_device: device_id 悬空 ${String(link.device_id)}`)
    const device = devicesByNatural.get(String(link.device_id))
    if (device !== undefined && link.device_name !== device.device_name)
      fail('sys_user_device.device_name 与 sys_device 不一致')
    if (link.link !== true) fail('sys_user_device.link 应为 true')
    if (typeof link.trusted !== 'boolean' || typeof link.locked !== 'boolean')
      fail('sys_user_device: trusted/locked 必须布尔')
    if (link.trusted === true && link.trusted_expired_at === null)
      fail('sys_user_device: trusted=true 应有 trusted_expired_at')
    if (link.trusted === false && link.trusted_expired_at !== null)
      fail('sys_user_device: trusted=false 时 trusted_expired_at 应为 null')
    if (link.trusted_expired_at !== null && isoMs(link.trusted_expired_at) === null)
      fail('sys_user_device: trusted_expired_at 时间非法')
    if (
      isoMs(link.last_active_at) === null ||
      isoMs(link.created_at) === null ||
      isoMs(link.updated_at) === null
    )
      fail('sys_user_device: 时间非法')
    else if (Date.parse(String(link.updated_at)) < Date.parse(String(link.created_at)))
      fail('sys_user_device: updated_at < created_at')
    if (device !== undefined && link.last_active_at !== null) {
      const lastActiveMs = Date.parse(String(link.last_active_at))
      const hist = (device.location_history as Row[] | undefined) ?? []
      const deviceLast = Math.max(...hist.map((h) => Number(h.timestamp)))
      if (Math.abs(lastActiveMs - deviceLast) > 90_000)
        fail('sys_user_device.last_active_at 与设备最近活跃不一致')
    }
    if (!boundByUser.has(String(link.user_id))) boundByUser.set(String(link.user_id), new Set())
    boundByUser.get(String(link.user_id))?.add(String(link.device_id))
  }
  for (const person of PEOPLE) {
    if (
      !boundByUser.has(String([...users.values()].find((u) => u.user_name === person.userName)?.id))
    ) {
      fail(`用户 ${person.userName} 没有任何设备绑定`)
    }
  }
  // 锁定设备 → 绑定 locked=true；未信任示例
  for (const link of userDeviceRows) {
    const device = devicesByNatural.get(String(link.device_id))
    if (device?.locked === true && link.locked !== true)
      fail(`被锁设备 ${String(device.device_name)} 的 user_device.locked 应为 true`)
  }
  if (!userDeviceRows.some((l) => l.trusted === false))
    fail('sys_user_device 应包含 trusted=false 的新设备')
  if (
    !userDeviceRows.some(
      (l) =>
        l.trusted === true &&
        l.trusted_expired_at !== null &&
        Date.parse(String(l.trusted_expired_at)) < anchorMs!,
    )
  ) {
    fail('sys_user_device 应包含已过期的受信设备')
  }

  // -------------------------------------------------------------------------
  // 5. 登录日志
  // -------------------------------------------------------------------------
  const authRows = tables.sys_log_auth ?? []
  const authUserIds = new Set<string>()
  const authDays = new Set<string>()
  const authTypes = new Set<string>()
  const authClients = new Set<string>()
  const authRealms = new Set<string>()
  const authMsgs = new Set<string>()
  let authSuccess = 0
  let authFailure = 0
  let authWeekend = 0
  let authNight = 0
  let authBusiness = 0
  let authOld = 0
  const authClientRealm: Record<string, string> = {
    'admin-web': 'admin',
    'admin-desktop': 'admin',
    'admin-mobile': 'admin',
    miniapp: 'app',
    'mobile-app': 'app',
  }
  for (const [index, row] of authRows.entries()) {
    const at = isoMs(row.authenticated_at)
    if (at === null) {
      fail(`sys_log_auth 第 ${index} 行: authenticated_at 非法`)
      continue
    }
    if (at > anchorMs!) fail(`sys_log_auth 第 ${index} 行: 时间晚于锚点`)
    if (at < anchorMs! - 100 * 86_400_000) fail(`sys_log_auth 第 ${index} 行: 超出 90 天窗口`)
    if (authRows.length > 0 && authMsgs.size >= 0) {
      // 记录在下方统一统计
    }
    const parts = beijingParts(new Date(at))
    authDays.add(parts.dateKey)
    if (parts.weekday === 0 || parts.weekday === 6) authWeekend += 1
    if (parts.hour < 6) authNight += 1
    if (parts.hour >= 8 && parts.hour <= 20) authBusiness += 1
    if (at < anchorMs! - 30 * 86_400_000) authOld += 1
    const type = String(row.type)
    const clientType = String(row.client_type)
    const realm = String(row.realm)
    if (!AUTH_TYPES.has(type)) fail(`sys_log_auth: type 非法 ${type}`)
    if (!AUTH_CLIENT_TYPES.has(clientType)) fail(`sys_log_auth: client_type 非法 ${clientType}`)
    if (!['admin', 'app'].includes(realm)) fail(`sys_log_auth: realm 非法 ${realm}`)
    if (authClientRealm[clientType] !== realm)
      fail(`sys_log_auth: client_type=${clientType} 与 realm=${realm} 不匹配`)
    authTypes.add(type)
    authClients.add(clientType)
    authRealms.add(realm)
    authMsgs.add(String(row.msg))
    const success = row.success === true
    if (typeof row.success !== 'boolean') fail('sys_log_auth: success 必须布尔')
    if (success) authSuccess += 1
    else authFailure += 1
    const userId = row.user_id === null ? null : String(row.user_id)
    const userName = row.user_name === null ? null : String(row.user_name)
    if (success && userId === null) fail(`sys_log_auth 第 ${index} 行: 成功登录必须解析 user_id`)
    if (success && String(row.msg) !== '成功')
      fail(`sys_log_auth 第 ${index} 行: 成功登录 msg 必须为「成功」`)
    if (!success && String(row.msg) === '成功')
      fail(`sys_log_auth 第 ${index} 行: 失败登录 msg 不能是「成功」`)
    if ((userId === null) !== (userName === null))
      fail(`sys_log_auth 第 ${index} 行: user_id/user_name 应同时为 null 或同时有值`)
    if (userId !== null) {
      const user = users.get(userId)
      if (user === undefined) fail(`sys_log_auth 第 ${index} 行: user_id 悬空 ${userId}`)
      else {
        if (user.user_name !== userName) fail(`sys_log_auth 第 ${index} 行: user_name 与用户不一致`)
        if (user.realm !== realm)
          fail(`sys_log_auth 第 ${index} 行: 用户 realm 与日志 realm 不一致`)
        authUserIds.add(userId)
      }
    }
    if (row.device_id !== null) {
      if (!devicesByNatural.has(String(row.device_id)))
        fail(`sys_log_auth 第 ${index} 行: device_id 未知 ${String(row.device_id)}`)
      else {
        const deviceUser = PERSON_BY_DEVICE.get(String(row.device_id))
        if (userId !== null) {
          const expected = PERSON_BY_DEVICE.get(String(row.device_id))
          if (expected !== undefined && expected !== userName) {
            fail(
              `sys_log_auth 第 ${index} 行: device_id=${String(row.device_id)} 属于 ${expected}，却记在 ${String(userName)} 名下`,
            )
          }
        }
        void deviceUser
      }
    }
    const ip = row.ip === null ? null : String(row.ip)
    if (ip === null || !DOC_IP_RE.test(ip))
      fail(`sys_log_auth 第 ${index} 行: ip 不在文档地址段 ${String(row.ip)}`)
    const identifier = String(row.identifier)
    if (realm === 'app') {
      if (
        !APP_DIGEST_RE.test(identifier) &&
        !APP_OTP_RE.test(identifier) &&
        !/^app-otp:[0-9a-f]+$/.test(identifier)
      ) {
        fail(
          `sys_log_auth 第 ${index} 行: app realm identifier 必须是摘要/OTP 摘要形态：${identifier}`,
        )
      }
    } else {
      const allowed =
        /^demo\.[a-z.]+$/.test(identifier) ||
        /^[a-z0-9.]+@demo\.example\.com$/.test(identifier) ||
        /^1380000\d{4}$/.test(identifier) ||
        /^qr:[a-z0-9_:-]+$/.test(identifier) ||
        /^(bailu|gunian)-demo$/.test(identifier) ||
        /^otp:/.test(identifier)
      if (!allowed)
        fail(`sys_log_auth 第 ${index} 行: admin realm identifier 形态异常 ${identifier}`)
    }
    if (row.location === null || row.os === null || row.browser === null)
      fail(`sys_log_auth 第 ${index} 行: location/os/browser 不应为 null`)
  }
  if (authRows.length < 120 || authRows.length > 220)
    fail(`sys_log_auth 行数 ${authRows.length} 不在 120–220`)
  if (authSuccess === 0 || authFailure < 8) fail('sys_log_auth 成功/失败覆盖不足')
  if (authFailure / Math.max(1, authRows.length) < 0.08 || authFailure / authRows.length > 0.35) {
    fail(`sys_log_auth 失败占比异常：${authFailure}/${authRows.length}`)
  }
  for (const client of ['admin-web', 'admin-desktop', 'miniapp', 'mobile-app']) {
    if (!authClients.has(client)) fail(`sys_log_auth 缺客户端类型 ${client}`)
  }
  if (!authRealms.has('admin') || !authRealms.has('app'))
    fail('sys_log_auth 应覆盖 admin/app 两个 realm')
  if (authTypes.size < 8) fail(`sys_log_auth type 覆盖不足：${authTypes.size}`)
  for (const required of [
    'opaque',
    'qrcode',
    'emailAddress',
    'phoneNumber',
    'wechat',
    'github',
    'gitee',
  ]) {
    if (!authTypes.has(required)) fail(`sys_log_auth 缺 type=${required}`)
  }
  for (const requiredMsg of [
    '用户名或密码错误',
    '账号被禁止登录',
    '账号已被锁定',
    '验证码已过期，需刷新',
    '登录二维码已过期，请刷新后重试',
    '第三方认证失败',
    '登录请求过于频繁或尝试次数过多，请稍后重试',
    '微信登录凭证无效或已过期，请重新登录',
  ]) {
    if (!authMsgs.has(requiredMsg)) fail(`sys_log_auth 缺失败文案「${requiredMsg}」`)
  }
  if (authUserIds.size !== PEOPLE.length)
    fail(`sys_log_auth 未覆盖全部 ${PEOPLE.length} 个演示用户（实际 ${authUserIds.size}）`)
  if (authDays.size < 35) fail(`sys_log_auth 日期覆盖不足：${authDays.size} 天`)
  if (authOld < 8) fail(`sys_log_auth 90 天历史回填不足：${authOld}`)
  if (authWeekend < 4) fail(`sys_log_auth 周末活动不足：${authWeekend}`)
  if (authNight < 4) fail(`sys_log_auth 凌晨时段不足：${authNight}`)
  if (authBusiness < 60) fail(`sys_log_auth 工作时段不足：${authBusiness}`)
  const recentAuth = authRows
    .map((r) => isoMs(r.authenticated_at))
    .filter((v): v is number => v !== null)
    .sort((a, b) => b - a)
  if (recentAuth.length === 0 || anchorMs! - (recentAuth[0] as number) > 86_400_000) {
    fail('sys_log_auth 最近 24 小时没有活动')
  }

  // -------------------------------------------------------------------------
  // 6. 操作日志
  // -------------------------------------------------------------------------
  const operateRows = tables.sys_log_operate ?? []
  const opActions = new Set<string>()
  const opOperations = new Set<string>()
  const opTitles = new Set<string>()
  const opActors = new Set<string>()
  let opSuccess = 0
  let opFailure = 0
  let opSnapshots = 0
  let opDeviceOps = 0
  for (const [index, row] of operateRows.entries()) {
    const at = isoMs(row.operated_at)
    if (at === null) {
      fail(`sys_log_operate 第 ${index} 行: operated_at 非法`)
      continue
    }
    if (at > anchorMs!) fail(`sys_log_operate 第 ${index} 行: 时间晚于锚点`)
    if (at < anchorMs! - 40 * 86_400_000)
      fail(`sys_log_operate 第 ${index} 行: 操作日志超出 40 天窗口`)
    if (typeof row.title !== 'string' || row.title.length === 0)
      fail(`sys_log_operate 第 ${index} 行: title 为空`)
    opTitles.add(String(row.title))
    const action = String(row.action_type)
    if (!OPERATE_ACTIONS.has(action))
      fail(`sys_log_operate 第 ${index} 行: action_type 非法 ${action}`)
    opActions.add(action)
    if (row.operation !== null && row.operation !== undefined) {
      if (!OPERATE_OPERATIONS.has(String(row.operation))) {
        fail(`sys_log_operate 第 ${index} 行: operation 非法 ${String(row.operation)}`)
      }
      opOperations.add(String(row.operation))
    }
    if (!OPERATE_METHODS.has(String(row.method)))
      fail(`sys_log_operate 第 ${index} 行: method 非法`)
    if (row.http_version !== '1.1') fail(`sys_log_operate 第 ${index} 行: http_version 应为 1.1`)
    if (typeof row.url !== 'string' || !row.url.startsWith('/w/v1/')) {
      fail(`sys_log_operate 第 ${index} 行: url 必须以 /w/v1/ 开头`)
    } else if (row.url.includes('?')) fail(`sys_log_operate 第 ${index} 行: url 不应带 query`)
    if (
      typeof row.invoking_method !== 'string' ||
      !/^[A-Za-z]+\.[A-Za-z]+$/.test(row.invoking_method)
    ) {
      fail(
        `sys_log_operate 第 ${index} 行: invoking_method 形态异常 ${String(row.invoking_method)}`,
      )
    }
    if (row.status_code !== 200)
      fail(`sys_log_operate 第 ${index} 行: status_code 应恒为 200（exception filter 语义）`)
    if (row.raw_request_data !== null || row.raw_response_data !== null)
      fail(`sys_log_operate 第 ${index} 行: raw_* 旁路列应为 null`)
    if (!isObj(row.request_data) || !isObj(row.response_data))
      fail(`sys_log_operate 第 ${index} 行: request/response_data 必须是 jsonb 对象`)
    if (typeof row.success !== 'boolean') fail(`sys_log_operate 第 ${index} 行: success 必须布尔`)
    const success = row.success === true
    if (success) opSuccess += 1
    else opFailure += 1
    const responseCode = Number((row.response_data as Row | undefined)?.code)
    if (success && responseCode !== 20000)
      fail(`sys_log_operate 第 ${index} 行: success=true 但 response.code=${responseCode}`)
    if (!success && responseCode === 20000)
      fail(`sys_log_operate 第 ${index} 行: success=false 但 response.code=20000`)
    const dur = asNumber(row.corresponding_ms)
    if (dur === null || dur <= 0 || dur > 10_000)
      fail(`sys_log_operate 第 ${index} 行: corresponding_ms 异常 ${String(row.corresponding_ms)}`)
    const userId = row.user_id === null ? null : String(row.user_id)
    if (userId === null) fail(`sys_log_operate 第 ${index} 行: 所有操作日志都应有操作者`)
    else {
      const user = users.get(userId)
      if (user === undefined) fail(`sys_log_operate 第 ${index} 行: user_id 悬空 ${userId}`)
      else if (user.user_name !== row.user_name)
        fail(`sys_log_operate 第 ${index} 行: user_name 与用户不一致`)
      opActors.add(userId)
    }
    if (row.device_id !== null && !devicesByNatural.has(String(row.device_id))) {
      fail(`sys_log_operate 第 ${index} 行: device_id 未知 ${String(row.device_id)}`)
    }
    const opIp = String(row.ip)
    if (!DOC_IP_RE.test(opIp)) fail(`sys_log_operate 第 ${index} 行: ip 不在文档地址段 ${opIp}`)
    if (row.snapshot_before !== null || row.snapshot_after !== null) {
      if (row.snapshot_before !== null && !isObj(row.snapshot_before))
        fail('sys_log_operate: snapshot_before 必须是对象/null')
      if (row.snapshot_after !== null && !isObj(row.snapshot_after))
        fail('sys_log_operate: snapshot_after 必须是对象/null')
      opSnapshots += 1
    }
    if (
      row.operation === 'device.lock' ||
      row.operation === 'device.unlock' ||
      row.operation === 'device.ban' ||
      row.operation === 'device.unban'
    ) {
      opDeviceOps += 1
      if (success && (row.snapshot_before === null || row.snapshot_after === null)) {
        fail(`sys_log_operate 第 ${index} 行: 成功的设备操作应有 before/after 快照`)
      }
    }
    if (row.action_type === 'AUTH' && row.title !== 'OPAQUE 认证')
      fail(`sys_log_operate 第 ${index} 行: AUTH 的 title 应为「OPAQUE 认证」`)
    if (row.title === '应用缓存' && row.action_type !== 'CLEAR')
      fail('应用缓存清空的 action_type 应为 CLEAR')
    if (row.title === '应用设置' && row.action_type !== 'REFRESH')
      fail('应用设置刷新的 action_type 应为 REFRESH')
    if (row.title === '登录/注册日志' && row.action_type !== 'DELETE_MANY')
      fail('登录/注册日志清理的 action_type 应为 DELETE_MANY')
  }
  if (operateRows.length < 70 || operateRows.length > 160)
    fail(`sys_log_operate 行数 ${operateRows.length} 不在 70–160`)
  for (const operation of OPERATE_OPERATIONS) {
    if (!opOperations.has(operation)) fail(`sys_log_operate 缺 operation=${operation}`)
  }
  for (const action of ['CREATE', 'UPDATE', 'DELETE', 'DELETE_MANY', 'CLEAR', 'REFRESH', 'AUTH']) {
    if (!opActions.has(action)) fail(`sys_log_operate 缺 action_type=${action}`)
  }
  for (const title of [
    '用户',
    '角色',
    '部门',
    '岗位',
    '职工',
    '设备',
    '应用设置',
    '应用缓存',
    '用户监控',
    'OPAQUE 认证',
    '解锁',
    '软删除',
    '登录/注册日志',
  ]) {
    if (!opTitles.has(title)) fail(`sys_log_operate 缺 title=${title}`)
  }
  if (opFailure < 5) fail(`sys_log_operate 失败样例不足：${opFailure}`)
  if (opSuccess < 50) fail(`sys_log_operate 成功样例不足：${opSuccess}`)
  if (opActors.size < 10) fail(`sys_log_operate 操作者覆盖不足：${opActors.size}`)
  if (opSnapshots < 8) fail(`sys_log_operate 快照样例不足：${opSnapshots}`)
  if (opDeviceOps !== 7)
    fail(`sys_log_operate 设备安全操作期望 7 条（lock×3/unlock/ban×2/unban），实际 ${opDeviceOps}`)

  // -------------------------------------------------------------------------
  // 7. 在线用户
  // -------------------------------------------------------------------------
  const monitorRows = tables.app_monitor_user ?? []
  let monitorOnline = 0
  let monitorAnon = 0
  const monitorUserIds = new Set<string>()
  for (const [index, row] of monitorRows.entries()) {
    if (!VISITOR_ID_RE.test(String(row.visitor_id)))
      fail(`app_monitor_user 第 ${index} 行: visitor_id 必须是 32hex`)
    const userId = row.user_id === null ? null : String(row.user_id)
    if (row.auth === true) {
      if (userId === null) fail(`app_monitor_user 第 ${index} 行: auth=true 必须 user_id`)
      else {
        if (!users.has(userId)) fail(`app_monitor_user 第 ${index} 行: user_id 悬空`)
        monitorUserIds.add(userId)
      }
    } else {
      if (userId !== null) fail(`app_monitor_user 第 ${index} 行: auth=false 时 user_id 应为 null`)
      monitorAnon += 1
    }
    if (row.device_id === null || !devicesByNatural.has(String(row.device_id)))
      fail(`app_monitor_user 第 ${index} 行: device_id 悬空`)
    if (
      !['current_router'].every(
        (key) => typeof row[key] === 'string' && (row[key] as string).startsWith('/'),
      )
    )
      fail(`app_monitor_user 第 ${index} 行: current_router 非法`)
    if (
      typeof row.focus !== 'boolean' ||
      typeof row.is_left !== 'boolean' ||
      typeof row.auth !== 'boolean'
    )
      fail('app_monitor_user: 布尔列类型非法')
    const first = isoMs(row.first_visit_at)
    const last = isoMs(row.last_active_at)
    if (first === null || last === null) fail(`app_monitor_user 第 ${index} 行: 时间非法`)
    else {
      if (first > last) fail(`app_monitor_user 第 ${index} 行: first_visit_at > last_active_at`)
      if (last > anchorMs!) fail(`app_monitor_user 第 ${index} 行: 晚于锚点`)
    }
    if (row.is_left === false) monitorOnline += 1
  }
  if (monitorRows.length !== 25) fail(`app_monitor_user 期望 25 行，实际 ${monitorRows.length}`)
  if (monitorAnon < 3) fail('app_monitor_user 匿名访客不足')
  if (monitorOnline < 15) fail('app_monitor_user 在线会话不足')
  if (monitorUserIds.size !== PEOPLE.length)
    fail(`app_monitor_user 未覆盖全部演示用户：${monitorUserIds.size}`)
  // 被强退的匿名行应为 is_left=true
  for (const label of ['anon:attacker', 'anon:history', 'anon:stale']) {
    const monitorId = [...monitorRows].find(
      (m) => String(m.visitor_id) === sha256Local(`visitor:${label}`),
    )
    if (monitorId !== undefined && monitorId.is_left !== true)
      fail(`app_monitor_user ${label} 应为 is_left=true`)
  }
  // 强制下线日志必须引用真实 monitor 行 id
  for (const row of operateRows.filter(
    (r) => r.operation === 'appMonitorUser.forceQuit' && r.success === true,
  )) {
    const url = String(row.url)
    const monitorId = url.split('/').pop() as string
    if (!monitorRows.some((m) => m.id === monitorId))
      fail(`forceQuit 日志引用不存在的 monitor 行 ${monitorId}`)
  }

  // -------------------------------------------------------------------------
  // 8. 异常日志
  // -------------------------------------------------------------------------
  const errorRows = tables.app_error ?? []
  if (errorRows.length !== 12) fail(`app_error 期望 12 行，实际 ${errorRows.length}`)
  const errorCodes = new Set<string>()
  for (const [index, row] of errorRows.entries()) {
    if (row.status_code !== 200)
      fail(`app_error 第 ${index} 行: status_code 应为 200（filter 语义）`)
    if (!ERROR_METHODS.has(String(row.method))) fail(`app_error 第 ${index} 行: method 非法`)
    if (!ERROR_ENVS.has(String(row.env))) fail(`app_error 第 ${index} 行: env 非法`)
    if (!isObj(row.headers) || !isObj(row.payload))
      fail(`app_error 第 ${index} 行: headers/payload 必须是对象`)
    if (row.raw_payload !== null) fail(`app_error 第 ${index} 行: raw_payload 应为 null（已脱敏）`)
    if (typeof row.stack !== 'string' || !row.stack.includes('\n    at '))
      fail(`app_error 第 ${index} 行: stack 形态异常`)
    if (/[A-Za-z]:\\\\|Users\\\\|\\\\walnut-admin/.test(String(row.stack)))
      fail(`app_error 第 ${index} 行: stack 不应含本机绝对路径`)
    if (typeof row.path !== 'string' || !row.path.startsWith('/w/v1/'))
      fail(`app_error 第 ${index} 行: path 非法`)
    if (typeof row.response_code !== 'string' || !/^\d{5}$/.test(row.response_code))
      fail(`app_error 第 ${index} 行: response_code 形态异常`)
    if (typeof row.response_msg !== 'string' || row.response_msg.length === 0)
      fail(`app_error 第 ${index} 行: response_msg 为空`)
    errorCodes.add(String(row.response_code))
    if (row.user_id !== null && !users.has(String(row.user_id)))
      fail(`app_error 第 ${index} 行: user_id 悬空`)
    const ip = String(row.ip)
    if (!DOC_IP_RE.test(ip)) fail(`app_error 第 ${index} 行: ip 不在文档地址段 ${ip}`)
    const created = isoMs(row.created_at)
    if (created === null || created > anchorMs!)
      fail(`app_error 第 ${index} 行: created_at 非法/晚于锚点`)
    const headers = isObj(row.headers) ? row.headers : {}
    if (String(headers.cookie) !== '[FILTERED]')
      fail(`app_error 第 ${index} 行: headers.cookie 应为 [FILTERED]`)
    if (String(headers['x-sign']) !== '[FILTERED]')
      fail(`app_error 第 ${index} 行: headers.x-sign 应为 [FILTERED]`)
    const body = (row.payload as Row).body as Row | undefined
    if (body !== undefined && typeof body === 'object' && body !== null) {
      for (const [key, value] of Object.entries(body)) {
        if (
          /pass(word)?|secret|token|code|finish/i.test(key) &&
          value !== '[MASKED]' &&
          key !== 'verifyCode'
        ) {
          fail(`app_error 第 ${index} 行: payload.body.${key} 未脱敏（${String(value)}）`)
        }
      }
    }
  }
  if (errorCodes.size < 6) fail(`app_error 响应码覆盖不足：${errorCodes.size}`)
  for (const required of ['50000', '40001', '40002', '40106', '40057']) {
    if (!errorCodes.has(required)) fail(`app_error 缺 response_code=${required}`)
  }

  // -------------------------------------------------------------------------
  // 9. app_demo 业务数据 + 数据权限可见性
  // -------------------------------------------------------------------------
  const demoRows = tables.app_demo ?? []
  if (demoRows.length !== DEMO_PROJECTS.length)
    fail(`app_demo 期望 ${DEMO_PROJECTS.length} 行，实际 ${demoRows.length}`)
  const demoStringSet = new Set<string>()
  for (const [index, row] of demoRows.entries()) {
    const id = String(row.id)
    const text = String(row.demo_string)
    if (!text.startsWith('【演示】'))
      fail(`app_demo 第 ${index} 行: demo_string 应以「【演示】」开头`)
    if (demoStringSet.has(text)) fail(`app_demo: demo_string 重复 ${text}`)
    demoStringSet.add(text)
    if (!/^1380000\d{4}$/.test(String(row.demo_phone_number)))
      fail(`app_demo 第 ${index} 行: 占位手机号形态异常`)
    if (
      !isStringArray(row.demo_string_array) ||
      row.demo_string_array.length < 1 ||
      row.demo_string_array.length > 3
    ) {
      fail(`app_demo 第 ${index} 行: demo_string_array 长度应为 1..3`)
    } else {
      if (new Set(row.demo_string_array).size !== row.demo_string_array.length)
        fail(`app_demo 第 ${index} 行: demo_string_array 元素应唯一`)
      if (!row.demo_string_array.includes('1'))
        fail(`app_demo 第 ${index} 行: demo_string_array 应含 '1'（DTO 约束）`)
      if (row.demo_string_array.includes('2'))
        fail(`app_demo 第 ${index} 行: demo_string_array 不应含 '2'（DTO 约束）`)
      for (const item of row.demo_string_array) {
        if (item !== item.toLowerCase())
          fail(`app_demo 第 ${index} 行: demo_string_array 元素应小写（DTO 约束）`)
      }
    }
    if (!Number.isInteger(row.demo_number)) fail(`app_demo 第 ${index} 行: demo_number 必须是整数`)
    if (
      !isNumberArray(row.demo_number_array) ||
      row.demo_number_array.length < 1 ||
      row.demo_number_array.length > 3
    ) {
      fail(`app_demo 第 ${index} 行: demo_number_array 长度应为 1..3`)
    } else {
      if (new Set(row.demo_number_array).size !== row.demo_number_array.length)
        fail(`app_demo 第 ${index} 行: demo_number_array 元素应唯一`)
      if (!row.demo_number_array.includes(-1))
        fail(`app_demo 第 ${index} 行: demo_number_array 应含 -1（DTO 约束）`)
      if (row.demo_number_array.includes(-2))
        fail(`app_demo 第 ${index} 行: demo_number_array 不应含 -2（DTO 约束）`)
    }
    if (typeof row.demo_boolean !== 'boolean')
      fail(`app_demo 第 ${index} 行: demo_boolean 必须布尔`)
    if (
      !Array.isArray(row.demo_boolean_array) ||
      row.demo_boolean_array.length < 1 ||
      row.demo_boolean_array.length > 3
    ) {
      fail(`app_demo 第 ${index} 行: demo_boolean_array 长度应为 1..3`)
    }
    if (isoMs(row.demo_date) === null) fail(`app_demo 第 ${index} 行: demo_date 非法`)
    if (
      !Array.isArray(row.demo_date_array) ||
      row.demo_date_array.length < 1 ||
      row.demo_date_array.length > 3
    ) {
      fail(`app_demo 第 ${index} 行: demo_date_array 长度应为 1..3`)
    } else {
      const dates = row.demo_date_array.map((item) => isoMs(item))
      if (dates.some((v) => v === null)) fail(`app_demo 第 ${index} 行: demo_date_array 含非法时间`)
      if (new Set(dates).size !== dates.length)
        fail(`app_demo 第 ${index} 行: demo_date_array 元素应唯一`)
    }
    if (![1, 2, 3, 4].includes(Number(row.demo_enum)))
      fail(`app_demo 第 ${index} 行: demo_enum 越界`)
    if (
      !isNumberArray(row.demo_enum_array) ||
      row.demo_enum_array.length < 1 ||
      row.demo_enum_array.length > 3
    ) {
      fail(`app_demo 第 ${index} 行: demo_enum_array 长度应为 1..3`)
    } else {
      if (new Set(row.demo_enum_array).size !== row.demo_enum_array.length)
        fail(`app_demo 第 ${index} 行: demo_enum_array 元素应唯一`)
      if (row.demo_enum_array.some((v) => ![1, 2, 3, 4].includes(v)))
        fail(`app_demo 第 ${index} 行: demo_enum_array 越界`)
    }
    if (row.demo_uuid !== null) {
      if (!users.has(String(row.demo_uuid))) fail(`app_demo 第 ${index} 行: demo_uuid 悬空`)
      if (users.get(String(row.demo_uuid))?.realm !== 'admin')
        fail(`app_demo 第 ${index} 行: demo_uuid 应引用 admin 域演示用户`)
    }
    if (
      !isStringArray(row.demo_uuid_array) ||
      row.demo_uuid_array.length < 1 ||
      row.demo_uuid_array.length > 3
    ) {
      fail(`app_demo 第 ${index} 行: demo_uuid_array 长度应为 1..3`)
    } else {
      if (new Set(row.demo_uuid_array).size !== row.demo_uuid_array.length)
        fail(`app_demo 第 ${index} 行: demo_uuid_array 元素应唯一`)
      for (const uid of row.demo_uuid_array) {
        if (!users.has(uid)) fail(`app_demo 第 ${index} 行: demo_uuid_array 含悬空 user ${uid}`)
      }
    }
    if (!isObj(row.demo_object)) fail(`app_demo 第 ${index} 行: demo_object 必须是对象`)
    else {
      if (
        typeof row.demo_object.o1 !== 'string' ||
        row.demo_object.o1 !== row.demo_object.o1.toUpperCase()
      )
        fail(`app_demo 第 ${index} 行: demo_object.o1 应大写（DTO 约束）`)
      if (!Number.isInteger(row.demo_object.o2))
        fail(`app_demo 第 ${index} 行: demo_object.o2 应为整数`)
      if (typeof row.demo_object.o3 !== 'boolean')
        fail(`app_demo 第 ${index} 行: demo_object.o3 应为布尔`)
    }
    if (row.created_by === null || !users.has(String(row.created_by)))
      fail(`app_demo 第 ${index} 行: created_by 悬空`)
    if (row.dept_id === null || !depts.has(String(row.dept_id)))
      fail(`app_demo 第 ${index} 行: dept_id 悬空`)
    if (row.created_by !== null && row.dept_id !== null) {
      const creator = users.get(String(row.created_by))
      if (creator?.dept_id !== row.dept_id)
        fail(`app_demo 第 ${index} 行: created_by 的部门与 dept_id 不一致`)
    }
    const created = isoMs(row.created_at)
    const updated = isoMs(row.updated_at)
    if (created === null || updated === null) fail(`app_demo 第 ${index} 行: 时间非法`)
    else {
      if (updated < created) fail(`app_demo 第 ${index} 行: updated_at < created_at`)
      if (updated > anchorMs!) fail(`app_demo 第 ${index} 行: updated_at 晚于锚点`)
    }
    void id
  }
  // 数据范围可见性：auditor(CUSTOM) 与 hr-specialist(DEPT_AND_CHILD)
  const auditDeptIds = new Set(
    (DEMO_ROLE_DEPTS.auditor ?? [])
      .map((key) => DEPT_SEEDS.find((d) => d.key === key)?.code)
      .map((code) => {
        const row = [...depts.values()].find((d) => d.dept_code === code)
        return row === undefined ? '' : String(row.id)
      }),
  )
  const auditorVisible = demoRows.filter((row) => auditDeptIds.has(String(row.dept_id))).length
  const hrDept = [...depts.entries()].find(([, d]) => d.dept_code === 'DEMO-FUNC-HR')?.[0]
  const hrVisible = demoRows.filter((row) => String(row.dept_id) === hrDept).length
  if (auditorVisible < 3)
    fail(`auditor CUSTOM 数据范围应能看到 ≥3 条 app_demo，实际 ${auditorVisible}`)
  if (hrVisible < 2)
    fail(`hr-specialist DEPT_AND_CHILD 数据范围应能看到 ≥2 条 app_demo，实际 ${hrVisible}`)
  if (auditorVisible >= demoRows.length || hrVisible >= demoRows.length)
    fail('数据范围演示应存在「看不到」的行')

  // -------------------------------------------------------------------------
  // 10. 安全扫描（所有字符串值）
  // -------------------------------------------------------------------------
  const ALLOWED_EMAIL = /@demo\.example\.com$/
  const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
  const PHONE_RE = /\b1[3-9]\d{9}\b/g
  const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g
  const SECRET_PATTERNS: Array<[RegExp, string]> = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'PEM 私钥'],
    [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key 形态'],
    [/\bghp_[A-Za-z0-9]{20,}\b/, 'GitHub token 形态'],
    [/\bsk-[A-Za-z0-9]{20,}\b/, 'sk- token 形态'],
    [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, 'JWT 形态'],
    [/-----BEGIN CERTIFICATE-----/, '证书 PEM'],
  ]
  const seen = new WeakSet<object>()
  const walk = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
      for (const [regex, label] of SECRET_PATTERNS) {
        if (regex.test(value)) fail(`安全扫描命中 ${label} @ ${path}`)
      }
      for (const match of value.matchAll(EMAIL_RE)) {
        if (!ALLOWED_EMAIL.test(match[0])) fail(`安全扫描：非占位邮箱 ${match[0]} @ ${path}`)
      }
      for (const match of value.matchAll(PHONE_RE)) {
        if (!/^1380000\d{4}$/.test(match[0])) fail(`安全扫描：非占位手机号 ${match[0]} @ ${path}`)
      }
      for (const match of value.matchAll(IPV4_RE)) {
        const index = match.index ?? 0
        // 浏览器/OS 版本号形如 Chrome 131.0.0.0、Firefox 133.0；不是 IP（仅跳过已知产品-版本前缀）
        const before = value.slice(Math.max(0, index - 24), index)
        if (
          /(?:Chrome|Chromium|Edg|Edge|Firefox|Safari|Version|WeChat|MicroMessenger|Android|iPhone OS|Mac OS X)[ /_]*$/i.test(
            before,
          )
        )
          continue
        if (!DOC_IP_RE.test(match[0])) fail(`安全扫描：非文档地址段 IP ${match[0]} @ ${path}`)
      }
      return
    }
    if (value === null || typeof value !== 'object') return
    if (seen.has(value)) return
    seen.add(value)
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}[${index}]`))
      return
    }
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (
        /pass(word)?|secret|privatekey|apikey|credential|authorization|^token$|reauthToken/i.test(
          key,
        ) &&
        typeof item === 'string'
      ) {
        if (!['[MASKED]', '[FILTERED]'].includes(item))
          fail(`安全扫描：疑似凭据字段未脱敏 ${path}.${key}=${item}`)
      }
      walk(item, `${path}.${key}`)
    }
  }
  for (const [table, rows] of Object.entries(tables)) walk(rows, table)

  const stats: ValidationResult['stats'] = {
    tables: Object.keys(tables).length,
    rows: Object.values(tables).reduce((sum, rows) => sum + rows.length, 0),
    auth: {
      total: authRows.length,
      success: authSuccess,
      failure: authFailure,
      users: authUserIds.size,
      days: authDays.size,
      clients: authClients.size,
    },
    operate: {
      total: operateRows.length,
      success: opSuccess,
      failure: opFailure,
      actors: opActors.size,
      operations: opOperations.size,
      titles: opTitles.size,
    },
    devices: {
      total: (tables.sys_device ?? []).length,
      active: deviceState.active,
      locked: deviceState.locked,
      banned: deviceState.banned,
      cities: citySet.size,
    },
    monitor: { total: monitorRows.length, online: monitorOnline, anon: monitorAnon },
    errors: errorRows.length,
    business: { total: demoRows.length, auditorVisible, hrVisible },
  }

  return { ok: errors.length === 0, errors, stats }
}

/** 与 catalog 无关的小工具：给强退匿名行 label → visitor_id 对齐用 */
function sha256Local(text: string): string {
  // 懒加载避免 validate 顶层引入多余依赖顺序问题；格式与 prng.sha256Hex 相同
  return sha256Hex(text).slice(0, 32)
}

/** 设备 → 归属用户 user_name（静态表；日志里 device_id 必须属于该用户） */
const PERSON_BY_DEVICE: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>()
  for (const device of DEVICE_SEEDS) {
    if (device.owner === null) continue
    const person = PEOPLE.find((p) => p.key === device.owner)
    if (person === undefined) continue
    // 与 build/devices.ts 同算法（sha256('device:'+name).slice(0,32)）
    // 延迟到模块加载时计算；避免把 prng 的 demoDeviceId 在 validate 顶层再引一份
    map.set(`d1_${sha256Hex(`device:${device.name}`).slice(0, 32)}`, person.userName)
  }
  return map
})()

/** 断言隔离库名（CLI 用；validate 里也暴露，避免测试重复实现） */
export function assertIsolatedDemoDbName(database: string): void {
  if (!DEMO_DB_NAME_RE.test(database)) {
    throw new Error(
      `拒绝操作非隔离库「${database}」：只允许 walnut_demo_*（如 walnut_demo_verify）`,
    )
  }
}

/** 便于测试/文档引用：期望的锚点与导出常量 */
export const VALIDATION_REFERENCE = {
  asOf: '2026-12-18T14:30:00.000Z',
  expectedPrimaryDeviceCount: Object.keys(PRIMARY_DEVICE).length,
  expectedDemoUserCount: PEOPLE.length,
  expectedDeviceCount: DEVICE_SEEDS.length,
  expectedRule: iso,
} as const
