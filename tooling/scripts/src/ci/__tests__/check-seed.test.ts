/**
 * `check-seed.ts`（`pnpm lint:seed`）的用例。
 *
 * 一半是**反例**：这份数据的失效方式全是静默的（私钥进仓、未裁剪账号被发布、引用坏了导致侧边栏空掉
 * 而不报错、真源被写回 Extended JSON）—— 每条判据都得证明它**真的会红**，否则门禁只是安慰剂。
 * 另一半是**对真实仓库跑一遍**（本仓当前干净），那一条会在将来数据漂移时先红。
 *
 * 夹具用**行形态**（`{ id, … }` + junction 独立文件）—— 那正是现在的真源形态。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  ADMIN_ROUTE_FILE,
  ADMIN_VIEWS_DIR,
  ADMIN_VIEWS_GLOB,
  collectFindings,
  collectMenuViewFindings,
  CONTRACT_MENU_FILE,
  CONTRACT_PERMISSIONS_FILE,
  DICT_CONTRACT_PARITY,
  FORBIDDEN_COLLECTIONS,
  loadContractDictValues,
  loadContractMenuEnums,
  loadContractPermissions,
  parseContractConstNumberValues,
  parseContractConstValues,
  parseContractPermissions,
  readAdminViewModules,
  REQUIRED_COLLECTIONS,
  REQUIRED_JUNCTION_COLLECTIONS,
  seedInputsTouched,
} from '../check-seed.ts'

const SEED_DIR = 'apps/server/db/seed'
const TS = '2020-11-24T13:54:44.222Z'
const ROLE_ID = 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6'
const MENU_ID = '001b1262-ac50-5fbf-8bf0-cca2a87c8353'
const USER_ID = '404d0cbd-1328-58e5-a5a7-e9f5de7c0895'
const LANG_ID = '0e5a2b4c-9d8e-4f3a-b2c1-6d5e4f3a2b1c'
const EN_LANG_ID = '0e5a2b4c-9d8e-4f3a-b2c1-6d5e4f3a2b1d'
const GHOST_ID = '55555555-5555-5555-8555-555555555555'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** 造一个临时仓库根，把给定的表写成行形态文件（值直接给 JS 值，内部按 JSON 落盘） */
function makeRepo(
  collections: Record<string, unknown>,
  extra: Record<string, string> = {},
): string {
  const root = mkdtempSync(join(tmpdir(), 'walnut-seed-gate-'))
  roots.push(root)
  const dir = join(root, SEED_DIR)
  mkdirSync(dir, { recursive: true })
  for (const [name, rows] of Object.entries(collections))
    writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(rows, null, 2)}\n`)
  for (const [name, content] of Object.entries(extra)) writeFileSync(join(dir, name), content)
  return root
}

/** 一行合法业务行（id + 两个时间戳 + 业务列） */
function row(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, created_at: TS, updated_at: TS, ...extra }
}

/** 往临时仓库根写一个 admin 视图（component 相对 views；name = null 时不写 defineOptions） */
function writeView(root: string, component: string, name: string | null): void {
  const file = join(root, ADMIN_VIEWS_DIR, `${component}.vue`)
  mkdirSync(dirname(file), { recursive: true })
  const body =
    name === null ? 'const notANamedComponent = true\n' : `defineOptions({ name: '${name}' })\n`
  writeFileSync(file, `<script setup lang="ts">\n${body}</script>\n`)
}

/** 一棵「只有一个 menu 行」的合法数据集（菜单↔视图对账用） */
function menuCollections(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const collections = validCollections()
  collections.sys_menu = [
    row(MENU_ID, {
      pid: null,
      type: 'menu',
      ternal: 'none',
      name: 'Role',
      component: 'system/role/index',
      title: '角色',
      ...extra,
    }),
  ]
  return collections
}

/** 受管字典的固定 type_id（夹具用；真实 id 在任何合法 uuid 下等价） */
const DICT_TYPE_IDS: Record<string, string> = {
  sys_auth_type: '00000000-0000-5000-8000-000000000001',
  sys_action_type: '00000000-0000-5000-8000-000000000002',
  sys_operate_type: '00000000-0000-5000-8000-000000000003',
  app_cache_type: '00000000-0000-5000-8000-000000000004',
  sys_shared_status: '00000000-0000-5000-8000-000000000005',
  app_setting_type: '00000000-0000-5000-8000-000000000006',
  sys_type: '00000000-0000-5000-8000-000000000007',
  gbt_sex: '00000000-0000-5000-8000-000000000008',
}

/**
 * 受管字典的最小合法数据：类型行 + 与 contract **全等**的 data 值集。
 *
 * 值来自真实 contract（C7 / C4 的 parity 来源就是它）—— 夹具不手抄第二份值集，
 * 否则 contract 一改，夹具会以「测试先红」的形式误导人。反例测试再按需删/加。
 */
function dictCollections(): { sys_dict_type: unknown[]; sys_dict_data: unknown[] } {
  const contract = loadContractDictValues(REPO_ROOT)
  const sys_dict_type: unknown[] = []
  const sys_dict_data: unknown[] = []

  for (const [type, values] of contract) {
    const id = DICT_TYPE_IDS[type]
    if (id === undefined) throw new Error(`夹具缺少受管字典 ${type} 的 type_id`)
    sys_dict_type.push(row(id, { type, name: `dict.name.${type}`, status: true }))
    for (const value of values)
      sys_dict_data.push(
        row(`00000000-0000-5000-8000-${String(sys_dict_data.length + 1).padStart(12, '0')}`, {
          type_id: id,
          label: `dict.${type}.${value}`,
          value,
          sort_order: sys_dict_data.length,
          status: true,
          tag_type: 'info',
          description: null,
        }),
      )
  }

  return { sys_dict_type, sys_dict_data }
}

/** 受管字典 label 的双语翻译行（zh_CN + en_US 各一份；label 从夹具的 dict data 推） */
function dictLocaleRows(data: unknown[]): unknown[] {
  const labels = [
    ...new Set((data as Array<Record<string, unknown>>).map((row) => String(row.label))),
  ]
  const rows: unknown[] = []

  for (const langId of [LANG_ID, EN_LANG_ID]) {
    for (const label of labels) {
      rows.push(
        row(`00000000-0000-5000-8001-${String(rows.length + 1).padStart(12, '0')}`, {
          lang_id: langId,
          key: label,
          value: `t:${label}`,
        }),
      )
    }
  }

  return rows
}

/** 一份"最小合法"的行形态数据集：满足必需表、引用自洽、已裁剪、受管字典值与 contract 全等 */
function validCollections(): Record<string, unknown> {
  const dict = dictCollections()
  return {
    app_setting: [
      row('11111111-1111-5111-8111-111111111111', {
        setting_name: '默认角色',
        setting_key: 'app.default.role',
        setting_value: ROLE_ID,
        setting_type: 'functional',
      }),
      //永久黑名单的写回锚点，必须显式存在（check-seed 机械核对）
      row('22222222-2222-5222-8222-222222222222', {
        setting_name: '黑名单',
        setting_key: 'app.global.ipBlackList',
        setting_value: '[]',
        setting_type: 'functional',
      }),
      // BE-02：OTP 通道的 admin realm 自助注册开关必须显式默认关闭
      row('22222222-2222-5222-8222-222222222223', {
        setting_name: '邮箱验证码',
        setting_key: 'app.auth.email',
        setting_value: JSON.stringify({
          authEnable: 0,
          newUserSignup: 0,
          adminSignup: 0,
          sendEnable: 0,
          verifyFigure: 6,
          verifyTtl: 300,
          sendLimit: 5,
          sendTtl: 600,
          dailyLimit: 0,
        }),
        setting_type: 'auth',
      }),
      row('22222222-2222-5222-8222-222222222224', {
        setting_name: '短信验证码',
        setting_key: 'app.auth.phone',
        setting_value: JSON.stringify({
          authEnable: 0,
          newUserSignup: 0,
          adminSignup: 0,
          sendEnable: 0,
          verifyFigure: 6,
          verifyTtl: 300,
          sendLimit: 5,
          sendTtl: 600,
          dailyLimit: 0,
        }),
        setting_type: 'auth',
      }),
    ],
    sys_dict_data: dict.sys_dict_data,
    sys_dict_type: dict.sys_dict_type,
    sys_lang: [
      row(LANG_ID, { lang: 'zh_CN', sort_order: 2, status: true }),
      row(EN_LANG_ID, { lang: 'en_US', sort_order: 1, status: true }),
    ],
    sys_locale: [
      row('33333333-3333-5333-8333-333333333333', {
        lang_id: LANG_ID,
        key: 'app.base.yes',
        value: '是',
      }),
      // 受管字典的 label 必须在两种语言里都有翻译（C4 增强）
      ...dictLocaleRows(dict.sys_dict_data),
    ],
    // 顶层菜单的 pid 是 null（真实数据就是这么表达的）
    sys_menu: [row(MENU_ID, { pid: null, type: 'catalog', title: '首页' })],
    sys_role: [row(ROLE_ID, { role_name: 'visitor', sort_order: 2, status: true, data_scope: 1 })],
    sys_role_menu: [{ role_id: ROLE_ID, menu_id: MENU_ID }],
    sys_user: [
      row(USER_ID, {
        user_name: 'visitor',
        avatar: null,
        status: true,
        role_mode: 'switchable',
        current_role_id: ROLE_ID,
      }),
    ],
    sys_user_role: [{ user_id: USER_ID, role_id: ROLE_ID }],
  }
}

const details = (root: string): string =>
  collectFindings(root)
    .map((f) => `${f.file} ${f.detail}`)
    .join('\n')

describe('collectFindings —— 正对照与真实仓库', () => {
  it('最小合法数据集零问题', () => {
    expect(collectFindings(makeRepo(validCollections()))).toEqual([])
  })

  it('本仓当前干净（这条会在数据漂移时先红）', () => {
    const root = REPO_ROOT
    expect(collectFindings(root).map((f) => `${f.file} ${f.detail}`)).toEqual([])
  })
})

describe('collectFindings —— 反例（每条判据都要能红）', () => {
  it('缺必需集合', () => {
    const collections = validCollections()
    delete collections.sys_locale
    const found = collectFindings(makeRepo(collections))
    expect(found.some((f) => f.detail.includes('缺少必需集合 sys_locale'))).toBe(true)
    expect(REQUIRED_COLLECTIONS).toContain('sys_locale')
  })

  it('缺 junction 文件（权限会空掉且不报错）', () => {
    const collections = validCollections()
    delete collections.sys_user_role
    const found = collectFindings(makeRepo(collections))
    expect(found.some((f) => f.detail.includes('缺少必需 junction 文件 sys_user_role.json'))).toBe(
      true,
    )
    expect(REQUIRED_JUNCTION_COLLECTIONS).toContain('sys_user_role')
  })

  it('混进刻意不进仓的集合（app_key / shared_area / credential 表）', () => {
    for (const name of FORBIDDEN_COLLECTIONS) {
      const found = collectFindings(makeRepo({ ...validCollections(), [name]: [{ id: 'x' }] }))
      expect(
        found.some((f) => f.file.endsWith(`${name}.json`)),
        name,
      ).toBe(true)
    }
  })

  it('凭据形状的字段名（行形态 key_b64 / 文档形态 keyB64 都要拦）', () => {
    for (const key of ['keyB64', 'key_b64', 'value_hash']) {
      const root = makeRepo({
        ...validCollections(),
        app_setting: [
          {
            id: '11111111-1111-5111-8111-111111111111',
            [key]: 'AAAA',
            setting_key: 'app.default.role',
            setting_value: ROLE_ID,
            setting_type: 'functional',
            created_at: TS,
            updated_at: TS,
          },
        ],
      })
      expect(details(root), key).toContain(`凭据形状的字段 \`${key}\``)
    }
  })

  it('真源被写回 Extended JSON（$oid / $date）', () => {
    const root = makeRepo(validCollections(), {
      'sys_lang.json': JSON.stringify([
        { _id: { $oid: '5fc8e3cd0144eb274c1c9780' }, createdAt: { $date: TS } },
      ]),
    })
    expect(details(root)).toContain('出现 Extended JSON 包装')
  })

  it('sys_user 未裁剪：混进非演示账号', () => {
    const collections = validCollections()
    collections.sys_user = [
      row(USER_ID, { user_name: 'visitor', avatar: null, current_role_id: ROLE_ID }),
      row('44444444-4444-5444-8444-444444444444', {
        user_name: 'someone-real',
        avatar: 'https://cdn.example.com/a.png',
        current_role_id: ROLE_ID,
      }),
    ]
    expect(details(makeRepo(collections))).toContain('内容未按 policy.ts 裁剪')
  })

  it('sys_user 未裁剪：头像外链没置空', () => {
    const collections = validCollections()
    collections.sys_user = [
      row(USER_ID, {
        user_name: 'visitor',
        avatar: 'https://cdn.example.com/a.png',
        current_role_id: ROLE_ID,
      }),
    ]
    expect(details(makeRepo(collections))).toContain('未按 policy.ts 裁剪')
  })

  it('引用完整性：授权行指向不存在的用户/菜单', () => {
    const ghostUser = validCollections()
    ghostUser.sys_user_role = [
      { user_id: '44444444-4444-5444-8444-444444444444', role_id: ROLE_ID },
    ]
    expect(details(makeRepo(ghostUser))).toContain('授权行指向不存在的用户')

    const ghostMenu = validCollections()
    ghostMenu.sys_role_menu = [{ role_id: ROLE_ID, menu_id: GHOST_ID }]
    expect(details(makeRepo(ghostMenu))).toContain('指向不存在的菜单')
  })

  it('引用完整性：默认角色不存在（新用户会落到空角色）', () => {
    const collections = validCollections()
    collections.app_setting = [
      row('11111111-1111-5111-8111-111111111111', {
        setting_key: 'app.default.role',
        setting_value: GHOST_ID,
      }),
    ]
    expect(details(makeRepo(collections))).toContain('app.default.role 指向不存在的角色')
  })

  it('引用完整性：locale 的 lang_id / dict_data 的 type_id 悬空', () => {
    const locale = validCollections()
    locale.sys_locale = [
      row('33333333-3333-5333-8333-333333333333', { lang_id: GHOST_ID, key: 'k' }),
    ]
    expect(details(makeRepo(locale))).toContain('lang_id 指向不存在的语言')

    const dict = validCollections()
    dict.sys_dict_data = [
      row('66666666-6666-5666-8666-666666666666', { type_id: GHOST_ID, label: 'l', value: 'v' }),
    ]
    expect(details(makeRepo(dict))).toContain('type_id 指向不存在的字典类型')
  })

  it('p2-15：缺少 app.global.ipBlackList 显式默认行（黑名单写腿静默 no-op）', () => {
    const collections = validCollections()
    collections.app_setting = [
      row('11111111-1111-5111-8111-111111111111', {
        setting_key: 'app.default.role',
        setting_value: ROLE_ID,
      }),
    ]
    expect(details(makeRepo(collections))).toContain('缺少显式默认行 app.global.ipBlackList')
  })

  it('p2-15：app.global.ipBlackList 的 value 不是合法 JSON 字符串数组', () => {
    const invalidJson = validCollections()
    invalidJson.app_setting = [
      row('11111111-1111-5111-8111-111111111111', {
        setting_key: 'app.default.role',
        setting_value: ROLE_ID,
      }),
      row('22222222-2222-5222-8222-222222222222', {
        setting_key: 'app.global.ipBlackList',
        setting_value: 'not-json',
      }),
    ]
    expect(details(makeRepo(invalidJson))).toContain('app.global.ipBlackList 形态不对')

    const notArray = validCollections()
    notArray.app_setting = [
      row('11111111-1111-5111-8111-111111111111', {
        setting_key: 'app.default.role',
        setting_value: ROLE_ID,
      }),
      row('22222222-2222-5222-8222-222222222222', {
        setting_key: 'app.global.ipBlackList',
        setting_value: '{"ip":"1.2.3.4"}',
      }),
    ]
    expect(details(makeRepo(notArray))).toContain('value 必须是 JSON 字符串数组')
  })

  it('be-02：app.auth.email / app.auth.phone 必须显式带 adminSignup=0（默认关闭）', () => {
    for (const key of ['app.auth.email', 'app.auth.phone'] as const) {
      const missing = validCollections()
      missing.app_setting = (missing.app_setting as Array<Record<string, unknown>>).filter(
        (item) => item.setting_key !== key,
      )
      expect(details(makeRepo(missing)), key).toContain(`缺少显式默认行 ${key}`)

      const enabled = validCollections()
      const rows = enabled.app_setting as Array<Record<string, unknown>>
      const target = rows.find((item) => item.setting_key === key)
      if (target === undefined) throw new Error(`夹具缺少 ${key}`)
      target.setting_value = JSON.stringify({
        authEnable: 0,
        newUserSignup: 0,
        adminSignup: 1,
      })
      expect(details(makeRepo(enabled)), key).toContain(`${key} 形态不对`)
    }
  })

  it('引用完整性：菜单的 pid 指向不存在的菜单', () => {
    const collections = validCollections()
    collections.sys_menu = [row(MENU_ID, { pid: GHOST_ID, title: '首页' })]
    expect(details(makeRepo(collections))).toContain('pid 指向不存在的菜单')
  })

  it('realm：sys_user / sys_role / sys_menu 的值只能是 admin / app', () => {
    const collections = validCollections()
    collections.sys_role = [
      row(ROLE_ID, {
        role_name: 'visitor',
        sort_order: 2,
        status: true,
        data_scope: 1,
        realm: 'evil',
      }),
    ]
    expect(details(makeRepo(collections))).toContain('realm 只能是 admin / app')
  })

  it('realm：sys_user_role 跨 realm 授权 → 报红（app 用户挂 admin 角色）', () => {
    const collections = validCollections()
    collections.sys_user = [
      row(USER_ID, {
        user_name: 'visitor',
        avatar: null,
        status: true,
        role_mode: 'switchable',
        current_role_id: ROLE_ID,
        realm: 'app',
      }),
    ]
    expect(details(makeRepo(collections))).toContain('跨 realm 授权')
  })

  it('realm：sys_role_menu 跨 realm 授权 → 报红（app 角色挂 admin 菜单）', () => {
    const collections = validCollections()
    collections.sys_menu = [
      row(MENU_ID, { pid: null, type: 'catalog', title: '首页', realm: 'admin' }),
    ]
    collections.sys_role = [
      row(ROLE_ID, {
        role_name: 'visitor',
        sort_order: 2,
        status: true,
        data_scope: 1,
        realm: 'app',
      }),
    ]
    expect(details(makeRepo(collections))).toContain('跨 realm 授权')
  })

  it('菜单权限 parity：seed 里出现没有 controller 执行点的死权限 → 报红', () => {
    const withDead = validCollections()
    withDead.sys_menu = [
      row(MENU_ID, {
        pid: null,
        type: 'element',
        title: '删除角色（死权限）',
        permission: 'system:role:delete',
      }),
    ]
    expect(details(makeRepo(withDead))).toContain('不在 contract 权限全集里')
  })

  it('菜单权限 parity：contract 里的真实权限通过（正向对照）', () => {
    const withReal = validCollections()
    withReal.sys_menu = [
      row(MENU_ID, {
        pid: null,
        type: 'element',
        title: '查看用户',
        permission: 'system:user:list',
      }),
    ]
    expect(collectFindings(makeRepo(withReal))).toEqual([])
  })

  it('菜单权限 parity：contract 解析为空时必须抛错（不能静默变成空集）', () => {
    expect(() => parseContractPermissions('export const SystemPermissions = {} as const')).toThrow(
      '没有解析到任何权限串',
    )
  })

  it('菜单权限 parity：contract 注释里的权限串不算数（先剥注释再取串，C4）', () => {
    const contract = [
      "// 已下线：'system:ghost:list' 不应被算进全集",
      "/* 'system:ghost:delete' 同理 */",
      'export const SystemPermissions = {',
      "  USER: { LIST: 'system:user:list' },",
      '} as const',
    ].join('\n')

    const allowed = parseContractPermissions(contract)
    expect(allowed.has('system:user:list')).toBe(true)
    expect(allowed.has('system:ghost:list')).toBe(false)
    expect(allowed.has('system:ghost:delete')).toBe(false)
  })

  it('菜单权限 parity：permission 不是字符串 → 报红（而不是被 String() 洗成合法串）', () => {
    const collections = validCollections()
    collections.sys_menu = [
      row(MENU_ID, { pid: null, type: 'element', title: '坏行', permission: 123 }),
    ]
    expect(details(makeRepo(collections))).toContain('permission 必须是字符串或 null')
  })

  it('菜单权限 parity：contract 文件缺失时 loadContractPermissions 必须抛错', () => {
    const root = makeRepo(validCollections())
    expect(existsSync(join(root, CONTRACT_PERMISSIONS_FILE))).toBe(false)
    expect(() => loadContractPermissions(root)).toThrow()
  })

  it('菜单权限 parity：真实 contract 源码可解析且包含跨域权限值', () => {
    const allowed = loadContractPermissions(REPO_ROOT)
    expect(allowed.size).toBeGreaterThan(100)
    expect(allowed.has('system:user:list')).toBe(true)
    expect(allowed.has('app:key:read')).toBe(true)
    expect(allowed.has('me:auth:opaque:changePassword')).toBe(true)
    expect(allowed.has('app:demo:create')).toBe(false)
    expect(existsSync(join(REPO_ROOT, CONTRACT_PERMISSIONS_FILE))).toBe(true)
  })

  it('字典 parity：seed 缺 contract 值 → 报红（日志/缓存页会显示裸值）', () => {
    const collections = validCollections()
    const data = collections.sys_dict_data as Array<Record<string, unknown>>
    collections.sys_dict_data = data.filter(
      (item) => !(item.type_id === DICT_TYPE_IDS.sys_auth_type && item.value === 'otp'),
    )
    expect(details(makeRepo(collections))).toContain('字典 sys_auth_type 缺少值 `otp`')
  })

  it('字典 parity：seed 多出 contract 没有的死值 → 报红', () => {
    const collections = validCollections()
    collections.sys_dict_data = [
      ...(collections.sys_dict_data as Array<Record<string, unknown>>),
      row('00000000-0000-5000-8000-00000000dead', {
        type_id: DICT_TYPE_IDS.sys_auth_type,
        label: 'dict.sys_auth_type.other.qq',
        value: 'qq',
        sort_order: 99,
        status: true,
        tag_type: 'info',
        description: null,
      }),
    ]
    expect(details(makeRepo(collections))).toContain('字典 sys_auth_type 含 contract 之外的值 `qq`')
  })

  it('字典 parity：受管字典类型行缺失 → 报红（不能因空集恒通过）', () => {
    const collections = validCollections()
    collections.sys_dict_type = (
      collections.sys_dict_type as Array<Record<string, unknown>>
    ).filter((item) => item.type !== 'app_cache_type')
    expect(details(makeRepo(collections))).toContain('缺少受管字典类型 app_cache_type')
  })

  it('字典 parity：同类型同值重复行 → 显式报重复（旧实现 Set 去重后静默通过，C4）', () => {
    const collections = validCollections()
    collections.sys_dict_data = [
      ...(collections.sys_dict_data as Array<Record<string, unknown>>),
      row('00000000-0000-5000-8000-00000000dup0', {
        type_id: DICT_TYPE_IDS.sys_auth_type,
        label: 'dict.sys_auth_type.otp',
        value: 'otp',
        sort_order: 99,
        status: true,
        tag_type: 'info',
        description: null,
      }),
    ]
    expect(details(makeRepo(collections))).toContain('字典 sys_auth_type 的值 `otp` 重复出现')
  })

  it('字典 parity：受管字典 label 缺 en_US 翻译 → 报红（C4）', () => {
    const collections = validCollections()
    collections.sys_locale = (collections.sys_locale as Array<Record<string, unknown>>).filter(
      (item) => !(item.lang_id === EN_LANG_ID && item.key === 'dict.sys_auth_type.otp'),
    )
    expect(details(makeRepo(collections))).toContain(
      '字典 sys_auth_type 的值 `otp` 的 label `dict.sys_auth_type.otp` 在 en_US 的 sys_locale 里不存在',
    )
  })

  it('字典 parity：缺 en_US 语言行 → 报红（翻译完整性无法核对）', () => {
    const collections = validCollections()
    collections.sys_lang = [row(LANG_ID, { lang: 'zh_CN', sort_order: 2, status: true })]
    expect(details(makeRepo(collections))).toContain('缺少语言 en_US 的 sys_lang 行')
  })

  it('字典 parity：app_setting_type / sys_type 已纳入（C4，contract 值集现成）', () => {
    const values = loadContractDictValues(REPO_ROOT)
    expect([...values.get('app_setting_type')!].sort()).toEqual(['auth', 'functional', 'global'])
    expect([...values.get('sys_type')!].sort()).toEqual([
      'error',
      'info',
      'primary',
      'success',
      'warning',
    ])
  })

  it('字典 parity：gbt_sex 按 stringifiedNumber 映射纳入（D13）', () => {
    const values = loadContractDictValues(REPO_ROOT)
    expect([...values.get('gbt_sex')!].sort()).toEqual(['0', '1', '2', '9'])
    expect(DICT_CONTRACT_PARITY.find((entry) => entry.dictType === 'gbt_sex')?.valueMapping).toBe(
      'stringifiedNumber',
    )
  })

  it('字典 parity：gbt_sex 改坏 seed 值 → 报红（映射后仍按全等比对）', () => {
    const collections = validCollections()
    const data = collections.sys_dict_data as Array<Record<string, unknown>>
    collections.sys_dict_data = data.map((item) =>
      item.type_id === DICT_TYPE_IDS.gbt_sex && item.value === '9' ? { ...item, value: '8' } : item,
    )

    const message = details(makeRepo(collections))
    expect(message).toContain('字典 gbt_sex 缺少值 `9`')
    expect(message).toContain('字典 gbt_sex 含 contract 之外的值 `8`')
  })

  it('字典 parity：gbt_sex 改坏 contract 数值 → 报红（映射后仍按全等比对）', () => {
    const contract = new Map(loadContractDictValues(REPO_ROOT))
    // 模拟 contract 侧漏掉 9（如把 UNDESCRIBED 删了），seed 未动
    contract.set('gbt_sex', new Set(['0', '1', '2']))

    const message = collectFindings(
      makeRepo(validCollections()),
      SEED_DIR,
      loadContractPermissions(),
      contract,
    )
      .map((finding) => finding.detail)
      .join('\n')

    expect(message).toContain('字典 gbt_sex 含 contract 之外的值 `9`')
  })

  it('字典 parity：数值常量解析（D13）与形态错误 fail loudly', () => {
    const text = 'export const Gender = {\n  UNKNOWN: 0,\n  MALE: 1,\n} as const'
    expect([...parseContractConstNumberValues(text, 'Gender')].sort()).toEqual([0, 1])

    // 字符串值不会被数值解析器隐式接受（不做 Number('0') 式兜底）
    expect(() =>
      parseContractConstNumberValues("export const Foo = { A: '0' } as const", 'Foo'),
    ).toThrow('没有解析到任何')
    expect(() =>
      parseContractConstNumberValues('export const Foo = { A: 0 } as const', 'Bar'),
    ).toThrow('找不到')
  })

  it('字典 parity：contract 常量块缺失或解析为空都必须抛错（不能静默变空集）', () => {
    expect(() => parseContractConstValues('export const Foo = { A: 1 } as const', 'Foo')).toThrow(
      '没有解析到任何',
    )
    expect(() => parseContractConstValues('export const Bar = {} as const', 'Foo')).toThrow(
      '找不到',
    )
  })

  it('字典 parity：真实 contract 可解析且覆盖 DICT_CONTRACT_PARITY 全表', () => {
    const values = loadContractDictValues(REPO_ROOT)
    expect([...values.keys()].sort()).toEqual(
      DICT_CONTRACT_PARITY.map((entry) => entry.dictType).sort(),
    )
    // 数量是「解析器拿到了完整值集」的哨兵：contract 新增认证方式时同步改这里。
    // 不改成从 seed 派生 —— 那会把 contract ↔ seed 的 parity 变成自证。
    expect(values.get('sys_auth_type')?.size).toBe(11)
    expect(values.get('sys_auth_type')?.has('otp')).toBe(true)
    expect(values.get('sys_auth_type')?.has('googleFedCM')).toBe(true)
    expect(values.get('sys_auth_type')?.has('wechat')).toBe(true)
    expect(values.get('sys_auth_type')?.has('device')).toBe(true)
    // B4：app realm 账号密码登录（WalnutAdminConstDecoratorLogAuthType.APP_PASSWORD）
    expect(values.get('sys_auth_type')?.has('password')).toBe(true)
    expect(values.get('sys_auth_type')?.has('qq')).toBe(false)
    expect(values.get('sys_action_type')?.has('AUTH')).toBe(true)
    expect(values.get('sys_operate_type')?.has('auth.opaque.changePassword')).toBe(true)
    expect(values.get('sys_operate_type')?.has('user.lock.reset')).toBe(true)
    expect([...values.get('app_cache_type')!].sort()).toEqual([
      'auth',
      'built-in',
      'controller',
      'shared',
      'system',
    ])
    expect([...values.get('sys_shared_status')!].sort()).toEqual(['false', 'true'])
  })

  it('行形态：id 不是 uuid / 列集不一致 / junction 带了 id', () => {
    const badId = validCollections()
    badId.sys_lang = [row('l1', { lang: 'zh_CN' })]
    expect(details(makeRepo(badId))).toContain('id 必须是 uuid')

    const ragged = validCollections()
    ragged.sys_locale = [
      row('33333333-3333-5333-8333-333333333333', { lang_id: LANG_ID, key: 'a', value: 'v' }),
      row('77777777-7777-5777-8777-777777777777', { lang_id: LANG_ID, key: 'b' }),
    ]
    expect(details(makeRepo(ragged))).toContain('列集与首行不一致')

    const junctionWithId = validCollections()
    junctionWithId.sys_user_role = [{ id: USER_ID, user_id: USER_ID, role_id: ROLE_ID }]
    expect(details(makeRepo(junctionWithId))).toContain('不该有 id 列')
  })

  it('解析失败（不是行数组）', () => {
    const root = makeRepo(validCollections(), { 'sys_lang.json': '{"oops":1}' })
    expect(details(root)).toContain('解析失败')
  })

  it('未脱敏的个人数据（与 \`db:export:pg --anonymize\` 同一套规则自检）', () => {
    const root = makeRepo({
      ...validCollections(),
      sys_device: [
        row('88888888-8888-5888-8888-888888888888', {
          device_id: 'fp_9f2c41ab77de5510',
          ip: '203.0.113.7',
        }),
      ],
    })
    const found = details(root)
    expect(found).toContain('未脱敏的个人数据：device_id=')
    expect(found).toContain('未脱敏的个人数据：ip=')
  })

  it('未登记的表文件（既不是业务集合也不是 junction）', () => {
    const root = makeRepo({ ...validCollections(), sys_whatever: [] })
    expect(details(root)).toContain('未登记的表文件')
  })

  it('体积预算：单文件超限（该考虑当发版资产发）', () => {
    // 1.1MB 的假数据 —— 只为越过 FILE_BUDGET_BYTES（1MB）
    const big = Array.from({ length: 4000 }, (_, i) =>
      row(`77777777-7777-5777-8777-${String(i).padStart(12, '0')}`, { padding: 'a'.repeat(280) }),
    )
    const root = makeRepo({ ...validCollections(), sys_locale: big })
    expect(details(root)).toContain('超过预算')
  })
})

