import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutAuthTokens } from '../helpers/api-client'
import type { WalnutRootUserFixture } from '../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AppTechCacheAuthzService, AppTechCacheMfaService } from '@walnut-server/cache'
import { WalnutAdminConstAppSettingScopeType } from '@walnut-server/const/app/setting'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../helpers/api-client'
import { overrideAppSettings } from '../helpers/app-settings'
import { performHttpOpaqueLogin, registerRootUserFixture } from '../helpers/auth-login'
import { createApiApp } from '../helpers/create-api-app'

/**
 * visitor 产品语义：所有页面可见 + 只读权限，不能改数据库。
 * 出口判据：
 * `/auth/permissions`：`permissionMenuTree` 全可见菜单（status/show 过滤），`permissionStrings` 只含只读后缀（list/read/... + ALI STS）+ 业务角色自己的写权限；
 * 权限守卫：visitor-only / SWITCH current visitor 的写端点 40105，读端点 20000；
 * COMBINE visitor+业务角色：业务角色写权限保留（并集），visitor 不额外给写；
 * MFA：按绑定角色的 require_mfa 属性判定（visitor 与业务角色同样要求 MFA，不按角色名豁免）。
 * 不回归：visitor 全菜单 ≠ 全权限串。
 */

interface ISession {
  client: WalnutApiClient
  fixture: WalnutRootUserFixture
  tokens?: WalnutAuthTokens
}

interface MenuNode {
  name?: string | null
  children?: MenuNode[] | null
}

interface PermissionsPayload {
  permissionStrings: string[]
  permissionMenuTree: MenuNode[]
}

function collectMenuNames(nodes: MenuNode[] | undefined | null): Set<string> {
  const names = new Set<string>()
  const visit = (items: MenuNode[] | undefined | null): void => {
    if (!Array.isArray(items)) return
    for (const item of items) {
      if (typeof item.name === 'string' && item.name !== '') {
        names.add(item.name)
      }
      visit(item.children)
    }
  }
  visit(nodes)
  return names
}

const SETTING_LIST_PERMISSION = 'app:setting:list'
const SETTING_CREATE_PERMISSION = 'app:setting:create'

