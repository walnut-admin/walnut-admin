/**
 * P2-1 的机械守卫：locale **单行响应**（create / update / delete / deleteMany）的 wire 行。
 *
 * 与 list 聚合行（`locale.list-row.spec.ts`）不同形 —— 单行是实体行：`id` 恒有，
 * `groupKey` 不是分组键（它的值由聚合投影注入），而是继承字段被 nil→null transform
 * 物化出来的 `null`；`process` 同理。文档面（`SysLocaleDTOResponse`）按此表达：
 * id 必填、groupKey nullable 且不进 required。
 *
 * 序列化口径与全局 ClassSerializerInterceptor 一致：`plainToInstance` 走字段 transform，
 * 出站 `instanceToPlain({ excludeExtraneousValues: true })` 只放行 @Expose 字段。
 */
import { instanceToPlain, plainToInstance } from 'class-transformer'
import { describe, expect, it } from 'vitest'
import {
  SysLocaleDTOCreateResponse,
  SysLocaleDTODeleteResponse,
  SysLocaleDTOUpdateResponse,
} from '../dto/locale.dto'

const ENTITY = {
  id: '0e5a2b4c-9d8e-4f3a-b2c1-6d5e4f3a2b1c',
  langId: '1f6b3c5d-8e9f-4a1b-9c2d-3e4f5a6b7c8d',
  key: 'app.base.yes',
  value: '是',
  createdAt: new Date('2020-11-24T13:54:44.222Z'),
  updatedAt: new Date('2026-02-04T13:23:50.601Z'),
}

const SERIALIZER_OPTIONS = { excludeExtraneousValues: true, enableCircularCheck: true }

function serialize(DTO: typeof SysLocaleDTOCreateResponse) {
  return instanceToPlain(plainToInstance(DTO, ENTITY), SERIALIZER_OPTIONS) as Record<
    string,
    unknown
  >
}

describe('locale 单行响应（create/update/delete 的 wire 行）', () => {
  for (const [name, DTO] of [
    ['create', SysLocaleDTOCreateResponse],
    ['update', SysLocaleDTOUpdateResponse],
    ['delete', SysLocaleDTODeleteResponse],
  ] as const) {
    it(`${name}：id / key / value / langId 恒有，groupKey 与 process 是 null（不是分组键/进度）`, () => {
      const row = serialize(DTO)

      expect(Object.keys(row).sort()).toEqual([
        'createdAt',
        'groupKey',
        'id',
        'key',
        'langId',
        'process',
        'updatedAt',
        'value',
      ])
      expect(row.id).toBe(ENTITY.id)
      expect(row.groupKey).toBeNull()
      expect(row.process).toBeNull()
    })
  }

  it('value 为 null（未翻译）时仍以 null 出现，不是缺键', () => {
    const row = instanceToPlain(
      plainToInstance(SysLocaleDTOUpdateResponse, { ...ENTITY, value: null }),
      SERIALIZER_OPTIONS,
    ) as Record<string, unknown>

    expect(Object.hasOwn(row, 'value')).toBe(true)
    expect(row.value).toBeNull()
  })
})
