import type { OxlintConfig } from 'oxlint'
/**
 * Oxlint 唯一配置（根）：extends `@cloudflare/oxlint-config`（官方 standalone `oxlint.config.ts`）。
 * 双轨边界、预设默认值的项目覆写、逐条关闭理由与实测见 ADR 0031 Decision 2.1 / 2.2。
 * LINK: apps/docs/src/zh-CN/content/adr/0031-rust-toolchain-migration.md
 * 口径：保留 correctness 兜底与非类型感知基线；typeCheck 只在 server 的 types:check；预设规则按
 * `ADOPTED_PRESET_RULES` 白名单启用，其余显式 off；server 既有集合（含迁入的 19 条类型感知规则）
 * 不得缩窄。
 * ESLint 侧（`tooling/eslint-config/base.ts`）经 jiti 读同一份配置做去重，单一真源。
 */
import cloudflare from '@cloudflare/oxlint-config'
import { defineConfig } from 'oxlint'

type Rules = NonNullable<OxlintConfig['rules']>

/**
 * 与 ESLint 侧 ignores 对齐（路径条目统一带双星斜杠前缀，含义是「任何位置」）。
 * 原样保留迁移前 `.oxlintrc.json` 的全部条目与理由，再并上预设的 node_modules 通配。
 */
const projectIgnorePatterns = [
  '**/dist/**',
  '**/dist-staging/**',
  '**/dist-stage/**',
  '**/coverage/**',
  '**/.turbo/**',
  '**/node_modules/**',
  '**/env-local/**',
  // 生成物（openapi 生成链与三方一致测试都在写它们，手改没有意义）。只忽略**那一个文件**：
  // `packages/generated/api-types` 的 package.json / tsconfig / eslint 配置与手写的
  // `src/index.ts` 照常受检（收窄，原先是整棵 `packages/generated/**`）。
  '**/apps/server/openapi.json',
  '**/packages/generated/api-types/src/schema.d.ts',
  // 小程序 OPAQUE patched glue 由 `extract:wasm` 从上游包确定性生成（改脚本重跑，不手改）。
  '**/apps/miniapp/src/wasm/opaque_bg_glue.ts',
  '**/apps/admin/types/generated/**',
  // 声明文件：`**/*.d.ts` 在共享 ignore 段，oxlint 与 ESLint 均不 lint 任何手写 d.ts。
  // 类型正确性由 tsrs / vue-tsc / types:check 与 lint:dts 门禁承接，emoji 走 lint:emoji。
  '**/*.d.ts',
  // 第三方 / 静态运行时资产：原样分发，改一行都会在下次升级时被覆盖。
  '**/apps/admin/public/vendor/**',
  '**/apps/mobile-app/public/vendor/**',
  '**/apps/server/apps/api/src/public/**',
  // VitePress 的运行期产物（docs 的 ESLint 配置同样忽略）
  '**/.vitepress/cache/**',
  '**/.vitepress/dist/**',
]

/**
 * 迁移前项目规则（`.oxlintrc.json` 逐项搬迁，级别/选项不变）。
 * 双轨期形态：categories 兜底 + 少量显式增量；归属边界见 ADR 0031。
 */
