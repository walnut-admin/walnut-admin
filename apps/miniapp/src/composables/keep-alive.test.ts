import { afterEach, describe, expect, it } from 'vitest'
import {
  clearKeepAlive,
  getKeepAliveGeneration,
  hasKeepAlive,
  invalidateKeepAlive,
  keepAliveKey,
  readKeepAlive,
  writeKeepAlive,
} from './keep-alive'

afterEach(() => {
  clearKeepAlive()
})

describe('keep-alive 缓存', () => {
  it('key 统一为「页面:数据源」，不同页面的同名 source 不互相覆盖', () => {
    expect(keepAliveKey('home', 'locale-messages:zh_CN')).toBe('home:locale-messages:zh_CN')

    writeKeepAlive(keepAliveKey('home', 'locale'), { a: 1 })
    writeKeepAlive(keepAliveKey('profile', 'locale'), { b: 2 })

    expect(readKeepAlive('home:locale')).toEqual({ a: 1 })
    expect(readKeepAlive('profile:locale')).toEqual({ b: 2 })
  })

  it('写入后可读、可判断存在；未写入返回 undefined', () => {
    expect(hasKeepAlive('home:locale')).toBe(false)
    expect(readKeepAlive('home:locale')).toBeUndefined()

    writeKeepAlive('home:locale', { 'menu.title': '首页' })

    expect(hasKeepAlive('home:locale')).toBe(true)
    expect(readKeepAlive('home:locale')).toEqual({ 'menu.title': '首页' })
  })

  it('缓存假值（0 / false / null / 空数组）不会被误判为缺失', () => {
    writeKeepAlive('counter', 0)
    writeKeepAlive('switch', false)
    writeKeepAlive('session', null)
    writeKeepAlive('list', [])

    expect(readKeepAlive('counter')).toBe(0)
    expect(readKeepAlive('switch')).toBe(false)
    expect(readKeepAlive('session')).toBeNull()
    expect(readKeepAlive('list')).toEqual([])
  })

  it('失效支持精确 key 与页面前缀（`home` → `home:*`）', () => {
    writeKeepAlive('home:locale', 1)
    writeKeepAlive('home:probe', 2)
    writeKeepAlive('profile:session', 3)

    invalidateKeepAlive('home:locale')
    expect(readKeepAlive('home:locale')).toBeUndefined()
    expect(readKeepAlive('home:probe')).toBe(2)

    invalidateKeepAlive('home')
    expect(readKeepAlive('home:probe')).toBeUndefined()
    expect(readKeepAlive('profile:session')).toBe(3)
  })

  it('clear 清空全部（退出登录的会话边界）', () => {
    writeKeepAlive('home:locale', 1)
    writeKeepAlive('components:demo-state', 2)

    clearKeepAlive()

    expect(readKeepAlive('home:locale')).toBeUndefined()
    expect(readKeepAlive('components:demo-state')).toBeUndefined()
  })

  it('clear 推进会话代数，旧代数（销毁前注册的 unload / 在途请求）写入被丢弃', () => {
    const staleGeneration = getKeepAliveGeneration()
    writeKeepAlive('home:late', 'stale-before-clear', staleGeneration)

    clearKeepAlive()
    // 旧页面 onUnload / 请求回调此刻才完成：不能把刚清掉的会话数据写回来。
    writeKeepAlive('home:late', 'stale-after-clear', staleGeneration)
    expect(readKeepAlive('home:late')).toBeUndefined()

    // 新页面 setup 时取到新代数，写入正常。
    writeKeepAlive('home:late', 'fresh', getKeepAliveGeneration())
    expect(readKeepAlive('home:late')).toBe('fresh')
  })
})
