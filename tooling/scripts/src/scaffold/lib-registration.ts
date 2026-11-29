/**
 * 「新增一个后端内部 lib」的**注册面**：一条命令改完 2 处配置（根 paths 2 键 + ESLint 分层名单）
 * 与 1 处守卫矩阵，并建 1 个新 barrel。
 *
 * ## 为什么需要它
 *
 * `apps/server` 是 Nest CLI 内部 monorepo（ADR 0007）：lib 不是 workspace 包，靠 tsconfig
 * `paths` + ESLint 分层名单登记。漏一处不会让 `tsc` 报错：漏 paths → 构建产物里别名原样残留
 * （启动时 MODULE_NOT_FOUND）；漏分层名单 → lint 的 fail-closed 配置会拦它的出边，但「建了
 * lib 却没进任何层」这种反向遗漏只有 drift 守卫能查。守门人是
 * `apps/server/apps/api/test/architecture/lib-registration.drift.spec.ts`，但它只**报红**、
 * 不替你改 —— 手写一遍的成本是三份文本的缩进与插入位置全靠手抄。
 *
 * ## 它改哪几个面
 *
 * | 面 | 文件 | 增量 |
 * |----|------|------|
 * | ① tsconfig paths | `apps/server/tsconfig.json` | +6 行（`@walnut-server/<x>` 与 `/*` 两个键） |
 * | ② eslint 分层名单 | `apps/server/eslint.config.ts` | +1 行（改一行数组；单成员层连 `layer(...)` 字面量一起改） |
 * | ③ 分层矩阵 | drift spec 里的 `LAYER_MATRIX` | +1 行（改一行数组） |
 * | ④ 新文件 | `libs/<x>/src/index.ts` | 1 个新文件（barrel） |
 *
 * ③ 是守卫的**独立表述**（不是配置）：只改 ② 不改 ③ 会立刻红（`layer libs 并集 ≠ 矩阵`），
 * 所以本工具把 ③ 也一起改 —— 它是注册面的一部分，只是恰好写在一个 `.spec.ts` 里。
 *
 * ## 2026-11-29 收缩（ADR 0032）
 *
 * 原先还有 4 个面：三份 `infra/nest/*.json` 的 filenames / library projects、三份
 * `infra/swc/*.swcrc` 的 paths、三份 `apps/<app>/tsconfig.app.json` 的 include、以及每个 lib 的
 * `tsconfig.lib.json`。Nest CLI 12 已把 tsconfig paths 自动注入 SWC（`swc-defaults.js`），
 * filenames 折叠成 4 条（`libs` 通配），app include 折叠成通配，32 份零消费者的 lib tsconfig
 * 与 library project 块全部删除 —— 这些面**不再存在**，本工具也不再改它们。
 * 产物级契约由 `infra/scripts/verify-build-assets.ts` 断言（别名改写 / lib index / 入口）。
 *
 * ## 幂等
 *
 * 每个变换都是「已经有了就原样返回」。**连跑两次的 git diff 必须为空** —— 这是验收判据，不是
 * 附加项：一个不能重复执行的脚手架，第二次就会把配置写坏。
 *
 * ## 哪几层拒绝自动登记（fail-closed，不猜）
 *
 * `identity` / `system` / `auth` / `security` 四个域层**拒绝**：它们的 `layer(...)` 接线用的是
 * `...DOMAIN_LIBS.filter(lib => lib !== 'identity')` 这种「单成员层」写法，往层里塞第二个 lib 会让
 * rank 推导出的 banned 集合与接线对不上（drift spec 会红，但红的位置离原因很远）。这几层要手工加，
 * 并在评审里说明为什么该域需要第二个 lib。
 *
 * 另外：本文件**刻意不用模板串**（一律 indexOf + 字符串拼接）。它的编辑对象是 JSON / TS 源码，
 * 锚点必须逐字符可控；字符串拼接也让"插入的到底是什么"在 diff 里看得见。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/** 一个待写的文件：`before === null` 表示新建 */
export interface ScaffoldFile {
  /** 相对仓库根 */
  path: string
  before: string | null
  after: string
}

/** 可自动登记的层。键就是 `--layer` 的取值 */
export const SCAFFOLD_LAYERS = {
  infra: { list: 'INFRA_LIBS', literal: null },
  'tech-base': { list: 'TECH_BASE_LIBS', literal: null },
  'tech-assemble': { list: 'TECH_ASSEMBLE_LIBS', literal: null },
  guards: { list: 'TOP_LIBS', literal: 'guards' },
  'app-domain': { list: 'TOP_LIBS', literal: 'app-domain' },
} as const

export type ScaffoldLayer = keyof typeof SCAFFOLD_LAYERS

