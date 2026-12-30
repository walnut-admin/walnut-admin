import { availableParallelism } from 'node:os'
import process from 'node:process'
import { defineWalnutVitestConfig } from '@walnut/vitest-config'
import swc from 'unplugin-swc'
import tsconfigPaths from 'vite-tsconfig-paths'

/**
 * `--detectAsyncLeaks` 只在显式 opt-in 时生效；共享 setup 里的第三方预加载也只在此时打开，
 * 普通 `test` 运行不为泄漏检测付加载成本（详见 setup 文件头注释）。
 */
const detectAsyncLeaks = process.argv.includes('--detectAsyncLeaks')

const walnutConfig = defineWalnutVitestConfig({
  // 用例在 apps/api/src 而不是 src —— 覆盖范围要跟着根目录口径走
  coverageInclude: ['apps/api/src'],
  plugins: [
    tsconfigPaths(),
    // This is required to build the test files with SWC
    swc.vite({
      // Explicitly set the module type to avoid inheriting this value from a `.swcrc` config file
      module: { type: 'es6' },
    }),
  ],
  test: {
    root: './',
    globals: true,
    // libs/** 也收：co-located 单测随源码进 libs；test/architecture 收的是架构 drift spec
    // （被测对象是整个 server，不是某个模块），因此不住产品源码里。
    // 只点这个子目录：同级 api / integration / e2e 各有配置与后缀口径，不许顺手收进来。
    include: [
      'apps/api/src/**/*.spec.ts',
      'libs/*/src/**/*.spec.ts',
      'apps/api/test/architecture/**/*.spec.ts',
      // 真实 server e2e 的纯 helper（新鲜度 / 专用 run sentinel）单测：不 import AppModule，
      // 也不启动子进程；与 server-e2e 配置的 `globalSetup` 无关，可在普通单测里跑。
      'apps/api/test/server-e2e/helpers/**/*.spec.ts',
    ],
    exclude: ['**/node_modules/**', '**/dist/**'],
    /**
     * 单条用例的超时放宽到 60 秒（缺省是 5 秒），沿用 `tooling/scripts/vitest.config.ts` 的同一先例。
     *
     * 架构 drift spec（`test/architecture/**` 与 libs 里的 `*.drift.spec.ts`）要全仓扫描几千个
     * 文件，平时 2 秒内跑完；本机同时跑着别的会话的重任务时 5 秒缺省会被越过并假红。超时只决定
     * 「卡死的用例多久被判死」，不改正常耗时：真卡住的 60 秒后照样红。`hookTimeout` 同理
     * （swagger 声明类 spec 的 `beforeAll` 要装配并生成文档，全量并行时 >10s 缺省）。
     */
    testTimeout: 60_000,
    hookTimeout: 60_000,
    /**
     * 预加载模块加载期就有常驻异步资源的第三方入口（详见 setup 文件头注释）。只为
     * `--detectAsyncLeaks` 的归因稳定性服务：不检测时不挂 setup，普通运行零额外加载成本。
     */
    setupFiles: detectAsyncLeaks ? ['./apps/api/test/setup/async-leaks.preload.ts'] : [],
    /**
     * worker 越多不是越快：本机 12 逻辑核 `vitest doctor` 实测 baseline 30.38s、`maxWorkers: 5`
     * 22.66s（`pool: threads` 33.38s 更慢，仍是观测项）；关 profiling 交替 4 轮墙钟中位
     * 28.42s → 22.90s（约 −19%），文件 383 / 用例 3794 与通过/跳过一致。所有 worker 的
     * transform 都汇到主线程 Vite server，降并发同时降低内存压力。
     * 不写死 5：Vitest 默认并发就是 `availableParallelism() - 1`，低核 CI（4 vCPU 默认 3）
     * 写死 5 会过订阅。取 `Math.min(5, Math.max(1, availableParallelism() - 1))`：12 核 → 5、
     * 4 核 → 3、2 核 → 1，保住本机 5 workers 收益且不高于默认；机器规格变化时重跑
     * `vitest doctor` 再定上限。
     */
    maxWorkers: Math.min(5, Math.max(1, availableParallelism() - 1)),
  },
})

/**
 * 测试必须继续测源码，不许悄悄测到 dist。
 *
 * `@walnut/contract` / `@walnut/utils` 的 `exports` 把 `import` 指向真 ESM 产物，
 * 自定义 `source` 条件排在 `import` 前，让 Vitest 模块图仍解析到 `src`。
 * 两处都要写：Vite 8 的 `resolve.conditions` 只落到 client，Node 侧走
 * `ssr.resolve.conditions`（Vitest 透传成 worker 的 `--conditions`）；数组是替换语义。
 */
export default {
  ...walnutConfig,
  resolve: { conditions: ['source', 'module', 'node', 'development'] },
  ssr: { resolve: { conditions: ['source', 'module', 'node', 'development'] } },
}
