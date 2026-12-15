import { deleteLoginableUser } from '../../lib/account-fixtures.ts'
import { openDevice, resolveDeviceId, trackDevice } from '../../lib/device-fixtures.ts'
import {
  deleteRoleById,
  findElementMenuIdByPermission,
  findMenuIdByName,
  findMenuIdByPath,
  withPg,
} from '../../lib/pg.ts'
import {
  AppRoutes,
  AuthRoutes,
  MenuType,
  SystemEndpointRoutes,
  SystemPermissions,
  SystemRoutes,
  WalnutAdminConstAppResponseCode,
} from '../../lib/protocol/contract.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'
import { readPermissionsCache, withRedis } from '../../lib/redis.ts'
import { ServerSettingKey } from '../../lib/server-consts.ts'
import { captureEnvelopes, loginViaUI, navigateInApp, navigateToRoute } from '../../lib/ui.ts'
import { expect, test } from '../fixtures.ts'
import { createJourneyUser } from './journey-support.ts'

/**
 * J8 角色切换：页头下拉切 currentRole → 菜单 / 权限串 / 界面同趟换掉。
 *
 * 服务端真源（写断言前已对照）：
 * - `PATCH /system/user/me/role/switch/:roleId` 只更新 `sys_user.current_role_id` 并失效
 *   **数据权限**缓存（`data-scope` 的 `invalidateForUser`）；`getCoreMenus` 的 SWITCH 分支
 *   读 **AT payload 里的 currentRole** —— 所以权限串要等下一次签发 AT 才变；
 * - 前端 `ExecuteAfterSwitchRole` 的链路正是：`destroySocket` → `POST /auth/refresh`（新 AT）
 *   → 重挂根路由 → `getProfile` → `AppCoreFn1`（`/auth/permissions` 重算）→ `goIndex()`；
 */

const ROLE_A_PERMISSION = SystemPermissions.USER.LIST
const ROLE_B_PERMISSION = SystemPermissions.ROLE.LIST
/** `app.functional.role.defaultRole` 的 seed 兜底（visitor 的 v5 uuid） */
const DEFAULT_FUNCTIONAL_ROLE_ID = 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6'

interface PermissionsPayload {
  permissionStrings: string[]
}

interface ServerEnvelope<T = Record<string, unknown>> {
  code: number
  data: T
  msg?: string
}

interface AppSettingRow {
  id: string
  settingKey: string
  settingName: string
  settingValue: string
  settingType: string
}

/**
 * 临时把 `app.functional.role` 配成 GLOBAL / switchable，并返回恢复原值的收尾函数。
 * 默认 / seed 是 GLOBAL combinable（合并全部绑定角色），J8 断言需要 switchable。
 * 走真实设置写端点（root）：AppSettingService.update 会刷新缓存、bump data-scope epoch
 * 并失效授权快照（直接改库 + cache/refresh 不会清快照）；且须在建号 / 登录前设置。
 */