/** 拒绝自动登记的四层（理由见文件头「哪几层拒绝自动登记」） */
export const REFUSED_LAYERS = ['identity', 'system', 'auth', 'security'] as const

export const LAYER_CHOICES = Object.keys(SCAFFOLD_LAYERS).join(' | ')

const NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

export function assertLibName(name: string): void {
  if (!NAME_PATTERN.test(name))
    throw new Error(
      `lib 名 ${name} 不是小写 kebab-case（例：scope-resolver）。drift 守卫按 [\\w-]+ 解析别名，其它字符会被静默忽略`,
    )
}

/** 从 openAt 处的 `[` / `{` 找到配对的闭合符号下标（跳过字符串字面量） */
function closeBracketAfter(text: string, openAt: number): number {
  const open = text[openAt]
  const close = open === '[' ? ']' : '}'
  let depth = 0
  let quote: string | null = null
  for (let i = openAt; i < text.length; i++) {
    const char = text[i]
    if (quote !== null) {
      if (char === '\\') i++
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === open) {
      depth++
    } else if (char === close && --depth === 0) {
      return i
    }
  }
  throw new Error(`从下标 ${openAt} 起找不到配对的 ${close}`)
}

/** 某下标所在行的行首缩进 */
function indentAt(text: string, index: number): string {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1
  let end = lineStart
  while (text[end] === ' ' || text[end] === '\t') end++
  return text.slice(lineStart, end)
}

/** 找 needle 的第 n 次（从 0 起）出现；找不到返回 -1 */
function indexOfNth(text: string, needle: string, from: number): number {
  return text.indexOf(needle, from)
}

/** 找 needle 的**最后**一次出现（from 省略 = 全串）；找不到返回 -1 */
function lastIndexOfFrom(text: string, needle: string, from?: number): number {
  return from === undefined ? text.lastIndexOf(needle) : text.lastIndexOf(needle, from)
}

/**
 * 在 anchorEnd（某个值的最后一个字符之后）插入若干**完整条目文本**。
 *
 * 逗号由锚点现状决定：锚点后面已经有逗号 ⇒ 新条目不是最后一个 ⇒ 新条目补尾逗号；
 * 没有逗号 ⇒ 锚点是最后一个 ⇒ 给锚点补逗号、新条目不补。
 */
function insertJsonEntries(
  text: string,
  anchorEnd: number,
  entries: readonly string[],
  eol: string,
): string {
  const rest = text.slice(anchorEnd)
  let spaces = 0
  while (rest[spaces] === ' ' || rest[spaces] === '\t') spaces++
  const hasComma = rest[spaces] === ','
  const block = entries.join(`,${eol}`) + (hasComma ? ',' : '')
  if (hasComma) {
    const at = anchorEnd + spaces + 1
    return text.slice(0, at) + eol + block + text.slice(at)
  }
  return `${text.slice(0, anchorEnd)},${eol}${block}${text.slice(anchorEnd)}`
}