const baselineRules = {
  // 本仓三个 ESLint 预设都显式关掉它（服务端大量结构性日志）；correctness 兜底会把它打开，
  // 不在这里对齐就会出现「oxlint 报、eslint 不报」的假红。
  'no-console': 'off',
  // 与 ESLint 侧的实际形态逐项对齐（证据：eslint --print-config）：
  //   · ESLint 的活跃变体是 `ts/no-unused-expressions`（core 变体已被 antfu 关闭），
  //     选项 allowShortCircuit / allowTernary / allowTaggedTemplates 全开；
  'no-unused-expressions': 'off',
  // 同理：ESLint 侧活跃的是 `unused-imports/no-unused-vars`（args: after-used、`^_` 忽略、
  // ignoreRestSiblings），它**看得见 .vue 模板里的引用**。oxlint 只 lint `.vue` 的 script 块
  // ⇒ 未使用符号/导入归 ESLint 独占，oxlint 侧关闭。
  'no-unused-vars': 'off',
  // ── correctness 兜底里四条规则的**显式选项**（对齐 ESLint 侧 --print-config）──────────
  'no-irregular-whitespace': [
    'error',
    {
      skipComments: false,
      skipJSXText: false,
      skipRegExps: false,
      skipStrings: true,
      skipTemplates: false,
    },
  ],
  'use-isnan': ['error', { enforceForIndexOf: true, enforceForSwitchCase: true }],
  'valid-typeof': ['error', { requireStringLiterals: true }],
  'no-cond-assign': ['error', 'always'],
  // 以下四条在 ESLint 侧**未启用**（`--print-config` 里没有该 key，或 antfu 已用别的规则替换）。
  // 双轨期的判据是「换引擎不换规则」：oxlint 的 correctness 兜底比 ESLint 宽，
  // 这些多出来的面先关掉，等单独一轮确认收益后再开。
  'no-unsafe-optional-chaining': 'off',
  // ESLint 侧概念有覆盖：`regexp/no-useless-escape` 启用，但不是同一条规则 ⇒ 仍关 oxlint 侧。
  'no-useless-escape': 'off',
  'unicorn/no-useless-spread': 'off',
  'unicorn/no-useless-fallback-in-spread': 'off',
  // 这三条 ESLint 侧已有 `eslint-disable-next-line` 显式豁免（apps/e2e/tests/fixtures.ts
  // 的空对象参数、apps/server/.../seed-layer.ts 的 ANSI 正则）。若把 owner 换到 oxlint，
  // ESLint 会把指令删掉、oxlint 随即报红 —— 这是双轨期唯一会「自动修复反而制造失败」的组合。
  'no-control-regex': 'off',
  'no-empty-pattern': 'off',
  // tooling/eslint-config/comment-rules.ts 的指令豁免的是这条；同理留 ESLint。
  'no-misleading-character-class': 'off',
  // 同一条规则两边都在：ESLint（unicorn 0.x）对含转义的正则不报、oxlint 报（实测 4 条，
  // 如 `/^\.claude\/skills\//`）。双轨期以 ESLint 结论为准 —— 它是既有的、绿的那一侧。
  'unicorn/prefer-string-starts-ends-with': 'off',
  // correctness 在 typeAware 下自动带 15 条类型感知规则：baselineRules 先把它们全部显式关掉；
  // 最终由 ADOPTED_PRESET_RULES 启用白名单采纳项，server override 另按旧 antfu 集合接管 19 条。
  // 其余保持 off；明细与清单见 ADR 0031 Decision 2.1 / 2.2。
  'typescript/await-thenable': 'off',
  'typescript/no-array-delete': 'off',
  'typescript/no-base-to-string': 'off',
  'typescript/no-duplicate-type-constituents': 'off',
  'typescript/no-floating-promises': 'off',
  'typescript/no-for-in-array': 'off',
  'typescript/no-implied-eval': 'off',
  'typescript/no-meaningless-void-operator': 'off',
  'typescript/no-misused-spread': 'off',
  'typescript/no-redundant-type-constituents': 'off',
  'typescript/no-unsafe-unary-minus': 'off',
  'typescript/no-useless-default-assignment': 'off',
  'typescript/require-array-sort-compare': 'off',
  'typescript/restrict-template-expressions': 'off',
  'typescript/unbound-method': 'off',
} satisfies Rules

/**
 * 迁移前由 `categories.correctness: error` 兜底启用、且未在规则表里显式写出的 82 条 core/oxc/
 * typescript/unicorn 规则（快照：迁移前对 `apps/admin/src/main.ts` 跑 `oxlint --print-config`
 * 的 `rules` 里 `deny` 且不在上面显式清单内的条目）。
 *
 * 为什么必须显式列出：预设（@nkzw）的 TS override 把这批里的 20 余条关掉了（它按「TS 编译器
 * 已经管了」的口径），并且预设的规则名/白名单会对它们逐个 `off`。不列出来，它们会在合并后
 * 从「error」变成「allow」—— 那就是**缩窄既有检查**，不是本批允许的改动。这里逐条恢复为 error。
 */