async function enableSwitchableRoleSetting(
  root: Awaited<ReturnType<typeof rootClient>>,
): Promise<{ restore: () => Promise<void> }> {
  const settingKey = ServerSettingKey.APP_FUNCTIONAL_ROLE
  const row = await withPg(async (pg) => {
    const { rows } = await pg.query<{
      id: string
      setting_key: string
      setting_name: string
      setting_value: string
      setting_type: string
    }>(
      'SELECT id, setting_key, setting_name, setting_value, setting_type FROM app_setting WHERE setting_key = $1',
      [settingKey],
    )
    const found = rows[0]
    if (found === undefined) {
      return null
    }
    return {
      id: found.id,
      settingKey: found.setting_key,
      settingName: found.setting_name,
      settingValue: found.setting_value,
      settingType: found.setting_type,
    } satisfies AppSettingRow
  })
  if (row === null) {
    throw new Error(`[e2e/role-switch] app_setting 缺 ${settingKey} 行（seed 应包含）`)
  }

  let original: Record<string, unknown>
  try {
    const parsed = JSON.parse(row.settingValue) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('不是 JSON 对象')
    }
    original = parsed as Record<string, unknown>
  } catch (error) {
    throw new Error(
      `[e2e/role-switch] ${settingKey} 的 setting_value 不是合法 JSON 对象：${
        error instanceof Error ? error.message : String(error)
      }`,
    )
  }

  const defaultRole =
    typeof original.defaultRole === 'string' && original.defaultRole !== ''
      ? original.defaultRole
      : DEFAULT_FUNCTIONAL_ROLE_ID
  const switchableValue = JSON.stringify({
    ...original,
    scope: 'global',
    globalValue: 'switchable',
    localKey: 'roleMode',
    defaultRole,
  })

  const payload = (settingValue: string) => ({
    settingKey: row.settingKey,
    settingName: row.settingName,
    settingValue,
    settingType: row.settingType,
  })

  let restored = false
  const restore = async (): Promise<void> => {
    if (restored) {
      return
    }
    restored = true
    await root.root('PUT', `${AppRoutes.SETTING}/${row.id}`, payload(row.settingValue))
  }

  try {
    const updated = await root.root<{ settingValue?: string }>(
      'PUT',
      `${AppRoutes.SETTING}/${row.id}`,
      payload(switchableValue),
    )
    expect(updated.settingValue, `${settingKey} 未写成 switchable`).toBe(switchableValue)
  } catch (error) {
    await restore().catch(() => {})
    throw error
  }

  return { restore }
}

/** 重签 AT 并读 `/auth/permissions`（AT payload 里的 currentRole 会在 refresh 时刷新） */
async function permissionsAfterRefresh(
  client: Awaited<ReturnType<typeof rootClient>>,
): Promise<string[]> {
  // refresh() 会把新 AT 写回 client（后续 root() 调用才有最新授权版本）
  await client.refresh()
  const permissions = await client.root<PermissionsPayload>('GET', AuthRoutes.PERMISSIONS)
  return permissions.permissionStrings
}

