import type { ClassConstructor } from 'class-transformer'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  AppDemoDTOBase,
  AppDemoEntity,
  AppErrorDTOBase,
  AppErrorEntity,
  AppKeyDTOBase,
  AppKeyEntity,
  AppKeyStatusConst,
  AppKeyTypeConst,
  AppMonitorUserDTOBase,
  AppMonitorUserEntity,
  AppSettingDTOBase,
  AppSettingEntity,
  SharedAreaDTOBase,
  SharedAreaEntity,
} from '@walnut-server/app-domain'
import { WalnutAdminConstAppEnv } from '@walnut-server/const/app/env'
import { WalnutAdminConstAppHTTPMethods } from '@walnut-server/const/app/methods'
import { WalnutAdminConstSysUserMfaType } from '@walnut-server/const/app/mfa'
import {
  WalnutAdminConstAppSettingType,
  WalnutAdminConstRevokeRTType,
} from '@walnut-server/const/app/setting'
import { WalnutAdminConstDecoratorLogAuthType } from '@walnut-server/const/decorator/logAuth'
import {
  WalnutAdminConstDecoratorLogOperateAction,
  WalnutAdminConstDecoratorLogOperateType,
} from '@walnut-server/const/decorator/logOperate'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutModelName } from '@walnut-server/db'

// ─── 被守卫的 DTO 基座 ↔ 实体清单（全部模块逐一显式 import，映射见下方 DTO_ENTITY_CASES）───

import {
  colorModeConst,
  CVDConst,
  DeviceLinkConst,
  fontSizeConst,
  layoutModeConst,
  LockModeConst,
  registerIdentityRecoverables,
  SysUserDeviceDTOBase,
  SysUserDeviceEntity,
  SysUserDTOBase,
  SysUserEntity,
  SysUserGenderConst,
  SysUserIdentityDTOBase,
  SysUserIdentityEntity,
  SysUserLockDTOBase,
  SysUserLockEntity,
  SysUserMfaDTOBase,
  SysUserMfaEntity,
  SysUserOAuthDTOBase,
  SysUserOauthEntity,
  SysUserPreferenceDTOBase,
  SysUserPreferenceEntity,
  WalnutAdminConstSysUserIdentityPurpose,
  WalnutAdminConstSysUserIdentityType,
  WalnutAdminConstSysUserOAuthProvider,
} from '@walnut-server/identity'
import { SysDeletedEntity, WalnutAdminRecoverableRegistry } from '@walnut-server/repository'
import {
  assembleSysMenuMeta,
  flattenSysMenuMeta,
  registerSystemRecoverables,
  SYS_MENU_META_FIELD_MAP,
  SysDeptDTOBase,
  SysDeptEntity,
  SysDeviceDTOBase,
  SysDeviceEntity,
  SysDictDataDTOBase,
  SysDictDataEntity,
  SysDictDataTagTypeConst,
  SysDictTypeDTOBase,
  SysDictTypeEntity,
  SysEmployeeDTOBase,
  SysEmployeeEntity,
  SysLangDTOBase,
  SysLangEntity,
  SysLocaleDTOBase,
  SysLocaleEntity,
  SysLogAuthDTOBase,
  SysLogAuthEntity,
  SysLogOperateDTOBase,
  SysLogOperateEntity,
  SysMenuDTOBase,
  SysMenuDTOCreateRequest,
  SysMenuDTOUpdateRequest,
  SysMenuEntity,
  SysMenuMetaDTOBase,
  SysPostDTOBase,
  SysPostEntity,
  SysRoleDTOBase,
  SysRoleEntity,
} from '@walnut-server/system'
import { Locale } from '@walnut/contract'
import { CacheKeyStrategy, MenuTernal, MenuType } from '@walnut/contract/menu'
import { plainToInstance } from 'class-transformer'
import { getMetadataStorage, validateSync } from 'class-validator'
import { getMetadataArgsStorage } from 'typeorm'
import { describe, expect, it } from 'vitest'
import { registerAppRecoverables } from '@/common/recoverable/app-recoverables'
import { SysDeletedDTOBase } from '@/modules/system/deleted/dto/deleted.dto'

/**
 * DTO ↔ Entity 漂移守卫（B5-5）—— 防「同一形状写两遍」的机械护栏，纯 reflection、零 DB。
 *
 * 背景事实：menu meta 的默认值曾同时写在 dto 装饰器 `default`、entity `@Column default`、
 * `SYS_MENU_META_FIELD_MAP` 第三元与 migration DDL 四处；DTO 派生链（Create/Update/List）
 * 的字段口径也曾在 RealPartialType 下静默漂移。本守卫按三个维度把「DTO 基座类 ↔ 实体」
 * 的结构对齐钉死，漂移即红：
 *
 * ① 字段集合：每个 DTOBase 的 @Expose 字段 ⊆ 对应 entity 的属性集 ∪ 显式白名单
 *    （白名单逐条注释派生理由，不许静默扩）；
 * ② `SYS_MENU_META_FIELD_MAP` 的 columnKey 全部是 SysMenuEntity 的真实列；
 * ③ 注册完备：全仓 glob 出的每个 `*DTOBase` 都必须在下方清单里登记（modelName → entity），
 *    且登记制恢复注册表（各域 registerXxxRecoverable 的运行期内容）的 modelName → entity
 *    与本清单一致（SYS_DELETED 除外 ——
 *    sys_deleted 是快照表本体，不进回收站）。
 *
 * 附：menu Create/Update 口径快照（B5-5 统一后的 wire 白名单与必填核，改口径先改这里）。
 *
 * 值语义（回填默认值的具体取值、422 wire 行为）不在此处钉 —— 那是 menu.api-spec /
 * menu.role.pg.int-spec 的职责；本文件只拦「结构漂移」。
 */

