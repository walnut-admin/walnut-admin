/**
 * 设备 id 形态的三份 e2e 副本 ↔ server 真源的源码解析 drift 门禁（S2）。
 *
 * 真源：`apps/server/libs/const/src/app/device.ts` 的 `d1_` + 32 位小写 hex
 * （`WALNUT_DEVICE_ID_PREFIX` 与 `DEVICE_ID_PATTERN`）。
 *
 * 为什么需要：e2e 是**黑盒测试宿主**，不 import server 运行时（会把整棵 Nest 依赖图拖进
 * 单测），于是设备 id 判据在 e2e 抄了三份：
 * - `scripts/redis-gc.ts` 的 `DEVICE_ID_PATTERN`（扫描 / 删除面只认合法形态）；
 * - `lib/device-fixtures.ts` 的 `waitForRegisteredDevice` 内联正则（等待设备登记完成）；
 * - `lib/redact.ts` 的 `DEVICE_ID_VALUE`（日志脱敏，按 `\b` 边界匹配行内裸值）。
 *
 * 覆盖范围：`lib/` 与 `scripts/` 下这三份副本受本静态门禁约束；`tests/**` 里
 * `mobile/layout.spec.ts`、`risk/device.spec.ts`、`setup/stack.setup.ts`、`setup/auth.setup.ts`
 * 等处的 `d1_` 正则是**运行时使用**（断言服务端签发结果），不是独立真源副本，不在本静态门禁
 * 内 —— 写错不会在这里报，而是在 Playwright 运行时红。
 *
 * 三份都只服务 e2e、没有跨端消费者 ⇒ 不进 `@walnut/contract`（在为 e2e 私有镜像造一份
 * 判据就是第二个真源）。代价是 server 改形态时副本会静默过期：redis-gc 把合法 id 判成
 * 「跳过」、fixture 等到超时、脱敏把新形态漏进 artifact。本文件把副本与真源机械对账。
 *
 * 判据（源码解析，不 import 任何运行时）：
 * - 从真源取前缀常量与 `DEVICE_ID_PATTERN` 的正则体；
 * - 每份副本必须是 `^…$` 或 `\b…\b` 的**完整包裹**（不许裸子串匹配），flag 只允许空 / `g`；
 * - 剥掉包裹后，三份副本的正则体与真源**逐字相等**；
 * - 再用各副本的实际正则跑一组正 / 负样本，证明「同形」不只是文本相同。
 *
 * 落点：e2e 包的 vitest 面（`lib` / `scripts` 下的 `*.test.ts`；Playwright 的 `*.spec.ts`
 * 在 `tests/` 下由另一套发现规则收集），与 `server-consts.test.ts` 同层级。
 * turbo 缓存边界见 `apps/e2e/turbo.json` 的 `test.inputs`（server 真源不在本包目录下）。
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/** 向上找仓库根（vitest 的 cwd 是 apps/e2e；不依赖 package.json 的路径别名） */
function findRepoRoot(start: string): string {
  let dir = resolve(start)
  for (;;) {
    try {
      readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')
      return dir
    } catch {
      const parent = dirname(dir)
      if (parent === dir) throw new Error(`从 ${start} 向上找不到仓库根（pnpm-workspace.yaml）`)
      dir = parent
    }
  }
}

const REPO_ROOT = findRepoRoot(process.cwd())
const read = (rel: string): string => readFileSync(join(REPO_ROOT, rel), 'utf8')

/** server 真源（相对仓库根） */
export const SERVER_DEVICE_CONST_FILE = 'apps/server/libs/const/src/app/device.ts'

/**
 * e2e 侧的三份副本。`binding` 为 null 的是 `waitForRegisteredDevice` 里的内联正则
 * （没有具名绑定，按 `.test(value)` 的调用形态定位）。
 */
export const E2E_DEVICE_ID_COPIES = [
  {
    label: 'scripts/redis-gc.ts 的 DEVICE_ID_PATTERN',
    file: 'apps/e2e/scripts/redis-gc.ts',
    binding: 'DEVICE_ID_PATTERN',
  },
  {
    label: 'lib/device-fixtures.ts 的 waitForRegisteredDevice 内联正则',
    file: 'apps/e2e/lib/device-fixtures.ts',
    binding: null,
  },
  {
    label: 'lib/redact.ts 的 DEVICE_ID_VALUE',
    file: 'apps/e2e/lib/redact.ts',
    binding: 'DEVICE_ID_VALUE',
  },
] as const