/**
 * 菜单 ↔ admin 视图对账（C4 / G4）。
 *
 * 实测背景：`resolveViewModules` 在 glob 集合里匹配不到 component 时返回
 * `undefined`，`buildRoutes` 仍然把记录注册进 vue-router —— 菜单访问是空白页，构建与
 * 类型检查都不报错。name 侧：keep-alive 的 include 用菜单 name、组件缓存按
 * `defineOptions({ name })` 匹配，不一致时缓存静默失效。
 */
describe('菜单 ↔ admin 视图对账（C4 / G4）', () => {
  it('真实仓库：admin 视图集合可读且规模合理（门禁面不是空的）', () => {
    const modules = readAdminViewModules(REPO_ROOT)
    expect(modules, 'admin 视图目录必须存在（main() 有前置断言）').not.toBeNull()
    expect(modules!.length, '读到的 .vue 数').toBeGreaterThan(100)
    expect(modules!.some((module) => module.component === 'system/role/index')).toBe(true)
  })

  it('真实仓库：seed 的每个 menu 行都能命中视图且 name 与 defineOptions 一致', () => {
    // 反例在这里手工构造（临时仓库根）；真实数据由「本仓当前干净」整体兜住，
    // 这里显式钉住真实输入的可解析性（防止 readAdminViewModules 演变成静默空集）
    const modules = readAdminViewModules(REPO_ROOT)!
    const menuRows = JSON.parse(
      readFileSync(join(REPO_ROOT, SEED_DIR, 'sys_menu.json'), 'utf8'),
    ) as Array<Record<string, unknown>>
    const findings = collectMenuViewFindings(menuRows, modules, SEED_DIR)
    expect(findings).toEqual([])
  })

  it('真实仓库：contract 菜单枚举可解析（MenuType / MenuTernal 值集非空且未漂移）', () => {
    const enums = loadContractMenuEnums(REPO_ROOT)
    expect([...enums.types].sort()).toEqual(['catalog', 'element', 'menu'])
    expect([...enums.ternals].sort()).toEqual(['external', 'internal', 'none'])
    expect(existsSync(join(REPO_ROOT, CONTRACT_MENU_FILE))).toBe(true)
  })

  it('反例：type 拼成未知值（Menu）→ 报红（否则整行从 component/name 对账里静默消失）', () => {
    // 对账只查 type = 'menu'：'Menu' 会让该行被过滤掉，component/name 判据完全看不到它
    const root = makeRepo(menuCollections({ type: 'Menu' }))
    expect(details(root)).toContain('type 不是 contract MenuType 值集')
  })

  it('反例：ternal 拼成未知值（External）→ 报红（否则会被当成非 none 跳过）', () => {
    const root = makeRepo(menuCollections({ ternal: 'External' }))
    expect(details(root)).toContain('ternal 不是 contract MenuTernal 值集')
  })

  it('glob 锚点：route.ts 的 import.meta.glob 字面量与 ADMIN_VIEWS_DIR 的 fs 枚举口径一致', () => {
    // 门禁按 ADMIN_VIEWS_DIR 递归枚举视图；route.ts 的 glob 一旦改窄（如只收 views/system），
    // 两边判定口径分叉且没有任何报错 —— 这行源码锚点就是分叉的报警器（C4 review）。
    const source = readFileSync(join(REPO_ROOT, ADMIN_ROUTE_FILE), 'utf8')
    expect(
      source,
      `${ADMIN_ROUTE_FILE} 缺 glob 字面量（route.ts 的 glob 改窄 / 换形态了？）`,
    ).toContain(`import.meta.glob('${ADMIN_VIEWS_GLOB}')`)
  })

  it('反例：component 不在 glob 集合 → 报红（空白页且构建不报错）', () => {
    const root = makeRepo(menuCollections({ component: 'system/role/not-exists' }))
    writeView(root, 'system/role/index', 'Role')

    expect(details(root)).toContain('在 apps/admin/src/views 下找不到对应 .vue')
  })

  it('反例：视图 defineOptions name 与 seed 菜单 name 不一致 → 报红（keep-alive 静默失效）', () => {
    const root = makeRepo(menuCollections())
    writeView(root, 'system/role/index', 'RoleTypo')

    expect(details(root)).toContain('与 seed 菜单 name `Role` 不一致')
  })

  it('反例：视图缺 defineOptions({ name }) → 报红', () => {
    const root = makeRepo(menuCollections())
    writeView(root, 'system/role/index', null)

    expect(details(root)).toContain('没有 defineOptions({ name })')
  })

  it('反例：ternal=none 的 menu 行 component 为空 → 报红（会拿到 undefined 组件）', () => {
    const root = makeRepo(menuCollections({ component: '' }))
    writeView(root, 'system/role/index', 'Role')

    expect(details(root)).toContain('但 component 为空')
  })

  it('正对照：component 命中 + name 一致 → 零问题', () => {
    const root = makeRepo(menuCollections())
    writeView(root, 'system/role/index', 'Role')

    expect(collectFindings(root)).toEqual([])
  })

  it('夹具根无 admin 源码时跳过（临时目录），真实门禁由 main() 的前置断言兜住', () => {
    const root = makeRepo(menuCollections())
    expect(readAdminViewModules(root)).toBeNull()
    // 没有视图目录 → 对账面不可用 → collectFindings 不误报（真实路径不会走到这里）
    expect(details(root)).not.toContain('找不到对应 .vue')
  })
})

