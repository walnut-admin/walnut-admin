import type { SchemaObject } from '@nestjs/swagger'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { describe, expect, it } from 'vitest'

import { WalnutAdminSwaggerResponseSuccessSchemeData } from '../ok.response'

/**
 * F-09：响应壳的 `code` 字段内联响应码枚举。
 *
 * 这里是「响应壳长什么样」的唯一来源（ApiWalnutOkResponse 与 CRUD 六个工厂都调它），
 * 所以用例钉在这里 —— 只要壳还带着全量枚举，全站 operation 的 200 schema 就都带着。
 */

/** 取壳 schema 的 properties（壳是 `allOf: [{ properties }]` 单元素形态） */
function shellProperties(data: SchemaObject = { type: 'null' }) {
  const shell = WalnutAdminSwaggerResponseSuccessSchemeData(data)
  const allOf = shell.allOf as SchemaObject[]

  return allOf[0]?.properties as Record<string, SchemaObject>
}

type ExtensibleCodeSchema = SchemaObject & { 'x-extensible-enum'?: number[] }

/** 取壳里的 code schema；enum 约束放在 allOf 分支，x-extensible-enum 在属性顶层。 */
function codeSchema(data: SchemaObject = { type: 'null' }) {
  return shellProperties(data).code as ExtensibleCodeSchema
}

/** 取 code 的全量枚举（allOf 单元素分支内的 enum）。 */
function codeEnumValues(data: SchemaObject = { type: 'null' }) {
  const branches = codeSchema(data).allOf as SchemaObject[]

  return branches[0]?.enum as number[] | undefined
}

describe('walnutAdminSwaggerResponseSuccessSchemeData（F-09：code 枚举）', () => {
  it('code 的 enum 恰好是 WalnutAdminConstAppResponseCode 的全量取值', () => {
    expect(codeEnumValues()).toEqual(Object.values(WalnutAdminConstAppResponseCode))
  })

  it("code['x-extensible-enum'] 与 enum 同源且同样是全量取值", () => {
    const expected = Object.values(WalnutAdminConstAppResponseCode)
    const code = codeSchema()

    expect(code['x-extensible-enum']).toEqual(expected)
    expect(code['x-extensible-enum']).toEqual(codeEnumValues())
  })

  it('code 的类型仍在顶层，enum 约束放在 allOf 分支（保持 oasdiff 1.41.0 兼容）', () => {
    const code = codeSchema()
    const branches = code.allOf as SchemaObject[]

    expect(code.type).toBe('number')
    expect(branches).toHaveLength(1)
    expect(branches[0]?.enum).toEqual(Object.values(WalnutAdminConstAppResponseCode))
  })

  it('code 枚举覆盖成功值与 guard 拒绝链上的错误码（40xxx 分支才有依据）', () => {
    const enumValues = codeEnumValues() ?? []

    expect(enumValues).toContain(WalnutAdminConstAppResponseCode.SUCCESS)
    // 签名 / 设备 / 限流：守卫链在每个端点上都可能抛，此前文档里完全看不到
    expect(enumValues).toContain(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_SIGNATURE)
    expect(enumValues).toContain(WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED)
    expect(enumValues).toContain(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED)
  })

  it('枚举不影响壳结构：data 原样透传、code 默认成功值、msg 仍是字符串', () => {
    const data: SchemaObject = { type: 'array', items: { type: 'string' } }
    const properties = shellProperties(data)

    expect(properties.data).toBe(data)
    expect(codeSchema(data).default).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(properties.msg?.type).toBe('string')
  })
})
