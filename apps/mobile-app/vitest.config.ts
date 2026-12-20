import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import { mergeConfig } from 'vitest/config'

// 纯逻辑 / 本地 runtime 单测（fetch adapter、签名、会话、OTP）；
// 组件 / 路由测试在文件头用 `// @vitest-environment jsdom` 显式启用 DOM。
// `@` 别名与 vite.config 同源。
const base = defineWalnutVitestConfig({
  coverageInclude: ['src', 'build'],
  plugins: [vue()],
  test: {
    include: ['src/**/*.test.ts', 'build/**/*.test.ts', 'test/**/*.test.ts'],
  },
})

export default mergeConfig(base, {
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, 'src'),
    },
  },
})
