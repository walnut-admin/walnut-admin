import { describe, expect, it } from 'vitest'
import { appendRoute, fillRoute } from './path'

describe('fillRoute', () => {
  it('把模板占位替换为实参', () => {
    expect(fillRoute('/system/user/{id}', { id: 'u-1' })).toBe('/system/user/u-1')
    expect(fillRoute('/app/key/current/{type}', { type: 'aes' })).toBe('/app/key/current/aes')
  })

  it("参数里的 $& / $' 不被当成替换模式（函数形式替换）", () => {
    expect(fillRoute('/system/user/{id}', { id: '$&' })).toBe('/system/user/$&')
    expect(fillRoute('/system/user/{id}', { id: "$'" })).toBe("/system/user/$'")
  })

  it('运行期缺参时保留占位符，不拼出 undefined', () => {
    expect(fillRoute('/system/user/{id}', {} as Record<'id', string>)).toBe('/system/user/{id}')
  })
})

describe('appendRoute', () => {
  it('用 / 连接前缀与运行时段', () => {
    expect(appendRoute('/system/user', 'list')).toBe('/system/user/list')
    expect(appendRoute('/system/user/device/update-name', 42)).toBe(
      '/system/user/device/update-name/42',
    )
  })

  it('运行期绕过类型传入 undefined 时收敛为空段（保留尾斜杠）', () => {
    expect(appendRoute('/system/user', undefined as unknown as string)).toBe('/system/user/')
  })
})
