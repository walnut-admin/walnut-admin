import type { EntityTarget, ObjectLiteral } from 'typeorm'
import type { IWalnutAdminDataScopeEntityConfig } from '../data-scope'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  WalnutAdminConstDataScope,
  WalnutAdminConstDataScopeMode,
} from '@walnut-server/const/app/dataScope'
import { And, Equal, getMetadataArgsStorage, In, IsNull } from 'typeorm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  buildWalnutDataScopeFindWhere,
  buildWalnutDataScopeSqlPredicate,
  getWalnutDataScopeEntityConfig,
  mergeWalnutDataScopeFindWhere,
  resolveWalnutDataScopeDeptUpdate,
  toWalnutDataScopeMode,
  WALNUT_DATA_SCOPE_ENTITIES,
  WALNUT_DATA_SCOPE_EXEMPT_ENTITIES,
} from '../data-scope'

/**
 * 数据权限注册表守卫 + 谓词纯函数（apps/docs/src/zh-CN/content/plans/data-scope-design.md §4 要点 3/4）。
 *
 * ① 注册完整性：**glob 全仓 `*.entity.ts` 动态 import**（不依赖 data-scope.ts 的显式
 *    import 清单 —— 否则新增实体只要没被 data-scope import 就天然逃过守卫），
 *    每张实体表必须逐张分类：注册（强制过滤）或豁免（逐条理由）。
 * ② 注册项真实：scopeColumn 必须是实体真实列；entity 必须是真实表。
 * ③ 谓词语义：ALL/SELF/CUSTOM/allowAnonymous/空集默认拒绝，SQL 与 FindOptions 两形态同源。
 */

function listEntityFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...listEntityFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.entity.ts')) {
      found.push(full)
    }
  }
  return found
}

/** 本 spec 加载到的实体文件数（0 = glob 路径失效，守卫本身就是摆设） */
let loadedEntityFiles = 0

beforeAll(async () => {
  // 实体随 system 域下沉 libs（system / identity / repository 的 sys_deleted），
  // 动态加载面跟着扩到 libs —— 注册完整性的 glob 必须看见全部实体表。
  const entityDirs = [
    resolve(process.cwd(), 'apps/api/src/modules'),
    resolve(process.cwd(), 'libs'),
  ]
  const files = entityDirs.flatMap((dir) => listEntityFiles(dir))

  // 动态 import（路径式）与 dto-entity drift spec 同款：commonjs tsconfig 下不能用
  // import.meta.glob；vitest 对绝对路径动态 import 走同一 transform 管道。
  for (const file of files) {
    await import(pathToFileURL(file).href)
  }

  loadedEntityFiles = files.length
})

function entityTableName(target: EntityTarget<ObjectLiteral>): string | undefined {
  return getMetadataArgsStorage().tables.find((table) => table.target === target)?.name
}

/** EntityTarget 可能是 string / 类 / EntitySchema —— 测试里只用于报错信息 */
function targetName(target: EntityTarget<ObjectLiteral>): string {
  if (typeof target === 'string') {
    return target
  }
  return 'name' in target && typeof target.name === 'string' ? target.name : '<unnamed>'
}

function entityPropertyNames(target: EntityTarget<ObjectLiteral>): Set<string> {
  const columns = getMetadataArgsStorage()
    .columns.filter((column) => column.target === target)
    .map((column) => column.propertyName)
  const prototype = Object.getOwnPropertyNames((target as { prototype: object }).prototype).filter(
    (name) => name !== 'constructor',
  )

  return new Set([...columns, ...prototype])
}

/**
 * sys_user 的 owner 是主键 id 本身（SELF = 本人账号行）——注册完整性由
 * 「逐张分类」测试覆盖（sys_user 已注册，scopeColumn = id）。
 */