export interface ParsedRegex {
  body: string
  flags: string
}

export type DeviceIdWrapper = 'anchored' | 'word-boundary' | 'none'

export interface DeviceIdForm {
  core: string
  wrapper: DeviceIdWrapper
}

/**
 * 取 `const NAME = /…/flags` 的字面量（行级匹配，注释里的代码示例不会命中）。
 *
 * 找不到 ⇒ 直接抛：静默返回空值会让 drift 门禁永远通过。
 */
export function parseBoundRegex(text: string, binding: string): ParsedRegex {
  const pattern = /^(?:export\s+)?const\s+([\w$]+)\s*=\s*\/((?:[^/\\\n]|\\.)+)\/([a-z]*)\s*$/gm

  for (const match of text.matchAll(pattern)) {
    if (match[1] === binding) {
      return { body: match[2]!, flags: match[3]! }
    }
  }
  throw new Error(`找不到 \`const ${binding} = /…/\`（副本形态变了）`)
}

/** 取 `/…/flags.test(value)` 形态的内联正则；必须恰好一处 */
export function parseInlineTestRegex(text: string): ParsedRegex {
  const matches = [...text.matchAll(/\/((?:[^/\\\n]|\\.)+)\/([a-z]*)\.test\(value\)/g)]
  if (matches.length !== 1) {
    throw new Error(
      `期望恰好一处 \`/…/.test(value)\`，实际 ${matches.length} 处（device-fixtures 形态变了）`,
    )
  }
  const match = matches[0]!
  return { body: match[1]!, flags: match[2]! }
}

/**
 * 剥掉完整包裹：`^…$`（整串匹配）或 `\b…\b`（行内裸值脱敏）。
 * 两者都不满足 ⇒ `wrapper: 'none'`，由用例判红（裸子串匹配会接受伪造串）。
 */
export function unwrapDeviceIdRegex(parsed: ParsedRegex): DeviceIdForm {
  const { body } = parsed
  if (body.startsWith('^') && body.endsWith('$')) {
    return { core: body.slice(1, -1), wrapper: 'anchored' }
  }
  if (body.startsWith('\\b') && body.endsWith('\\b')) {
    return { core: body.slice(2, -2), wrapper: 'word-boundary' }
  }
  return { core: body, wrapper: 'none' }
}

/** 副本 ↔ 真源（剥掉包裹后逐字对账；返回逐条问题，空数组 = 同形） */
export function diffDeviceIdCores(
  truthCore: string,
  copies: readonly { label: string; form: DeviceIdForm }[],
): string[] {
  return copies
    .filter((copy) => copy.form.core !== truthCore)
    .map(
      (copy) =>
        `${copy.label} 的正则体 ${JSON.stringify(copy.form.core)} ≠ 真源 ${JSON.stringify(truthCore)}`,
    )
}

/** 每次现建 RegExp：带 `g` 的实例 `.test` 会推进 lastIndex，复用会漏判 */
function matches(parsed: ParsedRegex, value: string): boolean {
  return new RegExp(parsed.body, parsed.flags).test(value)
}

const serverSource = read(SERVER_DEVICE_CONST_FILE)
const serverPrefix = /^(?:export\s+)?const\s+WALNUT_DEVICE_ID_PREFIX\s*=\s*'([^']+)'/m.exec(
  serverSource,
)?.[1]
const truthRegex = parseBoundRegex(serverSource, 'DEVICE_ID_PATTERN')
const truthForm = unwrapDeviceIdRegex(truthRegex)

const copies = E2E_DEVICE_ID_COPIES.map((copy) => {
  const source = read(copy.file)
  const parsed =
    copy.binding === null ? parseInlineTestRegex(source) : parseBoundRegex(source, copy.binding)
  return { label: copy.label, parsed, form: unwrapDeviceIdRegex(parsed) }
})