interface IDtoEntityDriftCase {
  /** DTO 元数据基座类（*DTOBase） */
  dtoBase: ClassConstructor<object>
  /** 对应 PG 实体类 */
  entity: ClassConstructor<object>
  /** 软删快照路由键（WalnutModelName） */
  modelName: string
  /**
   * 字段白名单：DTO 有而 entity 无对应列的**已知派生字段**。
   * 每条必须写明派生机制与为什么不该有列 —— 无理由的字段是漂移，改 DTO 或改 entity，
   * 不是加白名单。
   */
  allowlist?: ReadonlyArray<readonly [field: string, reason: string]>
}

const DTO_ENTITY_CASES: ReadonlyArray<IDtoEntityDriftCase> = [
  { dtoBase: AppDemoDTOBase, entity: AppDemoEntity, modelName: WalnutModelName.APP_DEMO },
  { dtoBase: AppErrorDTOBase, entity: AppErrorEntity, modelName: WalnutModelName.APP_ERROR },
  { dtoBase: AppKeyDTOBase, entity: AppKeyEntity, modelName: WalnutModelName.APP_KEY },
  {
    dtoBase: AppMonitorUserDTOBase,
    entity: AppMonitorUserEntity,
    modelName: WalnutModelName.APP_MONITOR_USER,
    allowlist: [
      // entity 时间列按语义改名：first_visit_at / last_active_at（monitor-user.entity
      // CreateDate/UpdateDateColumn 改名映射）；DTO 沿用 Mongo 版 wire 字段名
      [
        'createdAt',
        'entity 时间列改名 first_visit_at（monitor-user.entity），DTO 保留 Mongo 版 wire 名',
      ],
      [
        'updatedAt',
        'entity 时间列改名 last_active_at（monitor-user.entity），DTO 保留 Mongo 版 wire 名',
      ],
    ],
  },
  { dtoBase: AppSettingDTOBase, entity: AppSettingEntity, modelName: WalnutModelName.APP_SETTING },
  {
    dtoBase: SharedAreaDTOBase,
    entity: SharedAreaEntity,
    modelName: WalnutModelName.SHARED_AREA,
    allowlist: [
      // area.entity Q12 定案 timestamps: false 不补审计列（补了全是 ETL 当刻时间）；
      // createdAt/updatedAt 是 DTO 基座继承的展示字段
      ['createdAt', 'area.entity Q12 定案无时间列（timestamps: false），基座继承的展示字段'],
      ['updatedAt', 'area.entity Q12 定案无时间列（timestamps: false），基座继承的展示字段'],
    ],
  },
  {
    dtoBase: SysDeletedDTOBase,
    entity: SysDeletedEntity,
    modelName: WalnutModelName.SYS_DELETED,
    allowlist: [
      // 快照表的行时间列是 deleted_at（deleted.entity 注释：原 createdAt 改名）；
      // createdAt/updatedAt 是 DTO 基座继承的展示字段
      [
        'createdAt',
        '快照表时间列是 deleted_at（deleted.entity 原 createdAt 改名），基座继承的展示字段',
      ],
      [
        'updatedAt',
        '快照表时间列是 deleted_at（deleted.entity 原 createdAt 改名），基座继承的展示字段',
      ],
    ],
  },
  {
    dtoBase: SysDeviceDTOBase,
    entity: SysDeviceEntity,
    modelName: WalnutModelName.SYS_DEVICE,
    allowlist: [
      // device.entity 注释：sr / vp / geo 已从 jsonb 拆成数值列（sr_height/sr_width/
      // vp_height/vp_width/geo_longitude/geo_latitude）；DTO 保留 Mongo 版嵌套形状，
      // 由 device.dto 的组装 helper 在出参侧重建（entity 列恒在，无漂移风险面）
      [
        'sr',
        '组装字段：entity 拍平列 sr_height/sr_width 重建的 {height,width}（device.dto helper）',
      ],
      [
        'vp',
        '组装字段：entity 拍平列 vp_height/vp_width 重建的 {height,width}（device.dto helper）',
      ],
      [
        'geoLocation',
        '组装字段：entity 拍平列 geo_longitude/geo_latitude 重建的 GeoPoint（device.dto helper）',
      ],
    ],
  },
  { dtoBase: SysDeptDTOBase, entity: SysDeptEntity, modelName: WalnutModelName.SYS_DEPT },
  {
    dtoBase: SysEmployeeDTOBase,
    entity: SysEmployeeEntity,
    modelName: WalnutModelName.SYS_EMPLOYEE,
  },
  { dtoBase: SysPostDTOBase, entity: SysPostEntity, modelName: WalnutModelName.SYS_POST },
  {
    dtoBase: SysDictDataDTOBase,
    entity: SysDictDataEntity,
    modelName: WalnutModelName.SYS_DICT_DATA,
  },
  {
    dtoBase: SysDictTypeDTOBase,
    entity: SysDictTypeEntity,
    modelName: WalnutModelName.SYS_DICT_TYPE,
    allowlist: [
      // populate 派生出参（Mongo 版 $lookup 出参字段名沿用）：dict_data 一对多 JOIN 计数
      ['dictData', 'populate 派生出参：dictData 关联 JOIN 组装（WalnutVirtualName 同族）'],
      ['dictDataCount', 'populate 派生出参：dictData 关联计数子查询'],
    ],
  },
  {
    dtoBase: SysLangDTOBase,
    entity: SysLangEntity,
    modelName: WalnutModelName.SYS_LANG,
    allowlist: [
      // populate 派生出参：locale 翻译进度（总数/已完成数），Mongo 版 $lookup 出参字段名沿用
      ['localesTotalCount', 'populate 派生出参：locale 总数计数子查询'],
      ['localesFinishedCount', 'populate 派生出参：locale 已完成计数子查询'],
    ],
  },
  { dtoBase: SysLocaleDTOBase, entity: SysLocaleEntity, modelName: WalnutModelName.SYS_LOCALE },
  {
    dtoBase: SysLogAuthDTOBase,
    entity: SysLogAuthEntity,
    modelName: WalnutModelName.SYS_LOG_AUTH,
    allowlist: [
      // entity 时间列改名 authenticated_at（log-auth.entity 注释：原 createdAt 改名）
      [
        'createdAt',
        'entity 时间列改名 authenticated_at（log-auth.entity），DTO 保留 Mongo 版 wire 名',
      ],
      ['updatedAt', '登录日志无更新时间列（entity 仅 authenticated_at），基座继承的展示字段'],
    ],
  },
  {
    dtoBase: SysLogOperateDTOBase,
    entity: SysLogOperateEntity,
    modelName: WalnutModelName.SYS_LOG_OPERATE,
    allowlist: [
      // entity 时间列改名 operated_at（log-operate.entity CreateDateColumn 改名映射）
      [
        'createdAt',
        'entity 时间列改名 operated_at（log-operate.entity），DTO 保留 Mongo 版 wire 名',
      ],
      ['updatedAt', '操作日志无更新时间列（entity 仅 operated_at），基座继承的展示字段'],
    ],
  },
  {
    dtoBase: SysMenuDTOBase,
    entity: SysMenuEntity,
    modelName: WalnutModelName.SYS_MENU,
    allowlist: [
      // meta 组装字段：19 个拍平列的出入参组装形态（flattenSysMenuMeta /
      // assembleSysMenuMeta，menu.dto.ts B5 迁移注释）—— entity 刻意无 meta 列（Q1 定案拍平）
      [
        'meta',
        'meta 组装字段：19 拍平列的出参组装形态（phase2 4.3 Q1 定案拍平，entity 无 meta 列）',
      ],
    ],
  },
  // SysMenuMetaDTOBase 是 meta 19 字段的元数据基座，字段全部落在 SysMenuEntity 拍平列上
  // （同一实体的第二张「投影面」，modelName 与 SysMenuDTOBase 同为 SYS_MENU）
  { dtoBase: SysMenuMetaDTOBase, entity: SysMenuEntity, modelName: WalnutModelName.SYS_MENU },
  {
    dtoBase: SysRoleDTOBase,
    entity: SysRoleEntity,
    modelName: WalnutModelName.SYS_ROLE,
    allowlist: [
      // role junction：原 menus: ObjectId[] 拆关联表 sys_role_menu（B5），DTO 保留同名
      // 出入参字段；usersCount / menusList 是 junction JOIN 的出参字段（L1 起去掉
      // Mongo 版 $lookup 出参名上的 populate 前缀）
      ['menus', 'junction sys_role_menu 派生的 uuid 数组（B5 迁移，entity 无列）'],
      [
        'deptIds',
        'junction sys_role_dept 派生的 uuid 数组（二期批 2 CUSTOM 部门清单，entity 无列）',
      ],
      ['usersCount', 'populate 派生出参：usersCount 关联计数子查询'],
      ['menusList', 'populate 派生出参：menus junction JOIN 组装（match meta.status）'],
    ],
  },
  {
    dtoBase: SysUserDTOBase,
    entity: SysUserEntity,
    modelName: WalnutModelName.SYS_USER,
    allowlist: [
      // user.entity.ts 注释：原 roles: ObjectId[] 已拆关联表 sys_user_role（junction 承接
      // 的 uuid 数组），DTO 保留同名出入参字段 —— junction 派生，无列
      ['roles', 'junction sys_user_role 派生的 uuid 数组（user.entity 注释：原 roles 拆关联表）'],
    ],
  },
  {
    dtoBase: SysUserDeviceDTOBase,
    entity: SysUserDeviceEntity,
    modelName: WalnutModelName.SYS_USER_DEVICE,
  },
  {
    dtoBase: SysUserIdentityDTOBase,
    entity: SysUserIdentityEntity,
    modelName: WalnutModelName.SYS_USER_IDENTITY,
  },
  {
    dtoBase: SysUserLockDTOBase,
    entity: SysUserLockEntity,
    modelName: WalnutModelName.SYS_USER_LOCK,
  },
  { dtoBase: SysUserMfaDTOBase, entity: SysUserMfaEntity, modelName: WalnutModelName.SYS_USER_MFA },
  {
    dtoBase: SysUserOAuthDTOBase,
    entity: SysUserOauthEntity,
    modelName: WalnutModelName.SYS_USER_OAUTH,
  },
  {
    dtoBase: SysUserPreferenceDTOBase,
    entity: SysUserPreferenceEntity,
    modelName: WalnutModelName.SYS_USER_PREFERENCE,
  },
]

