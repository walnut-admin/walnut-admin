import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import swc from 'unplugin-swc'
import tsconfigPaths from 'vite-tsconfig-paths'

/**
 * 真实凭证 smoke 专用配置：只收 `apps/api/test/smoke/**\/*.smoke.ts`，
 * **不挂** integration 的 globalSetup（不需要 PG/Redis），也不进 `pnpm test`。
 * 缺凭证 / 未显式 `WECHAT_MINIAPP_SMOKE=1` 时用例 skip 并以 0 退出。
 */
const walnutConfig = defineWalnutVitestConfig({
  coverageInclude: false,
  plugins: [swc.vite(), tsconfigPaths()],
  test: {
    root: './',
    include: ['apps/api/test/smoke/**/*.smoke.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 20_000,
  },
})

export default walnutConfig