function detectEol(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

/** ① apps/server/tsconfig.json 的 compilerOptions.paths（两个键：根 + 子路径） */
export function insertTsconfigPaths(text: string, name: string, eol = '\n'): string {
  const alias = `"` + `@walnut-server/${name}"`
  if (text.includes(alias)) return text

  const anchorKey = lastIndexOfFrom(text, '/*": [')
  if (anchorKey < 0)
    throw new Error(
      'tsconfig.json 里找不到任何 @walnut-server/<lib>/* 别名锚点（找不到锚点就不能安全插入）',
    )

  const keyAt = text.lastIndexOf('"@walnut-server/', anchorKey)
  const openAt = indexOfNth(text, '[', keyAt)
  const closeAt = closeBracketAfter(text, openAt)
  const indent = indentAt(text, keyAt)
  const inner = `${indent}  `

  return insertJsonEntries(
    text,
    closeAt + 1,
    [
      `${indent}"@walnut-server/${name}": [${eol}${inner}"./libs/${name}/src"${eol}${indent}]`,
      `${indent}"@walnut-server/${name}/*": [${eol}${inner}"./libs/${name}/src/*"${eol}${indent}]`,
    ],
    eol,
  )
}

/** ② eslint.config.ts 的分层名单（单行字面量数组 —— drift 守卫按单行正则读，别改成跨行） */
export function insertLayerList(text: string, listName: string, name: string): string {
  const head = `const ${listName} = [`
  const at = indexOfNth(text, head, 0)
  if (at < 0) throw new Error(`eslint.config.ts 里找不到 ${listName} 的单行字面量数组`)
  const bodyStart = at + head.length
  const bodyEnd = indexOfNth(text, ']', bodyStart)
  if (bodyEnd < 0) throw new Error(`${listName} 的数组没有闭合方括号`)
  const body = text.slice(bodyStart, bodyEnd)
  if (body.includes(`'${name}'`)) return text
  const separator = body.trimEnd() === '' ? '' : ', '
  return `${text.slice(0, bodyStart) + body + separator}'${name}'${text.slice(bodyEnd)}`
}

/** ②b 单成员层的 layer('x', ['x'], ...) 接线（只有 guards / app-domain 走这条） */
export function insertLayerLiteral(text: string, layer: string, name: string): string {
  const head = `layer('${layer}', [`
  const at = indexOfNth(text, head, 0)
  if (at < 0) throw new Error(`eslint.config.ts 里找不到 ${head}]) 的调用`)
  const bodyStart = at + head.length
  const bodyEnd = indexOfNth(text, ']', bodyStart)
  const body = text.slice(bodyStart, bodyEnd)
  if (body.includes(`'${name}'`)) return text
  return `${text.slice(0, bodyStart) + body}, ` + `'${name}'${text.slice(bodyEnd)}`
}

/** ③ drift spec 的 LAYER_MATRIX 行（按 ADR 0022 应该长什么样的独立表述） */
export function insertMatrixRow(text: string, layer: string, name: string): string {
  const head = `{ name: '${layer}', libs: [`
  const at = indexOfNth(text, head, 0)
  if (at < 0) throw new Error(`drift spec 的 LAYER_MATRIX 里找不到层 ${layer}`)
  const bodyStart = at + head.length
  const bodyEnd = indexOfNth(text, '] }', bodyStart)
  if (bodyEnd < 0) throw new Error(`LAYER_MATRIX 里层 ${layer} 的 libs 数组没有以 ] } 收尾`)
  const body = text.slice(bodyStart, bodyEnd)
  if (body.includes(`'${name}'`)) return text
  return `${text.slice(0, bodyStart) + body}, ` + `'${name}'${text.slice(bodyEnd)}`
}

/** ④ 新 lib 的 src/index.ts（barrel；drift 守卫以它作为「lib 存在」的判据） */
export function renderBarrel(name: string): string {
  return [
    '/**',
    ` * ${name} —— 新建 lib 的 barrel（由 pnpm walnut scaffold:lib 生成）。`,
    ' *',
    ' * 这里只做聚合：真实现放同级目录，具名导出后从本文件转出。',
    ' * 增删注册面之后跑一遍 drift 守卫（下面这个 spec 就是它）：',
    ' *   apps/server/apps/api/test/architecture/lib-registration.drift.spec.ts',
    ' */',
    'export {}',
    '',
  ].join('\n')
}

export const SERVER_TSCONFIG = 'apps/server/tsconfig.json'
export const SERVER_ESLINT = 'apps/server/eslint.config.ts'
export const DRIFT_SPEC = 'apps/server/apps/api/test/architecture/lib-registration.drift.spec.ts'

/** 把全部注册面算成一份「待写清单」（纯函数：不写盘，便于单测与预览） */
export function planScaffold(root: string, name: string, layer: ScaffoldLayer): ScaffoldFile[] {
  assertLibName(name)

  const read = (relative: string): string => readFileSync(path.join(root, relative), 'utf8')
  const map = (relative: string, transform: (before: string) => string): ScaffoldFile => {
    const before = read(relative)
    return { path: relative, after: transform(before), before }
  }

  const spec = SCAFFOLD_LAYERS[layer]
  const files: ScaffoldFile[] = [
    map(SERVER_TSCONFIG, (text) => insertTsconfigPaths(text, name, detectEol(text))),
    map(SERVER_ESLINT, (text) => {
      const withList = insertLayerList(text, spec.list, name)
      return spec.literal === null ? withList : insertLayerLiteral(withList, spec.literal, name)
    }),
    map(DRIFT_SPEC, (text) => insertMatrixRow(text, layer, name)),
  ]

  const barrel = `apps/server/libs/${name}/src/index.ts`
  files.push({
    path: barrel,
    before: existsSync(path.join(root, barrel)) ? read(barrel) : null,
    after: renderBarrel(name),
  })

  return files
}

/** 把待写清单落盘，返回真正发生变化的文件（幂等：第二次调用返回空数组） */
export function applyScaffold(root: string, files: readonly ScaffoldFile[]): ScaffoldFile[] {
  const changed = files.filter((file) => file.before !== file.after)
  for (const file of changed) {
    const absolute = path.join(root, file.path)
    mkdirSync(path.dirname(absolute), { recursive: true })
    writeFileSync(absolute, file.after, 'utf8')
  }
  return changed
}
