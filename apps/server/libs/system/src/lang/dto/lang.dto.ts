import type { LocaleType } from '@walnut/contract'
import { ApiProperty } from '@nestjs/swagger'
import {
  WalnutAdminDecoratorFieldBoolean,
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
import { Locale } from '@walnut/contract'
import { Expose } from 'class-transformer'

/**
 * Lang CRUD 的封闭值集（C10-2 / D9）：契约 `Locale` 是唯一真源，
 * 运行时 `IsIn`、OpenAPI `enum`、DB `ck_sys_lang_lang` 三处同集。
 * 非法值（如 ja_JP）在 DTO 层即 40099，不再落库后被 locale message 静默回退 en_US。
 */
const LANG_VALUE_SET = [...Object.values(Locale)]

// 批 4 结构重构：schema/ 并入 dto/（原 schema/lang.schema.ts 的 SysLangModel
// 改名 SysLangDTOBase），装饰器与字段本体零改动
//
// B2 迁移后基座仅作为 DTO 元数据保留（模型注册已随迁移从 lang.module /
// lang.repo.module 摘除，@Prop/@Virtual 不再有运行时语义）；PG 列型见 entity/lang.entity.ts，
// 两个 locale 计数 virtual 在 PG 侧改为相关子查询（repo 层，phase2 5.2）。
export class SysLangDTOBase extends WalnutAdminCommonBasicModel {
  /**
   * @description how to remove indexes in mongodb
   * @link https://stackoverflow.com/questions/12337388/mongodb-remove-unique-constraint
   */
  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'language short',
      // C10-2 / D9：enum 是 DTO 层值集的 OpenAPI 文档面（class-validator 的 IsIn
      // 不会被 swagger 自动读取），与 validateOptions.onlyIn 同数组、同源 contract。
      enum: LANG_VALUE_SET,
    },
    validateOptions: {
      onlyIn: LANG_VALUE_SET,
    },
  })
  lang: LocaleType

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'language describe',
    },
  })
  description: string

  @WalnutAdminDecoratorFieldNumber({
    default: null,
    swaggerOptions: {
      title: 'language order',
      description: 'should be int',
    },
    validateOptions: { int: true },
  })
  order: number

  @WalnutAdminDecoratorFieldBoolean({
    default: true,
    swaggerOptions: {
      title: 'language is in use or not',
    },
  })
  status: boolean

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      title: `current lang's locales total count`,
    },
  })
  localesTotalCount: number

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      title: `current lang's locales finished count`,
    },
  })
  localesFinishedCount: number
}

export class SysLangDTO extends SysLangDTOBase {
  constructor(partial: Partial<SysLangDTO>) {
    super()
    Object.assign(this, partial)
  }

  // PG 主键 id（uuid，phase2 4.4）：B1 模板 —— @Expose 供响应序列化
  // （ClassSerializerInterceptor excludeExtraneousValues 只放行 Expose 字段）与
  // RealPickType/RealPartialType 的键枚举；入参不从这里进（主键只走路由参数的
  // uuid pipe），可选性由 required: false + default: null + uuid nullable 表达，字段不写 ?（F-38）
  @Expose()
  @ApiProperty({ type: String, required: false, default: null })
  @WalnutAdminDecoratorValidatorUuid({ nullable: true })
  id: string

  // 列表行加工列（P3-10）：lang.basic.repository 的 PG list 覆写注入
  // finished / total * 100；wire 上只出现在 list 行。零 locale 的 lang 在 JS 侧
  // 除法得 NaN，JSON 序列化为 null —— 故 nullable。声明在基类而非 Safe 层：
  // CRUD list 装饰器用 SysLangDTO 作为 data items 的文档真源（Safe 层不进 schema）。
  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: {
      required: false,
      nullable: true,
      title: 'translate process',
      description: 'percentage (0-100); null when the lang has zero locales (NaN → null)',
    },
    transformOptions: {
      res: {
        precision: 2,
      },
    },
  })
  process: number | null
}

// Safe 层曾是「剔除 Mongo `_id`」的派生（B1 模板）；_id 已随 PG 迁移退役，现仅存名
export class SysLangDTOSafe extends SysLangDTO {
  constructor(partial?: Partial<SysLangDTOSafe>) {
    super(partial ?? {})
  }
}

/**
 * 响应面 DTO（契约收口 C2 / D5）：Safe 的字段面 + 主键 `id` 恒有。
 *
 * Safe 同时是请求派生基座（list 过滤 / create / update），那里 id 必须可选 ——
 * 响应子类只在**响应声明处**（CRUD 工厂的 DTO / `ApiWalnutOkResponse`）使用；
 * `id` 的 `@Expose` 从 `SysLangDTO` 继承，运行时序列化零变化，这里只覆盖 swagger
 * 的 `required`。
 */
export class SysLangDTOResponse extends SysLangDTOSafe {
  constructor(partial?: Partial<SysLangDTOResponse>) {
    super(partial ?? {})
  }

  @Expose()
  @ApiProperty({ type: String, required: true })
  declare id: string
}

// list
// L2 sort 白名单：admin lang 列表排 order（defaultSortOrder ascend）/status/
// createdAt/updatedAt（views/system/lang 四个 preset 列）。order → sort_order 列，
// sys_lang 无独立业务索引（仅 uq_lang）——admin 在用，保留，见报告建议补索引
export class SysLangDTOListRequest extends CreateWalnutAdminRequestListDTO(
  RealPartialType(SysLangDTOSafe),
  { sortOnlyIn: ['order', 'status', 'createdAt', 'updatedAt'] },
) {}

export class SysLangDTOListResponse extends CreateWalnutAdminResponseListDTO(
  // 响应行：Partial + 主键 id 必填（响应侧事实）
  ResponseRowPartialType(SysLangDTOSafe, ['id']),
) {}

/**
 * `GET /system/lang/list/public` 行形态 —— repo `findPublic()` 的三列 raw 投影
 * （order / lang / description），无 id / status / 计数列。仅文档化，wire 不变。
 */
export class SysLangDTOListPublicResponse {
  @WalnutAdminDecoratorFieldNumber({
    default: null,
    swaggerOptions: {
      title: 'language order',
      description: 'should be int',
    },
  })
  order: number

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'language short',
      // 出参同集：sys_lang 有 CHECK 兜底，public 行只可能落 contract Locale
      enum: LANG_VALUE_SET,
    },
  })
  lang: LocaleType

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'language describe',
    },
  })
  description: string
}

// create
export class SysLangDTOCreateRequest extends RealPickType(SysLangDTOSafe, [
  'lang',
  'description',
  'order',
  'status',
] as const) {}
export class SysLangDTOCreateResponse extends SysLangDTOResponse {}

// read
export class SysLangDTOReadResponse extends SysLangDTOResponse {}

// update —— 真 PATCH 语义（preserveAbsent，2026-11 F2）：未提供的键保持 undefined
export class SysLangDTOUpdateRequest extends RealPartialType(
  RealPickType(SysLangDTOSafe, ['lang', 'description', 'order', 'status'] as const),
  { preserveAbsent: true },
) {}
export class SysLangDTOUpdateResponse extends SysLangDTOResponse {}

// delete
export class SysLangDTODeleteResponse extends SysLangDTOResponse {}
