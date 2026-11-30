import { ApiProperty, IntersectionType } from '@nestjs/swagger'
import {
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'
import { WalnutAdminDecoratorValidatorUuid } from '@walnut-server/decorators/validator'
import { WalnutAdminCommonBasicModel } from '@walnut-server/identity'
import {
  CreateWalnutAdminRequestListDTO,
  CreateWalnutAdminResponseListDTO,
} from '@walnut-server/list'
import { RealPartialType, RealPickType, ResponseRowPartialType } from '@walnut-server/utils/dto'
import { Expose } from 'class-transformer'
import { LocaleLangIdValidate } from '../locale.validate'

// 批 4 结构重构：schema/ 并入 dto/（原 schema/locale.schema.ts 的 SysLocaleModel
// 改名 SysLocaleDTOBase），装饰器与字段本体零改动
//
// B2 迁移后基座仅作为 DTO 元数据保留（模型注册已随迁移从 locale.module /
// locale.repo.module / locale.shared.module 摘除，@Prop 不再有运行时语义）；
// PG 列型见 entity/locale.entity.ts —— langId 由 ObjectId 放开为 uuid 字符串
// （phase2 4.5），uuid 校验在 DTO 子类重声明接管。
export class SysLocaleDTOBase extends WalnutAdminCommonBasicModel {
  @Expose()
  // B2：TS 类型随 PG 列型放开为 string（uuid），校验在 DTO 子类接管
  langId: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      required: true,
      title: 'i18n key',
    },
  })
  key: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'i18n value',
    },
    validateOptions: {
      nullable: true,
    },
  })
  value: string
}

export class SysLocaleDTO extends SysLocaleDTOBase {
  constructor(partial: Partial<SysLocaleDTO>) {
    super()
    Object.assign(this, partial)
  }

  // PG 主键 id（uuid，phase2 4.5）：B1 模板 —— @Expose 供响应序列化
  // （ClassSerializerInterceptor excludeExtraneousValues 只放行 Expose 字段）与
  // RealPickType/RealPartialType 的键枚举；入参不从这里进（主键只走路由参数的
  // uuid pipe），可选性由 required: false + default: null + uuid nullable 表达，字段不写 ?（F-38）
  @Expose()
  @ApiProperty({ type: String, required: false, default: null })
  @WalnutAdminDecoratorValidatorUuid({ nullable: true })
  id: string

  // IsMongoId → IsUUID 模板（B1 确立）：在 DTO 子类重声明同名字段整体替换继承的
  // IsMongoId 约束；langId 原有的业务校验（缓存 lang id 白名单）经 options.validate 保留
  @Expose()
  @ApiProperty({
    type: String,
    example: '0e5a2b4c-9d8e-4f3a-b2c1-6d5e4f3a2b1c',
  })
  @WalnutAdminDecoratorValidatorUuid({ validate: LocaleLangIdValidate })
  declare langId: string

  // 列表分组键（D16②）：locale 的 list 是**按 key 分组**的聚合结果，`groupKey` 就是
  // Mongo `$group._id` 的直译（= key）。它**不是主键** —— 与其余 list 行的 uuid `id` 语义冲突，
  // 所以单独一个名字；wire 上只出现在 list 行（read/update/delete 走 key，不进这个字段）。
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      required: false,
      title: 'group key',
      description: 'grouped i18n key (Mongo $group._id); NOT the row primary key',
    },
  })
  groupKey: string

  // 列表分组行加工列（P3-10）：locale.repo.service.aggregateList 注入
  // MAX(finished) / langsCount（0..1 小数，admin 列表乘 100 展示），wire 上只出现在
  // list 行。声明在基类而非 Safe 层：CRUD list 装饰器用 SysLocaleDTO 作为 data items
  // 的文档真源（Safe 层不进 schema）。
  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      required: false,
      title: 'translate process',
      description: 'fraction (0-1) of finished translations for the key (admin displays × 100)',
    },
    transformOptions: {
      res: {
        precision: 2,
      },
    },
  })
  process: number
}

// Safe 层曾是「剔除 Mongo `_id`」的派生（B1 模板）；_id 已随 PG 迁移退役，现仅存名
export class SysLocaleDTOSafe extends SysLocaleDTO {
  constructor(partial?: Partial<SysLocaleDTOSafe>) {
    super(partial ?? {})
  }
}

/**
 * **单行**响应 DTO（契约收口 C2 / D5；P2-1 订正）：create / update / delete / deleteMany
 * 的响应行是**实体行** —— `{ id, langId, key, value, groupKey: null, process: null,
 * createdAt, updatedAt }`，不是 list 的聚合行。
 *
 * - `id`：实体主键恒有（ClassSerializer 出站），required: true。
 * - `value`：**可空** —— `sys_locale.value` 列 nullable（NULL = 未翻译），wire 上
 *   `value: null` 是常态，不是「字段缺失」。C6 rider 把这一事实同步进 swagger。
 * - `process`：**恒 null** —— 它是 list 聚合行的加工列（P3-10），单行响应没有聚合，
 *   继承来的 `@Expose` 键被字段 transform 物化成 null。同样在 C6 rider 标 nullable。
 * - `groupKey`：**不是单行字段**。它只由 list 的聚合投影注入（D16②）；
 *   单行响应上继承来的 `@Expose` 键被字段 transform 物化成 `null`（nil → null），
 *   所以这里表达为 nullable 且不进 required —— 「分组键必填」的语义只属于 list 行
 *   （`SysLocaleDTOListRow` 的 `requiredKeys: ['groupKey']`）。
 * - read 端点（`GET /system/locale/{key}`）另走映射响应 schema（controller 内联）：
 *   `{ [langId(uuid)]: 译文 | null, key }` —— 根本没有 id / groupKey。
 *
 * 运行时零变化：swagger 元数据覆盖不改 `@Expose` 与字段 transform（均继承自 `SysLocaleDTO`）。
 */
