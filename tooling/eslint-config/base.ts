import type { OptionsConfig } from '@antfu/eslint-config'
import type { Linter } from 'eslint'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import antfu from '@antfu/eslint-config'
import eslintConfigPrettier from 'eslint-config-prettier/flat'
import oxlintPlugin from 'eslint-plugin-oxlint'
import { createJiti } from 'jiti'
import { commentPolicyConfig } from './comment-rules'
// 相对导入刻意不写 `.ts`：本文件会进 apps/server 的自包含类型程序（ADR 0012），
// 带扩展名报 TS5097；ESLint 经 jiti 加载，扩展名推断由它负责。
import scriptRules from './script-rules'
import { sortOwnershipConfig } from './sort-ownership'
import { turboEnvVarsConfig } from './turbo-env-vars'
import { workspaceSpecifiersConfig } from './workspace-specifiers'

/**
 * 各包的 `lint` / `lint:fix` 脚本一律写**固定并发** `--concurrency=4`，不要改回
 * `--concurrency=auto`：实测 auto 会**偶发崩溃**（退出码 `0xC0000005` /
 * ACCESS_VIOLATION，实测 7 次里崩 2 次），而 `--fix` 崩在中途会**落下半修复的工作区**
 * （一部分文件已重排 import、其余没动）—— 那种状态极难发现，因为 lint 全绿。
 * 固定 4 也不慢：实测 auto 28.1s / 4 26.8s / 6 28.3s（本机 12 逻辑核）。
 */

/**
 * `antfu()` 的返回类型。
 *
 * 为什么用 `ReturnType` 而不是直接标 `FlatConfigComposer<...>`：那个类型来自 antfu 自己的依赖
 * `eslint-flat-config-utils`，本包不直接依赖它 —— 直接标名字会引入一个「未声明的依赖」
 * （knip 会报，而且 pnpm 的 `hoist: false` 下它本来也不该被隐式解析）。
 */
export type WalnutEslintConfig = ReturnType<typeof antfu>

/**
 * oxlint 双轨接入：真源只有根 `oxlint.config.ts`（oxlint 与 ESLint 共享 ignore 面）。
 * 两段式：`oxlintIgnores` 并进 antfu 的 `ignores`（全局 ignore 段）；`oxlintRules` 放在
 * prettier 兜底之前。只关规则、不摘插件注册 —— 历史 disable 指令找不到规则会报 unknown rule。
 * 配置按 cwd 向上找；本文件也会进 apps/server 的 commonjs 类型程序，故不能用
 * `import.meta`（TS1343）。TS 配置经 jiti 同步加载（`eslint-plugin-oxlint`
 * 的 `buildFromOxlintConfigFile` 只读 JSONC，读不了 `extends: [cloudflare]` 的 TS 配置；
 * `buildFromConfigFile` 是异步的，而各包 eslint.config.ts 是同步调用预设工厂）。
 */
const OXLINT_CONFIG_FILENAME = 'oxlint.config.ts'
const OXLINT_IGNORE_CONFIG_NAME = 'oxlint/oxlint-config-ignore-patterns'

function findOxlintConfig(startDir: string): string {
  let dir = startDir
  while (true) {
    const candidate = path.join(dir, OXLINT_CONFIG_FILENAME)
    if (fs.existsSync(candidate)) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) {
      throw new Error(
        `@walnut/eslint-config: 未找到 ${OXLINT_CONFIG_FILENAME}（从 ${startDir} 向上）`,
      )
    }
    dir = parent
  }
}

const oxlintConfigPath = findOxlintConfig(process.cwd())
/** 经 jiti 同步加载 TS 配置并取 default 导出（与 Oxlint 自己加载的是同一份文件）。 */
function loadOxlintConfig(): Parameters<typeof oxlintPlugin.buildFromOxlintConfig>[0] {
  const jiti = createJiti(path.join(path.dirname(oxlintConfigPath), 'eslint-oxlint-loader.js'))
  const loaded: unknown = jiti(oxlintConfigPath)
  const config =
    typeof loaded === 'object' && loaded !== null && 'default' in loaded
      ? (loaded as { default: unknown }).default
      : loaded
  return config as Parameters<typeof oxlintPlugin.buildFromOxlintConfig>[0]
}

type OxlintPluginConfig = Parameters<typeof oxlintPlugin.buildFromOxlintConfig>[0]

/**
 * 交给 eslint-plugin-oxlint 的必须是「最终生效」的规则形态：插件对每条 override 各自从空表
 * 翻译，后置 override 的 off 删不掉前置 override 已生成的 off 配置。因此去掉 extends 预设的
 * overrides（其文件面会被项目 catch-all override 用根 rules 整体重置），以及与根 rules
 * 同对象的 no-op catch-all override；根 rules 与项目自有 override（apps/server/**）原样保留。
 */
function toFinalOwnershipConfig(config: OxlintPluginConfig): OxlintPluginConfig {
  const overrides = config.overrides ?? []
  // 只有存在「整表重置」的 catch-all override 时，预设 overrides 才确定被中和；否则保持原样。
  if (config.rules === undefined || !overrides.some((override) => override.rules === config.rules))
    return config

  const stripPresetOverrides = (preset: OxlintPluginConfig): OxlintPluginConfig => {
    const { extends: presetExtends, ...rest } = preset
    return {
      ...rest,
      overrides: [],
      ...(presetExtends
        ? {
            extends: presetExtends.map((extend) =>
              typeof extend === 'string' ? extend : stripPresetOverrides(extend),
            ) as NonNullable<OxlintPluginConfig['extends']>,
          }
        : {}),
    } as OxlintPluginConfig
  }

  const { extends: extendsConfigs, ...rest } = config
  return {
    ...rest,
    ...(extendsConfigs
      ? {
          extends: extendsConfigs.map((extend) =>
            typeof extend === 'string' ? extend : stripPresetOverrides(extend),
          ) as NonNullable<OxlintPluginConfig['extends']>,
        }
      : {}),
    overrides: overrides.filter((override) => override.rules !== config.rules),
  } as OxlintPluginConfig
}