const baselineCorrectnessRules = [
  'constructor-super',
  'for-direction',
  'getter-return',
  'no-async-promise-executor',
  'no-caller',
  'no-class-assign',
  'no-compare-neg-zero',
  'no-const-assign',
  'no-constant-binary-expression',
  'no-constant-condition',
  'no-debugger',
  'no-delete-var',
  'no-dupe-class-members',
  'no-dupe-else-if',
  'no-dupe-keys',
  'no-duplicate-case',
  'no-empty-character-class',
  'no-empty-static-block',
  'no-eval',
  'no-ex-assign',
  'no-extra-boolean-cast',
  'no-func-assign',
  'no-global-assign',
  'no-import-assign',
  'no-invalid-regexp',
  'no-iterator',
  'no-loss-of-precision',
  'no-new-native-nonconstructor',
  'no-nonoctal-decimal-escape',
  'no-obj-calls',
  'no-self-assign',
  'no-setter-return',
  'no-shadow-restricted-names',
  'no-sparse-arrays',
  'no-this-before-super',
  'no-unassigned-vars',
  'no-unreachable',
  'no-unsafe-finally',
  'no-unsafe-negation',
  'no-unused-labels',
  'no-unused-private-class-members',
  'no-useless-backreference',
  'no-useless-catch',
  'no-useless-rename',
  'no-with',
  'require-yield',
  'oxc/bad-array-method-on-arguments',
  'oxc/bad-char-at-comparison',
  'oxc/bad-comparison-sequence',
  'oxc/bad-match-all-arg',
  'oxc/bad-min-max-func',
  'oxc/bad-object-literal-comparison',
  'oxc/bad-replace-all-arg',
  'oxc/const-comparisons',
  'oxc/double-comparisons',
  'oxc/erasing-op',
  'oxc/missing-throw',
  'oxc/number-arg-out-of-range',
  'oxc/only-used-in-recursion',
  'oxc/uninvoked-array-callback',
  'typescript/no-duplicate-enum-values',
  'typescript/no-extra-non-null-assertion',
  'typescript/no-misused-new',
  'typescript/no-non-null-asserted-optional-chain',
  'typescript/no-this-alias',
  'typescript/no-unnecessary-parameter-property-assignment',
  'typescript/no-unsafe-declaration-merging',
  'typescript/no-useless-empty-export',
  'typescript/no-wrapper-object-types',
  'typescript/prefer-as-const',
  'typescript/prefer-namespace-keyword',
  'typescript/triple-slash-reference',
  'unicorn/no-await-in-promise-methods',
  'unicorn/no-empty-file',
  'unicorn/no-invalid-fetch-options',
  'unicorn/no-invalid-remove-event-listener',
  'unicorn/no-new-array',
  'unicorn/no-single-promise-in-promise-methods',
  'unicorn/no-thenable',
  'unicorn/no-unnecessary-await',
  'unicorn/no-useless-length-check',
  'unicorn/prefer-set-size',
] as const

/**
 * server override：迁移前 `.oxlintrc.json` 的 `apps/server/**` 增量保留项（`radix` /
 * `preserve-caught-error` / `oxc/no-map-spread` / `unicorn/prefer-set-has` /
 * `unicorn/prefer-array-flat-map` / `unicorn/custom-error-definition`、`no-this-alias: off`）+
 * 从 ESLint 迁入的 19 条类型感知规则（14 error + 5 `no-unsafe-*` warn，选项/严重度对齐旧
 * antfu `tsconfigPath` 段）。`ADOPTED_PRESET_RULES`（Cloudflare 预设白名单）是根级规则；
 * 与本 override 重叠的 `await-thenable` / `no-for-in-array` 在这里按 server 的严重度/选项重新声明。
 * 命中与证据见 ADR 0031 Decision 2.1 / 2.2。
 */
