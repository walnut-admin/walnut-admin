import { describe, expect, it } from 'vitest'
import { joinApiUrl } from './url'

describe('joinApiUrl（小程序 base）', () => {
  it('开发期绝对 base 与路径各去掉一份斜杠', () => {
    expect(joinApiUrl('http://127.0.0.1:3300/w/v1', '/system/locale/message/zh_CN')).toBe(
      'http://127.0.0.1:3300/w/v1/system/locale/message/zh_CN',
    )
  })

  it('base 带尾斜杠也能归一', () => {
    expect(joinApiUrl('http://127.0.0.1:3300/w/v1/', 'system/locale/message/zh_CN')).toBe(
      'http://127.0.0.1:3300/w/v1/system/locale/message/zh_CN',
    )
  })

  it('空 base 回落为根路径', () => {
    expect(joinApiUrl('', '/system/locale/message/zh_CN')).toBe('/system/locale/message/zh_CN')
  })

  it('已是绝对地址的 path 不被 base 覆盖', () => {
    expect(joinApiUrl('http://127.0.0.1:3300/w/v1', 'https://example.com/x')).toBe(
      'https://example.com/x',
    )
  })
})
