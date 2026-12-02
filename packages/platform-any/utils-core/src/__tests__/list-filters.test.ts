import { describe, expect, it } from 'vitest'

import { buildWalnutListFilter, buildWalnutListFilters, toWalnutListParams } from '../list-filters'

const uuid = '9f8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'

describe('buildWalnutListFilter（值形态 → 显式算子）', () => {
  it('空值不下发条件', () => {
    expect(buildWalnutListFilter('name', undefined)).toBeUndefined()
    expect(buildWalnutListFilter('name', null)).toBeUndefined()
    expect(buildWalnutListFilter('name', '')).toBeUndefined()
    expect(buildWalnutListFilter('name', [])).toBeUndefined()
  })

  it('长度 2 且两端可解析为时间 → range（统一转 ISO 串）', () => {
    expect(
      buildWalnutListFilter('createdAt', [new Date('2026-01-01T00:00:00.000Z'), '2026-01-31']),
    ).toEqual({
      field: 'createdAt',
      op: 'range',
      value: ['2026-01-01T00:00:00.000Z', new Date('2026-01-31').toISOString()],
    })
  })

  it('其余数组 → in（字典 / 枚举多选）', () => {
    expect(buildWalnutListFilter('status', ['enabled', 'disabled'])).toEqual({
      field: 'status',
      op: 'in',
      value: ['enabled', 'disabled'],
    })
    // 只有一端可解析为时间也不是日期区间
    expect(buildWalnutListFilter('mixed', ['2026-01-01', 'not-a-date'])).toEqual({
      field: 'mixed',
      op: 'in',
      value: ['2026-01-01', 'not-a-date'],
    })
  })

  it('uuid 形态字符串 → eq（判据来自 @walnut/contract/id）', () => {
    expect(buildWalnutListFilter('id', uuid)).toEqual({ field: 'id', op: 'eq', value: uuid })
    expect(buildWalnutListFilter('id', uuid.toUpperCase())).toEqual({
      field: 'id',
      op: 'eq',
      value: uuid.toUpperCase(),
    })
  })

  it('普通字符串 → like；数字 / 布尔 → eq', () => {
    expect(buildWalnutListFilter('name', 'walnut')).toEqual({
      field: 'name',
      op: 'like',
      value: 'walnut',
    })
    expect(buildWalnutListFilter('age', 0)).toEqual({ field: 'age', op: 'eq', value: 0 })
    expect(buildWalnutListFilter('enabled', false)).toEqual({
      field: 'enabled',
      op: 'eq',
      value: false,
    })
  })

  it('date 单值 → eq 的 ISO 串', () => {
    expect(buildWalnutListFilter('createdAt', new Date('2026-02-03T04:05:06.000Z'))).toEqual({
      field: 'createdAt',
      op: 'eq',
      value: '2026-02-03T04:05:06.000Z',
    })
  })

  it('其它对象不猜语义', () => {
    expect(buildWalnutListFilter('meta', { a: 1 })).toBeUndefined()
  })
})

describe('buildWalnutListFilters（query bag → filters 数组）', () => {
  it('null / undefined bag 返回空数组（wire 上恒有槽位）', () => {
    expect(buildWalnutListFilters(null)).toEqual([])
    expect(buildWalnutListFilters(undefined)).toEqual([])
  })

  it('跳过空值并保留字段顺序', () => {
    expect(
      buildWalnutListFilters({
        name: 'walnut',
        empty: '',
        blank: undefined,
        id: uuid,
        tags: ['a', 'b'],
      }),
    ).toEqual([
      { field: 'name', op: 'like', value: 'walnut' },
      { field: 'id', op: 'eq', value: uuid },
      { field: 'tags', op: 'in', value: ['a', 'b'] },
    ])
  })
})

describe('toWalnutListParams（界面态 → list 请求体）', () => {
  it('空态恒返回 filters 槽位', () => {
    expect(toWalnutListParams(null)).toEqual({ filters: [] })
    expect(toWalnutListParams(undefined)).toEqual({ filters: [] })
    expect(toWalnutListParams({})).toEqual({ filters: [] })
  })

  it('query 经 filters 转换；sort / page 仅在提供时出现', () => {
    expect(
      toWalnutListParams({
        query: { name: 'walnut' },
        sort: [{ field: 'createdAt', order: 'descend', priority: 1 }],
        page: { page: 2, pageSize: 20 },
      }),
    ).toEqual({
      filters: [{ field: 'name', op: 'like', value: 'walnut' }],
      sort: [{ field: 'createdAt', order: 'descend', priority: 1 }],
      page: { page: 2, pageSize: 20 },
    })

    expect(toWalnutListParams({ query: { id: uuid } })).toEqual({
      filters: [{ field: 'id', op: 'eq', value: uuid }],
    })
  })
})