describe('visitor 产品语义：页面全可见 + 只读（真实 HTTP + PG/Redis）', () => {
  let app: NestExpressApplication
  let visitorRoleId = ''
  let developerRoleId = ''
  let visitorOnly: ISession
  let visitorPlusBusiness: ISession
  let switchVisitor: ISession
  let switchBusiness: ISession

  const seed8 = randomUUID().slice(0, 8)
  const deviceIds: string[] = []
  const userIds: string[] = []

  /** 测试自建可见/隐藏/停用菜单：替代对种子 Demo/FeatureLeaveTip 名称的依赖 */
  const probeMenuNames = {
    catalog: `VisitorProbeCatalog-${seed8}`,
    visible: `VisitorProbeMenu-${seed8}`,
    hidden: `VisitorProbeHidden-${seed8}`,
    disabled: `VisitorProbeDisabled-${seed8}`,
  } as const
  const probeMenuIds: string[] = []

  function pg() {
    return visitorOnly.client.pgDataSource
  }

  async function insertProbeMenu(input: {
    id: string
    pid: string | null
    type: 'catalog' | 'menu'
    name: string
    isShow: boolean
    status: boolean
  }): Promise<void> {
    await pg().query(
      `INSERT INTO sys_menu
         (id, pid, type, path, name, title, sort_order, is_show, status, cache)
       VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $8, false)`,
      [
        input.id,
        input.pid,
        input.type,
        input.type === 'menu' ? input.name : null,
        input.name,
        `visitor probe ${input.name}`,
        input.isShow,
        input.status,
      ],
    )
    probeMenuIds.push(input.id)
  }

  async function roleIdByName(roleName: string): Promise<string> {
    const rows: Array<{ id: string }> = await pg().query(
      'SELECT id FROM sys_role WHERE role_name = $1 LIMIT 1',
      [roleName],
    )
    const id = rows[0]?.id
    if (id === undefined) throw new Error(`missing seed role: ${roleName}`)
    return id
  }

  async function setUserRoles(
    userId: string,
    roleIds: string[],
    state: { roleMode: string; currentRoleId: string; mfaSetup: boolean },
  ): Promise<void> {
    await pg().query('DELETE FROM sys_user_role WHERE user_id = $1', [userId])
    for (const roleId of roleIds) {
      await pg().query('INSERT INTO sys_user_role (user_id, role_id) VALUES ($1, $2)', [
        userId,
        roleId,
      ])
    }
    await pg().query(
      'UPDATE sys_user SET role_mode = $2, current_role_id = $3, mfa_setup = $4 WHERE id = $1',
      [userId, state.roleMode, state.currentRoleId, state.mfaSetup],
    )
  }

  async function loginOn(
    client: WalnutApiClient,
    fixture: WalnutRootUserFixture,
  ): Promise<WalnutAuthTokens> {
    const tokens = await performHttpOpaqueLogin(client, app, fixture)
    client.setAuth(tokens)
    return tokens
  }

  /**
   * 在 GLOBAL SWITCH 配置下执行用例：overrideAppSettings 只改缓存，不触发设置写路径，
   * 所以前后都要手动清授权快照（否则上一用例的 COMBINE 快照会被复用）。
   */
  async function withGlobalSwitch<T>(fn: () => Promise<T>): Promise<T> {
    const restore = await overrideAppSettings(app, {
      'app.functional.role': JSON.stringify({
        scope: WalnutAdminConstAppSettingScopeType.GLOBAL,
        globalValue: 'switchable',
        localKey: 'roleMode',
        defaultRole: visitorRoleId,
      }),
    })

    try {
      await app.get(AppTechCacheAuthzService).invalidateAllAuthzSnapshots()
      return await fn()
    } finally {
      await restore()
      await app.get(AppTechCacheAuthzService).invalidateAllAuthzSnapshots()
    }
  }

  async function permissionPayload(session: ISession): Promise<PermissionsPayload> {
    const res = await session.client.root('GET', session.client.apiPath('/auth/permissions'))
    expectOk(res, 'auth permissions')
    return bodyOf<PermissionsPayload>(res).data
  }

  beforeAll(async () => {
    app = await createApiApp()

    const makeSession = async (prefix: string): Promise<ISession> => {
      const client = await WalnutApiClient.create(app)
      const fixture = await registerRootUserFixture(app, client.pgDataSource, prefix)
      deviceIds.push(client.deviceId)
      userIds.push(fixture.userId)
      return { client, fixture }
    }

    visitorOnly = await makeSession(`visitor-only-${seed8}`)
    visitorPlusBusiness = await makeSession(`visitor-biz-${seed8}`)
    switchVisitor = await makeSession(`switch-v-${seed8}`)
    switchBusiness = await makeSession(`switch-b-${seed8}`)

    visitorRoleId = await roleIdByName('visitor')
    developerRoleId = await roleIdByName('developer')

    // 测试自建菜单树（挂在 seed 根 catalog 下，不授予任何角色）：
    // visitor 应因「全可见」派生看到可见页、过滤隐藏/停用页；SWITCH 当前 developer 不应看到。
    const rootRows: Array<{ id: string }> = await pg().query(
      `SELECT id FROM sys_menu
        WHERE pid IS NULL AND name IS NULL
        LIMIT 1`,
    )
    const rootMenuId = rootRows[0]?.id
    if (rootMenuId === undefined) throw new Error('missing seed admin root menu')
    const probeCatalogId = randomUUID()
    await insertProbeMenu({
      id: probeCatalogId,
      pid: rootMenuId,
      type: 'catalog',
      name: probeMenuNames.catalog,
      isShow: true,
      status: true,
    })
    await insertProbeMenu({
      id: randomUUID(),
      pid: probeCatalogId,
      type: 'menu',
      name: probeMenuNames.visible,
      isShow: true,
      status: true,
    })
    await insertProbeMenu({
      id: randomUUID(),
      pid: probeCatalogId,
      type: 'menu',
      name: probeMenuNames.hidden,
      isShow: false,
      status: true,
    })
    await insertProbeMenu({
      id: randomUUID(),
      pid: probeCatalogId,
      type: 'menu',
      name: probeMenuNames.disabled,
      isShow: true,
      status: false,
    })

    // visitor-only：junction 只有 visitor；行值 SWITCH（effective 默认 GLOBAL COMBINE → 集合仍只有 visitor）
    await setUserRoles(visitorOnly.fixture.userId, [visitorRoleId], {
      roleMode: 'switchable',
      currentRoleId: visitorRoleId,
      mfaSetup: true,
    })
    visitorOnly.tokens = await loginOn(visitorOnly.client, visitorOnly.fixture)
    // visitor 角色 seed 属性 require_mfa=true（角色属性决定 MFA，不按角色名豁免）
    await visitorOnly.client.seedMfaVerifiedCache(visitorOnly.fixture.userId)

    // COMBINE visitor + developer：业务角色写权限保留；MFA 必须执行
    await setUserRoles(visitorPlusBusiness.fixture.userId, [visitorRoleId, developerRoleId], {
      roleMode: 'combinable',
      currentRoleId: visitorRoleId,
      mfaSetup: true,
    })
    visitorPlusBusiness.tokens = await loginOn(
      visitorPlusBusiness.client,
      visitorPlusBusiness.fixture,
    )
    await visitorPlusBusiness.client.seedMfaVerifiedCache(visitorPlusBusiness.fixture.userId)

    // SWITCH current visitor / developer 的登录放到各自用例（需要先把
    // app.functional.role 切成 GLOBAL SWITCH，否则默认 COMBINE 下 roleNames 是全部绑定）
    await setUserRoles(switchVisitor.fixture.userId, [visitorRoleId, developerRoleId], {
      roleMode: 'switchable',
      currentRoleId: visitorRoleId,
      mfaSetup: true,
    })

    await setUserRoles(switchBusiness.fixture.userId, [visitorRoleId, developerRoleId], {
      roleMode: 'switchable',
      currentRoleId: developerRoleId,
      mfaSetup: true,
    })
  })

  afterAll(async () => {
    if (app !== undefined) {
      if (probeMenuIds.length > 0) {
        // 子菜单先删（自引用 FK RESTRICT），再删挂载的 catalog 行
        await pg().query(`DELETE FROM sys_menu WHERE id = ANY($1::uuid[]) AND type <> 'catalog'`, [
          probeMenuIds,
        ])
        await pg().query('DELETE FROM sys_menu WHERE id = ANY($1::uuid[])', [probeMenuIds])
      }
      await pg().query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
      await pg().query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [deviceIds])
      await pg().query('DELETE FROM app_setting WHERE setting_key LIKE $1', [
        `visitor-test-${seed8}%`,
      ])
      await visitorOnly.client.cleanupWalnutCacheKeys(seed8, ...deviceIds, ...userIds)
    }
    await app?.close()
  })

  it('visitor-only：/auth/permissions 全可见菜单 + 只读串（无写权限），读 20000 / 写 40105', async () => {
    const payload = await permissionPayload(visitorOnly)
    expect(payload.permissionMenuTree.length).toBeGreaterThan(0)
    expect(payload.permissionStrings).toEqual(
      expect.arrayContaining([SETTING_LIST_PERMISSION, 'app:shared:ali:sts']),
    )
    expect(payload.permissionStrings).not.toContain(SETTING_CREATE_PERMISSION)
    expect(payload.permissionStrings).not.toContain('system:user:create')
    // 测试自建菜单：visitor 派生「所有可见页」，隐藏/停用菜单不可见
    const menuNames = collectMenuNames(payload.permissionMenuTree)
    expect(menuNames.has(probeMenuNames.catalog)).toBe(true)
    expect(menuNames.has(probeMenuNames.visible)).toBe(true)
    expect(menuNames.has(probeMenuNames.hidden)).toBe(false)
    expect(menuNames.has(probeMenuNames.disabled)).toBe(false)

    const listRes = await visitorOnly.client.root(
      'POST',
      visitorOnly.client.apiPath('/app/setting/list'),
      {},
    )
    expect(bodyOf(listRes).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)

    const writeRes = await visitorOnly.client.root(
      'POST',
      visitorOnly.client.apiPath('/app/setting'),
      {
        settingKey: `visitor-test-${seed8}-only`,
        settingName: 'visitor write probe',
        settingValue: '1',
        settingType: 'global',
      },
    )
    expect(bodyOf(writeRes).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
  })

  it('visitor-only：设备 / 在线用户 / 登录日志 / 用户列表 / 宿主机指标 → 40105（隐私面不对游客开放）', async () => {
    // 本客户端的 deviceId 已在 beforeAll 经 /system/device/initial 登记，取行主键用于 :id
    const deviceRows: Array<{ id: string }> = await pg().query(
      'SELECT id FROM sys_device WHERE device_id = $1',
      [visitorOnly.client.deviceId],
    )
    const deviceRowId = deviceRows[0]?.id
    if (deviceRowId === undefined) throw new Error('visitor device row missing')

    const listRes = await visitorOnly.client.root(
      'POST',
      visitorOnly.client.apiPath('/system/device/list'),
      {},
    )
    expect(bodyOf(listRes).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    // 单台设备响应含 IP / 定位 / 硬件 PII —— 与 list 同口径 40105
    const readRes = await visitorOnly.client.root(
      'GET',
      visitorOnly.client.apiPath(`/system/device/${deviceRowId}`),
    )
    expect(bodyOf(readRes).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)

    for (const suffix of ['current-active-user', 'history-users']) {
      const res = await visitorOnly.client.root(
        'GET',
        visitorOnly.client.apiPath(`/system/device/${deviceRowId}/${suffix}`),
      )
      expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
    }

    // 全站在线用户（IP / 国家 / OS / 浏览器 / 当前路由）、全部登录日志（userName +
    // identifier + IP）、用户列表：visitor 的只读白名单挡不住 `:list`，必须显式拒绝。
    for (const url of ['/app/monitor/user/list', '/system/log/auth/list', '/system/user/list']) {
      const res = await visitorOnly.client.root('POST', visitorOnly.client.apiPath(url), {})
      expect(bodyOf(res).code, url).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
    }

    // 宿主机 CPU / 内存 / OS / 磁盘 / 网卡信息：类级 root/developer 角色门之外再显式
    // 加一层 visitor 语义闸（错误码固定 40105，不与角色门的 40106 混用）。
    for (const metric of ['cpu', 'mem', 'os', 'sys', 'disk', 'battery', 'time', 'network']) {
      const res = await visitorOnly.client.root(
        'GET',
        visitorOnly.client.apiPath(`/app/monitor/server/${metric}`),
      )
      expect(bodyOf(res).code, metric).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION,
      )
    }
  })

  it('visitor + developer COMBINE：业务写权限保留（并集），visitor 不额外给写，MFA 不被跳过', async () => {
    const payload = await permissionPayload(visitorPlusBusiness)
    expect(payload.permissionStrings).toEqual(
      expect.arrayContaining([SETTING_CREATE_PERMISSION, SETTING_LIST_PERMISSION]),
    )
    expect(payload.permissionMenuTree.length).toBeGreaterThan(0)

    // 非 visitor-only（COMBINE visitor+developer）照常读单台设备：守卫只拒绝
    // effective 集合恰好只有 visitor 的用户，业务角色不受影响
    const businessDeviceRows: Array<{ id: string }> = await pg().query(
      'SELECT id FROM sys_device WHERE device_id = $1',
      [visitorPlusBusiness.client.deviceId],
    )
    const businessDeviceRowId = businessDeviceRows[0]?.id
    if (businessDeviceRowId === undefined) throw new Error('business device row missing')
    expectOk(
      await visitorPlusBusiness.client.root(
        'GET',
        visitorPlusBusiness.client.apiPath(`/system/device/${businessDeviceRowId}`),
      ),
      'visitor+developer device read',
    )

    // 业务角色写权限可用（developer 的 app:setting:create）
    const key = `visitor-test-${seed8}-biz`
    const writeRes = await visitorPlusBusiness.client.root(
      'POST',
      visitorPlusBusiness.client.apiPath('/app/setting'),
      {
        settingKey: key,
        settingName: 'visitor write probe',
        settingValue: '1',
        settingType: 'global',
      },
    )
    expectOk(writeRes, 'visitor+developer setting create')
    await pg().query('DELETE FROM app_setting WHERE setting_key = $1', [key])

    // MFA 不被跳过：effective 集合含 developer，删 verified 缓存后受保护端点 40115
    await app
      .get(AppTechCacheMfaService)
      .delVerifiedCache(visitorPlusBusiness.fixture.userId, visitorPlusBusiness.client.deviceId)
    const probe = await visitorPlusBusiness.client.root(
      'GET',
      visitorPlusBusiness.client.apiPath('/system/user/me/profile'),
    )
    expect(bodyOf(probe).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED)
    await visitorPlusBusiness.client.seedMfaVerifiedCache(visitorPlusBusiness.fixture.userId)
  })

  it('SWITCH current=visitor：只读 + 全页面；写 40105，读 20000', async () => {
    await withGlobalSwitch(async () => {
      switchVisitor.tokens = await loginOn(switchVisitor.client, switchVisitor.fixture)
      await switchVisitor.client.seedMfaVerifiedCache(switchVisitor.fixture.userId)

      const payload = await permissionPayload(switchVisitor)
      expect(payload.permissionMenuTree.length).toBeGreaterThan(0)
      expect(payload.permissionStrings).toEqual(
        expect.arrayContaining([SETTING_LIST_PERMISSION, 'app:shared:ali:sts']),
      )
      expect(payload.permissionStrings).not.toContain(SETTING_CREATE_PERMISSION)
      const menuNames = collectMenuNames(payload.permissionMenuTree)
      expect(menuNames.has(probeMenuNames.visible)).toBe(true)
      expect(menuNames.has(probeMenuNames.hidden)).toBe(false)
      expect(menuNames.has(probeMenuNames.disabled)).toBe(false)

      const readRes = await switchVisitor.client.root(
        'POST',
        switchVisitor.client.apiPath('/app/setting/list'),
        {},
      )
      expect(bodyOf(readRes).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)

      const writeRes = await switchVisitor.client.root(
        'POST',
        switchVisitor.client.apiPath('/app/setting'),
        {
          settingKey: `visitor-test-${seed8}-switch`,
          settingName: 'visitor write probe',
          settingValue: '1',
          settingType: 'global',
        },
      )
      expect(bodyOf(writeRes).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_NO_PERMISSION)
    })
  })

  it('SWITCH current=developer（junction 含 visitor）：不派生 visitor 空只读/全页面，写权限照常', async () => {
    await withGlobalSwitch(async () => {
      switchBusiness.tokens = await loginOn(switchBusiness.client, switchBusiness.fixture)
      await switchBusiness.client.seedMfaVerifiedCache(switchBusiness.fixture.userId)

      const payload = await permissionPayload(switchBusiness)
      expect(payload.permissionStrings).toEqual(expect.arrayContaining([SETTING_CREATE_PERMISSION]))
      // developer 现在显式持有 app:shared:ali:sts（OSS 上传）与系统只读权限，不能再拿
      // 「权限串里有没有读权限」当 visitor 是否被派生的代理；用**测试自建菜单**核对：
      // SWITCH 当前 developer 不应拿到 visitor 的全页面放大（probe 菜单未授予 developer）。
      expect(payload.permissionMenuTree.length).toBeGreaterThan(0)
      const menuNames = collectMenuNames(payload.permissionMenuTree)
      expect(menuNames.has(probeMenuNames.catalog)).toBe(false)
      expect(menuNames.has(probeMenuNames.visible)).toBe(false)

      const key = `visitor-test-${seed8}-switch-biz`
      const writeRes = await switchBusiness.client.root(
        'POST',
        switchBusiness.client.apiPath('/app/setting'),
        {
          settingKey: key,
          settingName: 'visitor write probe',
          settingValue: '1',
          settingType: 'global',
        },
      )
      expectOk(writeRes, 'switch developer setting create')
      await pg().query('DELETE FROM app_setting WHERE setting_key = $1', [key])
    })
  })
})
