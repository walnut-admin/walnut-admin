/**
 * Turbo 环境变量声明检查（`turbo/no-undeclared-env-vars`）—— 三个预设共用。
 *
 * Turbo 严格 env 模式会把未在 `env` / `globalEnv` / `passThroughEnv` / `globalPassThroughEnv`
 * 声明的变量从任务进程剥掉，且没有任何报错，产物静默少一块。判据真源是根 `turbo.json`
 *（插件按被 lint 文件向上找），同时守着「新增外部变量必须同步 turbo.json」。单独成文件是
 * 因为 vue / nest 不经过 base，放某个预设里另外两个就静默没有这道检查。
 */
import turbo from 'eslint-plugin-turbo'

/**
 * **框架编译期内建**：由打包器在编译期替换成字面量，既不来自进程环境、也不该进 turbo.json。
 * Vite 保证 `import.meta.env` 上恒有这几个（`MODE` 我们另外在 `build.env` 里声明过，故不在列）。
 * 实测：不豁免它们，`apps/admin/src/utils/constant/vue.ts` 的 `import.meta.env.DEV/PROD/SSR`
 * 会被报成「未声明」——规则同时匹配 `process.env.X` 与 `import.meta.env.X`。
 */
const FRAMEWORK_BUILTINS = ['DEV', 'PROD', 'SSR', 'BASE_URL']

/** 运行时环境自己注入的变量：声明进 turbo.json 没有意义，规则里豁免 */
const RUNTIME_INJECTED = [
  // npm / pnpm 在执行脚本时注入（`apps/server` 的 main.ts 读它）
  'npm_package_version',
  // npm 的配置面（代理 / registry 等），由包管理器注入
  'npm_config_*',
]

/**
 * **测试夹具**：用例自己 `process.env.X = …` 造出来的变量，用来验证 env 的克隆 / 净化。
 * 它们不是任何代码的依赖，所以只在测试文件里豁免，**不进 turbo.json**（否则那份清单就
 * 不再全是真依赖）。`DATABASE_NAME` / `DATABASE_PG_NAME` 是集成测试的库名夹具，正常运行
 * 时由 env 文件提供，声明进全局清单反而会让 shell 里的同名变量压过 env 文件。
 */
const TEST_FIXTURES = [
  // worker standalone 的分支测试（schedule.composition.spec）：spec 自己 set env 验证让位/静默两分支
  'WORKER_STANDALONE',
  'WALNUT_TEST_MARKER',
  'DATABASE_NAME',
  'DATABASE_PG_NAME',
]

const TEST_FILE_GLOBS = [
  '**/__tests__/**/*.{ts,tsx}',
  '**/*.test.{ts,tsx}',
  '**/*.spec.{ts,tsx}',
  // integration 测试基建整段（含 vitest 的 setupFiles，如 server 的
  // `apps/api/test/integration/helpers/setup-env.ts` —— 不是 .test/.spec 命名，
  // 但性质同样是「测试自己写 env」的夹具代码）
  '**/test/integration/**',
]

export function turboEnvVarsConfig() {
  // 返回**可变元组**：`as const` 会得到 `readonly [...]`，而 flat config 的 `RuleEntry` 要求可变元组
  // —— 实测会报 TS2345（`readonly` is not assignable to the mutable type）。
  const rule = (allow: string[]): ['error', { allowList: string[] }] => [
    'error',
    { allowList: allow },
  ]
  return [
    {
      name: 'walnut/turbo-env-vars',
      plugins: { turbo },
      rules: {
        'turbo/no-undeclared-env-vars': rule([...RUNTIME_INJECTED, ...FRAMEWORK_BUILTINS]),
      },
    },
    {
      // 测试文件放宽：用例里的 env 是夹具不是依赖（理由见 TEST_FIXTURES）。
      // 放在后面 = 优先级更高，只覆盖测试文件。
      name: 'walnut/turbo-env-vars/tests',
      files: TEST_FILE_GLOBS,
      plugins: { turbo },
      rules: {
        'turbo/no-undeclared-env-vars': rule([
          ...RUNTIME_INJECTED,
          ...FRAMEWORK_BUILTINS,
          ...TEST_FIXTURES,
        ]),
      },
    },
  ]
}