// ─── reflection 工具 ─────────────────────────────────────────────────────────────

/** entity 的属性全集：TypeORM 各 mode 的列（regular/primary/createDate/updateDate）∪ 原型声明 */
function entityPropertyNames(entity: ClassConstructor<object>): Set<string> {
  const columnProps = getMetadataArgsStorage()
    .columns.filter((column) => column.target === entity)
    .map((column) => column.propertyName)
  const prototypeProps = Object.getOwnPropertyNames(entity.prototype).filter(
    (name) => name !== 'constructor',
  )

  return new Set([...columnProps, ...prototypeProps])
}

/** DTOBase 的 @Expose 字段全集（与 RealPartialType/RealOmitType 同款枚举手法） */
function dtoExposedKeys(dtoBase: ClassConstructor<object>): string[] {
  return Object.keys(plainToInstance(dtoBase, {}))
}

/** entity 指定属性上的 @Column default（未声明 → null；函数形式就地求值） */
function entityColumnDefault(entity: ClassConstructor<object>, propertyName: string): unknown {
  const column = getMetadataArgsStorage().columns.find(
    (candidate) => candidate.target === entity && candidate.propertyName === propertyName,
  )

  if (column === undefined) {
    return undefined
  }

  const def: unknown = column.options.default
  return typeof def === 'function' ? (def as () => unknown)() : (def ?? null)
}

