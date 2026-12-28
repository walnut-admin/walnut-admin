/**
 * 组织 / 角色 / 人员 / 偏好 6+3 张表（org + RBAC）。
 * 行顺序与 PG 物理列顺序一致（manifest.columns 取首行键序）。
 */
import {
  DEMO_ROLE_DEPTS,
  DEMO_ROLE_MENU_GRANTS,
  DEPT_SEEDS,
  deptName,
  PEOPLE,
  POST_SEEDS,
  postName,
  PRIMARY_DEVICE,
  resolveSeedMenuId,
  ROLE_SEEDS,
} from '../catalog.ts'
import { atLocal, cnDateTime, iso } from '../time.ts'
import {
  deptIdFor,
  employeeIdFor,
  employeeNoFor,
  postIdFor,
  preferenceIdFor,
  roleIdFor,
  userIdFor,
} from './helpers.ts'

type Row = Record<string, unknown>

export interface OrgBuildResult {
  tables: {
    sys_dept: Row[]
    sys_post: Row[]
    sys_role: Row[]
    sys_user: Row[]
    sys_employee: Row[]
    sys_role_menu: Row[]
    sys_role_dept: Row[]
    sys_user_role: Row[]
    sys_user_preference: Row[]
  }
  /** 每表固定列顺序（给 manifest / 校验） */
  columns: Record<string, readonly string[]>
}

