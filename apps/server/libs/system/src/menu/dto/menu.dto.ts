import type { IWalnutAdminRealm } from '@walnut/contract'
import type { IWalnutAdminMenuMeta } from '@walnut/contract/menu'
import type { Recordable } from 'easy-fns-ts'
import { ApiProperty, IntersectionType } from '@nestjs/swagger'
import {
  WalnutAdminDecoratorFieldBoolean,
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { WalnutAdminDecoratorValidatorUuid } from '@walnut-server/decorators/validator'
import { WalnutAdminCommonBasicModel } from '@walnut-server/identity'
import {
  CreateWalnutAdminRequestListDTO,
  CreateWalnutAdminResponseListDTO,
} from '@walnut-server/list'
import {
  RealOmitType,
  RealPartialType,
  RealPickType,
  ResponseRowPartialType,
} from '@walnut-server/utils/dto'
import { Realm } from '@walnut/contract'
import { CacheKeyStrategy, MenuTernal, MenuType } from '@walnut/contract/menu'
import { Expose, Type } from 'class-transformer'
import { ValidateNested } from 'class-validator'
import { getMetadataArgsStorage } from 'typeorm'
import { SysMenuEntity } from '../entity/menu.entity'

// 结构重构：schema/ 并入 dto/（原 schema/menu.schema.ts 的 SysMenuModel / SysMenuModelMeta 改名 SysMenuDTOBase / SysMenuMetaDTOBase），装饰器与字段本体零改动。
// meta 的**形状**是 admin 侧也在消费的 wire 契约 —— 基座类 implements @walnut/contract
// 的纯 interface `IWalnutAdminMenuMeta`（contract 禁止拖 class-validator 进前端包），跨模块类型消费从 contract 取形、装饰器类留在本文件。

export class SysMenuMetaDTOBase implements IWalnutAdminMenuMeta {
  @WalnutAdminDecoratorFieldNumber({
    default: null,
    swaggerOptions: {
      title: 'menu order',
      description: 'should be int',
    },
    validateOptions: { int: true },
  })
  order: number

  @WalnutAdminDecoratorFieldEnum(() => MenuTernal, {
    default: MenuTernal.NONE,
    swaggerOptions: {
      title: 'menu ternal type',
      description: 'internal => no jump, iframe inside page. external => jump url, need to confirm',
      example: MenuTernal.NONE,
    },
  })
  ternal: (typeof MenuTernal)[keyof typeof MenuTernal]

  @WalnutAdminDecoratorFieldString({
    default: null,
    swaggerOptions: {
      title: 'ternal url',
      description: 'should be a full and real url',
    },
    validateOptions: {
      url: true,
    },
  })
  url: string

  @WalnutAdminDecoratorFieldBoolean({
    default: true,
    swaggerOptions: {
      title: 'menu show status',
      description:
        'false => will be filtered in front end. set this false when need to hide a page like detail which not necessary in menu and tabs',
    },
  })
  show: boolean

  @WalnutAdminDecoratorFieldBoolean({
    default: false,
    swaggerOptions: {
      title: 'menu cache status',
      description: 'true => will be cached in keep-alive',
    },
  })
  cache: boolean

  @WalnutAdminDecoratorFieldBoolean({
    default: true,
    swaggerOptions: {
      title: 'menu status',
      description: 'false => will not be retrieved from database',
    },
  })
  status: boolean

  @WalnutAdminDecoratorFieldBoolean({
    default: false,
    swaggerOptions: {
      title: 'tab status',
      description: 'true => tab will be affixed in left/right',
    },
  })
  affix: boolean

  @WalnutAdminDecoratorFieldString({
    default: null,
    swaggerOptions: {
      title: 'permission string',
      description: 'permission string, mostly like *:*:*',
    },
  })
  permission: string

  @WalnutAdminDecoratorFieldString({
    default: null,
    swaggerOptions: {
      title: 'menu active name',
      description:
        'used for show=false page, tell front end to active which menu when show=false page is opened',
    },
  })
  menuActiveName: string

  @WalnutAdminDecoratorFieldBoolean({
    default: false,
    swaggerOptions: {
      title: 'menu active same tab',
      description: 'mostly used with `menuActiveName`, true => no new tab for show=false page',
    },
  })
  menuActiveSameTab: boolean

  @WalnutAdminDecoratorFieldString({
    default: null,
    swaggerOptions: {
      title: 'menu badge',
      description: 'menu badge, normally red dot or a number or a ???character',
    },
  })
  badge: string

  @WalnutAdminDecoratorFieldString({
    default: null,
    swaggerOptions: {
      title: 'menu active icon',
      description:
        'show different icon when menu is activited, icon show follow iconify and unocss rules',
    },
  })
  activeIcon: string

  @WalnutAdminDecoratorFieldBoolean({
    default: false,
    swaggerOptions: {
      title: 'page scroll position status',
      description: 'true => remember scroll postion for the user',
    },
  })
  position: boolean

  @WalnutAdminDecoratorFieldBoolean({
    default: false,
    swaggerOptions: {
      title: 'page leave tip',
      description:
        'true => will show a leave confirm message modal to make sure ready to leave current page',
    },
  })
  leaveTip: boolean

  @WalnutAdminDecoratorFieldBoolean({
    default: false,
    swaggerOptions: {
      title: 'browser url masking, including path/params/query',
    },
  })
  maskUrl: boolean

  @WalnutAdminDecoratorFieldBoolean({
    default: false,
    swaggerOptions: {
      title: 'hijack refresh token',
      description: 'true => will hijack refresh token in front end',
    },
  })
  hijackRefresh: boolean

  @WalnutAdminDecoratorFieldObject(Object, {
    // B5-5 默认值核对：entity watermark 是可空 jsonb（缺省即 NULL），装饰器此前漏标
    // `default: null`（同组其余可空字段都标了）—— 以 entity 为准补齐（object 装饰器的
    // default 只进 ApiProperty 展示语义，defaultTransform 未开时不参与运行时回填）
    default: null,
    validateOptions: {
      any: true,
    },
  })
  watermark: Recordable

  @WalnutAdminDecoratorFieldString({
    default: 'fade',
    swaggerOptions: {
      title: 'transition name',
      description: 'used for vue transition name',
    },
  })
  transition: string

  @WalnutAdminDecoratorFieldEnum(() => CacheKeyStrategy, {
    default: null,
    swaggerOptions: {
      title: 'cache key strategy',
      description: 'name => use menu name as cache key. path => use menu path as cache key',
      example: CacheKeyStrategy.NAME,
    },
  })
  cacheKeyStrategy: (typeof CacheKeyStrategy)[keyof typeof CacheKeyStrategy]
}

export class SysMenuDTOBase extends WalnutAdminCommonBasicModel {
  @Expose()
  // B5：pid 随 PG 列型放开为可空 uuid（根节点 pid=NULL，phase2 4.3；IsMongoId 约束在
  // DTO 子类用 uuid 校验整体替换，见下方 SysMenuDTO）
  pid: string | null

  @WalnutAdminDecoratorFieldEnum(() => MenuType, {
    default: MenuType.CATALOG,
    swaggerOptions: {
      title: 'basic menu type, mostly used in front end',
      description:
        'catalog => like folder, can only have child nodes. menu => refer to route. element => front end element permission',
      example: MenuType.CATALOG,
    },
  })
  type: (typeof MenuType)[keyof typeof MenuType]

  @WalnutAdminDecoratorFieldString({
    default: null,
    swaggerOptions: {
      title: 'route path',
      description: 'used for vue router path',
    },
  })
  path: string

  @WalnutAdminDecoratorFieldString({
    default: null,
    swaggerOptions: {
      title: 'route name',
      description: 'used for vue router name, should be unique, also used for keep-alive flags',
    },
  })
  name: string

  @WalnutAdminDecoratorFieldString({
    default: null,
    swaggerOptions: {
      title: 'route component file path',
      description: 'used for vue router to find target file path',
    },
  })
  component: string

  @WalnutAdminDecoratorFieldString({
    default: null,
    swaggerOptions: {
      title: 'route title',
      description: 'used for route page title, mostly is i18n format',
    },
  })
  title: string

  @WalnutAdminDecoratorFieldString({
    default: null,
    swaggerOptions: {
      title: 'route icon',
      description: 'used for route icon, shown in menus and tabs',
    },
  })
  icon: string

  // 账号域：默认 admin；app realm 菜单/权限码与 admin 隔离，create 时显式指定。
  // 非 admin 写入只允许 root / 系统通道（service 判据）；update 不接受 realm。
  @WalnutAdminDecoratorFieldEnum(() => Realm, {
    default: Realm.ADMIN,
    swaggerOptions: {
      title: 'account realm',
      description: 'admin (back office) / app (client); non-admin writes require root',
      example: Realm.ADMIN,
    },
  })
  realm: IWalnutAdminRealm

  @WalnutAdminDecoratorFieldObject(RealPartialType(SysMenuMetaDTOBase), {
    swaggerOptions: {
      title: 'menu meta data, lots of fields',
    },
  })
  meta: SysMenuMetaDTOBase
}

/**
 * 组装后的菜单行 —— Mongo 版 `.toObject({ flattenObjectIds: true })` 出参的 PG 等价形态
 * （拍平列 + meta 对象；主键 id，不再有 _id）。菜单树 / 路由 / role menusList
 * 的消费侧统一用它标注。
 */
export interface ISysMenuAssembled extends SysMenuEntity {
  meta: SysMenuMetaDTOBase
}

/**
 * B5 迁移（DTO 层）：基座类是元数据基座，本文件额外承担 **meta 拍平的出入参组装** ——
 * 入参：admin 传 `meta` 对象（19 字段），落库前经 `flattenSysMenuMeta` 拆到 sys_menu 的 19 个拍平列（phase2 4.3 / Q1）。meta 整体缺省时不产生任何列（DB 默认值兜底），与 Mongo 版「meta 缺省 → 子文档默认值」一致；meta **部分**给出时，缺省字段回填默认值—— 对齐 Mongo 版「update 整体替换 meta 子文档 + 默认值回填」的语义。
 * 出参：`assembleSysMenuMeta` / `assembleSysMenu` 把 19 列组装回 `meta` 对象，admin 侧菜单管理与路由生成消费的 meta 结构不变；controller 在原 `.toObject()` 的位置调用 `assembleSysMenu` 后再 plainToInstance。
 * update 的**顶层字段**是真 PATCH：`SysMenuDTOUpdateRequest` 用 `RealPartialType(..., { preserveAbsent: true })` 生成 —— 请求里没给的键保持 undefined，不会被字段装饰器的 nil→null 转换伪造成显式 null（历史 bug：只改 title 的 update 会把 name/title 等未给列整行覆盖成 NULL）。service 再把 undefined 键滤掉，未给列不进 UPDATE。
 * meta 是例外：给了 meta 即按「整体替换 + 缺省键回默认值」处理（Mongo 子文档语义，api-spec 钉住），不给 meta 则 19 列原样不动。
 */

/**
 * meta 19 字段的二元组：[meta 键, 实体拍平列属性名]。
 *
 * B5-5 单源化：原三元组的第三元（默认值）删除 —— 回填默认值的**唯一数据源**是
 * `SysMenuEntity` 各拍平列 `@Column({ default })` 的声明（含可空列的 NULL），运行时
 * 从 TypeORM 装饰器元数据读取一次并缓存（见 `SYS_MENU_META_COLUMN_DEFAULTS`）。
 * 由此三处默认值不再各写各的：entity @Column（真源）→ 运行时回填读它；DTO 装饰器
 * `default`（Swagger/校验的展示源，与运行时回填解耦）；migration DDL（与 entity 同源
 * 对齐）。三者漂移由 dto-entity 漂移守卫测试与 api-spec 回填值断言拦截。
 */
export const SYS_MENU_META_FIELD_MAP = [
  ['order', 'order'],
  ['ternal', 'ternal'],
  ['url', 'url'],
  ['show', 'show'],
  ['cache', 'cache'],
  ['status', 'status'],
  ['affix', 'affix'],
  ['permission', 'permission'],
  ['menuActiveName', 'menuActiveName'],
  ['menuActiveSameTab', 'menuActiveSameTab'],
  ['badge', 'badge'],
  ['activeIcon', 'activeIcon'],
  ['position', 'position'],
  ['leaveTip', 'leaveTip'],
  ['maskUrl', 'maskUrl'],
  ['hijackRefresh', 'hijackRefresh'],
  ['watermark', 'watermark'],
  ['transition', 'transition'],
  ['cacheKeyStrategy', 'cacheKeyStrategy'],
] as const

/**
 * meta 拍平列默认值 —— 模块加载期从 SysMenuEntity 的 TypeORM 装饰器元数据解析一次
 * （key 为实体属性名，与 FIELD_MAP 的 columnKey 同域）。
 * - TypeORM metadata 里的 default 可能是 `() => value` 函数形式（如主键的
 *   `gen_random_uuid()`），函数形式就地求值取回字面量；
 * - 未声明 default 的可空列（order/url/permission/…），语义默认值为 NULL；
 * - 映射键在 entity 上找不到列时装配即抛错（拍平列被改名/删除不许静默回退）。
 */
const SYS_MENU_META_COLUMN_DEFAULTS: Readonly<Record<string, unknown>> = (() => {
  const columns = getMetadataArgsStorage().columns.filter(
    (column) => column.target === SysMenuEntity,
  )
  const defaultByProperty = new Map(
    columns.map((column) => [column.propertyName, column.options.default as unknown]),
  )

  const entries: Array<[string, unknown]> = SYS_MENU_META_FIELD_MAP.map(([, columnKey]) => {
    if (!defaultByProperty.has(columnKey)) {
      throw new Error(
        `[menu.dto] SYS_MENU_META_FIELD_MAP column "${columnKey}" not found on SysMenuEntity`,
      )
    }

    const def = defaultByProperty.get(columnKey)
    return [columnKey, typeof def === 'function' ? (def as () => unknown)() : (def ?? null)]
  })

  return Object.fromEntries(entries)
})()

/**
 * @description 出参组装：从拍平列（实体或同形 POJO）组装回 meta 对象。
 * 输入缺键时回填默认值 —— Mongo 版 meta 子文档必有全量字段（子文档默认值），
 * PG 版靠这里保证 meta 形态逐字段对齐。
 */
export function assembleSysMenuMeta(source: object): SysMenuMetaDTOBase {
  const record = source as Record<string, unknown>
  const meta = {} as Record<string, unknown>

  for (const [metaKey, columnKey] of SYS_MENU_META_FIELD_MAP) {
    const value = record[columnKey]
    meta[metaKey] = value === undefined ? SYS_MENU_META_COLUMN_DEFAULTS[columnKey] : value
  }

  return meta as unknown as SysMenuMetaDTOBase
}

/**
 * @description 出参组装：实体（或列表行 POJO）附回 meta 对象。
 * 对齐 Mongo 版 `.toObject()` 的产出形态（meta 嵌套对象 + 顶层业务字段），供
 * plainToInstance 按名拷贝进 DTO。
 */
export function assembleSysMenu(entity: SysMenuEntity): ISysMenuAssembled {
  // 逐字段组装出参（类实例展开会丢原型）：拍平列原样带出 + 组装回的 meta 对象
  return {
    id: entity.id,
    pid: entity.pid,
    type: entity.type,
    path: entity.path,
    name: entity.name,
    component: entity.component,
    title: entity.title,
    icon: entity.icon,
    order: entity.order,
    ternal: entity.ternal,
    url: entity.url,
    show: entity.show,
    cache: entity.cache,
    status: entity.status,
    realm: entity.realm,
    affix: entity.affix,
    permission: entity.permission,
    menuActiveName: entity.menuActiveName,
    menuActiveSameTab: entity.menuActiveSameTab,
    badge: entity.badge,
    activeIcon: entity.activeIcon,
    position: entity.position,
    leaveTip: entity.leaveTip,
    maskUrl: entity.maskUrl,
    hijackRefresh: entity.hijackRefresh,
    watermark: entity.watermark,
    transition: entity.transition,
    cacheKeyStrategy: entity.cacheKeyStrategy,
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
    meta: assembleSysMenuMeta(entity),
  }
}

/**
 * @description 入参拆平：把 DTO 上的 `meta` 对象拆成 19 个拍平列属性。
 * meta 整体未给（undefined / null）时原样返回（不产生列 → DB 默认值，同 Mongo 缺省）；
 * 给了则 19 列全量产出（未给的键回填默认值，同 Mongo 子文档整体替换 + 默认值）。
 * 「未给」的判据是 `== null` 而非仅 `=== undefined`：HTTP 入参经 ValidationPipe 的 plainToInstance 深度实例化（meta 挂 @Type），部分 meta 的未给键会以**显式 null** 落在实例上（C 段 menu.api-spec 抓出的迁移回归 —— 只判 undefined 时 is_show 等非空列收到 NULL，INSERT 直接撞 NOT NULL 约束；Mongo 版子文档缺键即默认值，语义对齐）。
 */
export function flattenSysMenuMeta<T extends { meta?: Partial<SysMenuMetaDTOBase> | null }>(
  payload: T,
): Omit<T, 'meta'> & Partial<SysMenuEntity> {
  const { meta, ...rest } = payload

  if (meta == null) {
    return rest
  }

  const source = meta as unknown as Record<string, unknown>
  const flattened: Record<string, unknown> = { ...rest }

  for (const [metaKey, columnKey] of SYS_MENU_META_FIELD_MAP) {
    const value = source[metaKey]
    // ?? 即「null/undefined 都算未给」—— HTTP 入参经 ValidationPipe 深度实例化后，
    // 部分 meta 的未给键是显式 null（见方法注释的迁移回归记录）
    flattened[columnKey] = value ?? SYS_MENU_META_COLUMN_DEFAULTS[columnKey]
  }

  return flattened as Omit<T, 'meta'> & Partial<SysMenuEntity>
}

export class SysMenuDTO extends SysMenuDTOBase {
  constructor(partial?: Partial<SysMenuDTO>) {
    super()
    Object.assign(this, partial)
  }

  // PG 主键 id（uuid，phase2 4.3）：B1 模板 —— @Expose 供响应序列化（ClassSerializerInterceptor excludeExtraneousValues 只放行 Expose 字段）与
  // RealPickType/RealPartialType 的键枚举；入参不从这里进（主键只走路由参数的
  // uuid pipe），可选性由 required: false + default: null + uuid nullable 表达，字段不写 ?（F-38）
  @Expose()
  @ApiProperty({ type: String, required: false, default: null })
  @WalnutAdminDecoratorValidatorUuid({ nullable: true })
  id: string

  // IsMongoId → IsUUID 模板（B1 确立）：pid 可空（根节点 pid=NULL，phase2 4.3）
  @Expose()
  @ApiProperty({
    type: String,
    default: null,
    nullable: true,
    example: '0e5a2b4c-9d8e-4f3a-b2c1-6d5e4f3a2b1c',
  })
  @WalnutAdminDecoratorValidatorUuid({ nullable: true })
  declare pid: string | null
}

// Safe 层曾是「剔除 Mongo `_id`」的派生（B1 模板）；_id 已随 PG 迁移退役，现仅存名
export class SysMenuDTOSafe extends SysMenuDTO {
  constructor(partial?: Partial<SysMenuDTOSafe>) {
    super()
    Object.assign(this, partial)
  }
}

/**
 * 响应面 DTO（契约收口 C2）：Safe 的字段面 + 主键 `id` 恒有。
 * `SysMenuDTOSafe` 同时是**请求派生基座**（list 过滤 / create / update 的 RealPartial/RealPick 源），那里 id 不进 wire、必须保持可选 —— 所以不在它上面直接标必填，而是派生这个响应子类，只在**响应声明处**（CRUD 工厂的 DTO /`ApiWalnutOkResponse`）使用。
 * 运行时零变化：`id` 的 `@Expose` 从 `SysMenuDTO` 继承（ClassSerializer 的 `excludeExtraneousValues` 仍放行它），这里只覆盖 swagger 的 `required`。
 */
export class SysMenuDTOResponse extends SysMenuDTOSafe {
  constructor(partial?: Partial<SysMenuDTOResponse>) {
    super()
    Object.assign(this, partial)
  }

  @Expose()
  @ApiProperty({ type: String, required: true })
  declare id: string
}

// menu tree dto
// 树节点同样是响应行（id 恒有），基座用响应版 Safe —— Schema 名由本类名决定（SysMenuDTOTree 不变）
export class SysMenuDTOTree extends RealOmitType(SysMenuDTOResponse, [
  'pid',
  'createdAt',
  'updatedAt',
] as const) {
  constructor(partial: Partial<SysMenuDTOTree>) {
    super()
    Object.assign(this, partial)
  }

  // 自引用 children 同样只有 class-transformer 元数据 —— swagger 反射不到，文档里树节点
  // 退化成无 children 的单节点（openapi-typescript 生成的前端 SystemMenuTree 也跟着缺）。
  // 补 ApiProperty（纯文档元数据）让递归 children 进 schema
  @Expose()
  @Type(() => SysMenuDTOTree)
  @ValidateNested({ each: true })
  @ApiProperty({ type: () => [SysMenuDTOTree], required: false })
  children: SysMenuDTOTree[]
}

class MenuActiveNameItem extends RealPickType(SysMenuDTOTree, ['title', 'name'] as const) {}

export class SysMenuDTOTreeResponse {
  constructor(partial?: Partial<SysMenuDTOTreeResponse>) {
    Object.assign(this, partial)
  }

  // 三个字段此前只有 @Expose/@Type（class-transformer 元数据）—— swagger 的 schema
  // 反射读不到它们，导致 /system/menu/tree 的响应文档退化成单节点 SysMenuDTOTree。补 ApiProperty（纯文档元数据，无运行时语义）让 tree 响应按真实形态进 openapi.json，
  // 前端生成的 SystemMenuTree 别名才有完整的 { fullTree, treeWithoutTypeElement, menuActiveNamesOptions } 载荷可推导。
  @Expose()
  @Type(() => SysMenuDTOTree)
  @ValidateNested({ each: true })
  @ApiProperty({ type: () => [SysMenuDTOTree] })
  fullTree: SysMenuDTOTree[]

  @Expose()
  @Type(() => SysMenuDTOTree)
  @ValidateNested({ each: true })
  @ApiProperty({ type: () => [SysMenuDTOTree] })
  treeWithoutTypeElement: SysMenuDTOTree[]

  @Expose()
  @Type(() => MenuActiveNameItem)
  @ValidateNested({ each: true })
  @ApiProperty({ type: () => [MenuActiveNameItem] })
  menuActiveNamesOptions: { name: string; title: string }[]
}

// list L2 sort 白名单：admin menu 是树表格、无 server sorter，业务排序列是 order
// （树内兄弟序，idx_menu_status_sort_order (status, sort_order) 复合索引支撑，
// status 为索引首列一并收录）；createdAt 承接 builder 默认排序
export class SysMenuDTOListRequest extends CreateWalnutAdminRequestListDTO(
  RealPartialType(SysMenuDTOSafe),
  { sortOnlyIn: ['order', 'status', 'createdAt', 'updatedAt'] },
) {}

export class SysMenuDTOListResponse extends CreateWalnutAdminResponseListDTO(
  // 响应行：Partial（行是字段集一致、全部可缺省的形状）+ 主键 id 必填（响应侧事实）
  ResponseRowPartialType(SysMenuDTOSafe, ['id']),
) {}

/*
 * create —— B5-5 口径统一（对齐 role/setting/dict 的 Intersection 形态、user 的 RealPickType 必填挑法）：必填集 = ['type']，依据 menu 业务消费实况（非照抄 user）——
 * seed 157 行 **全部** 带 type（0 缺失）；树/路由/keepAlive/权限串管线逐行按 type 分流
 * （menu.shared.service 的 ELEMENT 过滤、formatTree、keepAliveNames 全都直接读 type），无 type 的行在所有消费侧不可归类；
 * 其余字段 create 均可选：element 行只有 type + pid + meta.permission（seed 实况，
 * admin 表单对 element 隐藏 title/path/name/icon）；pid 可空（根节点 pid=NULL）；
 * meta 整体可选（缺省零列、DB 默认值兜底 —— C 段 menu.api-spec 钉死的语义）。
 * RealPickType 是运行时白名单（ValidationPipe whitelist + forbidNonWhitelisted），必填核与可选余部 Intersection 合并，保证 create 白名单仍是全量可写字段。
 */
export class SysMenuDTOCreateRequest extends IntersectionType(
  RealPickType(SysMenuDTOSafe, ['type'] as const),
  RealPartialType(
    RealPickType(SysMenuDTOSafe, [
      'pid',
      'path',
      'name',
      'component',
      'title',
      'icon',
      'realm',
      'meta',
    ] as const),
  ),
) {}
export class SysMenuDTOCreateResponse extends SysMenuDTOResponse {}

// read
export class SysMenuDTOReadResponse extends SysMenuDTOResponse {}

// update —— Create 的整体可选形态 + 真 PATCH 语义（preserveAbsent）：- 白名单同 Create（id / createdAt / updatedAt 不进写路径，主键只走路由参数），全字段可选；
// - preserveAbsent：请求里没出现的顶层键保持 undefined（不被 string/boolean 字段装饰器的 nil→null 伪造），service 只把提供的列写进 UPDATE（menu.api-spec 钉住「只给 title 不再
// 清掉 name/title 等未给列」）；- meta 仍是「给了即整体替换 + 缺省键回默认值」（Mongo 子文档语义，见 flattenSysMenuMeta）。
export class SysMenuDTOUpdateRequest extends RealPartialType(SysMenuDTOCreateRequest, {
  preserveAbsent: true,
}) {}
export class SysMenuDTOUpdateResponse extends SysMenuDTOResponse {}

// delete
export class SysMenuDTODeleteResponse extends SysMenuDTOResponse {}