const serverRules = {
  'typescript/no-this-alias': 'off',
  // 只在这个目录开：admin 有并行改动，全局开会让别人的中间态打进全仓门禁。
  radix: 'error',
  // preserve-caught-error：`catch` 里重抛必须带 `{ cause }`（Node 24 原生支持）。
  'preserve-caught-error': 'error',
  // oxc/no-map-spread：`map` 里展开元素是「复制 + 修改」的 O(n) 分配，且展开 Set/Map
  // 会丢方法。已全部改成 Object.assign / 显式分支（语义等价）。
  'oxc/no-map-spread': 'error',
  // unicorn/prefer-set-has：用 `Set.has` 替代数组 `includes` 的存在性判断。
  'unicorn/prefer-set-has': 'error',
  // unicorn/prefer-array-flat-map：`map(...).flat()` 一步写成 `flatMap`。
  'unicorn/prefer-array-flat-map': 'error',
  // unicorn/custom-error-definition：Error 子类必须在构造器里用字符串字面量定名，
  // 且类名以 `Error` 结尾（错误日志的 `errorType` 读的就是 `error.name`）。
  'unicorn/custom-error-definition': 'error',
  // server 原有 14 条 error + 5 条 warn 类型感知规则经 Oxlint 显式接管（options/severity 对齐）；
  // ESLint 侧由 eslint-plugin-oxlint 自动去重；其余 correctness 类型感知规则在根规则段显式 off。
  'typescript/await-thenable': 'error',
  'typescript/dot-notation': [
    'error',
    {
      allowIndexSignaturePropertyAccess: false,
      allowKeywords: true,
      allowPattern: '',
      allowPrivateClassPropertyAccess: false,
      allowProtectedClassPropertyAccess: false,
    },
  ],
  'typescript/no-floating-promises': 'error',
  'typescript/no-for-in-array': 'error',
  'typescript/no-implied-eval': 'error',
  'typescript/no-misused-promises': 'error',
  'typescript/no-unnecessary-type-assertion': 'error',
  'typescript/no-unsafe-argument': 'warn',
  'typescript/no-unsafe-assignment': 'warn',
  'typescript/no-unsafe-call': 'warn',
  'typescript/no-unsafe-member-access': 'warn',
  'typescript/no-unsafe-return': 'warn',
  'typescript/promise-function-async': 'error',
  'typescript/restrict-plus-operands': 'error',
  'typescript/restrict-template-expressions': 'error',
  'typescript/return-await': ['error', 'in-try-catch'],
  'typescript/strict-boolean-expressions': [
    'error',
    {
      allowNullableBoolean: true,
      allowNullableObject: true,
    },
  ],
  'typescript/switch-exhaustiveness-check': 'error',
  'typescript/unbound-method': 'error',
  // **未启用：`typescript/no-deprecated`。** 已把本目录 11 处过时 API 现代化，但
  // `pg-list.builder.ts` 仍必须走旧的连接参数形态，留待上游 / 类型面统一后再启用。
} satisfies Rules

/**
 * 本批**真正启用**的预设规则（canonical 名）。每条都经实测确认：
 * 安全落地的真问题在源码修复；误报/成本过高的留在下方「明确关闭」清单里。
 */
const ADOPTED_PRESET_RULES = [
  // 零命中的高价值正确性护栏（启用即常驻，防回归）。
  'typescript/no-for-in-array',
  'typescript/no-array-delete',
  'typescript/no-duplicate-type-constituents',
  'typescript/no-unsafe-unary-minus',
  'promise/no-multiple-resolved',
  'promise/no-return-in-finally',
  'promise/no-new-statics',
  'no-warning-comments',
  // 实测命中并修源码的规则（见下方「逐条实测」）。
  'typescript/await-thenable',
  'typescript/no-misused-spread',
  'typescript/use-unknown-in-catch-callback-variable',
] as const

