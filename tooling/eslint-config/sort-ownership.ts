/**
 * 排序所有权（三个预设共用）：语句级 import 排序与 package.json 根键序归 oxfmt
 *（根 `.oxfmtrc.json`）。ESLint 侧只保留 oxfmt 做不到的：具名 specifier / export 语句的
 * 排序，以及 package.json 的 exports 条件序、resolutions / overrides 的 asc。
 *
 * 两边都开会在 `eslint --fix` 与 `oxfmt --write` 之间来回改。共用段必须显式共享 ——
 * vue / nest 不经过 base，漏掉哪个预设它就会继续跑 perfectionist 的 import 排序。
 * nest 传参是因为它的预设 `jsonc: false`，引用 `jsonc/sort-keys` 会配置报错。
 */
import type { Linter } from 'eslint'

/**
 * @param options          传给该段的开关（默认全开）。
 * @param options.packageJsonKeyOrder
 *   `false` 用于 `jsonc: false` 的预设（nest）：不生成 `**\/package.json` 的 `jsonc/sort-keys`
 *   段（未注册的插件不能出现在 rules 里）。默认 `true`。
 */
export function sortOwnershipConfig(
  options: { packageJsonKeyOrder?: boolean } = {},
): Linter.Config[] {
  const configs: Linter.Config[] = [
    {
      name: 'walnut/sort-ownership/import-statements',
      rules: {
        // 语句级 import 排序归 oxfmt（`.oxfmtrc.json` 的 `sortImports.groups`，逐组复刻
        // antfu 的 perfectionist 配置）。具名 specifier / export 三条规则**不动**。
        'perfectionist/sort-imports': 'off',
      },
    },
  ]

  if (options.packageJsonKeyOrder !== false) {
    configs.push({
      name: 'walnut/sort-ownership/package-json-keys',
      files: ['**/package.json'],
      rules: {
        // **窄版**：只留两组没有替身的（exports 条件序、resolutions / pnpm.overrides 的 asc）；
        // 根键序与 dependencies asc 归 oxfmt，catalog 归 yaml 插件，gitHooks 不用（lefthook）。
        'jsonc/sort-keys': [
          'error',
          {
            pathPattern: '^exports.*$',
            order: ['types', 'import', 'require', 'default'],
          },
          {
            pathPattern: '^(?:resolutions|pnpm\\.overrides)$',
            order: { type: 'asc' },
          },
        ],
      },
    })
  }

  return configs
}
