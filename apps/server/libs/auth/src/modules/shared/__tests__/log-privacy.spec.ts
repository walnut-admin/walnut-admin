import { describe, expect, it } from 'vitest'
import { digestLogIdentifier } from '../log-privacy'

/**
 * P3（安全复审）：日志标识摘要 —— 确定性、带长度、不可还原原文。
 */

describe('digestLogIdentifier', () => {
  it('同一标识输出稳定摘要，且不含原文', () => {
    const identifier = 'alice@example.com'

    const first = digestLogIdentifier(identifier)
    const second = digestLogIdentifier(identifier)

    expect(first).toBe(second)
    expect(first).toMatch(/^len=\d+,sha256:[0-9a-f]{12}$/)
    expect(first).not.toContain(identifier)
    expect(first).not.toContain('alice')
    expect(first).not.toContain('example.com')
  })

  it('不同标识得到不同摘要（可区分排障）', () => {
    expect(digestLogIdentifier('alice@example.com')).not.toBe(
      digestLogIdentifier('bob@example.com'),
    )
  })

  it('空串返回 len=0，不产生摘要', () => {
    expect(digestLogIdentifier('')).toBe('len=0')
  })
})