describe('数据权限注册表（注册 = 强制过滤；未注册 = 显式豁免）', () => {
  it('glob 加载到了实体文件（防止守卫因路径失效变成空断言）', () => {
    expect(loadedEntityFiles).toBeGreaterThan(0)
  })

  it('每张实体表都被显式分类（注册或豁免）——新增实体不登记即红', () => {
    const tables = getMetadataArgsStorage().tables.map(
      (table) => table.target as EntityTarget<ObjectLiteral>,
    )
    const registered = new Set(WALNUT_DATA_SCOPE_ENTITIES.map((config) => config.entity))
    const exempt = new Set(WALNUT_DATA_SCOPE_EXEMPT_ENTITIES.map((item) => item.entity))

    const unclassified = tables
      .filter((target) => !registered.has(target) && !exempt.has(target))
      .map((target) => entityTableName(target) ?? targetName(target))

    expect(
      unclassified,
      '实体未登记进 WALNUT_DATA_SCOPE_ENTITIES 或 WALNUT_DATA_SCOPE_EXEMPT_ENTITIES',
    ).toEqual([])

    // 反向：清单里写了不存在的实体（改名/删除后未同步）
    const tableSet = new Set(tables)
    expect(
      [...registered, ...exempt]
        .filter((target) => !tableSet.has(target))
        .map((target) => entityTableName(target) ?? targetName(target)),
    ).toEqual([])
  })

  it('注册项 ↔ 豁免项互斥且各自唯一', () => {
    const registered = WALNUT_DATA_SCOPE_ENTITIES.map((config) => config.entity)
    const exempt = WALNUT_DATA_SCOPE_EXEMPT_ENTITIES.map((item) => item.entity)

    expect(new Set(registered).size).toBe(registered.length)
    expect(new Set(exempt).size).toBe(exempt.length)
    expect(registered.filter((entity) => exempt.includes(entity))).toEqual([])
  })

  it('注册的 scopeColumn / deptColumn 是实体真实列（属性名口径，TypeORM 负责列名映射）', () => {
    const problems: string[] = []

    for (const config of WALNUT_DATA_SCOPE_ENTITIES) {
      const props = entityPropertyNames(config.entity)
      if (!props.has(config.scopeColumn)) {
        problems.push(`${entityTableName(config.entity)}.${config.scopeColumn} 不是实体属性`)
      }
      if (config.deptColumn !== undefined && !props.has(config.deptColumn)) {
        problems.push(
          `${entityTableName(config.entity)}.${config.deptColumn}（deptColumn）不是实体属性`,
        )
      }
      if (config.note.trim() === '') {
        problems.push(`${entityTableName(config.entity)} 缺少注册理由`)
      }
    }

    expect(problems).toEqual([])
  })

  it('豁免清单每一条都有非空理由', () => {
    const missing = WALNUT_DATA_SCOPE_EXEMPT_ENTITIES.filter(
      ({ reason }) => reason.trim() === '',
    ).map(({ entity }) => entityTableName(entity) ?? targetName(entity))

    expect(missing).toEqual([])
  })

  it('二期注册清单快照（改清单必须同步本 spec 与文档）', () => {
    const names = WALNUT_DATA_SCOPE_ENTITIES.map((config) => entityTableName(config.entity)).sort(
      (a, b) => (a ?? '').localeCompare(b ?? ''),
    )

    expect(names).toEqual([
      'app_demo',
      'app_monitor_user',
      'sys_deleted',
      'sys_employee',
      'sys_log_auth',
      'sys_log_operate',
      'sys_user',
    ])
  })

  it('getWalnutDataScopeEntityConfig 按实体类引用命中（未注册返回 undefined）', () => {
    const demoConfig = getWalnutDataScopeEntityConfig(
      WALNUT_DATA_SCOPE_ENTITIES.find((config) => entityTableName(config.entity) === 'app_demo')!
        .entity,
    )

    expect(demoConfig?.scopeColumn).toBe('createdBy')
    // 二期：行级部门归属列入注册 + create 双回填开启
    expect(demoConfig?.deptColumn).toBe('deptId')
    expect(demoConfig?.fillDeptOnCreate).toBe(true)
    // / L1：行级归属由 create 派生 → update 一律 strip
    expect(demoConfig?.deptUpdatePolicy).toBe('strip')
    // 其余含 deptColumn 的注册实体走缺省 validate（未显式登记）
    const employeeConfig = WALNUT_DATA_SCOPE_ENTITIES.find(
      (config) => entityTableName(config.entity) === 'sys_employee',
    )
    expect(employeeConfig?.deptColumn).toBe('deptId')
    expect(employeeConfig?.deptUpdatePolicy).toBeUndefined()
    expect(
      getWalnutDataScopeEntityConfig(WALNUT_DATA_SCOPE_EXEMPT_ENTITIES[0]?.entity),
    ).toBeUndefined()
  })

  it('deptUpdatePolicy 全量映射 + 不变量（strip ⇒ 有 deptColumn）', () => {
    const byTable = new Map(
      WALNUT_DATA_SCOPE_ENTITIES.map((config) => [entityTableName(config.entity), config]),
    )

    // 全量策略映射：唯一 strip 是 app_demo；sys_user / sys_employee 走缺省 validate
    expect(byTable.get('app_demo')?.deptUpdatePolicy).toBe('strip')
    expect(byTable.get('sys_user')?.deptColumn).toBe('deptId')
    expect(byTable.get('sys_user')?.deptUpdatePolicy ?? 'validate').toBe('validate')
    expect(byTable.get('sys_employee')?.deptColumn).toBe('deptId')
    expect(byTable.get('sys_employee')?.deptUpdatePolicy ?? 'validate').toBe('validate')

    // 不变量：strip 不能出现在没有 deptColumn 的注册项上（剔除一个不存在的列是配置错误）
    expect(
      WALNUT_DATA_SCOPE_ENTITIES.filter(
        (config) => config.deptUpdatePolicy === 'strip' && config.deptColumn === undefined,
      ),
    ).toEqual([])
  })
})

