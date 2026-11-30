import { describe, expect, it, vi } from 'vitest'

import { buildSortedURL } from './utils'

describe('buildSortedURL', () => {
  it('falls back to a stable sentinel when url is missing', () => {
    expect(buildSortedURL()).toBe('root-endpoint')
    expect(buildSortedURL(undefined, undefined)).toBe('root-endpoint')
  })

  it('returns the url unchanged when there are no params', () => {
    expect(buildSortedURL('/api/user/list')).toBe('/api/user/list')
    expect(buildSortedURL('/api/user/list', {})).toBe('/api/user/list')
  })

  it('sorts params alphabetically so insertion order does not change the key', () => {
    expect(buildSortedURL('/api/list', { b: 2, a: 1 })).toBe('/api/list?a=1&b=2')
    expect(buildSortedURL('/api/list', { a: 1, b: 2 })).toBe('/api/list?a=1&b=2')
    expect(buildSortedURL('/api/list', { z: 3, m: 2, a: 1 })).toBe('/api/list?a=1&m=2&z=3')
  })

  it('merges params into an existing query string and sorts the whole query', () => {
    expect(buildSortedURL('/api/list?z=9', { a: 1 })).toBe('/api/list?a=1&z=9')
  })

  it('omits null / undefined params instead of serializing their literal names', () => {
    // 与 axios 的 buildURL 对齐：`{ a: undefined }` 与 `{ a: 'undefined' }` 不能撞 key
    expect(buildSortedURL('/api/list', { a: undefined, b: 1 })).toBe('/api/list?b=1')
    expect(buildSortedURL('/api/list', { a: null, b: 1 })).toBe('/api/list?b=1')
    expect(buildSortedURL('/api/list', { a: 'undefined', b: 1 })).toBe('/api/list?a=undefined&b=1')
  })

  it('uses the caller provided serializer function verbatim (then sorts the pairs)', () => {
    const serializer = vi.fn(() => 'b=2&a=1')

    expect(buildSortedURL('/api/list', { a: 1, b: 2 }, serializer)).toBe('/api/list?a=1&b=2')
    expect(serializer).toHaveBeenCalledWith({ a: 1, b: 2 })
  })

  it('uses the object form of paramsSerializer', () => {
    const paramsSerializer = { serialize: vi.fn(() => 'q=hello%20world') }

    expect(buildSortedURL('/api/search', { q: 'hello world' }, paramsSerializer)).toBe(
      '/api/search?q=hello%20world',
    )
    expect(paramsSerializer.serialize).toHaveBeenCalledWith({ q: 'hello world' })
  })

  it('falls back to URLSearchParams when paramsSerializer has no serialize function', () => {
    expect(buildSortedURL('/api/list', { b: 2, a: 1 }, {})).toBe('/api/list?a=1&b=2')
  })

  it('accepts URLSearchParams as params', () => {
    expect(buildSortedURL('/api/list', new URLSearchParams('b=2&a=1'))).toBe('/api/list?a=1&b=2')
  })

  it('accepts a pre-serialized query string as params', () => {
    expect(buildSortedURL('/api/list', 'b=2&a=1')).toBe('/api/list?a=1&b=2')
  })

  it('accepts raw pair arrays as params', () => {
    expect(
      buildSortedURL('/api/list', [
        ['b', '2'],
        ['a', '1'],
      ]),
    ).toBe('/api/list?a=1&b=2')
  })

  it('keeps array params serialized the same way URLSearchParams does', () => {
    expect(buildSortedURL('/api/list', { ids: [1, 2] })).toBe('/api/list?ids=1%2C2')
  })
})
