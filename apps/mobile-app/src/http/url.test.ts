import { describe, expect, it } from 'vitest'
import { joinApiUrl } from './url'

describe('joinApiUrl', () => {
  it('同源开发 base 只拼一次斜杠', () => {
    expect(joinApiUrl('/api', '/system/locale/message/zh_CN')).toBe(
      '/api/system/locale/message/zh_CN',
    )
  })

  it('绝对 base 与带尾斜杠的 base 都能归一', () => {
    expect(joinApiUrl('http://10.0.2.2:3000/w/v1/', 'system/locale/message/zh_CN')).toBe(
      'http://10.0.2.2:3000/w/v1/system/locale/message/zh_CN',
    )
  })

  it('空 base 回落为根路径', () => {
    expect(joinApiUrl('', '/system/locale/message/zh_CN')).toBe('/system/locale/message/zh_CN')
  })

  it('已是绝对地址的 path 不被 base 覆盖', () => {
    expect(joinApiUrl('/api', 'https://example.com/x')).toBe('https://example.com/x')
  })
})
