import { describe, expect, it } from 'vitest'
import { countNewUsedTicketKeys } from './sensitive-ticket-evidence.ts'

describe('sensitive ticket USED 墓碑差集判据', () => {
  it('上一轮 / 其它用例留下的墓碑不计入本次新增（避免全局扫描假绿 / 假红）', () => {
    const stale = ['SECURITY:SENSITIVE:TICKET:USED:aaaa', 'SECURITY:SENSITIVE:TICKET:USED:bbbb']
    expect(countNewUsedTicketKeys(stale, [...stale])).toBe(0)
  })

  it('动作后新增 1 个墓碑 → 1（本次验证 + 重放真的消费了一张票）', () => {
    const before = ['SECURITY:SENSITIVE:TICKET:USED:old']
    expect(countNewUsedTicketKeys(before, [...before, 'SECURITY:SENSITIVE:TICKET:USED:new'])).toBe(
      1,
    )
  })

  it('scan 迭代重复返回同一 key 只算 1 个（不能把重复条数当多次消费）', () => {
    const before: string[] = []
    const after = [
      'SECURITY:SENSITIVE:TICKET:USED:new',
      'SECURITY:SENSITIVE:TICKET:USED:new',
      'SECURITY:SENSITIVE:TICKET:USED:new',
    ]
    expect(countNewUsedTicketKeys(before, after)).toBe(1)
  })

  it('与输入顺序 / 重复无关；after 比 before 少也不出现负数或异常', () => {
    const before = ['b', 'a', 'a']
    expect(countNewUsedTicketKeys(before, ['a', 'c', 'b'])).toBe(1)
    expect(countNewUsedTicketKeys(before, ['a'])).toBe(0)
  })
})