// ③ 的机械完备面：fs 扫全仓 dto 文件 + 动态 import，收集导出的 *DTOBase 类名。
// 新增基座类不登记进 DTO_ENTITY_CASES → 本清单与扫描集合的差集即红。
// （动态 import 而非 import.meta.glob：glob 是 Vite 专有扩展、不属于标准 import.meta；
// server 已是 esnext/bundler + package type=module（import.meta 本身合法），这里仍只用标准
// 语法，vitest 侧对绝对路径的动态 import 走同一 transform 管道。
// 这里只比对类名字符串，双实例不参与身份比较。）

function listDtoFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...listDtoFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.dto.ts')) {
      found.push(full)
    }
  }
  return found
}

/** 全 lib 的源码根（`libs/<lib>/src`）—— 新增 lib 自动纳入，不维护清单 */
function listLibSrcDirs(): string[] {
  const libsRoot = resolve(process.cwd(), 'libs')
  return readdirSync(libsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(libsRoot, entry.name, 'src'))
    .filter((srcDir) => existsSync(srcDir))
}

/** 完备性扫描面：app 侧 modules + 全 lib 的 src（新增 lib / 新模块自动纳入） */
function scanRoots(): string[] {
  return [resolve(process.cwd(), 'apps/api/src/modules'), ...listLibSrcDirs()]
}

/**
 * 全仓 `.ts` 源码文件（跳过单测：spec 里可以造任意形状的临时类）。
 *
 * F-37：原先只认 `*.dto.ts`，于是「基座类住在别的文件名里」这件事对完备性扫描完全隐形
 * （扫不到 ⇒ 既不进 found 也不进 stale，永远绿）。这里按**文件扩展名无关**的面取文件，
 * 再在 ③b 里用显式约定收口。
 */
function listTsFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...listTsFiles(full))
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !/\.(?:spec|test)\.ts$/.test(entry.name)
    ) {
      found.push(full)
    }
  }
  return found
}

/**
 * 静态扫「显式声明的 `*Base` 类」—— 不看文件名，因此能抓到「压根不在 .dto.ts 里」的基座。
 *
 * 只认顶层 `export [abstract] class XxxBase`：非导出类不进公共面（完备性清单只对导出的基座负责）。
 */
function globDeclaredBaseClasses(
  dirs: readonly string[],
): Array<{ className: string; file: string }> {
  const declared: Array<{ className: string; file: string }> = []

  for (const dir of dirs) {
    for (const file of listTsFiles(dir)) {
      const source = readFileSync(file, 'utf8')
      const pattern = /^export\s+(?:abstract\s+)?class\s+(\w+Base)\b/gm
      for (const [, className = ''] of source.matchAll(pattern)) {
        declared.push({ className, file })
      }
    }
  }

  return declared
}

async function globFoundDtoBaseNames(): Promise<Set<string>> {
  const found = new Set<string>()
  // 批 6：身份栈 DTO 随内核下沉 libs/identity；批 7：system 域 DTO 下沉 libs/system；
  // 批 9：app / shared 域 DTO 下沉 libs/app-domain。扫描面按**全 lib**取（`libs/<lib>/src`，
  // 未来新 lib 自动纳入），再加 app 侧 modules —— 漏扫 = 已登记的 DTOBase 被误报 stale，
  // 而新增 lib 里的未登记基座则免检。
  // 扫描面只认「.dto.ts + 类名以 DTOBase 结尾」是**安全的**：这两条不是隐含假设，而是由下面
  // ③b 机械断言的约定（任何 *Base 类都必须住 .dto.ts 且叫 *DTOBase），违反时 ③b 先红。
  // libs/auth 的 5 个 .dto.ts 只派生自 system 的 SysMenuMetaDTOBase / SysMenuDTOSafe
  // （登录出参的投影面），不声明自己的 *DTOBase，故无需登记；若将来出现新的
  // 字段基座，本扫描面会直接把它揪出来。
  for (const dtoDir of scanRoots()) {
    for (const file of listDtoFiles(dtoDir)) {
      const namespace = (await import(pathToFileURL(file).href)) as Record<string, unknown>
      for (const value of Object.values(namespace)) {
        if (typeof value === 'function' && value.name.endsWith('DTOBase')) {
          found.add(value.name)
        }
      }
    }
  }
  return found
}

// ─── 用例 ────────────────────────────────────────────────────────────────────────