/**
 * 预设把插件从基线的 3 个扩到 8 个（+ import / vitest / jsx-a11y / react / promise）。
 * Oxlint 的 `plugins` 是并集、项目侧收不回去，`correctness: error` 会顺带打开这些插件的
 * correctness 规则 —— 实测 `--print-config` 比基线多出 60+ 条启用规则（其中 vitest 规则在
 * 本仓一次就报 3700+ 条，因为仓库是 vitest 但测试写法并非该插件的严格风格）。
 * 这些不属于本批试验范围，逐条显式 off：只在白名单里的 promise 三条 **真正启用**。
 */
const nonBaselinePluginRules = [
  'import/default',
  'import/namespace',
  'jsx-a11y/anchor-has-content',
  'jsx-a11y/anchor-is-valid',
  'jsx-a11y/aria-activedescendant-has-tabindex',
  'jsx-a11y/aria-props',
  'jsx-a11y/aria-proptypes',
  'jsx-a11y/aria-role',
  'jsx-a11y/aria-unsupported-elements',
  'jsx-a11y/autocomplete-valid',
  'jsx-a11y/click-events-have-key-events',
  'jsx-a11y/control-has-associated-label',
  'jsx-a11y/heading-has-content',
  'jsx-a11y/html-has-lang',
  'jsx-a11y/iframe-has-title',
  'jsx-a11y/img-redundant-alt',
  'jsx-a11y/interactive-supports-focus',
  'jsx-a11y/label-has-associated-control',
  'jsx-a11y/lang',
  'jsx-a11y/media-has-caption',
  'jsx-a11y/mouse-events-have-key-events',
  'jsx-a11y/no-access-key',
  'jsx-a11y/no-aria-hidden-on-focusable',
  'jsx-a11y/no-autofocus',
  'jsx-a11y/no-distracting-elements',
  'jsx-a11y/no-interactive-element-to-noninteractive-role',
  'jsx-a11y/no-noninteractive-element-interactions',
  'jsx-a11y/no-noninteractive-element-to-interactive-role',
  'jsx-a11y/no-noninteractive-tabindex',
  'jsx-a11y/no-redundant-roles',
  'jsx-a11y/no-static-element-interactions',
  'jsx-a11y/prefer-tag-over-role',
  'jsx-a11y/role-has-required-aria-props',
  'jsx-a11y/role-supports-aria-props',
  'jsx-a11y/scope',
  'jsx-a11y/tabindex-no-positive',
  'promise/no-callback-in-promise',
  'promise/valid-params',
  'react/forward-ref-uses-ref',
  'react/no-did-mount-set-state',
  'react/no-did-update-set-state',
  'react/no-this-in-sfc',
  'react/no-unsafe',
  'react/no-will-update-set-state',
  'react/void-use-memo',
  'vitest/expect-expect',
  'vitest/hoisted-apis-on-top',
  'vitest/no-conditional-expect',
  'vitest/no-conditional-tests',
  'vitest/no-disabled-tests',
  'vitest/no-focused-tests',
  'vitest/no-standalone-expect',
  'vitest/prefer-snapshot-hint',
  'vitest/require-local-test-context-for-concurrent-snapshots',
  'vitest/require-mock-type-parameters',
  'vitest/require-to-throw-message',
  'vitest/valid-describe-callback',
  'vitest/valid-expect',
  'vitest/valid-expect-in-promise',
  'vitest/valid-title',
  'vitest/warn-todo',
] as const

