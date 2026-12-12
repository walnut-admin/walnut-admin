import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import swc from 'unplugin-swc'
import tsconfigPaths from 'vite-tsconfig-paths'

/**
 * e2e 配置（全量 AppModule 真实装配，1 份 spec）。
 *
 * 与 integration 共用同一套 env/DB 引导：`setupFiles` 在模块加载前把 env 落到
 * `process.env`（指向集成库，绝不碰 dev 库）；`globalSetup` 负责 drop/create/migration
 * （含 undo 可逆验证）+ seed。`hookTimeout` 放宽是因为全量 AppModule 装配远超默认 10s。
 */
const walnutConfig = defineWalnutVitestConfig({
  // e2e 从不跑覆盖率，不产出 coverage 段
  coverageInclude: false,
  plugins: [swc.vite(), tsconfigPaths()],
  test: {
    include: ['apps/api/test/**/*.e2e-spec.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    globals: true,
    root: './',
    setupFiles: ['apps/api/test/integration/helpers/setup-env.ts'],
    globalSetup: ['apps/api/test/integration/helpers/global-setup.ts'],
    // 与 integration 同口径：fsModuleCache 不感知 pnpm peer 变体重排，会复用固化了
    // 旧 vitest 变体 import 的转换产物（收集期 runner.config undefined）。详见
    // vitest.config.integration.ts 的注释。
    fsModuleCache: false,
    testTimeout: 60_000,
    // 240s：与 integration 同口径（全量并行/CPU 争用下 AppModule 装配可超 120s）
    hookTimeout: 240_000,
    teardownTimeout: 30_000,
  },
})

// 测试必须继续测源码（`source` 条件先于 `import`→dist）：理由与两份写法见 vitest.config.ts 的
// 「测试必须继续测源码」注释 —— `resolve.conditions` 只落 client 环境，Node 侧走 ssr 那份。
export default {
  ...walnutConfig,
  resolve: { conditions: ['source', 'module', 'node', 'development'] },
  ssr: { resolve: { conditions: ['source', 'module', 'node', 'development'] } },
}