describe('dto ↔ entity 漂移守卫（纯 reflection，防同一形状写两遍漂移）', () => {
  it('① 每个 DTOBase 的 @Expose 字段 ⊆ entity 属性集 ∪ 显式白名单', () => {
    const problems: string[] = []

    for (const { dtoBase, entity, allowlist } of DTO_ENTITY_CASES) {
      const entityProps = entityPropertyNames(entity)
      const allowed = new Set((allowlist ?? []).map(([field]) => field))
      const missing = dtoExposedKeys(dtoBase).filter(
        (field) => !entityProps.has(field) && !allowed.has(field),
      )

      if (missing.length > 0) {
        problems.push(
          `${dtoBase.name}: 字段不在 ${entity.name} 也不在白名单 → [${missing.join(', ')}]`,
        )
      }
    }

    expect(problems).toEqual([])
  })

  it('①b 白名单字段真实存在于 DTO（防白名单写错名失效成摆设）', () => {
    const problems: string[] = []

    for (const { dtoBase, allowlist } of DTO_ENTITY_CASES) {
      const dtoKeys = new Set(dtoExposedKeys(dtoBase))
      for (const [field] of allowlist ?? []) {
        if (!dtoKeys.has(field)) {
          problems.push(
            `${dtoBase.name}: 白名单字段 "${field}" 在 DTO 上不存在（改名后白名单未同步）`,
          )
        }
      }
    }

    expect(problems).toEqual([])
  })

  it('② SYS_MENU_META_FIELD_MAP 的 columnKey 全部是 SysMenuEntity 的真实列，且 flatten 回填值与 entity @Column default 一致', () => {
    const entityProps = entityPropertyNames(SysMenuEntity)
    const columnKeys = SYS_MENU_META_FIELD_MAP.map(([, columnKey]) => columnKey)

    for (const columnKey of columnKeys) {
      expect(entityProps.has(columnKey), `拍平列属性 "${columnKey}" 不在 SysMenuEntity 上`).toBe(
        true,
      )
    }

    // 默认值单源化后的回填一致性：meta 空对象拆平 → 19 列全量产出，值 === entity 元数据
    // 的 default（含可空列的 NULL），不重嵌字面量（字面量由 api-spec 钉）
    const flattened = flattenSysMenuMeta({ meta: {} })
    for (const columnKey of columnKeys) {
      expect(flattened[columnKey as keyof typeof flattened]).toEqual(
        entityColumnDefault(SysMenuEntity, columnKey),
      )
    }

    // 出参组装同源：meta 空实体 → 19 键 meta 对象，默认值同上
    const assembled = assembleSysMenuMeta({})
    expect(Object.keys(assembled)).toHaveLength(SYS_MENU_META_FIELD_MAP.length)
    for (const [metaKey, columnKey] of SYS_MENU_META_FIELD_MAP) {
      expect(assembled[metaKey]).toEqual(entityColumnDefault(SysMenuEntity, columnKey))
    }
  })

  it('③ 注册完备：全仓 *DTOBase 都在清单里；modelName → entity 与恢复注册表一致', async () => {
    const found = await globFoundDtoBaseNames()
    const mapped = new Set(DTO_ENTITY_CASES.map(({ dtoBase }) => dtoBase.name))

    const unregistered = [...found].filter((name) => !mapped.has(name))
    const stale = [...mapped].filter((name) => !found.has(name))
    expect(unregistered, '新 DTOBase 未登记进 DTO_ENTITY_CASES').toEqual([])
    expect(stale, '清单里的 DTOBase 已不存在（改名/删除后未同步）').toEqual([])

    // 同名 DTOBase 唯一（不存在一个基座登记两次）
    expect(DTO_ENTITY_CASES.length).toBe(mapped.size)

    // 登记制对账（批 7）：在纯注册表实例上重放各域**运行期**的登记函数（system / identity /
    // app+auth+shared），再按 modelName 对账 —— 不是静态扫源码，与 Nest 装配走同一份
    // registerXxxRecoverable 逻辑。除快照表本体外，登记的 modelName 都可恢复且实体同源。
    const recoverRegistry = new WalnutAdminRecoverableRegistry()
    registerSystemRecoverables(recoverRegistry)
    registerIdentityRecoverables(recoverRegistry)
    registerAppRecoverables(recoverRegistry)

    const registry = new Map(
      recoverRegistry.getAll().map((entry) => [entry.modelName, entry.entityTarget]),
    )
    for (const { modelName, entity } of DTO_ENTITY_CASES) {
      if (modelName === WalnutModelName.SYS_DELETED) {
        // sys_deleted 是快照表本体，不进回收站（SysDeletedRepoModule 注释）
        expect(registry.has(modelName)).toBe(false)
        continue
      }
      expect(registry.get(modelName), `${modelName} 未注册恢复器`).toBe(entity)
    }

    // AUTH_REFRESH_TOKEN 无 DTOBase（auth 域无 wire DTO 面），进不了上方清单，
    // 单独钉登记 —— 漏登记 = refresh token 从回收站永久无法恢复（批 7 评审补）。
    // 残余风险：本对账走各域聚合登记函数，module 漏挂 provider 时这里仍绿；
    // 该面由 openapi:export 全量启动的 26 条 registered 日志兜底（每批门禁必跑）。
    expect(
      recoverRegistry.getEntry(WalnutModelName.AUTH_REFRESH_TOKEN),
      'AUTH_REFRESH_TOKEN 未注册恢复器',
    ).toBeDefined()
  })

  /**
   * F-37：上面 ③ 的扫描面原先是「`.dto.ts` + 类名以 `DTOBase` 结尾」——两个条件都是**扫描器
   * 自己的假设**，于是基座类一旦不住在 `.dto.ts` 里、或名字不以 `DTOBase` 结尾，就既不会被
   * 扫进 found（不报未登记）、也不会出现在 stale 里：完备性断言静默失效。
   *
   * 这里把「假设」升级成**显式约定**并机械断言：任何被显式声明的 `*Base` 类都必须同时满足
   * 「文件以 `.dto.ts` 结尾」「类名以 `DTOBase` 结尾」。非 DTO 的基类请按用途改名
   * （`...BaseRepository` / `...BaseService` / `...Abstract`），不要占用 `*Base` 这个命名面。
   */
  it('③b DTO 基座必须住 *.dto.ts 且以 DTOBase 结尾（否则完备性扫描看不见它）', () => {
    const declared = globDeclaredBaseClasses(scanRoots())

    const problems = declared
      .filter(({ className, file }) => !file.endsWith('.dto.ts') || !className.endsWith('DTOBase'))
      .map(
        ({ className, file }) =>
          `${className}（${relative(process.cwd(), file).replace(/\\/g, '/')}）：DTO 基座必须同时满足「文件以 .dto.ts 结尾」「类名以 DTOBase 结尾」`,
      )

    // 防「扫描面退化后永远绿」：当前面上一共有二十多个基座类，扫不到就是扫描器坏了
    expect(declared.length, '一个 *Base 类都没扫到 —— 扫描面退化').toBeGreaterThan(10)
    expect(problems, 'DTO 基座的命名/落位不符合约定').toEqual([])
  })
})

