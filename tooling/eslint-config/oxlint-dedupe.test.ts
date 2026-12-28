/**
 * oxlint 去重回归：eslint-plugin-oxlint 对 override 的翻译不能把 ESLint 自己的规则误关。
 *
 * 预设的 TS override 把 prefer-rest-params / prefer-spread 设为 error，插件先翻译成 off；
 * 项目 catch-all override 再把它们关回 Oxlint 时，插件只从自己新建的 rules 表删键，撤不掉
 * 先前 override 生成的 off。这里用真实预设 + ESLint `calculateConfigForFile`（等价
 * `--print-config`）钉住最终生效规则：两条规则在 TS 与 Vue 里都回到 error，同时 Oxlint 真正
 * 拥有的规则不能回流 ESLint 造成双报。
 */
import type { Linter } from 'eslint'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ESLint } from 'eslint'
import { beforeAll, describe, expect, it } from 'vitest'
import baseConfig from './base.ts'
import nestConfig from './nest.ts'
import vueConfig from './vue.ts'

function findRepoRoot(start: string): string {
  let dir = start
  while (!existsSync(join(dir, 'pnpm-workspace.yaml'))) {
    const parent = dirname(dir)
    if (parent === dir) throw new Error(`未从 ${start} 找到 pnpm-workspace.yaml`)
    dir = parent
  }
  return dir
}

const repoRoot = findRepoRoot(process.cwd())

function severity(entry: Linter.RuleEntry | undefined): number | undefined {
  if (entry === undefined) return undefined
  const value = Array.isArray(entry) ? entry[0] : entry
  if (typeof value === 'number') return value
  return value === 'error' ? 2 : value === 'warn' ? 1 : 0
}

async function rulesFor(eslint: ESLint, file: string): Promise<Record<string, Linter.RuleEntry>> {
  const config = await eslint.calculateConfigForFile(file)
  return config?.rules ?? {}
}

let base: ESLint
let vue: ESLint
let nest: ESLint

beforeAll(async () => {
  const [basePreset, vuePreset, nestPreset] = await Promise.all([
    baseConfig(),
    vueConfig(),
    nestConfig(),
  ])
  const options = { cwd: repoRoot, overrideConfigFile: true as const }
  base = new ESLint({ ...options, overrideConfig: basePreset })
  vue = new ESLint({ ...options, overrideConfig: vuePreset })
  nest = new ESLint({ ...options, overrideConfig: nestPreset })
}, 120_000)

describe('oxlint 去重 —— 预设 override 不得关闭 ESLint 持有的规则', () => {
  it('admin 的 .ts 与 .vue 中 prefer-rest-params / prefer-spread 都是 error', async () => {
    for (const file of ['apps/admin/src/main.ts', 'apps/admin/src/App/src/App.vue']) {
      const rules = await rulesFor(vue, file)
      expect(severity(rules['prefer-rest-params']), `${file} prefer-rest-params`).toBe(2)
      expect(severity(rules['prefer-spread']), `${file} prefer-spread`).toBe(2)
    }
  })

  it('根 base 预设的 .ts 同样恢复两条规则', async () => {
    const rules = await rulesFor(base, 'tooling/eslint-config/base.ts')
    expect(severity(rules['prefer-rest-params'])).toBe(2)
    expect(severity(rules['prefer-spread'])).toBe(2)
  })

  it('server 的 .ts 恢复两条规则，但类型感知规则不回流 ESLint', async () => {
    const rules = await rulesFor(nest, 'apps/server/apps/api/src/main.ts')
    expect(severity(rules['prefer-rest-params'])).toBe(2)
    expect(severity(rules['prefer-spread'])).toBe(2)
    // 这些在 oxlint.config.ts 的 apps/server/** override 里已启用；ESLint 侧必须是关闭/未配置，
    // 不能因为去重修复被重新打开（没有 project service 还会误报 requires type information）。
    const oxlintOwnedRules = [
      'ts/await-thenable',
      'ts/no-floating-promises',
      'ts/no-misused-promises',
      'ts/no-unsafe-argument',
      'ts/no-unsafe-assignment',
      'ts/no-unsafe-call',
      'ts/no-unsafe-member-access',
      'ts/no-unsafe-return',
    ]
    for (const name of oxlintOwnedRules)
      expect(severity(rules[name]) ?? 0, `${name} 不应回流 ESLint`).toBe(0)
  })

  it('oxlint 实际拥有的语法规则保持关闭，未采纳的预设规则不被意外启用', async () => {
    for (const file of [
      'apps/admin/src/main.ts',
      'apps/admin/src/App/src/App.vue',
      'apps/server/apps/api/src/main.ts',
    ]) {
      const rules = await rulesFor(file.startsWith('apps/server/') ? nest : vue, file)
      for (const name of ['no-debugger', 'no-eval', 'unicorn/prefer-set-size'])
        expect(severity(rules[name]), `${file} ${name}`).toBe(0)
      // 这两条在 antfu 原本未启用；去重修复只应移除预设 override 残留的 off，不应把它们打开。
      expect(severity(rules['ts/only-throw-error']) ?? 0, `${file} ts/only-throw-error`).toBe(0)
      expect(
        severity(rules['ts/no-floating-promises']) ?? 0,
        `${file} ts/no-floating-promises`,
      ).toBe(0)
    }
  })
})
