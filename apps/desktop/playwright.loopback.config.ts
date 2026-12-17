import { defineConfig } from '@playwright/test'

/**
 * 桌面 loopback 状态 / 诊断页 / 兜底页的轻量 Electron 冒烟（AU-17 / D4b）。
 *
 * 与 `playwright.config.ts` 的真实后端 smoke 分离：本配置**不启动 NestJS 后端**，
 * 只依赖 `apps/admin/dist` 与 Electron 二进制，适合本地 Windows 无 env / 无 DB 密码时跑。
 * 运行：`pnpm --filter @walnut/desktop test:loopback`。
 */
export default defineConfig({
  testDir: './test/loopback',
  // 真 Electron 窗口启动 / 关闭受本机负载影响较大；断言超时仍由 expect.timeout 独立兜底。
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
  },
})