describe('设备 id 形态 drift：三份 e2e 副本 ↔ server 真源', () => {
  it('server 真源自洽：前缀常量与 DEVICE_ID_PATTERN 同源', () => {
    expect(serverPrefix).toBeDefined()
    expect(truthForm.wrapper).toBe('anchored')
    expect(truthRegex.flags).toBe('')
    // `d1_` 常量与正则体必须指向同一前缀：只改一半也算真源漂移
    expect(truthForm.core.startsWith(serverPrefix!)).toBe(true)
  })

  it('三份副本剥掉包裹后的正则体与真源逐字相等', () => {
    expect(diffDeviceIdCores(truthForm.core, copies)).toEqual([])
  })

  it('每份副本都有完整包裹；flag 只允许空或 g', () => {
    const problems = copies.flatMap(({ label, parsed, form }) => {
      const issues: string[] = []
      if (form.wrapper === 'none') {
        issues.push(`${label} 没有 ^…$ 或 \\b…\\b 包裹（裸子串匹配）`)
      }
      if (parsed.flags !== '' && parsed.flags !== 'g') {
        issues.push(`${label} 的 flag 是 ${JSON.stringify(parsed.flags)}（只允许空或 g）`)
      }
      return issues
    })
    expect(problems).toEqual([])
  })

  it('正 / 负样本：三份副本与真源对同一组值给出一致判定', () => {
    const prefix = serverPrefix!
    const valid = `${prefix}${'0123456789abcdef'.repeat(2)}`
    const invalidValues = {
      位数少一位: `${prefix}${'a'.repeat(31)}`,
      '大写 hex': `${prefix}${'A'.repeat(32)}`,
      前缀不符: `${prefix === 'd1_' ? 'd2_' : 'd1_'}${'a'.repeat(32)}`,
      '旧形态（64 hex）': 'a'.repeat(64),
      空值: '',
    }

    expect({ label: 'server', ok: matches(truthRegex, valid) }).toEqual({
      label: 'server',
      ok: true,
    })
    for (const [name, value] of Object.entries(invalidValues)) {
      expect({ label: 'server', name, ok: matches(truthRegex, value) }).toEqual({
        label: 'server',
        name,
        ok: false,
      })
    }

    for (const { label, parsed, form } of copies) {
      expect({ label, ok: matches(parsed, valid) }).toEqual({ label, ok: true })
      for (const [name, value] of Object.entries(invalidValues)) {
        expect({ label, name, ok: matches(parsed, value) }).toEqual({ label, name, ok: false })
      }
      // 包裹语义：整串匹配不接受前后缀；\b 版本接受「两侧是空白」的行内值，但不接受紧贴字母
      expect({ label, embedded: matches(parsed, `x ${valid} y`) }).toEqual({
        label,
        embedded: form.wrapper === 'word-boundary',
      })
      expect({ label, glued: matches(parsed, `x${valid}y`) }).toEqual({ label, glued: false })
    }
  })
})

describe('drift 判定的负对照（判据不是空转）', () => {
  const truthCore = 'd1_[0-9a-f]{32}'

  it('改前缀 / 改位数都会被逐条报出', () => {
    const problems = diffDeviceIdCores(truthCore, [
      { label: '前缀漂移', form: { core: 'd2_[0-9a-f]{32}', wrapper: 'anchored' } },
      { label: '位数漂移', form: { core: 'd1_[0-9a-f]{31}', wrapper: 'anchored' } },
    ])
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain('d2_')
    expect(problems[1]).toContain('{31}')
  })

  it('包裹识别：^…$ / \\b…\\b 剥掉同核，裸体不剥', () => {
    expect(unwrapDeviceIdRegex({ body: '^d1_[0-9a-f]{32}$', flags: '' })).toEqual({
      core: 'd1_[0-9a-f]{32}',
      wrapper: 'anchored',
    })
    expect(unwrapDeviceIdRegex({ body: '\\bd1_[0-9a-f]{32}\\b', flags: 'g' })).toEqual({
      core: 'd1_[0-9a-f]{32}',
      wrapper: 'word-boundary',
    })
    expect(unwrapDeviceIdRegex({ body: 'd1_[0-9a-f]{32}', flags: '' })).toEqual({
      core: 'd1_[0-9a-f]{32}',
      wrapper: 'none',
    })
  })

  it('解析器 fail loudly：绑定找不到 / 内联正则数量不是 1', () => {
    expect(() => parseBoundRegex('const OTHER = /x/\n', 'DEVICE_ID_PATTERN')).toThrow(/找不到/)
    expect(() => parseInlineTestRegex('const x = 1\n')).toThrow(/期望恰好一处/)
    expect(() => parseInlineTestRegex('/a/.test(value)\n/b/.test(value)\n')).toThrow(/实际 2 处/)
  })
})