/**
 * 「什么时候必须手动跑 `pnpm db:seed:verify`」的判据（`seedInputsTouched`）。
 *
 * 为什么这条判据值得用例：**没有任何自动门禁在跑双库对拍**，所以「该跑而没跑」这件事
 * 只能靠这条提示。判据若漏报，提示就不响；若误报，提示会变成噪音（一个开始误报的门禁
 * 等于没有门禁）—— 两个方向都得钉住。
 */
describe('seedInputsTouched —— seed 输入面的判据', () => {
  it('seed 数据目录里的任何文件都算（含新加的表）', () => {
    expect(
      seedInputsTouched([
        'apps/server/db/seed/sys_user.json',
        'apps/server/db/seed/sys_brand_new_table.json',
      ]),
    ).toEqual(['apps/server/db/seed/sys_user.json', 'apps/server/db/seed/sys_brand_new_table.json'])
  })

  it('三个 TS 输入面都算（reshape / policy / seed-pg：改它们等于改「导出的什么」）', () => {
    const inputs = [
      'tooling/scripts/src/db/seed-reshape.ts',
      'tooling/scripts/src/db/policy.ts',
      'tooling/scripts/src/db/seed-pg.ts',
    ]
    expect(seedInputsTouched(inputs)).toEqual(inputs)
  })

  it('无关路径不命中（相邻文件 / 前缀相似的目录都不许误报）', () => {
    expect(
      seedInputsTouched([
        'apps/server/db/seed-pg-notes.md', // 只是前几个字符与 seed/ 相同
        'tooling/scripts/src/db/seed-verify.ts', // 对拍脚本本身：改它不改变数据集
        'tooling/scripts/src/db/policy.spec.ts',
        'tooling/scripts/src/ci/check-seed.ts',
        'apps/admin/src/main.ts',
      ]),
    ).toEqual([])
  })

  it('空 diff ⇒ 空结果（提示不响），且不改动入参', () => {
    const input = ['apps/server/db/seed/sys_menu.json', 'apps/admin/src/main.ts'] as const
    expect(seedInputsTouched([])).toEqual([])
    expect(seedInputsTouched(input)).toEqual(['apps/server/db/seed/sys_menu.json'])
    expect(input.length).toBe(2)
  })
})