describe('menu Create/Update 口径快照（B5-5 统一后的 wire 白名单与必填核）', () => {
  const CREATE_REQUIRED = ['type']
  const CREATE_OPTIONAL = ['pid', 'path', 'name', 'component', 'title', 'icon', 'meta']

  it('create 白名单 = type 必填核 ∪ 可选余部（id/createdAt/updatedAt 不进写路径）', () => {
    const keys = dtoExposedKeys(SysMenuDTOCreateRequest).sort()

    expect(keys).toEqual([...CREATE_REQUIRED, ...CREATE_OPTIONAL].sort())
  })

  it('create 校验：缺 type 报错且只报 type；缺可选字段不报错', () => {
    const missingAll = validateSync(plainToInstance(SysMenuDTOCreateRequest, {}))
    expect(missingAll.map((error) => error.property)).toEqual(CREATE_REQUIRED)

    const full = plainToInstance(SysMenuDTOCreateRequest, {
      type: 'catalog',
      pid: null,
      path: '/x',
      name: 'X',
      component: 'x/index',
      title: 'app.x',
      icon: 'mdi:x',
      meta: { order: 1 },
    })
    expect(validateSync(full)).toEqual([])
  })

  it('update = RealPartialType(create)：白名单同 create、全字段可选', () => {
    expect(dtoExposedKeys(SysMenuDTOUpdateRequest).sort()).toEqual(
      dtoExposedKeys(SysMenuDTOCreateRequest).sort(),
    )

    const partial = plainToInstance(SysMenuDTOUpdateRequest, {
      title: 'only title',
      meta: { order: 2 },
    })
    expect(validateSync(partial)).toEqual([])

    const empty = plainToInstance(SysMenuDTOUpdateRequest, {})
    expect(validateSync(empty)).toEqual([])
  })
})

// ─── 枚举三方守卫：DTO IsEnum/IsIn ↔ 源常量 ↔ InitSchema CHECK ────────────────────
//
// 同一枚举值集写三遍：源常量（@walnut-server/const / @walnut/contract / 模块 *.const.ts /
// 个别内联 dto 文件）、DTO 的 IsEnum/IsIn 元数据、migration 的 `CHECK (col IN (...))`。
// phase2 期间已有过「25 字符 → 按 const 口径放宽 varchar(32)，CHECK 手工取全部 10 个
// const 值」的沟通过成本 —— 三方漂移（DTO 加值 migration 没跟、CHECK 多值 const 没有、
// DTO 手抄字面量不引常量）全靠这里机械拦。
//
// 手法（纯静态文本 + reflection，零 DB）：正则抽取 InitSchema.ts 的 `CHECK (col IN (...))`
// 值集；源常量按下方 ENUM_SOURCE_CASES 显式登记；DTO 侧走 class-validator 元数据
// （name === 'isEnum' | 'isIn'），按 entity 表名 + snake_case(属性) 对到 CHECK 列上。

interface IEnumSourceCase {
  /** migration 里 `CONSTRAINT ck_xxx` 的约束名（INIT_SCHEMA 里唯一） */
  constraintName: string
  /** 所属表（CREATE TABLE 名） */
  table: string
  /** 约束列（CHECK (col IN (...)) 的 col） */
  column: string
  /**
   * 源常量对象（值集真源）。个别源内联在 dto 文件且未导出（如 DemoConst）—— 填 null
   * 并在 inlineSourceDto 写明出处，该条由 DTO 元数据值集代位充当源（DTO ↔ CHECK 仍钉）。
   */
  source: Record<string | number, string | number> | readonly string[] | null
  /** source 为 null 时必填：内联源在哪个文件 */
  inlineSourceDto?: string
  /**
   * 存在性守卫：该约束的值集必须能在 DTO 的 IsEnum/IsIn 元数据里找到。
   * ③ 的 coveredConstraints 只收集「DTO 真有枚举元数据的字段」—— DTO 侧
   * onlyIn/IsEnum 被删掉时，值集等值断言会因无元数据而空转。置位后缺失即红。
   * 无 DTO 面的写死通道（如 ck_refresh_token_revoke_reason）保持不置位。
   */
  expectDtoEnum?: boolean
}

