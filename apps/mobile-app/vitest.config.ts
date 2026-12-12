import { resolve } from 'node:path'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import { mergeConfig } from 'vitest/config'

// 纯逻辑 / 本地 runtime 单测（fetch adapter、签名、会话、OTP）。
// 不引入 jsdom —— 这些函数不碰 DOM，node 环境足够；`@` 别名与 vite.config 同源。
const base = defineWalnutVitestConfig({
  coverageInclude: ['src', 'build'],
  test: {
    include: ['src/**/*.test.ts', 'build/**/*.test.ts'],
  },
})

export default mergeConfig(base, {
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
    },
  },
})
