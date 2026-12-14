import { describe, expect, it } from 'vitest'
import { extractPgReturningRows } from '../pg-query-result'

/**
 * PG `DELETE/UPDATE ... RETURNING` 结果形状归一：
 * TypeORM 在部分驱动路径返回 `[rows, rowCount]`，直接 `.length` 会恒得 2。
 */
describe('extractPgReturningRows', () => {
  it('二元组 [rows, count] → 取 rows', () => {
    expect(extractPgReturningRows<{ id: string }>([[{ id: 'a' }, { id: 'b' }], 2])).toEqual([
      { id: 'a' },
      { id: 'b' },
    ])
    expect(extractPgReturningRows<{ id: string }>([[], 0])).toEqual([])
  })

  it('普通行数组 / 非数组 → 原样（非数组返回空）', () => {
    expect(extractPgReturningRows([{ id: 'a' }])).toEqual([{ id: 'a' }])
    expect(extractPgReturningRows(null)).toEqual([])
    expect(extractPgReturningRows(undefined)).toEqual([])
  })

  it('恰好两项但形状不符：不误判为 [rows, count]', () => {
    expect(extractPgReturningRows([{ id: 'a' }, { id: 'b' }])).toEqual([{ id: 'a' }, { id: 'b' }])
    expect(extractPgReturningRows([[], '2'])).toEqual([[], '2'])
  })
})
