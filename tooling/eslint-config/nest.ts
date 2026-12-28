import type { OptionsConfig } from '@antfu/eslint-config'
import type { WalnutEslintConfig } from './base.ts'
import antfu from '@antfu/eslint-config'
import eslintConfigPrettier from 'eslint-config-prettier/flat'
// oxlint 的 ignores / rules 两段与 base 共用同一份真源。
// 这里**刻意不带 `.ts` 扩展名**：本文件会进 apps/server 的 commonjs 类型程序，
// value import 带扩展名会报 TS5097（type-only import 不受限，所以上面那行可以带）。
import { buildOxlintIgnores, oxlintRules } from './base'
// 相对导入刻意不写 `.ts`：本文件会进 apps/server 的自包含类型程序（ADR 0012），
// 带扩展名报 TS5097；ESLint 经 jiti 加载，扩展名推断由它负责。
import { commentPolicyConfig } from './comment-rules'
import localRules from './nest-local-rules'
import { sortOwnershipConfig } from './sort-ownership'
import { turboEnvVarsConfig } from './turbo-env-vars'
import { WORKSPACE_SPECIFIER_PATTERNS } from './workspace-specifiers'

/**
 * `walnut/data-scope/direct-repository` 的 selector 与提示语。
 *
 * 导出而不是只内联在配置里：`apps/server/eslint.config.ts` 的 libs 配置要追加动态 import
 * 禁令，而 flat config 里同一 rules key 后份整体覆盖前份 —— 那条配置必须把本 selector
 * 一起带上，否则 libs 里已有的显式 disable 会变成「未使用指令」，直连保护也会静默消失。
 */
export const DATA_SCOPE_DIRECT_REPOSITORY_SELECTOR =
  "CallExpression[callee.property.name='getRepository'][arguments.0.name=/^(SysUserEntity|SysLogOperateEntity|SysLogAuthEntity|AppMonitorUserEntity|SysDeletedEntity|AppDemoEntity|SysEmployeeEntity)$/]"

export const DATA_SCOPE_DIRECT_REPOSITORY_MESSAGE =
  '数据权限：已注册实体必须经 WalnutAdminCommonPgBaseRepository（common/repository）访问；系统通道请加 eslint-disable-next-line no-restricted-syntax 并写明理由。'

/**
 * NestJS 后端预设：apps/server。
 * 类型感知（19 条规则 + `tsconfigPath`）已移交 Oxlint + tsrs，搬到根 `oxlint.config.ts` 的
 * `apps/server/**` override；这里保留语法级 `typescript: true`，不再设置 `tsconfigPath`
 *（设置会重新打开整套类型感知规则并启动 project service）。详见 ADR 0031 Decision 2。
 */
