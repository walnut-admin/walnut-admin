/**
 * `pnpm walnut deps` 的参数解析（纯函数，不做 I/O）。
 *
 * 子命令只有三个：
 *   deps add <pkg>@<exact> --to <workspace-package|root> [--dev]
 *   deps upgrade <pkg>@<exact>
 *   deps verify
 *
 * 传参形态：`walnut` 入口把命令 id 之后的整段原样交给本模块；不自动取 latest、不接受版本范围。
 */

import { PreconditionError } from '../lib/errors.ts'
import { parsePackageSpec } from './spec.ts'

export type DepsArgs =
  | { kind: 'add'; name: string; version: string; to: string; dev: boolean }
  | { kind: 'upgrade'; name: string; version: string }
  | { kind: 'verify' }
  | { kind: 'help' }

export function usageText(): string {
  return [
    '依赖变更单一入口：',
    '  pnpm walnut deps add <pkg>@<exact-version> --to <workspace-package|root> [--dev]',
    '  pnpm walnut deps upgrade <pkg>@<exact-version>',
    '  pnpm walnut deps verify',
    '',
    '说明：',
    '  - add 经 pnpm add --save-catalog --save-exact 写入 catalog 与目标 package.json；',
    '    root 用 -w，目标 workspace 包用 --filter <name>。',
    '  - upgrade 只接受 catalog 里已有的普通精确版本；同名 override 与之相等时两处一起改。',
    '  - verify 顺序跑 deps:policy → 工作区 catalog↔lock 锁步 → syncpack:lint → dedupe:check → audit:check。',
    '  - add/upgrade 成功后自动跑 verify；年龄 / 信任策略失败会回滚本次写入；绝不自动加例外、override 或 baseline。',
  ].join('\n')
}

function parseSpecOrThrow(spec: string): { name: string; version: string } {
  const parsed = parsePackageSpec(spec)
  if (parsed === null)
    throw new PreconditionError(
      `\`${spec}\` 不是 <pkg>@<exact-version>（精确版本，例如 \`is-number@7.0.0\`）；` +
        '本入口不接受版本范围、dist-tag 或 npm: 别名。',
    )
  return parsed
}

export function parseDepsArgs(argv: readonly string[]): DepsArgs {
  const [subcommand, ...rest] = argv
  if (
    subcommand === undefined ||
    subcommand === '--help' ||
    subcommand === '-h' ||
    subcommand === 'help'
  )
    return { kind: 'help' }

  if (subcommand === 'verify') {
    if (rest.length > 0) throw new PreconditionError('`deps verify` 不接受参数。')
    return { kind: 'verify' }
  }

  if (subcommand === 'add') {
    let spec: string | undefined
    let to: string | undefined
    let dev = false
    for (let index = 0; index < rest.length; index++) {
      const arg = rest[index]!
      if (arg === '--dev') {
        dev = true
        continue
      }
      if (arg === '--to') {
        if (to !== undefined) throw new PreconditionError('`--to` 只能给一次。')
        const value = rest[index + 1]
        if (value === undefined || value === '' || value.startsWith('-'))
          throw new PreconditionError('`--to` 后面需要 `<workspace-package|root>`。')
        to = value
        index++
        continue
      }
      if (arg.startsWith('--to=')) {
        if (to !== undefined) throw new PreconditionError('`--to` 只能给一次。')
        to = arg.slice('--to='.length)
        if (to === '') throw new PreconditionError('`--to=` 后面需要 `<workspace-package|root>`。')
        continue
      }
      if (arg.startsWith('-')) throw new PreconditionError(`\`deps add\` 不认识选项 \`${arg}\`。`)
      if (spec !== undefined) throw new PreconditionError('`deps add` 一次只能加一个依赖。')
      spec = arg
    }
    if (spec === undefined)
      throw new PreconditionError(`\`deps add\` 缺少 <pkg>@<exact-version>。\n${usageText()}`)
    if (to === undefined)
      throw new PreconditionError(`\`deps add\` 缺少 \`--to <workspace-package|root>\`。`)
    return { kind: 'add', ...parseSpecOrThrow(spec), to, dev }
  }

  if (subcommand === 'upgrade') {
    if (rest.length !== 1)
      throw new PreconditionError(
        `\`deps upgrade\` 需要且只需要一个 <pkg>@<exact-version>。\n${usageText()}`,
      )
    return { kind: 'upgrade', ...parseSpecOrThrow(rest[0]!) }
  }

  throw new PreconditionError(`未知的 deps 子命令 \`${subcommand}\`。\n${usageText()}`)
}
