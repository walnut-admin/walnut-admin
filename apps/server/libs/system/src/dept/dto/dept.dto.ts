import type { ISysDeptStatus } from '../dept.const'
import { ApiProperty, IntersectionType } from '@nestjs/swagger'
import {
  WalnutAdminDecoratorFieldEnum,
  WalnutAdminDecoratorFieldNumber,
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
import { Expose, Type } from 'class-transformer'
import { ValidateNested } from 'class-validator'
import { SysDeptStatusConst } from '../dept.const'

/**
 * 部门 DTO 基座 ↔ `SysDeptEntity` 逐字段对应（dept/post/employee 三模块是新增表，
 * 无 Mongo 历史形态要兼容，字段名与实体属性名同形）。
 *
 * 可空字段的判据：`default: null`（swagger 展示）+ `validateOptions.nullable`（校验跳过）；
 * 必填字段两者都不给 —— 必填性只有这一个真源（server AGENTS.md「DTO 两条」）。
 */
export class SysDeptDTOBase extends WalnutAdminCommonBasicModel {
  // 根部门 parentId=null；自引用 FK RESTRICT 在 migration
  @WalnutAdminDecoratorFieldString({
    default: null,
    validateOptions: { nullable: true },
    swaggerOptions: {
      title: 'parent dept id',
      description: 'null => root dept',
      nullable: true,
      example: '0e5a2b4c-9d8e-4f3a-b2c1-6d5e4f3a2b1c',
    },
  })
  @WalnutAdminDecoratorValidatorUuid({ nullable: true })
  parentId: string | null

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'dept code',
      description: 'unique business key',
    },
    validateOptions: { maxLen: 64 },
  })
  deptCode: string

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: {
      title: 'dept name',
    },
  })
  deptName: string

  @WalnutAdminDecoratorFieldString({
    default: null,
    validateOptions: { nullable: true },
    swaggerOptions: { title: 'dept leader', nullable: true },
  })
  leader: string | null

  @WalnutAdminDecoratorFieldString({
    default: null,
    validateOptions: { nullable: true, maxLen: 32 },
    swaggerOptions: { title: 'contact phone', nullable: true },
  })
  phone: string | null

  @WalnutAdminDecoratorFieldString({
    default: null,
    validateOptions: { nullable: true, email: true },
    swaggerOptions: { title: 'contact email', nullable: true },
  })
  email: string | null

  @WalnutAdminDecoratorFieldNumber({
    default: 0,
    swaggerOptions: {
      title: 'sort order',
      description: 'sibling order inside the same parent, should be int',
    },
    validateOptions: { int: true },
  })
  sortOrder: number

  @WalnutAdminDecoratorFieldEnum(() => SysDeptStatusConst, {
    default: SysDeptStatusConst.ENABLED,
    swaggerOptions: {
      title: 'dept status',
      description: 'disabled => not selectable in new assignments, existing rows stay',
      example: SysDeptStatusConst.ENABLED,
    },
  })
  status: ISysDeptStatus
}

export class SysDeptDTO extends SysDeptDTOBase {
  constructor(partial?: Partial<SysDeptDTO>) {
    super()
    Object.assign(this, partial)
  }

  // PG 主键 id（uuid）：B1 模板 —— @Expose 供响应序列化与 RealPickType 键枚举；
  // 入参不从这里进（主键只走路由参数的 uuid pipe），可选性由 required: false + default: null + uuid nullable 表达，字段不写 ?（F-38）
  @Expose()
  @ApiProperty({ type: String, required: false, default: null })
  @WalnutAdminDecoratorValidatorUuid({ nullable: true })
  id: string
}

export class SysDeptDTOSafe extends SysDeptDTO {
  constructor(partial?: Partial<SysDeptDTOSafe>) {
    super()
    Object.assign(this, partial)
  }
}

/**
 * 响应面 DTO（契约收口 C2 / D5）：Safe 的字段面 + 主键 `id` 恒有。
 *
 * Safe 同时是请求派生基座（list 过滤 / create / update），那里 id 必须可选 ——
 * 响应子类只在**响应声明处**（CRUD 工厂的 DTO / `ApiWalnutOkResponse`）使用；
 * `id` 的 `@Expose` 从 `SysDeptDTO` 继承，运行时序列化零变化，这里只覆盖 swagger
 * 的 `required`。
 */
export class SysDeptDTOResponse extends SysDeptDTOSafe {
  constructor(partial?: Partial<SysDeptDTOResponse>) {
    super()
    Object.assign(this, partial)
  }

  @Expose()
  @ApiProperty({ type: String, required: true })
  declare id: string
}

// list：admin 部门树表格排序按 sortOrder / createdAt
export class SysDeptDTOListRequest extends CreateWalnutAdminRequestListDTO(
  RealPartialType(SysDeptDTOSafe),
  { sortOnlyIn: ['deptCode', 'deptName', 'sortOrder', 'status', 'createdAt', 'updatedAt'] },
) {}

export class SysDeptDTOListResponse extends CreateWalnutAdminResponseListDTO(
  // 响应行：Partial + 主键 id 必填（响应侧事实）
  ResponseRowPartialType(SysDeptDTOSafe, ['id']),
) {}

// create：deptCode / deptName / status 必填，其余可选（sortOrder / 联系方式 / 父节点）
export class SysDeptDTOCreateRequest extends IntersectionType(
  RealPickType(SysDeptDTOSafe, ['deptCode', 'deptName', 'status'] as const),
  RealPartialType(
    RealPickType(SysDeptDTOSafe, ['parentId', 'leader', 'phone', 'email', 'sortOrder'] as const),
  ),
) {}
export class SysDeptDTOCreateResponse extends SysDeptDTOResponse {}

// read
export class SysDeptDTOReadResponse extends SysDeptDTOResponse {}

// update：与 create 同形 —— **PUT 是整体替换**（必填核仍必填；可选字段缺省即清空，
// 如不给 parentId = 提升为根部门）。与 lang / dictType / role 的 update 口径一致；
// 前端编辑表单始终回填全量字段。主键只走路由参数。
export class SysDeptDTOUpdateRequest extends IntersectionType(
  RealPickType(SysDeptDTOSafe, ['deptCode', 'deptName', 'status'] as const),
  RealPartialType(
    RealPickType(SysDeptDTOSafe, ['parentId', 'leader', 'phone', 'email', 'sortOrder'] as const),
  ),
) {}
export class SysDeptDTOUpdateResponse extends SysDeptDTOResponse {}

// delete
export class SysDeptDTODeleteResponse extends SysDeptDTOResponse {}

/**
 * 部门树节点 —— 树端点 / 子树端点的出参形态（`children` 是组装字段，实体无列；
 * 它是派生 DTO、不是 `*DTOBase`，不进 dto↔entity 漂移守卫的基座清单）。
 * 基座用响应版 Safe（id 恒有）；Schema 名由本类名决定（SysDeptDTOTree 不变）。
 */
export class SysDeptDTOTree extends RealOmitType(SysDeptDTOResponse, [
  'parentId',
  'createdAt',
  'updatedAt',
] as const) {
  constructor(partial: Partial<SysDeptDTOTree>) {
    super()
    Object.assign(this, partial)
  }

  // 自引用 children 只有 class-transformer 元数据时 swagger 反射不到；
  // 补 ApiProperty（纯文档元数据）让递归结构进 openapi.json
  @Expose()
  @Type(() => SysDeptDTOTree)
  @ValidateNested({ each: true })
  @ApiProperty({ type: () => [SysDeptDTOTree], required: false })
  children: SysDeptDTOTree[]
}
