import * as process from 'node:process'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import swc from 'unplugin-swc'
import tsconfigPaths from 'vite-tsconfig-paths'

/**
 * 基线集成测试（characterization tests）：Repository 层现状行为固化，作为 DB 迁移安全网。
 *
 * 只收 `apps/api/test/integration/` 下的 `.int-spec.ts`，不进 CI / turbo test / prepush。
 * `fileParallelism: false`：同轮 spec 共享本轮集成库，串行 + globalSetup teardown 只 drop
 * 本轮库。`setupFiles` 在 Nest 模块加载前写 `process.env`（vitest 默认 NODE_ENV=test 会找
 * 不存在的 `.env.test`）。`TEST_DATA=real` 时 include 收窄到 real-data spec，避免真库被
 * 500+ 用例的清理前缀假设破坏。Redis 的 keyv 双包隐患由 create-integration-app 换内存实现。
 */
const realDataOnly = process.env.TEST_DATA === 'real'

const walnutConfig = defineWalnutVitestConfig({
  // 集成测试从不跑覆盖率，不产出 coverage 段（同 e2e 口径）
  coverageInclude: false,
  plugins: [swc.vite(), tsconfigPaths()],
  test: {
    // 基线 int-spec（service/repository 层）+ API 级回归 spec（真实 HTTP 全链，
    // helpers/create-api-app 装配）。两类同库共享：fileParallelism:false 串行 +
    // globalSetup 每轮 drop 重建，互相不可见脏数据。
    include: realDataOnly
      ? ['apps/api/test/api/platform/real-data.api-spec.ts']
      : ['apps/api/test/integration/**/*.int-spec.ts', 'apps/api/test/api/**/*.api-spec.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    root: './',
    setupFiles: ['apps/api/test/integration/helpers/setup-env.ts'],
    globalSetup: ['apps/api/test/integration/helpers/global-setup.ts'],
    fileParallelism: false,
    /**
     * 关闭 Vitest 5 的 fsModuleCache。缓存按「源文件内容」失效，但不感知 pnpm 的
     * peer 变体重排：实测缓存里固化了旧变体
     * `vitest@5.1.2_@types+node@26_73d...` 的 `/@fs/...` import，而新 run 的 worker
     * 实际执行另一个变体（`...f6e886...`），于是 spec 的 `describe` 落在未初始化的
     * runner 上 —— 收集期 `Cannot read properties of undefined (reading 'config')`，
     * 30+ 个 auth api-spec 全灭、断言根本没跑。本套耗时大头是 globalSetup
     * 的建库 + seed，transform 缓存不是瓶颈；正确性优先。e2e 配置同口径。
     */
    fsModuleCache: false,
    testTimeout: 60_000,
    /**
     * 240s（原 120s）：全量并行、CPU 被其他包 heavy test 抢满时，`createApiApp` 的
     * `beforeAll`（全量 AppModule + DB/Redis/socket 装配）实测可超过 120s ——
     * `data-scope-matrix.api-spec.ts` 曾因此报 hook 超时，单独复跑 14 tests 全绿、
     * 含 beforeAll 共 83s。这是资源争用，不是断言失败；提高 hook 上限，不放宽断言。
     */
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
