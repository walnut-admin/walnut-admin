import { WalnutAdminDecoratorFieldDate } from '@walnut-server/decorators/field'
import { Expose } from 'class-transformer'

// HINT: TS 不保存泛型/接口元数据，ValidationPipe 无法验证它们 —— DTO 用具体类。
// 同时 DTO 必须作为运行时值导入（`import { CreateUserDto }`），不能用 type-only。

/**
 * DTO 元数据基座：Mongo `_id` 随 PG 迁移退役，仅保留 Expose 序列化元数据；
 * createdAt/updatedAt 是 DB 生成列，响应面必有值，故必填且不挂 `@IsOptional`。
 * 写路径由 RealPartialType 补 `@IsOptional({ always: true })`；需要排除这两列的
 * create/insert 入参用 `Omit<DTO, 'id' | 'createdAt' | 'updatedAt'>`。
 * swagger 的 `required: false` 有意保留（已发布的文档面，运行期 wire 零变化）。
 */
export class WalnutAdminCommonBasicModel {
  @WalnutAdminDecoratorFieldDate({
    swaggerOptions: {
      title: 'default createdAt',
      description:
        // TODO how did i exclude this field when request?
        'If you change the field name of createdAt through the schema configuration, omit the prop and declare your own time field. It is optional and eliminated when entering the parameter to prevent this field from being changed by mistake when modifying',
      required: false,
    },
  })
  @Expose({})
  createdAt: Date

  @WalnutAdminDecoratorFieldDate({
    swaggerOptions: {
      title: 'default updatedAt',
      description:
        'If you change the field name of updatedAt through the schema configuration, omit the prop and declare your own time field. It is optional and eliminated when entering the parameter to prevent this field from being changed by mistake when modifying',
      required: false,
    },
  })
  @Expose({})
  updatedAt: Date
}