const COLUMNS = {
  sys_dept: [
    'id',
    'parent_id',
    'dept_code',
    'dept_name',
    'leader',
    'phone',
    'email',
    'sort_order',
    'status',
    'created_at',
    'updated_at',
  ],
  sys_post: [
    'id',
    'post_code',
    'post_name',
    'sort_order',
    'status',
    'remark',
    'created_at',
    'updated_at',
  ],
  sys_role: [
    'id',
    'role_name',
    'description',
    'sort_order',
    'status',
    'data_scope',
    'is_super',
    'is_read_only',
    'require_mfa',
    'is_protected',
    'created_at',
    'updated_at',
  ],
  sys_user: [
    'id',
    'user_name',
    'nick_name',
    'age',
    'gender',
    'avatar',
    'description',
    'status',
    'role_mode',
    'current_role_id',
    'mfa_setup',
    'dept_id',
    'created_at',
    'updated_at',
  ],
  sys_employee: [
    'id',
    'employee_no',
    'employee_name',
    'dept_id',
    'post_id',
    'user_id',
    'entry_date',
    'status',
    'created_at',
    'updated_at',
  ],
  sys_role_menu: ['role_id', 'menu_id'],
  sys_role_dept: ['role_id', 'dept_id'],
  sys_user_role: ['user_id', 'role_id'],
  sys_user_preference: [
    'id',
    'user_id',
    'font_size',
    'dark',
    'reduced_motion',
    'color_mode',
    'cvd',
    'locale',
    'layout_mode',
    'layout',
    'created_at',
    'updated_at',
  ],
} as const

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function buildOrg(anchor: Date): OrgBuildResult {
  // ---- sys_dept ----
  const deptCreatedBase = atLocal(anchor, 40, '09:00')
  const sys_dept: Row[] = DEPT_SEEDS.map((dept, index) => {
    const created = new Date(deptCreatedBase.getTime() + index * 17_000)
    // 内容运营部负责人变更（12-17，见操作日志）——与 operate 剧本对齐
    const updated = dept.key === 'OPS-CONTENT' ? atLocal(anchor, 1, '15:10') : created
    return {
      id: deptIdFor(dept.key),
      parent_id: dept.parent === null ? null : deptIdFor(dept.parent),
      dept_code: dept.code,
      dept_name: dept.name,
      leader: dept.leader,
      phone: dept.phone,
      email: dept.email,
      sort_order: dept.sortOrder,
      status: dept.status,
      created_at: iso(created),
      updated_at: iso(updated),
    }
  })

  // ---- sys_post ----
  const postCreatedBase = atLocal(anchor, 30, '09:40')
  const sys_post: Row[] = POST_SEEDS.map((post, index) => {
    const created = new Date(postCreatedBase.getTime() + index * 23_000)
    return {
      id: postIdFor(post.key),
      post_code: post.code,
      post_name: post.name,
      sort_order: post.sortOrder,
      status: 'enabled',
      remark: post.remark,
      created_at: iso(created),
      updated_at: iso(created),
    }
  })

  // ---- sys_role（只新增 3 个 demo 角色；created/updated 与 operate 剧本对齐）----
  const roleCreated = {
    'ops-engineer': atLocal(anchor, 31, '10:05'),
    auditor: atLocal(anchor, 31, '10:12'),
    'hr-specialist': atLocal(anchor, 31, '10:20'),
  } as Record<string, Date>
  const sys_role: Row[] = ROLE_SEEDS.map((role) => {
    const created = roleCreated[role.key] as Date
    const updated = role.key === 'auditor' ? atLocal(anchor, 7, '14:10') : created
    return {
      id: roleIdFor(role.key),
      role_name: role.roleName,
      description: role.description,
      sort_order: role.sortOrder,
      status: true,
      data_scope: role.dataScope,
      is_super: role.isSuper,
      is_read_only: role.isReadOnly,
      require_mfa: role.requireMfa,
      is_protected: role.isProtected,
      created_at: iso(created),
      updated_at: iso(updated),
    }
  })

  // ---- sys_user ----
  const sys_user: Row[] = PEOPLE.map((person) => {
    const created =
      person.key === 'fang.yian'
        ? atLocal(anchor, 24, '09:30')
        : person.dept === null
          ? cnDateTime(`${person.createdDate ?? '2025-01-01'} 10:00`)
          : cnDateTime(`${person.entryDate ?? '2020-01-01'} 09:30`)
    let updated: Date
    if (person.key === 'wen.shuyan') updated = atLocal(anchor, 2, '09:32')
    else if (person.key === 'fang.yian') updated = atLocal(anchor, 1, '18:00')
    else if (person.key === 'gu.chengan') updated = atLocal(anchor, 0, '21:45')
    else if (person.dept === null) {
      const idx = PEOPLE.indexOf(person)
      updated = atLocal(anchor, 1 + (idx % 8), `${10 + (idx % 9)}:${pad2((idx * 13) % 60)}`)
    } else {
      const idx = PEOPLE.indexOf(person)
      updated = atLocal(anchor, 1 + (idx % 10), `${10 + (idx % 8)}:${pad2((idx * 7) % 60)}`)
    }
    if (updated.getTime() < created.getTime()) updated = created
    const description =
      person.dept === null
        ? '演示用户｜小程序 / 移动端｜无登录凭证'
        : `演示人员｜${deptName(person.dept as string)} · ${postName(person.post as string)}｜无登录凭证`
    return {
      id: userIdFor(person.key),
      user_name: person.userName,
      nick_name: person.name,
      age: person.age,
      gender: person.gender,
      avatar: null,
      description,
      status: person.status,
      role_mode: person.roleMode,
      current_role_id: roleIdFor(person.currentRole),
      mfa_setup: false,
      dept_id: person.dept === null ? null : deptIdFor(person.dept),
      created_at: iso(created),
      updated_at: iso(updated),
    }
  })

  // ---- sys_employee（19 个组织成员，一一对应；无部门演示账号无职工行）----
  const sys_employee: Row[] = PEOPLE.filter((person) => person.dept !== null).map((person) => {
    const idx = PEOPLE.indexOf(person)
    const isNewHire = person.key === 'fang.yian'
    const entry =
      person.key === 'fang.yian'
        ? atLocal(anchor, 24, '00:00')
        : cnDateTime(`${person.entryDate as string} 00:00`)
    const created =
      person.key === 'fang.yian'
        ? atLocal(anchor, 24, '09:35')
        : cnDateTime(`${person.entryDate as string} 09:35`)
    let updated: Date
    if (person.key === 'tang.kexin') updated = atLocal(anchor, 18, '10:30')
    else if (person.key === 'wen.shuyan') updated = atLocal(anchor, 2, '09:35')
    else if (isNewHire) updated = atLocal(anchor, 1, '18:05')
    else updated = atLocal(anchor, 1 + (idx % 9), `${11 + (idx % 6)}:${pad2((idx * 11) % 60)}`)
    if (updated.getTime() < created.getTime()) updated = created
    return {
      id: employeeIdFor(person.key),
      employee_no: employeeNoFor(person.key),
      employee_name: person.name,
      dept_id: deptIdFor(person.dept as string),
      post_id: postIdFor(person.post as string),
      user_id: userIdFor(person.key),
      entry_date: iso(entry),
      status: person.employeeStatus,
      created_at: iso(created),
      updated_at: iso(updated),
    }
  })

  // ---- junctions ----
  const sys_role_menu: Row[] = []
  for (const role of ROLE_SEEDS) {
    const grants = DEMO_ROLE_MENU_GRANTS[role.key]
    if (grants === undefined) throw new Error(`demo 角色 ${role.key} 缺菜单授权`)
    for (const grant of grants) {
      sys_role_menu.push({ role_id: roleIdFor(role.key), menu_id: resolveSeedMenuId(grant) })
    }
  }

  const sys_role_dept: Row[] = []
  for (const [roleKey, deptKeys] of Object.entries(DEMO_ROLE_DEPTS)) {
    for (const deptKey of deptKeys) {
      sys_role_dept.push({ role_id: roleIdFor(roleKey), dept_id: deptIdFor(deptKey) })
    }
  }

  const sys_user_role: Row[] = []
  for (const person of PEOPLE) {
    for (const roleKey of person.roles) {
      sys_user_role.push({ user_id: userIdFor(person.key), role_id: roleIdFor(roleKey) })
    }
  }

  // ---- sys_user_preference（21 个用户各 1 行；偏好有差异，展示/无障碍/多语言）----
  const sys_user_preference: Row[] = PEOPLE.map((person) => {
    const userRow = sys_user.find((row) => row.id === userIdFor(person.key)) as Row
    const fontSizes: Record<string, number> = { 'gu.chengan': 16, 'jiang.wanqing': 12 }
    const colorModes: Record<string, string> = {
      'bai.lu': 'cafe',
      'song.qinghe': 'contrast',
      'xu.jianing': 'grayscale',
    }
    const dark = person.key === 'zhou.zimo' || person.key === 'lu.mingxuan'
    const reducedMotion = person.key === 'song.qinghe'
    const cvd = person.key === 'duan.chengze' ? 'deuteranopia' : null
    const locale = person.key === 'chen.hao' || person.key === 'gu.nian' ? 'en_US' : 'zh_CN'
    const topMenu =
      person.key === 'lin.yue' || person.key === 'zhou.zimo' || person.key === 'bai.lu'
    return {
      id: preferenceIdFor(person.key),
      user_id: userIdFor(person.key),
      font_size: fontSizes[person.key] ?? 14,
      dark,
      reduced_motion: reducedMotion,
      color_mode: colorModes[person.key] ?? 'default',
      cvd,
      locale,
      layout_mode: topMenu ? 'top-menu' : 'left-menu',
      layout: {},
      created_at: userRow.created_at as string,
      updated_at: userRow.updated_at as string,
    }
  })

  return {
    tables: {
      sys_dept,
      sys_post,
      sys_role,
      sys_user,
      sys_employee,
      sys_role_menu,
      sys_role_dept,
      sys_user_role,
      sys_user_preference,
    },
    columns: COLUMNS,
  }
}

/** 主设备映射（校验器也会用；此处 re-export 防 builder 各自引用） */
export { PRIMARY_DEVICE }
