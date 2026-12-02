/**
 * 跨 workspace 包的**深路径说明符**禁令 —— base / vue / nest 三个预设与 apps/server 的层配置共用。
 *
 * 为什么需要：workspace 包（`@walnut/*`）的公共面由 `exports` 声明（`./(?!src|dist)` 子路径）。
 * 一旦有人写 `@walnut/contract/dist/index.cjs` / `@walnut/ui/src/components/Button`，或相对路径
 * `../../packages/...` 直接逃进包内，`exports` 就形同虚设：包内文件被移动、产物文件名变化、
 * ESM/CJS 条件切换都会在**运行时**才炸（lint 全绿、类型检查也可能通过）。
 *
 * 为什么单独立文件：`base` / `vue` / `nest` 三个预设各自直接调 `antfu(...)`（vue / nest 不经过
 * base），共用的一段必须显式共享 —— 放在某一个预设里，另外两个就静默没有这道检查。
 * 且 `apps/server/eslint.config.ts` 的 `layer()` 会**整体覆盖** `no-restricted-imports`
 * （flat config 同 rules key 后份覆盖前份），所以那里的层配置必须把本文件的 patterns
 * **spread 进自己的数组**，不能另加一段 config。
 *
 * 模式（已用 ESLint `Linter` + minimatch 实测）：
 *   · `@walnut/**\/src` / `@walnut/**\/src/**` —— 包名直通内部源码目录；
 *   · `@walnut/**\/dist` / `@walnut/**\/dist/**` —— 包名直通产物目录；
 *   · `**\/packages/**` —— 相对路径逃逸进仓库的 packages/。**不能**写成
 *     `../**\/packages/**`：`../` 只吃掉一层，`../../packages/...` 匹配不到。
 *
 * 不做 `require()` / 动态 import 的扩展：本仓当前 0 处（M4 实测），需要时再加
 * `no-restricted-syntax`（见 mid-term-m3-m7-plan §2.3）。
 */
import type { Linter } from 'eslint'

/**
 * `no-restricted-imports` 的 pattern 形状（本包只依赖 eslint 的类型，不引第三方）。
 *
 * 注意下面的常量用 `satisfies WorkspaceSpecifierPattern[]` 而不是标注成这个 interface：
 * `apps/server` 的 patterns 数组元素被推断成 `{ [k: string]: unknown }`，interface 没有
 * 隐式索引签名、spread 进去会 TS2322；对象字面量（`satisfies` 保留其推断类型）有隐式索引签名。
 */
export interface WorkspaceSpecifierPattern {
  group: string[]
  message: string
}

export const WORKSPACE_SPECIFIER_PATTERNS = [
  {
    group: ['@walnut/**/src', '@walnut/**/src/**'],
    message:
      '禁止深路径进入 workspace 包的 src：走包名或 exports 暴露的子路径（如 `@walnut/ui/components/Button/index`）。包内文件布局不是公共契约。',
  },
  {
    group: ['@walnut/**/dist', '@walnut/**/dist/**'],
    message:
      '禁止深路径进入 workspace 包的 dist：产物文件名 / 双格式（.js/.cjs）不是公共契约，走包名让 `exports` 条件解析决定。',
  },
  {
    group: ['**/packages/**'],
    message:
      '禁止用相对路径逃逸进 packages/：走 workspace 包名（`@walnut/*`）。相对路径绕过 `exports`，包目录一改就断。',
  },
] satisfies WorkspaceSpecifierPattern[]

/**
 * 供 base / vue 预设直接展开的一段（`...workspaceSpecifiersConfig()`）。
 *
 * nest 预设与 apps/server 的层配置**不要**用它 —— 它们已有自己的
 * `no-restricted-imports` 配置，后加的 config 段会整体覆盖前份；改为把
 * `WORKSPACE_SPECIFIER_PATTERNS` spread 进既有 `patterns` 末尾。
 */
export function workspaceSpecifiersConfig(): Linter.Config[] {
  return [
    {
      name: 'walnut/workspace-specifiers',
      rules: {
        'no-restricted-imports': ['error', { patterns: WORKSPACE_SPECIFIER_PATTERNS }],
      },
    },
  ]
}
