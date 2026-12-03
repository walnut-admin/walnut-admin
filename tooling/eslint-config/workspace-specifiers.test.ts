/**
 * `workspace-specifiers.ts` 的负向自测：深路径说明符禁令必须真的命中。
 *
 * 这是**规则本身的**守卫 —— 集成面（`pnpm lint`）只能证明「当前仓库没有违规」，
 * 证明不了「违规会被拦下」。反例失效的失效模式是静默的：pattern 写错（如
 * `../**\/packages/**` 匹配不到 `../../packages/...`）时 lint 永远绿灯，谁也不会发现。
 *
 * 用 ESLint 的 `Linter` 而不是 RuleTester：这里测的是**配置段**（patterns 的形状），
 * 不是自研规则；核心规则 `no-restricted-imports` 不需要 TS parser（import 语句是纯 JS 语法）。
 */
import { Linter } from 'eslint'
import { describe, expect, it } from 'vitest'
import { WORKSPACE_SPECIFIER_PATTERNS, workspaceSpecifiersConfig } from './workspace-specifiers.ts'

const linter = new Linter()
const configs = [
  ...workspaceSpecifiersConfig(),
  { languageOptions: { ecmaVersion: 2022 as const, sourceType: 'module' as const } },
]

function lint(code: string) {
  // `.js` 而不是 `.ts`：flat config 的默认匹配面只有 js/mjs/cjs，而本测的语料是纯 JS 语法
  // （只测说明符字符串，不测 TS 语法）；用 .ts 会得到 "No matching configuration found" 的
  // 空转（ruleId null），规则看起来"通过"其实根本没跑。
  return linter.verify(code, configs, { filename: 'src/consumer.js' })
}

describe('workspace-specifiers —— 合法说明符放行', () => {
  it('5 条合法语料零报错', () => {
    const valid = [
      // 包根入口
      "import { Role } from '@walnut/contract'",
      // exports 暴露的叶子子路径（不是包内 src/dist）
      "import Button from '@walnut/ui/components/Button/index'",
      "import { cancel } from '@walnut/http/adapters/cancel'",
      // 应用内别名
      "import { useUser } from '@/store/modules/user'",
      // 三方包
      "import { debounce } from 'lodash-es'",
    ]
    for (const code of valid) expect(lint(code), code).toEqual([])
  })
})

describe('workspace-specifiers —— 深路径说明符必须报错', () => {
  it('4 条非法语料各命中一条 workspace 禁令', () => {
    const invalid = [
      // 包名直通产物（utils 集成注入的形态）
      "import { isUuid } from '@walnut/contract/dist/index.cjs'",
      // 包名直通源码（server libs 集成注入的形态）
      "import { isUuid } from '@walnut/contract/src/id'",
      // 相对路径逃逸进 packages/（admin 集成注入的形态；`../../` 两层）
      "import { isUuid } from '../../packages/platform-any/contract/src/id'",
      // 包内 .vue / 组件深路径
      "import Button from '@walnut/ui/src/components/Button/index'",
    ]
    for (const code of invalid) {
      const messages = lint(code)
      expect(messages.length, code).toBe(1)
      expect(messages[0]?.ruleId, code).toBe('no-restricted-imports')
      expect(messages[0]?.message, code).toContain('禁止')
    }
  })

  it('patterns 覆盖 src / dist / packages 三类（改名单不会静默丢一类）', () => {
    const groups = WORKSPACE_SPECIFIER_PATTERNS.flatMap((pattern) => pattern.group)
    expect(groups).toContain('@walnut/**/src')
    expect(groups).toContain('@walnut/**/dist')
    expect(groups).toContain('**/packages/**')
  })
})
