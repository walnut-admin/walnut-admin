/**
 * Round19 录制夹具账号（一次性；写入 gitignored accounts.json）：
 * - s02：app-user 角色（require_mfa=false / SELF）的 mobile 账号 B，用于「设备封禁→解禁→重登」；
 * - s07：新建自定义角色（require_mfa=false / SELF + `system:user:updateProfile`）与账号 B，
 *   用于「权限收回 → Mobile 保存资料 40105」。
 * 只操作 default E2E 隔离库（5433 / walnut_e2e），不触碰其它环境。
 */
import { randomUUID } from 'node:crypto'
import { chmodSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLoginableUser } from '../../lib/account-fixtures.ts'
import { withPg } from '../../lib/pg.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'

const REPO = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)))
const OUT = path.join(REPO, 'verification-artifacts/round19/recording/accounts.json')

const root = await rootClient()
const tag = Date.now().toString(36)

const role = await withPg(async (pg) => {
  const appUser = await pg.query<{ id: string }>(
    "SELECT id FROM sys_role WHERE role_name = 'app-user' LIMIT 1",
  )
  const menu = await pg.query<{ id: string }>(
    "SELECT id FROM sys_menu WHERE permission = 'system:user:updateProfile' LIMIT 1",
  )
  const appUserRoleId = appUser.rows[0]?.id
  const updateProfileMenuId = menu.rows[0]?.id
  if (appUserRoleId === undefined || updateProfileMenuId === undefined) {
    throw new Error('seed 缺少 app-user 角色或 system:user:updateProfile 菜单')
  }
  const roleId = randomUUID()
  const roleName = `rec-profile-editor-${tag}`
  await pg.query(
    `INSERT INTO sys_role (id, role_name, description, data_scope, status, sort_order, require_mfa, is_read_only, is_super, is_protected)
     VALUES ($1, $2, $3, 5, true, 0, false, false, false, false)`,
    [roleId, roleName, 'Round19 录制：仅授予资料更新权限的可登录角色'],
  )
  await pg.query('INSERT INTO sys_role_menu (role_id, menu_id) VALUES ($1, $2)', [
    roleId,
    updateProfileMenuId,
  ])
  return { appUserRoleId, roleId, roleName, updateProfileMenuId }
})

const s02 = await createLoginableUser(root, {
  userNamePrefix: 'rec-s02-b',
  roleId: role.appUserRoleId,
})
const s07 = await createLoginableUser(root, {
  userNamePrefix: 'rec-s07-b',
  roleId: role.roleId,
})

await withPg(async (pg) => {
  for (const [user, roleId] of [
    [s02, role.appUserRoleId],
    [s07, role.roleId],
  ] as const) {
    await pg.query(
      "UPDATE sys_user SET role_mode = 'combinable', current_role_id = $2, mfa_setup = false WHERE id = $1",
      [user.userId, roleId],
    )
  }
})

const payload = {
  createdAt: new Date().toISOString(),
  tag,
  s02: { ...s02, roleId: role.appUserRoleId },
  s07: { ...s07, roleId: role.roleId, roleName: role.roleName, menuId: role.updateProfileMenuId },
}
writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8' })
try {
  chmodSync(OUT, 0o600)
} catch {
  /* windows 上 chmod 可能不生效，文件在 gitignored 目录 */
}
const previous = (() => {
  try {
    return JSON.parse(readFileSync(OUT, 'utf8')) as { s02?: { userName?: string } }
  } catch {
    return {}
  }
})()
console.log(
  JSON.stringify(
    {
      out: OUT,
      s02: { userName: s02.userName, userId: s02.userId, passwordLen: s02.password.length },
      s07: { userName: s07.userName, userId: s07.userId, roleName: role.roleName },
      previousS02: previous.s02?.userName ?? null,
    },
    null,
    2,
  ),
)