describe('数据权限谓词（决策层 → 执行层单点）', () => {
  // app_demo：owner + dept 列（二期起两个维度都在）
  const config = WALNUT_DATA_SCOPE_ENTITIES.find(
    (item) => entityTableName(item.entity) === 'app_demo',
  )!
  // sys_employee：owner + dept 列（的部门端到端靶表）
  const deptConfig = WALNUT_DATA_SCOPE_ENTITIES.find(
    (item) => entityTableName(item.entity) === 'sys_employee',
  )!
  // 无 dept 列的注册实体形态（系统表类）：部门系档位默认拒绝 / 6 档退化为仅 SELF
  const noDeptConfig: IWalnutAdminDataScopeEntityConfig = { ...config, deptColumn: undefined }
  const anonymousConfig: IWalnutAdminDataScopeEntityConfig = {
    ...config,
    allowAnonymous: true,
  }
  const userId = '11111111-1111-4111-8111-111111111111'
  const deptA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const deptChild = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

  it('aLL → 不注入谓词（null）', () => {
    expect(
      buildWalnutDataScopeSqlPredicate(
        config,
        { mode: WalnutAdminConstDataScopeMode.ALL },
        userId,
        'entity',
      ),
    ).toBeNull()
    expect(
      buildWalnutDataScopeFindWhere(config, { mode: WalnutAdminConstDataScopeMode.ALL }, userId),
    ).toBeNull()
  })

  it('sELF → owner = 当前用户（参数化）', () => {
    const predicate = buildWalnutDataScopeSqlPredicate(
      config,
      { mode: WalnutAdminConstDataScopeMode.SELF },
      userId,
      'entity',
    )

    expect(predicate).toEqual({
      clause: 'entity.createdBy = :walnut_data_scope_user',
      params: { walnut_data_scope_user: userId },
    })

    expect(
      buildWalnutDataScopeFindWhere(config, { mode: WalnutAdminConstDataScopeMode.SELF }, userId),
    ).toEqual([{ createdBy: userId }])
  })

  it('sELF + allowAnonymous → 并上 owner IS NULL', () => {
    const predicate = buildWalnutDataScopeSqlPredicate(
      anonymousConfig,
      { mode: WalnutAdminConstDataScopeMode.SELF },
      userId,
      'entity',
    )

    expect(predicate?.clause).toBe(
      '(entity.createdBy = :walnut_data_scope_user OR entity.createdBy IS NULL)',
    )

    const where = buildWalnutDataScopeFindWhere(
      anonymousConfig,
      { mode: WalnutAdminConstDataScopeMode.SELF },
      userId,
    )
    expect(where).toHaveLength(2)
  })

  it('dEPT → dept 列 IN (:...deptIds)（去重）', () => {
    const predicate = buildWalnutDataScopeSqlPredicate(
      deptConfig,
      { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA, deptA, ''] },
      userId,
      'entity',
    )

    expect(predicate).toEqual({
      clause: 'entity.deptId IN (:...walnut_data_scope_depts)',
      params: { walnut_data_scope_depts: [deptA] },
    })

    expect(
      buildWalnutDataScopeFindWhere(
        deptConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA] },
        userId,
      ),
    ).toEqual([{ deptId: In([deptA]) }])
  })

  it('dEPT_AND_CHILD / cUSTOM → 同一部门谓词（子树/清单已在解析器展开）', () => {
    for (const mode of [
      WalnutAdminConstDataScopeMode.DEPT_AND_CHILD,
      WalnutAdminConstDataScopeMode.CUSTOM,
    ]) {
      const predicate = buildWalnutDataScopeSqlPredicate(
        deptConfig,
        { mode, deptIds: [deptA, deptChild] },
        userId,
        'entity',
      )

      expect(predicate?.clause).toBe('entity.deptId IN (:...walnut_data_scope_depts)')
      expect(predicate?.params.walnut_data_scope_depts).toEqual([deptA, deptChild])
    }
  })

  it('部门系档位 + 空集 → 恒假（默认拒绝，不猜 ALL）', () => {
    for (const mode of [
      WalnutAdminConstDataScopeMode.DEPT,
      WalnutAdminConstDataScopeMode.DEPT_AND_CHILD,
      WalnutAdminConstDataScopeMode.CUSTOM,
    ]) {
      expect(
        buildWalnutDataScopeSqlPredicate(deptConfig, { mode, deptIds: [] }, userId, 'entity'),
      ).toEqual({ clause: '1 = 0', params: {} })
      expect(buildWalnutDataScopeFindWhere(deptConfig, { mode, deptIds: [] }, userId)).toBe('deny')
    }
  })

  it('部门系档位 + 实体无 dept 列 → 恒假（无部门维度的注册实体 fail-closed）', () => {
    expect(
      buildWalnutDataScopeSqlPredicate(
        noDeptConfig,
        { mode: WalnutAdminConstDataScopeMode.CUSTOM, deptIds: [deptA] },
        userId,
        'entity',
      ),
    ).toEqual({ clause: '1 = 0', params: {} })

    expect(
      buildWalnutDataScopeFindWhere(
        noDeptConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA] },
        userId,
      ),
    ).toBe('deny')
  })

  it('dEPT_OR_SELF → owner = user OR dept IN deptIds', () => {
    const predicate = buildWalnutDataScopeSqlPredicate(
      deptConfig,
      { mode: WalnutAdminConstDataScopeMode.DEPT_OR_SELF, deptIds: [deptA] },
      userId,
      'entity',
    )

    expect(predicate).toEqual({
      clause:
        '(entity.userId = :walnut_data_scope_user OR entity.deptId IN (:...walnut_data_scope_depts))',
      params: {
        walnut_data_scope_user: userId,
        walnut_data_scope_depts: [deptA],
      },
    })

    expect(
      buildWalnutDataScopeFindWhere(
        deptConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT_OR_SELF, deptIds: [deptA] },
        userId,
      ),
    ).toEqual([{ userId }, { deptId: In([deptA]) }])
  })

  it('dEPT_OR_SELF + 显式 userIds → owner IN (:...userIds)（并集语义）', () => {
    const predicate = buildWalnutDataScopeSqlPredicate(
      deptConfig,
      {
        mode: WalnutAdminConstDataScopeMode.DEPT_OR_SELF,
        deptIds: [deptA],
        userIds: [userId, 'other'],
      },
      userId,
      'entity',
    )

    expect(predicate?.clause).toBe(
      '(entity.userId IN (:...walnut_data_scope_users) OR entity.deptId IN (:...walnut_data_scope_depts))',
    )
    expect(predicate?.params.walnut_data_scope_users).toEqual([userId, 'other'])
  })

  it('dEPT_OR_SELF + 无 dept 列 → 退化为仅 SELF（不泄露）', () => {
    const predicate = buildWalnutDataScopeSqlPredicate(
      noDeptConfig,
      { mode: WalnutAdminConstDataScopeMode.DEPT_OR_SELF, deptIds: [deptA] },
      userId,
      'entity',
    )

    expect(predicate).toEqual({
      clause: '(entity.createdBy = :walnut_data_scope_user)',
      params: { walnut_data_scope_user: userId },
    })
  })

  it('dEPT_OR_SELF + allowAnonymous → 并上 owner IS NULL', () => {
    const predicate = buildWalnutDataScopeSqlPredicate(
      { ...deptConfig, allowAnonymous: true },
      { mode: WalnutAdminConstDataScopeMode.DEPT_OR_SELF, deptIds: [deptA] },
      userId,
      'entity',
    )

    expect(predicate?.clause).toBe(
      '(entity.userId = :walnut_data_scope_user OR entity.deptId IN (:...walnut_data_scope_depts) OR entity.userId IS NULL)',
    )
  })

  it('merge：业务条件与每个 scope 分支做 AND（OR 数组展开）', () => {
    const scope = buildWalnutDataScopeFindWhere(
      anonymousConfig,
      { mode: WalnutAdminConstDataScopeMode.SELF },
      userId,
    )
    const merged = mergeWalnutDataScopeFindWhere({ demoString: 'x' }, scope)

    expect(merged).toEqual([
      { demoString: 'x', createdBy: userId },
      { demoString: 'x', createdBy: IsNull() },
    ])
  })

  it('merge：deny 原样上抛（调用方按查无此行处理）', () => {
    expect(mergeWalnutDataScopeFindWhere({}, 'deny')).toBe('deny')
  })

  it('merge：同列业务条件与 scope 条件冲突 → AND 合取（不允许 scope 覆盖业务条件）', () => {
    // readById 的形态：base={ id: 目标行 }，SELF scope={ id: 当前用户 }。
    // 旧实现对象展开后者覆盖前者 → 任意 id 都命中当前用户自己的行。
    const scope = buildWalnutDataScopeFindWhere(
      { scopeColumn: 'id' } as IWalnutAdminDataScopeEntityConfig,
      { mode: WalnutAdminConstDataScopeMode.SELF },
      userId,
    )

    expect(mergeWalnutDataScopeFindWhere({ id: 'target-user-id' }, scope)).toEqual([
      { id: And(Equal('target-user-id'), Equal(userId)) },
    ])
  })

  it('merge：同列值相同也合取（语义等价，保持唯一形态）', () => {
    const scope = buildWalnutDataScopeFindWhere(
      { scopeColumn: 'id' } as IWalnutAdminDataScopeEntityConfig,
      { mode: WalnutAdminConstDataScopeMode.SELF },
      userId,
    )

    expect(mergeWalnutDataScopeFindWhere({ id: userId }, scope)).toEqual([
      { id: And(Equal(userId), Equal(userId)) },
    ])
  })

  it('merge：业务条件未给（undefined）时 scope 独占该列（不产生 Equal(undefined)）', () => {
    const scope = buildWalnutDataScopeFindWhere(
      { scopeColumn: 'id' } as IWalnutAdminDataScopeEntityConfig,
      { mode: WalnutAdminConstDataScopeMode.SELF },
      userId,
    )

    expect(mergeWalnutDataScopeFindWhere({ id: undefined }, scope)).toEqual([{ id: userId }])
  })

  it('toWalnutDataScopeMode：1..6 映射，非法值 null', () => {
    expect(toWalnutDataScopeMode(WalnutAdminConstDataScope.ALL)).toBe(
      WalnutAdminConstDataScopeMode.ALL,
    )
    expect(toWalnutDataScopeMode(WalnutAdminConstDataScope.CUSTOM)).toBe(
      WalnutAdminConstDataScopeMode.CUSTOM,
    )
    expect(toWalnutDataScopeMode(WalnutAdminConstDataScope.DEPT)).toBe(
      WalnutAdminConstDataScopeMode.DEPT,
    )
    expect(toWalnutDataScopeMode(WalnutAdminConstDataScope.DEPT_AND_CHILD)).toBe(
      WalnutAdminConstDataScopeMode.DEPT_AND_CHILD,
    )
    expect(toWalnutDataScopeMode(WalnutAdminConstDataScope.SELF)).toBe(
      WalnutAdminConstDataScopeMode.SELF,
    )
    expect(toWalnutDataScopeMode(WalnutAdminConstDataScope.DEPT_OR_SELF)).toBe(
      WalnutAdminConstDataScopeMode.DEPT_OR_SELF,
    )
    expect(toWalnutDataScopeMode(0)).toBeNull()
    expect(toWalnutDataScopeMode(7)).toBeNull()
    expect(toWalnutDataScopeMode(null)).toBeNull()
  })
})

