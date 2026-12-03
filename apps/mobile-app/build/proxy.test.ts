import { describe, expect, it } from 'vitest'
import { buildDevProxyTable, createProxyRewrite, parseDevProxy } from './proxy'

describe('parseDevProxy', () => {
  it('只保留开关为 1 的条目', () => {
    expect(
      parseDevProxy('[[1, "/api", "http://127.0.0.1:3000/w/v1"], [0, "/socket", "ws://x"]]'),
    ).toEqual([{ prefix: '/api', target: 'http://127.0.0.1:3000/w/v1' }])
  })

  it('未配置时返回空表', () => {
    expect(parseDevProxy(undefined)).toEqual([])
    expect(parseDevProxy('')).toEqual([])
  })
})

describe('createProxyRewrite', () => {
  it('去掉前缀并保留后端路径', () => {
    expect(createProxyRewrite('/api')('/api/system/locale/message/zh_CN')).toBe(
      '/system/locale/message/zh_CN',
    )
  })

  it('只替换开头，不误伤路径中间的同一段', () => {
    expect(createProxyRewrite('/api')('/x/api/y')).toBe('/x/api/y')
  })
})

describe('buildDevProxyTable', () => {
  it('生成 Vite proxy 表并带上 changeOrigin / rewrite', () => {
    const table = buildDevProxyTable({
      VITE_PROXY: '[[1, "/api", "http://127.0.0.1:3000/w/v1"]]',
    })

    expect(Object.keys(table)).toEqual(['/api'])
    expect(table['/api']?.target).toBe('http://127.0.0.1:3000/w/v1')
    expect(table['/api']?.changeOrigin).toBe(true)
    expect(table['/api']?.rewrite?.('/api/system/x')).toBe('/system/x')
  })
})