const ENUM_SOURCE_CASES: ReadonlyArray<IEnumSourceCase> = [
  {
    constraintName: 'ck_app_setting_type',
    table: 'app_setting',
    column: 'setting_type',
    source: WalnutAdminConstAppSettingType,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_app_demo_enum',
    table: 'app_demo',
    column: 'demo_enum',
    source: null,
    inlineSourceDto: 'libs/app-domain/src/demo/dto/demo.dto.ts（DemoConst 内联未导出）',
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_app_key_type',
    table: 'app_key',
    column: 'type',
    source: AppKeyTypeConst,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_app_key_status',
    table: 'app_key',
    column: 'status',
    source: AppKeyStatusConst,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_app_error_method',
    table: 'app_error',
    column: 'method',
    source: WalnutAdminConstAppHTTPMethods,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_app_error_env',
    table: 'app_error',
    column: 'env',
    source: WalnutAdminConstAppEnv,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_gender',
    table: 'sys_user',
    column: 'gender',
    source: SysUserGenderConst,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_role_mode',
    table: 'sys_user',
    column: 'role_mode',
    source: WalnutAdminConstRoleMode,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_menu_type',
    table: 'sys_menu',
    column: 'type',
    source: MenuType,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_menu_ternal',
    table: 'sys_menu',
    column: 'ternal',
    source: MenuTernal,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_menu_cache_key_strategy',
    table: 'sys_menu',
    column: 'cache_key_strategy',
    source: CacheKeyStrategy,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_dict_data_tag_type',
    table: 'sys_dict_data',
    column: 'tag_type',
    source: SysDictDataTagTypeConst,
    expectDtoEnum: true,
  },
  // C10-2 / D9：语言代号封闭到 contract Locale（DTO onlyIn / OpenAPI enum / DB CHECK 三处同集）
  {
    constraintName: 'ck_sys_lang_lang',
    table: 'sys_lang',
    column: 'lang',
    source: Locale,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_device_link_type',
    table: 'sys_user_device',
    column: 'link_type',
    source: DeviceLinkConst,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_identity_type',
    table: 'sys_user_identity',
    column: 'type',
    source: WalnutAdminConstSysUserIdentityType,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_identity_purpose',
    table: 'sys_user_identity',
    column: 'purpose',
    source: WalnutAdminConstSysUserIdentityPurpose,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_lock_mode',
    table: 'sys_user_lock',
    column: 'lock_mode',
    source: LockModeConst,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_mfa_type',
    table: 'sys_user_mfa',
    column: 'type',
    source: WalnutAdminConstSysUserMfaType,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_oauth_provider',
    table: 'sys_user_oauth',
    column: 'provider',
    source: WalnutAdminConstSysUserOAuthProvider,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_preference_font_size',
    table: 'sys_user_preference',
    column: 'font_size',
    source: fontSizeConst,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_preference_color_mode',
    table: 'sys_user_preference',
    column: 'color_mode',
    source: colorModeConst,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_preference_cvd',
    table: 'sys_user_preference',
    column: 'cvd',
    source: CVDConst,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_user_preference_layout_mode',
    table: 'sys_user_preference',
    column: 'layout_mode',
    source: layoutModeConst,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_log_auth_type',
    table: 'sys_log_auth',
    column: 'type',
    source: WalnutAdminConstDecoratorLogAuthType,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_log_operate_action_type',
    table: 'sys_log_operate',
    column: 'action_type',
    source: WalnutAdminConstDecoratorLogOperateAction,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_log_operate_operation',
    table: 'sys_log_operate',
    column: 'operation',
    source: WalnutAdminConstDecoratorLogOperateType,
    expectDtoEnum: true,
  },
  {
    constraintName: 'ck_log_operate_method',
    table: 'sys_log_operate',
    column: 'method',
    source: WalnutAdminConstAppHTTPMethods,
    expectDtoEnum: true,
  },
  // 后端写死通道（无 DTO 面）：revoke_reason 全部由 auth/refresh 与 force-quit 代码写入
  {
    constraintName: 'ck_refresh_token_revoke_reason',
    table: 'auth_refresh_token',
    column: 'revoke_reason',
    source: WalnutAdminConstRevokeRTType,
  },
]

/** camelCase → snake_case（吞并连续大写：CVD → cvd，cacheKeyStrategy → cache_key_strategy） */
function toSnakeCase(input: string): string {
  return input
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .toLowerCase()
}

/** InitSchema.ts 静态文本抽取 `CONSTRAINT ck_x CHECK (col IN ('a', 'b'))` 值集 */
function parseInitSchemaCheckEnums(): Map<
  string,
  { table: string; column: string; values: Array<string | number> }
> {
  const text = readFileSync(
    resolve(process.cwd(), 'apps/api/migrations/1792922206018-InitSchema.ts'),
    'utf8',
  )

  // 逐段扫描：CREATE TABLE <name> 与其后的 CONSTRAINT 同段 —— 按最近一次 CREATE TABLE 归属
  const createTableRe = /CREATE TABLE (\w+)/g
  const tableStarts: Array<{ name: string; index: number }> = []
  for (const match of text.matchAll(createTableRe)) {
    const [, tableName = ''] = match
    tableStarts.push({ name: tableName, index: match.index })
  }

  const checkRe = /CONSTRAINT\s+(ck_\w+)\s+CHECK\s*\(\s*(\w+)\s+IN\s*\(([^)]*)\)/g
  const parsed = new Map<
    string,
    { table: string; column: string; values: Array<string | number> }
  >()

  for (const match of text.matchAll(checkRe)) {
    const [, name = '', column = '', rawValues] = match
    const owner = [...tableStarts].reverse().find((t) => t.index < match.index)
    // 'a', 'b' 拆值：引号段按 '' 转义还原，裸段转数字
    const values = (rawValues?.match(/'(?:[^']|'')*'|[^,]+/g) ?? [])
      .map((raw) => raw.trim())
      .filter((raw) => raw.length > 0 && raw !== ',')
      .map((raw) => {
        if (raw.startsWith("'") && raw.endsWith("'")) {
          return raw.slice(1, -1).replace(/''/g, "'")
        }
        return Number(raw)
      })

    parsed.set(name, { table: owner?.name ?? '<unknown>', column, values })
  }

  return parsed
}

/** 值集规范化：`typeof:value` 串的排序数组 —— 连 '1' ↔ 1 的类型漂移一起拦 */
function normalizeValueSet(values: Array<string | number>): string[] {
  return values.map((v) => `${typeof v}:${String(v)}`).sort()
}

interface IEnumValidationRow {
  propertyName: string
  name: string
  constraints: unknown[]
}