export default function nestConfig(options: OptionsConfig = {}): WalnutEslintConfig {
  // `ignores` 单独拆出来合并（oxlint 的全局 ignore 面与调用方的 ignores 并列，不能互相覆盖）
  const { ignores: userIgnores, ...restOptions } = options
  return antfu(
    {
      // 只保留语法级 TypeScript 规则；类型感知归 Oxlint（见文件头）。
      typescript: true,
      jsonc: false,
      yaml: false,
      markdown: false,
      ignores: buildOxlintIgnores(userIgnores, [
        '**/node_modules/**',
        '**/dist/**',
        '**/public/js/**',
        // `.d.ts` 豁免分层规则：只有类型声明、没有运行时 import，不产生依赖边。已知盲区：
        // type-only 跨层依赖不在机器守卫内，靠评审把关。根 `oxlint.config.ts` 的 ignorePatterns
        // 也带 `**/*.d.ts`，两边同一口径。
        '**/*.d.ts',
        // 曾有一条 `**/*/strategy.ts`（本意豁免 passport 的 strategy 文件），但实际只命中
        // 业务常量与两个 vendored OAuth strategy —— 等于给分层守卫切出盲区，已移除。
        // vendor 文件若报错，按 lint 结论最小修复，不再靠路径豁免。
        'scripts/**/*.ts',
      ]),
      rules: {
        'no-console': 'off',
        'ts/no-this-alias': 'off',
        'no-empty-pattern': 'off',
        // antfu 的 type-aware 段原本关掉 core 变体、只留 `ts/*`（Oxlint 的 typescript/* 接管）；
        // 去掉 tsconfigPath 后这两条 core 规则会回落到 antfu 默认开启，必须显式关掉，
        // 否则同一规则又在 ESLint 跑一遍（判定面还不同）。
        'dot-notation': 'off',
        'no-implied-eval': 'off',
        // 类型感知规则（含 `ts/no-unsafe-*` 的 warn 降级）已搬到 `oxlint.config.ts` 的
        // `apps/server/**` override；ESLint 侧不再配置，避免没有 project service 时误报
        // 「rule requires type information」。
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              {
                group: ['@walnut/client', '@walnut/client/*'],
                message:
                  '@walnut/client contains Vue composables and browser-only APIs (Web Crypto, DOM, IndexedDB). Do not import from NestJS server code.',
              },
              {
                group: ['@walnut/http', '@walnut/http/*'],
                message:
                  '@walnut/http is the frontend HTTP client (browser interceptors, cache, retry). Server should use @nestjs/axios or raw axios.',
              },
              // 跨 workspace 包的深路径说明符禁令。必须 spread 进本数组，不能另加 config ——
              // flat config 同 rules key 后份整体覆盖前份，会静默丢掉上面两条 @walnut/client /
              // @walnut/http 禁令。apps/server 的层配置同样覆盖本规则，也带同一份 patterns。
              ...WORKSPACE_SPECIFIER_PATTERNS,
            ],
          },
        ],
      },
      ...restOptions,
      // 硬边界：格式的唯一真源是 oxfmt（根 `.oxfmtrc.json`），调用方也改不回去
      stylistic: false,
    },
    {
      files: ['**/*.ts'],
      plugins: {
        local: localRules,
      },
      rules: {
        // 双轨期刻意关闭 `consistent-type-imports`：它的 autofix 会把只当类型用的构造器参数
        // 改成 `import type`，而 `emitDecoratorMetadata` 依赖那个值引用生成 design:paramtypes，
        // DI 会到启动时才炸（Twenty 记录 3,814 处后禁用；复盘见 ADR 0007）。
        'ts/consistent-type-imports': 'off',
        'local/sort-nestjs-decorators': 'error',
      },
    },
    {
      // DTO 只用 `@walnut-server/utils/dto` 的 `RealPickType` / `RealPartialType`，禁原生
      // `@nestjs/swagger` 的 `PickType` / `PartialType`（不补 @Expose()，字段会被静默过滤）。
      // 独立本地规则：no-restricted-imports 会被 libs 分层配置整体覆盖；范围 `*.dto.ts`，wrapper 豁免。
      name: 'walnut/nest/dto-native-swagger-types',
      files: ['**/*.dto.ts'],
      ignores: ['libs/utils/src/dto.ts'],
      rules: {
        'local/no-native-swagger-dto-types': 'error',
      },
    },
    // 三个预设共用的一段 —— 为什么单独成文件见 turbo-env-vars.ts 顶部。
    // 这里的相对导入同样**不写扩展名**（理由见文件头那段注释）。
    turboEnvVarsConfig(),
    // 注释里不许有 emoji（纯文字）—— 三个预设共用，理由见 comment-rules.ts 顶部
    commentPolicyConfig(),
    {
      // ── 数据权限：已注册实体必须经基类仓库访问（防直连绕过 scope）──────────────
      // 注册清单见 apps/api/src/common/repository/data-scope.ts；直连会绕过行级数据权限。
      // 系统通道需要直连时，必须显式 disable 并写明理由（显式 bypass + 审计）。
      name: 'walnut/data-scope/direct-repository',
      files: ['**/*.ts'],
      ignores: ['**/common/repository/**'],
      rules: {
        'no-restricted-syntax': [
          'error',
          {
            selector: DATA_SCOPE_DIRECT_REPOSITORY_SELECTOR,
            message: DATA_SCOPE_DIRECT_REPOSITORY_MESSAGE,
          },
        ],
      },
    },
    {
      // `libs/config/src/modules/*.config.ts` 读磁盘上的 env 文件并由 ConfigModule 灌进
      // process.env，不是外部进程环境；声明进 turbo 的 globalPassThroughEnv 语义错误。
      // 严格模式剥掉偶发的同名 shell 变量，反而保证「测试只取决于 .env 文件」。
      name: 'walnut/turbo-env-vars/server-runtime-config',
      files: ['**/libs/config/src/modules/**/*.ts'],
      rules: {
        'turbo/no-undeclared-env-vars': 'off',
      },
    },
    // ── oxlint 去重段 ── 把 oxlint 已覆盖的规则在 ESLint 侧关掉（只关规则、不摘插件）。
    // 位置固定：各包配置之后、prettier 兜底之前。apps/server 的层配置只剩
    // no-restricted-imports / no-restricted-syntax / 本地规则，都不在 oxlint 覆盖面里。
    ...oxlintRules,
    // ── 排序所有权 ── 语句级 import 排序归 oxfmt（根 `.oxfmtrc.json`）；具名 specifier /
    // export 语句的排序仍归 ESLint。本预设 `jsonc: false`，所以不生成 package.json 的
    // `jsonc/sort-keys` 段（未注册的插件不能出现在 rules 里）—— 见 sort-ownership.ts 顶部。
    ...sortOwnershipConfig({ packageJsonKeyOrder: false }),
    // 兜底：关掉任何漏网的格式化规则（必须最后，flat config 后份覆盖前份）。
    // 格式的唯一真源是 oxfmt（根 `.oxfmtrc.json`）。
    eslintConfigPrettier,
  )
}