const oxlintConfigs = oxlintPlugin.buildFromOxlintConfig(toFinalOwnershipConfig(loadOxlintConfig()))
const oxlintIgnoreConfig = oxlintConfigs.find((config) => config.name === OXLINT_IGNORE_CONFIG_NAME)

/** 并进 antfu 的 `ignores`（全局 ignore 段，必须最前）。 */
export const oxlintIgnores: string[] = oxlintIgnoreConfig?.ignores ?? []
/** 放在 prettier 兜底之前的最后一层（只关规则，不摘插件）。 */
export const oxlintRules: Linter.Config[] = oxlintConfigs.filter(
  (config) => config !== oxlintIgnoreConfig,
)

/**
 * 把 oxlint 的 ignore 面与调用方的 `ignores` 合成 antfu 的 `ignores` 选项。
 * `extraIgnores` 给预设自己的固定豁免用（nest 的 public/js 与 scripts 等）。
 */
export function buildOxlintIgnores(
  userIgnores: OptionsConfig['ignores'],
  extraIgnores: string[] = [],
): (originals: string[]) => string[] {
  return (originals) => {
    const merged = [...originals, '**/dist/**', 'pnpm-lock.yaml', ...extraIgnores, ...oxlintIgnores]
    return typeof userIgnores === 'function'
      ? userIgnores(merged)
      : [...merged, ...(userIgnores ?? [])]
  }
}

/**
 * 平台无关基线预设：Node / 纯逻辑包（不认 Vue、不认 UnoCSS）。
 *
 * 生效方式：包根写 `eslint.config.ts` → `export default baseConfig()`。
 */
export default function baseConfig(options: OptionsConfig = {}): WalnutEslintConfig {
  // `ignores` 单独拆出来合并：oxlint 的全局 ignore 面与调用方的 ignores 是**并列**关系，
  // 不能让 `...restOptions` 把其中一份覆盖掉（对象展开里后写的 key 整体胜出）。
  const { ignores: userIgnores, ...restOptions } = options
  return antfu(
    {
      ignores: buildOxlintIgnores(userIgnores),
      markdown: false,
      // 为什么基线预设也开 pnpm：`catalog:` 是仓库级不变量（strict + hoist: false），
      // 而根 `eslint.config.ts` 同时管着所有没有自己 config 的 TS-only 包，它们的
      // `package.json` 依赖声明正归 `pnpm/*` 守；缺了 `pnpm: true` 会静默丢掉 3~4 条规则。
      pnpm: true,
      rules: {
        'ts/no-namespace': 'off',
        'no-console': 'off',
        'regexp/no-unused-capturing-group': 'off',
        // 与 vue 预设同一条豁免（实测：开它会在 `pnpm-workspace.yaml` 报 `shellEmulator` setting
        // mismatch）。两个预设都关，避免同一份 workspace 配置在两条路径上结论不一致。
        'pnpm/yaml-enforce-settings': 'off',
      },
      ...restOptions,
      // 硬边界：格式的唯一真源是 oxfmt（根 `.oxfmtrc.json`）。放在 `...restOptions` 之后 ——
      // 调用方也改不回去，否则会出现「oxfmt 写一套、ESLint 要求另一套」的来回改。
      stylistic: false,
    },
    // 三个预设共用的一段 —— 为什么单独成文件见 turbo-env-vars.ts 顶部
    turboEnvVarsConfig(),
    // 注释里不许有 emoji（纯文字）—— 三个预设共用，理由见 comment-rules.ts 顶部
    commentPolicyConfig(),
    // 跨 workspace 包的深路径说明符禁令（M4 §2.3）—— 三个预设共用，理由见 workspace-specifiers.ts 顶部。
    // 放在各包配置之后：调用方 append 的配置里若也设了 no-restricted-imports，会以后者为准
    // （flat config 同 rules key 后份覆盖前份），那种包要自己把 patterns 带全。
    ...workspaceSpecifiersConfig(),
    // 脚本入口的两条形态约定：文件头必须有注释、退出码只能是 0/1/2/3（四态）。
    // 只作用于 `bin/*.ts` —— 那才是「脚本入口」；规则自身的取舍见 script-rules.ts 顶部。
    {
      files: ['**/bin/*.ts'],
      plugins: { 'walnut-script': scriptRules },
      rules: {
        'walnut-script/script-header': 'error',
        'walnut-script/script-exit-code': 'error',
      },
    },
    // ── oxlint 去重段 ── 把 oxlint 已覆盖的规则在 ESLint 侧关掉（只关规则、不摘插件注册）。
    // 位置固定：各包自己的配置之后、prettier 兜底之前（见文件上方两段式说明）。
    ...oxlintRules,
    // ── 排序所有权 ── 语句级 import 排序与 package.json 根键序归 oxfmt；具名 specifier /
    // export 语句与 exports 条件序、overrides asc 仍归 ESLint（细节见 sort-ownership.ts）。
    // 放在各包配置之后：调用方不能把它改回去，否则会与 oxfmt 互相改写。
    ...sortOwnershipConfig(),
    // 兜底：万一有格式化规则漏网（第三方预设自带、或某条 ours 显式打开），由它关掉，
    // 防止两个工具互相改回去。**必须最后**：flat config 后份覆盖前份。
    eslintConfigPrettier,
  )
}
