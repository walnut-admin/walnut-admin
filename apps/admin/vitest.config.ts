import { resolve } from 'node:path'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'

/**
 * admin 的单元测试只覆盖「不依赖浏览器运行时」的纯逻辑（3A 的 AT 内存化 / sessionKey
 * 存储与跨标签同步 / restore 守卫决策）。完整应用启动、OPAQUE 与路由装配仍由 e2e 覆盖。
 *
 * 不给 admin 复制一份完整 Vite 配置：测试若 import 到 store / 组件全图，会把 AES / IndexedDB /
 * WASM 一起拖进来；这些模块按「纯函数 + 注入依赖」写作，测试只碰它们本身。
 */
export default defineWalnutVitestConfig({
  environment: 'jsdom',
  test: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
    },
  },
})