export class SysLocaleDTOResponse extends SysLocaleDTOSafe {
  constructor(partial?: Partial<SysLocaleDTOResponse>) {
    super(partial ?? {})
  }

  @Expose()
  @ApiProperty({ type: String, required: true })
  declare id: string

  // value 可空（列 nullable）：required 保留（键恒在、值可为 null），title / description 重述
  @Expose()
  @ApiProperty({
    type: String,
    required: true,
    nullable: true,
    default: null,
    title: 'i18n value',
    description:
      'translation for this lang; null means not translated yet (sys_locale.value nullable)',
  })
  declare value: string

  // 单行响应上 process 恒为 null（见类注释）：nullable 覆盖基类的标量声明
  @ApiProperty({
    type: Number,
    required: false,
    nullable: true,
    default: null,
    title: 'translate process',
    description:
      'fraction (0-1) of finished translations for the key — always null on single-row responses (list-only aggregate column)',
  })
  declare process: number

  // 单行响应上 groupKey 恒为 null（见类注释）：nullable 覆盖基类的 required: false 标量声明，
  // title / description 一并重述（swagger explorer 以子类元数据为准，不继承基类文案）
  @Expose()
  @ApiProperty({
    type: String,
    required: false,
    nullable: true,
    default: null,
    title: 'group key',
    description:
      'grouped i18n key (Mongo $group._id); NOT the row primary key — always null on single-row responses (list-only field)',
  })
  declare groupKey: string
}

// list
// L2 sort 白名单：与 locale.repo.service aggregateList 的 SORT_ALIAS_MAP 对齐
// （key/process/createdAt/updatedAt 可落 SQL ORDER BY）；admin locale 列表排 key +
// process（defaultSortOrder descend）。key 有 idx_locale_key（btree+gin trgm）；
// id 在 SORT_MAP 里只是 key 的别名，admin 不用，不收
export class SysLocaleDTOListRequest extends CreateWalnutAdminRequestListDTO(
  RealPartialType(SysLocaleDTOSafe),
  { sortOnlyIn: ['key', 'process', 'createdAt', 'updatedAt'] },
) {}

/**
 * locale **list 行** DTO（C6 rider / `SystemLocale` 别名稳定化）。
 *
 * 它此前是匿名的 `RealPartialType(RealPickType(...), { requiredKeys: ['groupKey'] })`，
 * 派生类名 `SysLocaleDTOSafePickGroupKeyKeyProcessCreatedAtUpdatedAtPartial` 直接成了
 * `@walnut/api-types` 的别名目标 —— 别名稳定性被实现细节绑架（改 pick 顺序就换 schema 名）。
 * 具名后：schema 名为 `SysLocaleDTOListRow`，字段集与语义（groupKey 必填）不变。
 *
 * 继承 `ResponseRowPartialType` 的 metadata（IsOptional + groupKey 的 required: true）：
 * 本类没有自己的装饰器，属性表走原型链，swagger explorer 能正常展开。
 */
export class SysLocaleDTOListRow extends ResponseRowPartialType(
  RealPickType(SysLocaleDTOSafe, [
    // D16②：分组键叫 groupKey（原 id）。列表行的 id 是分组键的误名，已退役
    'groupKey',
    'key',
    'process',
    'createdAt',
    'updatedAt',
  ] as const),
  // 响应行：Partial + 分组键 groupKey 必填（分组聚合行恒有；列表行的 id 不存在）
  ['groupKey'],
) {}

export class SysLocaleDTOListResponse extends CreateWalnutAdminResponseListDTO(
  SysLocaleDTOListRow,
) {}

// create
export class SysLocaleDTOCreateRequest extends IntersectionType(
  RealPickType(SysLocaleDTOSafe, ['langId', 'key'] as const),
  RealPartialType(RealPickType(SysLocaleDTOSafe, ['value'] as const)),
) {}
export class SysLocaleDTOCreateResponse extends SysLocaleDTOResponse {}

// update
export class SysLocaleDTOUpdateRequest extends IntersectionType(
  RealPickType(SysLocaleDTOSafe, ['langId', 'key'] as const),
  RealPartialType(RealPickType(SysLocaleDTOSafe, ['value'] as const)),
) {
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'old key, used for to find in the db',
    },
  })
  oldKey: string
}
export class SysLocaleDTOUpdateResponse extends SysLocaleDTOResponse {}

// delete
export class SysLocaleDTODeleteResponse extends SysLocaleDTOResponse {}
