import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

/**
 * 桌面壳的 Electron 冒烟（`_electron`）+ **真实后端链路**。
 *
 * **刻意不进根 turbo 的 `test` 任务**：launch 真窗口需要显示环境，CI 的 Linux runner 上跑不了；
 * 它由 `pnpm --filter @walnut/desktop test:smoke` 单独触发（本批只在本地 Windows 验）。
 *
 * 前置（缺一项都会以可读错误失败，不静默跳过）：
 *   1. `apps/admin/dist` 存在（`pnpm --filter @walnut/admin build`）；
 *   2. 本机 PG / Redis 可用（默认 127.0.0.1:5432 / 6379）；
 */
export default defineConfig({
  testDir: './test',
  // loopback 用例有自己的无后端配置（playwright.loopback.config.ts / test:loopback）；
  // 不排除会被本配置重复跑一遍，还会在缺 PG / Redis 时误红。
  testIgnore: ['**/loopback/**'],
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
  },
  webServer: {
    command:
      'pnpm exec cross-env NODE_ENV=development APP_PORT=3300 SOCKET_SERVER_PORT=5199 nest start api -c infra/nest/dev.json',
    cwd: resolve(__dirname, '../server'),
    url: 'http://127.0.0.1:3300/health/live',
    reuseExistingServer: true,
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
})