/** DTOBase 上 IsEnum/IsIn 元数据值集（class-validator 0.15：两者都挂 type=customValidation，以 name 区分） */
function dtoEnumValueSets(dtoBase: ClassConstructor<object>): Map<string, Array<string | number>> {
  const storage = getMetadataStorage() as unknown as {
    validationMetadatas: Map<ClassConstructor<object>, IEnumValidationRow[]>
  }
  const result = new Map<string, Array<string | number>>()

  for (const row of storage.validationMetadatas.get(dtoBase) ?? []) {
    if (row.name !== 'isEnum' && row.name !== 'isIn') {
      continue
    }
    const raw = row.constraints[0]
    const values = Array.isArray(raw)
      ? raw
      : raw !== null && typeof raw === 'object'
        ? Object.values(raw)
        : []
    if (!result.has(row.propertyName)) {
      result.set(row.propertyName, values as Array<string | number>)
    }
  }

  return result
}

/** entity 的 @Entity 表名 */
function entityTableName(entity: ClassConstructor<object>): string | undefined {
  return getMetadataArgsStorage().tables.find((t) => t.target === entity)?.name
}

describe('枚举三方守卫（DTO IsEnum/IsIn ↔ 源常量 ↔ InitSchema CHECK，静态文本 + reflection，零 DB）', () => {
  it('① migration 里每个 `CHECK (col IN (...))` 都登记在 ENUM_SOURCE_CASES，登记项无失效（新 CHECK 不登记即红）', () => {
    const parsed = parseInitSchemaCheckEnums()
    const parsedNames = [...parsed.keys()].sort()
    const registeredNames = ENUM_SOURCE_CASES.map((c) => c.constraintName).sort()

    expect(parsedNames, 'InitSchema 新增 CHECK IN 约束未登记进 ENUM_SOURCE_CASES').toEqual(
      registeredNames,
    )

    const problems: string[] = []
    for (const c of ENUM_SOURCE_CASES) {
      const entry = parsed.get(c.constraintName)
      if (!entry) {
        continue // 上面已拦
      }
      if (entry.table !== c.table || entry.column !== c.column) {
        problems.push(
          `${c.constraintName}: 登记 ${c.table}.${c.column} ↔ 实际 ${entry.table}.${entry.column} 不一致`,
        )
      }
      if (entry.values.some((v) => Number.isNaN(v))) {
        problems.push(`${c.constraintName}: 值集解析出 NaN（CHECK 文本形态变了？）`)
      }
      if (c.source === null && c.inlineSourceDto === undefined) {
        problems.push(`${c.constraintName}: source 为 null 时必须写 inlineSourceDto`)
      }
    }
    expect(problems).toEqual([])
  })

  it('② 源常量值集 ≡ CHECK 值集（内联未导出源除外，由 ③ 的 DTO 元数据代位）', () => {
    const parsed = parseInitSchemaCheckEnums()
    const problems: string[] = []

    for (const c of ENUM_SOURCE_CASES) {
      if (c.source === null) {
        continue
      }
      const entry = parsed.get(c.constraintName)
      const sourceValues = Object.values(c.source)

      if (!entry) {
        problems.push(`${c.constraintName}: InitSchema 里找不到该约束`)
        continue
      }
      if (
        JSON.stringify(normalizeValueSet(sourceValues)) !==
        JSON.stringify(normalizeValueSet(entry.values))
      ) {
        problems.push(
          `${c.constraintName} (${c.table}.${c.column}): 常量值集 [${normalizeValueSet(sourceValues).join(', ')}] ≠ CHECK 值集 [${normalizeValueSet(entry.values).join(', ')} —— 以常量为准改 migration，或反之`,
        )
      }
    }

    expect(problems).toEqual([])
  })

  it('③ DTO IsEnum/IsIn 元数据值集 ≡ 对应 CHECK 值集（entity 表名 + snake_case(属性) 对列）', () => {
    const parsed = parseInitSchemaCheckEnums()
    const byTableColumn = new Map<string, Array<string | number>>(
      [...parsed.values()].map((e) => [`${e.table}.${e.column}`, e.values]),
    )

    const coveredConstraints = new Set<string>()
    const problems: string[] = []

    for (const { dtoBase, entity } of DTO_ENTITY_CASES) {
      const table = entityTableName(entity)
      if (table === undefined) {
        problems.push(`${entity.name}: @Entity 无表名（TypeORM 元数据缺失）`)
        continue
      }

      for (const [propertyName, values] of dtoEnumValueSets(dtoBase)) {
        const key = `${table}.${toSnakeCase(propertyName)}`
        const checkValues = byTableColumn.get(key)
        if (checkValues === undefined) {
          // 无 CHECK 的枚举字段（路由参数/出参枚举等）不在此守卫范围
          continue
        }

        const constraintName = [...parsed.entries()].find(
          ([, e]) => `${e.table}.${e.column}` === key,
        )?.[0]
        if (constraintName !== undefined) {
          coveredConstraints.add(constraintName)
        }

        if (
          JSON.stringify(normalizeValueSet(values)) !==
          JSON.stringify(normalizeValueSet(checkValues))
        ) {
          problems.push(
            `${dtoBase.name}.${propertyName} → ${key}: DTO 值集 [${normalizeValueSet(values).join(', ')}] ≠ CHECK 值集 [${normalizeValueSet(checkValues).join(', ')}]`,
          )
        }
      }
    }

    // 存在性守卫（P2-1）：coveredConstraints 只收「DTO 真有 IsEnum/IsIn 元数据」的约束。
    // 少了这段，DTO 侧 onlyIn/IsEnum 被整段删掉时值集比对会因无元数据而空转（假绿）。
    const missingDtoCoverage = ENUM_SOURCE_CASES.filter((c) => c.expectDtoEnum === true)
      .map((c) => c.constraintName)
      .filter((name) => !coveredConstraints.has(name))
    expect(
      missingDtoCoverage,
      'expectDtoEnum 登记的约束未出现在 DTO 枚举元数据覆盖集（DTO 的 IsEnum/IsIn 被删或属性/表名对不上）',
    ).toEqual([])

    expect(problems).toEqual([])
  })
})
