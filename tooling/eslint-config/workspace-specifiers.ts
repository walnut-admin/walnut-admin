/**
 * 跨 workspace 包的**深路径说明符**禁令 —— base / vue / nest 与 apps/server 层配置共用。
 *
 * workspace 包的公共面由 `exports` 声明；直写 `@walnut/contract/dist/index.cjs`、
 * `@walnut/ui/src/...` 或相对逃进 `../../packages/...` 会让 exports 形同虚设，问题
 * 只会在运行时才炸。模式：`@walnut/**\/src|dist(/**)` 与 `**\/packages/**`
 *（不能写 `../**`：一层 `..` 匹配不到）。
 *
 * apps/server 的层配置会整体覆盖 no-restricted-imports，必须把 patterns spread 进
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
 * 供 base / vue 预设直接展开；nest 与 apps/server 的层配置要把
 * `WORKSPACE_SPECIFIER_PATTERNS` spread 进既有 patterns，否则会被整体覆盖。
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
