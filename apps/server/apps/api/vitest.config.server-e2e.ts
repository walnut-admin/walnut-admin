import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import swc from 'unplugin-swc'
import tsconfigPaths from 'vite-tsconfig-paths'

/**
 * 真实 server e2e：独立 Node 子进程（`dist/apps/api/src/main.js`）+ 真实 TCP/HTTP。
 * 与 `vitest.config.integration.ts` 的分工：那边在进程内装 AppModule（supertest，快、
 * 用于矩阵）；本配置只跑 `test/server-e2e/**`，验证启动配置 / 端口 / 健康探针 / 端到端链路。
 * 隔离与清理见 `test/server-e2e/helpers/setup.ts`。
 */
const walnutConfig = defineWalnutVitestConfig({
  // 真实进程 e2e 从不跑覆盖率（同 integration / e2e 口径）
  coverageInclude: false,
  plugins: [swc.vite(), tsconfigPaths()],
  test: {
    include: ['apps/api/test/server-e2e/**/*.server-e2e.spec.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/dist-stage/**'],
    root: './',
    // 一轮一个真实 server + 一套隔离 PG/Redis：身份在这里生成并写回 process.env
    globalSetup: ['apps/api/test/server-e2e/helpers/global-setup.ts'],
    fileParallelism: false,
    /**
     * 与 integration 同口径关闭 fsModuleCache：缓存按源文件内容失效，但不感知 pnpm 的
     * peer 变体重排；本套耗时大头是建库 + 迁移 + seed + 进程启动，transform 缓存不是瓶颈。
     */
    fsModuleCache: false,
    // 首次启动包含 Nest 全量装配 + 迁移/seed 后的冷连接
    testTimeout: 120_000,
    // globalSetup 在 hook 之外，但 spec 的 beforeAll 也要建两个连接
    hookTimeout: 300_000,
    teardownTimeout: 120_000,
  },
})

// 测试必须继续测源码（`source` 条件先于 `import`→dist）：理由与两份写法见
// vitest.config.ts 的「测试必须继续测源码」注释 —— `resolve.conditions` 只落 client 环境，
// Node 侧走 ssr 那份。
export default {
  ...walnutConfig,
  resolve: { conditions: ['source', 'module', 'node', 'development'] },
  ssr: { resolve: { conditions: ['source', 'module', 'node', 'development'] } },
}