describe('数据权限 dept 列的 update 决策（批 4 / L1）', () => {
  // validate（缺省）与 strip 两形态都用 app_demo 的注册项派生
  const demoConfig = WALNUT_DATA_SCOPE_ENTITIES.find(
    (item) => entityTableName(item.entity) === 'app_demo',
  )!
  const validateConfig: IWalnutAdminDataScopeEntityConfig = {
    ...demoConfig,
    deptUpdatePolicy: undefined,
  }
  const stripConfig: IWalnutAdminDataScopeEntityConfig = {
    ...demoConfig,
    deptUpdatePolicy: 'strip',
  }
  const noDeptConfig: IWalnutAdminDataScopeEntityConfig = {
    ...validateConfig,
    deptColumn: undefined,
  }
  const deptA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const deptChild = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const deptB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

  it('aLL → 不限制（validate 下越界值也放行）', () => {
    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.ALL },
        { deptId: deptB },
        deptA,
      ),
    ).toBe('allow')
  })

  it('无 deptColumn → 不涉及（strip 配置也不剔除）', () => {
    expect(
      resolveWalnutDataScopeDeptUpdate(
        { ...noDeptConfig, deptUpdatePolicy: 'strip' },
        { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA] },
        { deptId: deptB },
        deptA,
      ),
    ).toBe('allow')
  })

  it('strip → 一律剔除（与档位无关，ALL 也剔除）', () => {
    expect(
      resolveWalnutDataScopeDeptUpdate(
        stripConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA] },
        { deptId: deptB },
        deptA,
      ),
    ).toBe('strip')

    expect(
      resolveWalnutDataScopeDeptUpdate(
        stripConfig,
        { mode: WalnutAdminConstDataScopeMode.ALL },
        { deptId: deptA },
        deptA,
      ),
    ).toBe('strip')
  })

  it('validate：DTO 未给出 → 放行', () => {
    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA] },
        {},
        deptA,
      ),
    ).toBe('allow')
  })

  it('validate：显式 undefined 等同于未给出 → 放行', () => {
    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA] },
        { deptId: undefined },
        deptA,
      ),
    ).toBe('allow')
  })

  it('validate：值未变化 → 放行（含 null === null）', () => {
    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA] },
        { deptId: deptA },
        deptA,
      ),
    ).toBe('allow')

    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA] },
        { deptId: null },
        null,
      ),
    ).toBe('allow')
  })

  it('validate：界内新值 → 放行（DEPT_AND_CHILD 可在子树内移动）', () => {
    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT_AND_CHILD, deptIds: [deptA, deptChild] },
        { deptId: deptChild },
        deptA,
      ),
    ).toBe('allow')
  })

  it('validate：越界新值 → 拒绝（含空串 / null / 非字符串）', () => {
    for (const next of [deptB, '', null, 42]) {
      expect(
        resolveWalnutDataScopeDeptUpdate(
          validateConfig,
          { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA] },
          { deptId: next },
          deptA,
        ),
      ).toBe('deny')
    }
  })

  it('validate：显式 null（清空部门）→ 拒绝（与 RLS WITH CHECK 对非本人行同口径）', () => {
    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT_AND_CHILD, deptIds: [deptA, deptChild] },
        { deptId: null },
        deptA,
      ),
    ).toBe('deny')
  })

  it('uuid 大小写不敏感：新值 / 描述符 / 原值比较前统一小写', () => {
    const upperA = deptA.toUpperCase()

    // 大写新值落在小写 deptIds 内 → 允许
    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT_AND_CHILD, deptIds: [deptA, deptChild] },
        { deptId: upperA },
        deptB,
      ),
    ).toBe('allow')

    // 大写新值与原值同 UUID → 视为未变化
    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA] },
        { deptId: upperA },
        deptA,
      ),
    ).toBe('allow')

    // 描述符大写、DTO 小写 → 仍允许；界外大写 → 拒绝
    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [upperA] },
        { deptId: deptA },
        deptB,
      ),
    ).toBe('allow')
    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.DEPT, deptIds: [deptA] },
        { deptId: deptB.toUpperCase() },
        deptA,
      ),
    ).toBe('deny')
  })

  it('validate：SELF（无 deptIds）改部门 → 拒绝', () => {
    expect(
      resolveWalnutDataScopeDeptUpdate(
        validateConfig,
        { mode: WalnutAdminConstDataScopeMode.SELF },
        { deptId: deptChild },
        deptA,
      ),
    ).toBe('deny')
  })

  it('validate：DEPT_OR_SELF 只认部门腿（子树外 → 拒绝）', () => {
    const descriptor = {
      mode: WalnutAdminConstDataScopeMode.DEPT_OR_SELF,
      deptIds: [deptA],
      userIds: ['u'],
    }

    expect(
      resolveWalnutDataScopeDeptUpdate(validateConfig, descriptor, { deptId: deptA }, deptB),
    ).toBe('allow')
    expect(
      resolveWalnutDataScopeDeptUpdate(validateConfig, descriptor, { deptId: deptB }, deptA),
    ).toBe('deny')
  })
})
