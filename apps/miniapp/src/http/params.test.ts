import { describe, expect, it } from 'vitest'
import { serializeMiniAppQuery } from './params'

describe('serializeMiniAppQuery（签名与 axios wire 共用）', () => {
  it('空 / undefined / 全空值 → 空串', () => {
    expect(serializeMiniAppQuery(undefined)).toBe('')
    expect(serializeMiniAppQuery({})).toBe('')
    expect(serializeMiniAppQuery({ a: undefined, b: null })).toBe('')
  })

  it('保持插入顺序；跳过 null/undefined；编码空格 / 中文 / 保留字符', () => {
    expect(serializeMiniAppQuery({ b: 'x y', a: 1, c: '中文', d: 'x+y&z=1', e: undefined })).toBe(
      'b=x%20y&a=1&c=%E4%B8%AD%E6%96%87&d=x%2By%26z%3D1',
    )
  })

  it('数组 key[]、嵌套对象 key[child]、Date → ISO，与 axios 默认风格一致', () => {
    expect(
      serializeMiniAppQuery({
        ids: ['a', 'b'],
        filter: { page: 2 },
        at: new Date('2026-01-01T00:00:00.000Z'),
        ok: true,
      }),
    ).toBe('ids%5B%5D=a&ids%5B%5D=b&filter%5Bpage%5D=2&at=2026-01-01T00%3A00%3A00.000Z&ok=true')
  })
})
