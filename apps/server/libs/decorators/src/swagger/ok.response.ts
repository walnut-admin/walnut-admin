import type { ReferenceObject, SchemaObject } from '@nestjs/swagger'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'

/**
 * 全站 200 响应的统一壳 schema：`{ code, msg, data }`（ApiWalnutOkResponse / CRUD 工厂共用）。
 * `code` 内联全量 `enum`（F-09）并声明 `x-extensible-enum`；enum 放进 allOf 分支是
 * oasdiff v1.41.0 兼容：其仅读属性顶层 enum、不认 x-extensible-enum，顶层保留 enum 会逐值报
 * WARN，直接删顶层 enum 又会报 became-not-enum。约束语义与前端联合类型保持不变。
 */
export function WalnutAdminSwaggerResponseSuccessSchemeData(
  data: SchemaObject | ReferenceObject,
): SchemaObject {
  const responseCodes = Object.values(WalnutAdminConstAppResponseCode)
  const codeSchema: SchemaObject & { 'x-extensible-enum': number[] } = {
    type: 'number',
    // 成功只有 20000 一个；其余为业务错误码，语义对齐 HTTP 状态码前三位
    allOf: [{ enum: responseCodes }],
    'x-extensible-enum': responseCodes,
    default: WalnutAdminConstAppResponseCode.SUCCESS,
    description:
      'response code (20000 = success; other values follow HTTP-status semantics), see `WalnutAdminConstAppResponseCode` for more details',
    nullable: true,
    readOnly: true,
  }

  return {
    allOf: [
      {
        properties: {
          data,
          code: codeSchema,
          msg: {
            type: 'string',
            default: 'Success',
            description: 'response msg, `Success` or error msg',
            nullable: true,
            readOnly: true,
          },
        },
      },
    ],
  }
}