test.describe('角色切换 journey', { tag: '@journey' }, () => {
  test('J8 页头下拉切角色 → 权限串翻转 + 缓存覆盖 + 菜单/按钮随角色变化', async ({ browser }) => {
    const root = await rootClient()
    const suffix = `${Date.now()}`
    const roleAName = `e2e-switch-a-${suffix}`
    const roleBName = `e2e-switch-b-${suffix}`
    let settingRestore: (() => Promise<void>) | null = null
    let roleAId = ''
    let roleBId = ''

    try {
      // 0. J8 语义是「切 currentRole 只生效当前角色」= 显式 GLOBAL / switchable
      const setting = await enableSwitchableRoleSetting(root)
      settingRestore = setting.restore

      // 1. 两个角色：A=User+user:list，B=Role+role:list（都带 dept:list）
      const ids = await withPg(async (pg) => {
        return {
          systemCatalog: await findMenuIdByPath(pg, 'system', MenuType.CATALOG),
          userMenu: await findMenuIdByName(pg, 'User', MenuType.MENU),
          roleMenu: await findMenuIdByName(pg, 'Role', MenuType.MENU),
          deptList: await findElementMenuIdByPermission(pg, SystemPermissions.DEPT.LIST),
          userList: await findElementMenuIdByPermission(pg, ROLE_A_PERMISSION),
          roleList: await findElementMenuIdByPermission(pg, ROLE_B_PERMISSION),
        }
      })

      const roleA = await root.root<{ id: string }>('POST', SystemRoutes.ROLE, {
        roleName: roleAName,
        description: `${roleAName} description`,
        order: 100,
        status: true,
        menus: [ids.systemCatalog, ids.userMenu, ids.userList, ids.deptList],
      })
      roleAId = roleA.id
      const roleB = await root.root<{ id: string }>('POST', SystemRoutes.ROLE, {
        roleName: roleBName,
        description: `${roleBName} description`,
        order: 101,
        status: true,
        menus: [ids.systemCatalog, ids.roleMenu, ids.roleList, ids.deptList],
      })
      roleBId = roleB.id

      // 2. 双角色账号：建号（A）→ 补 B → 把 currentRole 钉到 A
      const { user, totpSecret, client } = await createJourneyUser(root, 'e2e-switch', {
        roleId: roleAId,
        bindTotp: true,
      })
      await root.root('PUT', `${SystemRoutes.USER}/${user.userId}`, {
        userName: user.userName,
        status: true,
        roles: [roleAId, roleBId],
      })
      // 用户角色整组替换会 bump authz version（旧 AT 立即 40120）：先 refresh 再切角色
      await client.refresh()
      await client.root('PATCH', `${SystemEndpointRoutes.USER_ME_SWITCH_ROLE}/${roleAId}`)

      // 协议侧「切换前」：A 的权限串在、B 的不在
      const beforePermissions = await permissionsAfterRefresh(client)
      expect(beforePermissions, `切换前应含 ${ROLE_A_PERMISSION}`).toContain(ROLE_A_PERMISSION)
      expect(beforePermissions, `切换前不应含 ${ROLE_B_PERMISSION}`).not.toContain(
        ROLE_B_PERMISSION,
      )

      const session = await openDevice(browser, '/auth')
      const page = session.page
      const captured = captureEnvelopes(page)

      try {
        await loginViaUI(page, {
          userName: user.userName,
          password: user.password,
          totpSecret: totpSecret!,
        })
        session.deviceId = await resolveDeviceId(page)
        trackDevice(session.deviceId)

        // 3. 切换前界面：index menu = User（A 的菜单），表格可读
        await navigateToRoute(page, '/system/user', 'User')
        await expect(page.getByTestId('user-list-table'), 'A 角色下用户表应挂载').toBeVisible({
          timeout: 30_000,
        })
        await expect(
          page.locator('[data-testid="sidebar-menu-item"]').filter({ hasText: '用户管理' }).first(),
          '侧边栏应有用户管理',
        ).toBeVisible({ timeout: 15_000 })
        await expect(
          page.locator('[data-testid="sidebar-menu-item"]').filter({ hasText: '角色管理' }),
          'A 角色不应有角色管理菜单',
        ).toHaveCount(0)

        // 4. 页头下拉 → 切换角色 → 选 B → 确认
        await page.getByTestId('header-user-dropdown').hover()
        await page.getByTestId('header-switch-role-item').click({ timeout: 10_000 })
        const switchModal = page.getByTestId('role-switch-modal')
        await expect(switchModal, '角色切换弹窗没有打开').toBeVisible({ timeout: 15_000 })

        const permissionsAfterSwitch = page.waitForResponse(
          (response) =>
            response.request().method() === 'GET' &&
            response.url().endsWith(`/api${AuthRoutes.PERMISSIONS}`),
        )

        // NModal 把内容 teleport 到 body，testid 容器只包住 WForm 的挂载点 —— 单选在
        // 全局 DOM 里按 w-radio 选项点（本仓 naive-ui 的类前缀是 `w-`：w-radio / w-modal /
        // w-button）。label 文本 = 角色名（唯一生成值，不会与中文文案撞）。
        await page
          .locator('.w-radio')
          .filter({ hasText: roleBName })
          .first()
          .click({ timeout: 10_000 })
        // 表单弹窗与随后的 confirm 都用 naive 的「确定」（app.base.yes）；页面上有实时图表，
        // 按钮会一直被判 element is not stable —— 对同一个 DOM 目标派发原生 click。
        const confirmButtons = page.getByRole('button', { name: '确定', exact: true })
        await confirmButtons.last().evaluate((element) => {
          ;(element as HTMLElement).click()
        })
        // 第二步确认：dialog.warning 的内容点名目标角色（等它出现再点，避免点到正在关闭的弹窗）
        await expect(page.getByText(`确定要切换到角色${roleBName}吗？`)).toBeVisible({
          timeout: 15_000,
        })
        await confirmButtons.last().evaluate((element) => {
          ;(element as HTMLElement).click()
        })

        // 5. `/auth/permissions` 重算：权限串翻转
        const permissionEnvelope = (await (
          await permissionsAfterSwitch
        ).json()) as ServerEnvelope<PermissionsPayload>
        expect(permissionEnvelope.code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
        expect(
          permissionEnvelope.data.permissionStrings,
          `切换后应含 ${ROLE_B_PERMISSION}`,
        ).toContain(ROLE_B_PERMISSION)
        expect(
          permissionEnvelope.data.permissionStrings,
          `切换后不应再有 ${ROLE_A_PERMISSION}`,
        ).not.toContain(ROLE_A_PERMISSION)

        // 6. 本设备权限缓存被覆盖成新角色的串（permission.guard 只认这份缓存）
        await expect
          .poll(
            async () =>
              withRedis((redis) => readPermissionsCache(redis, user.userId, session.deviceId)),
            {
              timeout: 15_000,
              message: '切换角色后本设备的 AUTH:PERMISSIONS 缓存没有覆盖成新角色',
            },
          )
          .toEqual(expect.arrayContaining([ROLE_B_PERMISSION]))
        const cached = await withRedis((redis) =>
          readPermissionsCache(redis, user.userId, session.deviceId),
        )
        expect(cached, '旧角色的权限串仍留在本设备缓存里').not.toContain(ROLE_A_PERMISSION)

        // 7. 界面：落在 Role 页（index menu = B 的菜单），create 按钮随权限隐藏，旧菜单消失
        await page.waitForURL((url) => url.pathname === '/system/role', { timeout: 30_000 })
        await expect(page.getByTestId('role-list-table'), 'B 角色下角色表应挂载').toBeVisible({
          timeout: 30_000,
        })
        await expect(
          page.getByTestId('role-create-btn'),
          `没有 ${SystemPermissions.ROLE.CREATE} 时创建按钮应隐藏`,
        ).toHaveCount(0)
        await expect(
          page.locator('[data-testid="sidebar-menu-item"]').filter({ hasText: '用户管理' }),
          '切换后用户管理菜单应消失',
        ).toHaveCount(0)

        // 8. 旧路由不再注册：应用内导航到 /system/user → 404（不是静默空白）
        await navigateInApp(page, '/system/user')
        await expect(
          page.getByRole('heading', { name: /^404/ }),
          '切换角色后 /system/user 应落到 404（路由已注销）',
        ).toBeVisible({ timeout: 20_000 })

        // 9. 协议侧「切换后」：同一用户重签 AT 后权限串也翻转（服务端语义，不只浏览器）
        const afterPermissions = await permissionsAfterRefresh(client)
        expect(afterPermissions, `切换后协议侧应含 ${ROLE_B_PERMISSION}`).toContain(
          ROLE_B_PERMISSION,
        )
        expect(afterPermissions, `切换后协议侧不应再有 ${ROLE_A_PERMISSION}`).not.toContain(
          ROLE_A_PERMISSION,
        )
      } finally {
        captured.stop()
        await session.context.close()
        await deleteLoginableUser(user)
      }
    } finally {
      if (settingRestore !== null) {
        await settingRestore().catch((error: unknown) => {
          console.warn(
            `[e2e/role-switch] 恢复 ${ServerSettingKey.APP_FUNCTIONAL_ROLE} 设置失败：${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        })
      }
      for (const id of [roleBId, roleAId]) {
        if (id !== '') {
          await withPg((pg) => deleteRoleById(pg, id)).catch(() => {})
        }
      }
    }
  })
})