const canonicalRuleName = (rule: string): string =>
  rule.replace(/^@typescript-eslint\//, 'typescript/').replace(/^import-x\//, 'import/')

const presetRuleNames = new Set<string>(Object.keys(cloudflare.rules ?? {}))
for (const override of cloudflare.overrides ?? []) {
  for (const rule of Object.keys(override.rules ?? {})) presetRuleNames.add(rule)
}

/** canonical 名 → 预设根规则里的原始 key 与值（@typescript-eslint/* 等别名也归一） */
const presetRootRules = new Map<string, { name: string; value: Rules[string] }>()
for (const [name, value] of Object.entries(cloudflare.rules ?? {})) {
  presetRootRules.set(canonicalRuleName(name), { name, value: value as Rules[string] })
}

/**
 * 最终生效的规则表：
 * 1) 基线规则（及其选项/级别）原样保留；
 * 2) 白名单里的预设规则取预设根规则的配置（带其选项，如 await-thenable 的 allowMixedPromiseArrays）；
 * 3) 其余预设规则一律显式 off —— 预设根规则与 override 里出现的每个别名都写一遍，
 *    防止别名（`@typescript-eslint/*` / `import-x/*`）与 canonical 名被 Oxlint 当成两条规则。
 */
const finalOverrideRules: Rules = {}
const desiredByCanonical = new Map<string, Rules[string]>()
for (const name of nonBaselinePluginRules) {
  desiredByCanonical.set(canonicalRuleName(name), 'off')
}
for (const name of baselineCorrectnessRules) {
  desiredByCanonical.set(canonicalRuleName(name), 'error')
}
for (const [name, value] of Object.entries(baselineRules)) {
  desiredByCanonical.set(canonicalRuleName(name), value)
}
for (const rule of ADOPTED_PRESET_RULES) {
  const preset = presetRootRules.get(rule)
  if (!preset) {
    throw new Error(
      `@cloudflare/oxlint-config 0.4.0 不再提供规则 ${rule}；请复核 oxlint.config.ts 的白名单`,
    )
  }
  desiredByCanonical.set(rule, preset.value)
}
for (const name of presetRuleNames) {
  const canonical = canonicalRuleName(name)
  const value = desiredByCanonical.get(canonical) ?? 'off'
  if (!desiredByCanonical.has(canonical)) desiredByCanonical.set(canonical, 'off')
  finalOverrideRules[name] = value
}
for (const [canonical, value] of desiredByCanonical) {
  finalOverrideRules[canonical] = value
}

/**
 * 迁移前 `.oxlintrc.json` 的 ignorePatterns 与预设合并（去重；预设只贡献 node_modules）。
 */
const ignorePatterns = [
  ...new Set([...projectIgnorePatterns, ...(cloudflare.ignorePatterns ?? [])]),
]

export default defineConfig({
  // 官方 standalone 接入：extends 预设，项目侧的 env / ignorePatterns / 规则在其上覆写。
  extends: [cloudflare],
  // 官方 README：standalone 需要显式把预设 env / ignorePatterns 设到根配置（Oxlint 1.94 起
  // 只从根配置读取）。这里取预设 env（browser / builtin / es2024 / node）+ 项目忽略面。
  env: { ...cloudflare.env },
  ignorePatterns,
  // 预设把 correctness 关掉、靠显式清单；本仓双轨形态是「correctness 兜底」，必须恢复，
  // 否则会丢掉迁移前由 correctness 启用的全部 core 规则（既有检查被缩窄）。
  categories: {
    correctness: 'error',
  },
  options: {
    // 保留 server 类型感知（tsrs 自动探测），与迁移前一致。
    typeAware: true,
    // 不启用全仓 typeCheck：tsrs 不认 .vue、且 SDK 配置文件不在 tsconfig include 内，
    // 会多出 150 条误报（ADR 0031 Decision 2.1）。server 的 types:check 单独用
    // `oxlint --type-check --quiet` 跑；预设默认的 typeCheck: true 在此显式关掉。
    typeCheck: false,
    // 迁移前未开启；打开会把既有 `eslint-disable*` 指令判成 unused（双轨期由 ESLint 持有），
    // 留待双轨收敛后再单独一轮评估。预设默认 error，这里显式恢复为 allow。
    reportUnusedDisableDirectives: 'allow',
  },
  rules: finalOverrideRules,
  overrides: [
    // 预设在 TS/test override 里关掉了一批 core 规则、又打开了未采纳的规则；这份 override
    // 覆盖在预设所有 override 之后、server 增量之前，把规则表钉回「基线 + 白名单」。
    {
      files: [
        '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,vue}',
        '**/*.{test,spec,integration,e2e}.{ts,tsx,mts,cts}',
      ],
      rules: finalOverrideRules,
    },
    {
      files: ['apps/server/**'],
      rules: serverRules,
    },
  ],
})
