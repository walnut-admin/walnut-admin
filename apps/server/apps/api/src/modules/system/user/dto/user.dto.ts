import { ApiProperty, IntersectionType } from '@nestjs/swagger'

import { WalnutAdminDecoratorValidatorUuid } from '@walnut-server/decorators/validator'
import { SysUserDTOBase } from '@walnut-server/identity'
import {
  CreateWalnutAdminRequestListDTO,
  CreateWalnutAdminResponseListDTO,
} from '@walnut-server/list'
import { RealPartialType, RealPickType, ResponseRowPartialType } from '@walnut-server/utils/dto'
import { Expose } from 'class-transformer'
import {
  WalnutAdminVirtualRolesCountDTO,
  WalnutAdminVirtualRolesListDTO,
} from '@/common/model/virtual/role'

/**
 * user 的字段基座随身份内核下沉 libs/identity（批 6）；本文件保留 wire 响应面
 * （role 读模型组合），class 名与 schema 名不变。
 */
// do not use when need to extend
// use `SysUserDTOSafe` below to extend
export class SysUserDTO extends IntersectionType(
  SysUserDTOBase,
  WalnutAdminVirtualRolesCountDTO,
  WalnutAdminVirtualRolesListDTO,
) {
  constructor(partial?: Partial<SysUserDTO>) {
    super()
    Object.assign(this, partial)
  }

  // PG 主键 id（uuid，phase2 4.1）：PG 实体是 POJO 无元数据，在 DTO 链头部补声明 ——
  // @Expose 供响应序列化（ClassSerializerInterceptor excludeExtraneousValues 只放行
  // Expose 字段，缺了它响应不带 id）与 RealPickType/RealPartialType 的键枚举；
  // 入参不从这里进（主键只走路由参数的 uuid pipe），可选性由 required: false + default: null + uuid nullable 表达，字段不写 ?（F-38）
  @Expose()
  @ApiProperty({ type: String, required: false, default: null })
  @WalnutAdminDecoratorValidatorUuid({ nullable: true })
  id: string

  // IsMongoId → IsUUID 模板（B1 确立）：在 DTO 子类重声明同名字段，class-validator
  // 按 propertyName+type 去重、子类约束整体替换继承的 IsMongoId。roles 原 ObjectId[]
  // → junction 承接的 uuid 数组（数组内去重对齐基座 arrayOptions.unique 的业务语义）
  @Expose()
  @ApiProperty({
    type: String,
    isArray: true,
    default: [],
    example: ['0e5a2b4c-9d8e-4f3a-b2c1-6d5e4f3a2b1c'],
  })
  @WalnutAdminDecoratorValidatorUuid(undefined, true, { unique: true })
  declare roles: string[]

  // user's current role id：ObjectId → uuid
  @Expose()
  @ApiProperty({
    type: String,
    nullable: true,
    default: null,
    example: '0e5a2b4c-9d8e-4f3a-b2c1-6d5e4f3a2b1c',
  })
  @WalnutAdminDecoratorValidatorUuid({ nullable: true })
  declare currentRole: string | null
}

// safe dto without sensitive fields
// （Safe 层曾是「剔除 Mongo `_id`」的派生（B7a/B1 模板）；_id 已随 PG 迁移退役，现仅存名）
export class SysUserDTOSafe extends SysUserDTO {
  constructor(partial?: Partial<SysUserDTOSafe>) {
    super()
    Object.assign(this, partial)
  }
}

/**
 * 响应面 DTO（契约收口 C2 / D5）：Safe 的字段面 + 主键 `id` 恒有。
 *
 * Safe 同时是请求派生基座（list 过滤 / create / update / monitor 的查询过滤），
 * 那里 id 必须可选 —— 响应子类只在**响应声明处**（CRUD 工厂的 DTO /
 * `ApiWalnutOkResponse`）使用；`id` 的 `@Expose` 从 `SysUserDTO` 继承，运行时
 * 序列化零变化，这里只覆盖 swagger 的 `required`。
 */
export class SysUserDTOResponse extends SysUserDTOSafe {
  constructor(partial?: Partial<SysUserDTOResponse>) {
    super()
    Object.assign(this, partial)
  }

  @Expose()
  @ApiProperty({ type: String, required: true })
  declare id: string
}

// list
// L2 sort 白名单：admin user 列表排 status/createdAt/updatedAt（views/system/user
// 三个 preset 列，updatedAt 为 defaultSortOrder descend）。createdAt 有
// idx_user_created_at DESC；status 无索引但 admin 在用 → 保留，见报告建议补索引
export class SysUserDTOListRequest extends CreateWalnutAdminRequestListDTO(
  RealPartialType(SysUserDTOSafe),
  { sortOnlyIn: ['status', 'createdAt', 'updatedAt'] },
) {}

export class SysUserDTOListResponse extends CreateWalnutAdminResponseListDTO(
  // 响应行：Partial + 主键 id 必填（响应侧事实）
  RealPickType(ResponseRowPartialType(SysUserDTOSafe, ['id']), [
    'id',
    'userName',
    'nickName',
    'status',
    'createdAt',
    'updatedAt',
    'roles_count',
  ] as const),
) {
  constructor(partial?: Partial<SysUserDTOListResponse>) {
    super()
    Object.assign(this, partial)
  }
}

// create
// 批 2：deptId 可选（admin 用户表单同一棵树选择器；create 直接写 sys_user.dept_id，
// 便于建号即归部门 —— 与 update 的 deptId 分支同口径）
export class SysUserDTOCreateRequest extends IntersectionType(
  RealPickType(SysUserDTOSafe, ['userName', 'status', 'roles'] as const),
  RealPartialType(RealPickType(SysUserDTOSafe, ['deptId'] as const)),
) {}
export class SysUserDTOCreateResponse extends SysUserDTOResponse {}

// read
export class SysUserDTOReadResponse extends SysUserDTOResponse {}

// update —— 全字段可选 + 真 PATCH 语义（preserveAbsent，2026-11 F2）：
// 未提供的键保持 undefined（roles 未给 = junction 不动；deptId 未给 = 部门不动），
// service 滤掉 undefined 后未给列不进 UPDATE；显式 null 仍是有意的清空。
export class SysUserDTOUpdateRequest extends RealPartialType(
  RealPickType(SysUserDTOSafe, ['userName', 'status', 'roles', 'deptId'] as const),
  { preserveAbsent: true },
) {}
export class SysUserDTOUpdateResponse extends SysUserDTOResponse {}

// delete
export class SysUserDTODeleteResponse extends SysUserDTOResponse {}
