import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * lib 注册一致性 drift 守卫 —— 防「目录在、注册漏」。
 *
 * 背景：`apps/server` 是 Nest CLI 内部 monorepo（ADR 0007），每个内部 lib 要在**配置里
 * 各登记一次**，且这些注册点互不联动 —— 漏 paths 不会让 `tsc` 报错，只会在**运行期**炸
 * （`@walnut-server/*` 解析不到）；漏 ESLint 分层名单则让 lint 的 fail-closed 规则拦它的出边，
 * 但「有人把 lib 建在磁盘上却没进任何一层」这种反向遗漏只有本守卫能查。
 *
 * **2026-11-29 收缩（ADR 0032）**：原先的 5 个注册面（paths / nest filenames+projects /
 * swcrc paths / 三份 app include / 每 lib 的 tsconfig.lib.json）现在只剩 **2 个按 lib 登记的
 * 面**：① tsconfig paths、④ ESLint 分层名单。其余是**折叠后的结构**，不再逐 lib 枚举：
 * ② nest `filenames` 固定为 4 条（`libs` 通配）、`projects` 只剩三个组合入口；
 * ③ 三份 app tsconfig 的 include 用 `../../libs/<name>/src` 的通配形态。它们仍在本文件里做**结构
 * 断言**（通配丢了 = 该入口的 TS 程序静默缩水 / 产物少 lib），只是没有「磁盘集合 == 配置集合」
 * 那种逐项对账了。产物级的最终契约由 `infra/scripts/verify-build-assets.ts` 断言。
 *
 * 磁盘真源：`libs/<name>`（必须含 `src/index.ts`）。
 *
 * **不设守卫的面（写明理由，别再有人来「补」）**：`libs/<name>/src/index.ts`（barrel）的**内容**。
 * 理由：它没有唯一真源 —— 每个 lib 导什么由它的实现决定，而且两种形态都合法（新脚手架的占位
 * `export {}`；`libs/const` 与 `libs/types` 的 barrel 正文就是 `export {}` 加 `/// <reference types>`）。
 * 它不会静默腐烂：barrel 里每条 `export { X } from './x'` 都由 `tsc` 全量检查（三份
 * `tsconfig.app.json` 的 include 覆盖全部 libs），导错 / 导漏在编译期就红；而「注册齐全但
 * 零导出的空壳 lib」没有运行期代价，不该由注册面对账来管（死代码是 knip 的职责）。
 *
 * 纯 fs + 静态文本，零依赖装载。新增 lib 的动作就是「建目录 + 逐个注册面登记」，漏任何一处本文件红。
 */

// ─── 配置形状（只声明本文件真正读到的字段）────────────────────────────────────────

interface ITsconfigJson {
  compilerOptions: {
    paths: Record<string, string[]>
  }
}

interface INestCliJson {
  compilerOptions: {
    builder: {
      options: {
        filenames: string[]
      }
    }
  }
  projects: Record<
    string,
    {
      type: string
      root: string
      sourceRoot: string
      entryFile: string
    }
  >
}

// ─── 读取与解析工具 ───────────────────────────────────────────────────────────────

/** vitest 从 apps/server 起（`test.root: './'`），与 dto-entity.drift.spec 的 cwd 口径一致 */
function readServerFile(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), 'utf8')
}

function readJson<T>(relativePath: string): T {
  return JSON.parse(readServerFile(relativePath)) as T
}

/** 磁盘真源：libs/ 下每个含 src/index.ts 的目录名（排序后作对账基准） */
function readActualLibNames(): string[] {
  const libsRoot = resolve(process.cwd(), 'libs')
  return readdirSync(libsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => existsSync(resolve(libsRoot, name, 'src', 'index.ts')))
    .sort()
}

/** `@walnut-server/<name>` 键集合（剥掉命名空间前缀与 `/*` 子路径变体，排序后比较） */
function aliasLibNames(paths: Record<string, string[]>): string[] {
  return [
    ...new Set(
      Object.keys(paths)
        .filter((key) => key.startsWith('@walnut-server/'))
        .map((key) => key.replace(/^@walnut-server\//, '').replace(/\/\*$/, '')),
    ),
  ].sort()
}

const NEST_CLI_CONFIGS = [
  'infra/nest/dev.json',
  'infra/nest/prod.json',
  'infra/nest/stage.json',
] as const

/**
 * ② 折叠后的 filenames 契约。顺序有意义：`apps/api/src` 必须在首位 —— Nest 的 watch
 * 只盯 `filenames[0]`（`swc-compiler.js` 的 `watchFilesInSrcDir`）。
 */
const COLLAPSED_FILENAMES = ['apps/api/src', 'apps/cli/src', 'apps/worker/src', 'libs'] as const

/** ② `projects` 只剩三个组合入口（library 块已随 ADR 0032 删除） */
const APP_PROJECTS = ['api', 'cli', 'worker'] as const

/** ③ 三份 app tsconfig 的 include：入口自己的 src +（复用 api 的入口）+ libs 通配 */
const APP_INCLUDE_REQUIRED: ReadonlyArray<{ path: string; include: readonly string[] }> = [
  { path: 'apps/api/tsconfig.app.json', include: ['src/**/*', '../../libs/*/src/**/*'] },
  {
    path: 'apps/cli/tsconfig.app.json',
    include: ['src/**/*', '../../apps/api/src/**/*', '../../libs/*/src/**/*'],
  },
  {
    path: 'apps/worker/tsconfig.app.json',
    include: ['src/**/*', '../../apps/api/src/**/*', '../../libs/*/src/**/*'],
  },
]

/** ② 一份 nest json 的 filenames 问题集（空数组 = 通过） */
function collectFilenamesProblems(configPath: string, filenames: readonly string[]): string[] {
  const problems: string[] = []
  const expected = [...COLLAPSED_FILENAMES]

  if (JSON.stringify([...filenames]) !== JSON.stringify(expected)) {
    problems.push(
      `${configPath} 的 filenames 应为 [${expected.join(', ')}]，实际 [${filenames.join(', ')}]` +
        '（折叠契约：apps/api/src 必须在首位 —— watch 只盯 filenames[0]；libs 通配丢了会少产物）',
    )
  }

  return problems
}

/** ② 一份 nest json 的 projects 问题集（空数组 = 通过） */
function collectProjectProblems(configPath: string, projects: INestCliJson['projects']): string[] {
  const problems: string[] = []
  const names = Object.keys(projects).sort()

  if (JSON.stringify(names) !== JSON.stringify([...APP_PROJECTS].sort())) {
    problems.push(
      `${configPath} 的 projects 应只有 [${[...APP_PROJECTS].join(', ')}]，实际 [${names.join(', ')}]`,
    )
  }

  for (const [name, project] of Object.entries(projects)) {
    if (project.type !== 'application')
      problems.push(`${configPath} projects.${name}.type 应为 application，实际 ${project.type}`)
    if (project.root !== `apps/${name}` || project.sourceRoot !== `apps/${name}/src`)
      problems.push(`${configPath} projects.${name} 的 root/sourceRoot 应为 apps/${name}（/src）`)
  }

  return problems
}

/** ③ 一份 app tsconfig 的 include 问题集（空数组 = 通过） */
function collectAppIncludeProblems(configPath: string, include: readonly string[]): string[] {
  const expected = APP_INCLUDE_REQUIRED.find((row) => row.path === configPath)?.include ?? []
  const missing = expected.filter((entry) => !include.includes(entry))

  return missing.length > 0
    ? [`${configPath} 的 include 缺通配条目 [${missing.join(', ')}]（折叠契约）`]
    : []
}

// ─── eslint.config.ts 分层接线解析（纯文本，零装载）────────────────────────────────

/** 分层名单常量：exceptions 单独一条例外行，不并入 INFRA_LIBS（每个 lib 恰好登记一次） */
const LAYER_LIST_NAMES = [
  'INFRA_LIBS',
  'TECH_BASE_LIBS',
  'TECH_ASSEMBLE_LIBS',
  'DOMAIN_LIBS',
  'TOP_LIBS',
  'EXCEPTION_LIBS',
] as const

/**
 * 剥离 `//` 行注释与 `/* *\/` 块注释（字符串 / 模板串内部的 `//` 与 `/*` 原样保留）。
 *
 * 解析前必须先剥：守卫自己要读的 `layer(...)` 与名单在注释里也有示例文本，
 * 注释掉的旧接线不能参与对账（否则「注释里留一份旧 layer 调用」就能骗过调用数断言）。
 */
function stripComments(text: string): string {
  let stripped = ''
  let quote: string | null = null

  for (let i = 0; i < text.length; i++) {
    const char = text[i]

    if (quote !== null) {
      stripped += char
      if (char === '\\') {
        stripped += text[++i] ?? ''
        continue
      }
      if (char === quote) quote = null
      continue
    }

    if (char === "'" || char === '"' || char === '`') {
      quote = char
      stripped += char
      continue
    }

    if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      stripped += '\n'
      continue
    }

    if (char === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
      stripped += ' '
      continue
    }

    stripped += char
  }

  return stripped
}

/**
 * 读取名单字面量数组；读不到直接 fail（改名 / 计算式都不能让守卫静默失效）。
 * **跨行是允许的**：oxfmt 会把超过 printWidth 的数组拆成一行一项（`\s` 覆盖换行），
 * 布局不是语义 —— 早先那条「必须单行」的假设在接入格式化器之后会直接误红。
 */
function readLayerLists(configText: string): Record<string, string[] | undefined> {
  const text = stripComments(configText)
  const lists: Record<string, string[] | undefined> = {}
  for (const listName of LAYER_LIST_NAMES) {
    const match = new RegExp(`const ${listName} = \\[([\\s\\S]*?)\\]`).exec(text)
    if (!match) {
      expect.fail(
        `eslint.config.ts 里找不到 ${listName} 的字面量数组（改名或改成计算式都会让本守卫失效）`,
      )
    }
    const [, namesSource = ''] = match
    const names = [...namesSource.matchAll(/'([\w-]+)'/g)].map(([, name = '']) => name)
    expect(names.length, `${listName} 不能为空`).toBeGreaterThan(0)
    lists[listName] = names
  }
  return lists
}

/** 从 `(` 之后的 bodyStart 起扫描到配对的 `)`（跳过字符串字面量），返回括号内文本 */
function readParenBody(text: string, bodyStart: number): { body: string; endIndex: number } {
  let depth = 1
  let quote: string | null = null

  for (let i = bodyStart; i < text.length; i++) {
    const char = text[i]
    if (quote !== null) {
      if (char === '\\') i++
      else if (char === quote) quote = null
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      continue
    }
    if (char === '(') {
      depth++
      continue
    }
    if (char === ')') {
      depth--
      if (depth === 0) return { body: text.slice(bodyStart, i), endIndex: i }
    }
  }

  expect.fail('eslint.config.ts 的 layer(...) 调用括号不配对')
}

/** 按顶层逗号切分调用参数（括号 / 方括号 / 对象字面量与字符串内部的逗号不算） */
function splitTopLevelArgs(body: string): string[] {
  const args: string[] = []
  let depth = 0
  let quote: string | null = null
  let current = ''

  for (let i = 0; i < body.length; i++) {
    const char = body[i]
    if (quote !== null) {
      current += char
      if (char === '\\') {
        current += body[++i] ?? ''
        continue
      }
      if (char === quote) quote = null
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      current += char
      continue
    }
    if (char === '(' || char === '[' || char === '{') {
      depth++
      current += char
      continue
    }
    if (char === ')' || char === ']' || char === '}') {
      depth--
      current += char
      continue
    }
    if (char === ',' && depth === 0) {
      args.push(current.trim())
      current = ''
      continue
    }
    current += char
  }

  if (current.trim() !== '') args.push(current.trim())
  return args
}

/**
 * 剥掉后缀里的 `.filter(...)` —— 括号**配平扫描**而不是正则。
 *
 * 为什么：格式化器（oxfmt）会给单参数箭头函数补括号（`lib => …` → `(lib) => …`），
 * `\.filter\([^)]*\)` 那种写法定会断在内层 `)` 上；布局不是语义，守卫不该因格式化失效。
 */
function stripFilterSuffix(suffix: string): string {
  const at = suffix.indexOf('.filter(')
  if (at < 0) return suffix
  let depth = 0
  for (let i = at + '.filter'.length; i < suffix.length; i++) {
    if (suffix[i] === '(') depth++
    else if (suffix[i] === ')') {
      depth--
      if (depth === 0) return suffix.slice(0, at) + suffix.slice(i + 1)
    }
  }
  return suffix
}

/**
 * 展开 layer(...) 的数组参数：支持名单标识符、名字面量数组、`...NAME` 与
 * `...NAME.filter(lib => lib !== 'x')` 四种形态；其他形态 fail（不静默跳过）。
 */
function expandLibExpression(
  expression: string,
  lists: Record<string, string[] | undefined>,
): string[] {
  const trimmed = expression.trim()

  if (!trimmed.startsWith('[')) {
    const list = lists[trimmed]
    if (!list) expect.fail(`layer 接线里出现未知名单标识符：${trimmed}`)
    return [...list]
  }

  const names: string[] = []
  for (const raw of trimmed.slice(1, -1).split(',')) {
    const part = raw.trim()
    if (part === '') continue

    if (part.startsWith('...')) {
      const rest = part.slice(3)
      const identifier = /^\w+/.exec(rest)?.[0]
      if (identifier === undefined) expect.fail(`layer 接线里出现无法解析的 spread：${part}`)
      const list = lists[identifier]
      if (!list) expect.fail(`layer 接线里 spread 了未知名单：${identifier}`)

      // 只认 `...NAME` 与 `...NAME.filter(x => x !== 'lit')`；其余后缀直接 fail（不静默跳过）
      const suffix = rest.slice(identifier.length)
      const cleaned = stripFilterSuffix(suffix).trim()
      if (cleaned !== '') expect.fail(`layer 接线里出现无法解析的数组元素：${part}`)
      const excluded = /!==\s*'([\w-]+)'/.exec(suffix)?.[1]
      names.push(...list.filter((name) => name !== excluded))
      continue
    }

    const literal = /^'([\w-]+)'$/.exec(part)
    if (!literal) expect.fail(`layer 接线里出现无法解析的数组元素：${part}`)
    const [, literalName = ''] = literal
    names.push(literalName)
  }
  return names
}

interface ILayerCall {
  name: string
  libs: string[]
  banned: string[]
}

/** 从 `layer('name', libs, banned, label)` 调用里提取前三个参数 */
function parseLayerCall(args: string[], lists: Record<string, string[] | undefined>): ILayerCall {
  if (args.length !== 4)
    expect.fail(`layer(...) 调用应有 4 个参数，实际 ${args.length} 个：${args.join(', ')}`)

  const [nameArg = '', libsArg = '', bannedArg = ''] = args
  const name = /^'([\w-]+)'$/.exec(nameArg)
  if (!name) expect.fail(`layer(...) 的第一个参数应是字符串字面量：${nameArg}`)
  const [, layerName = ''] = name

  return {
    name: layerName,
    libs: expandLibExpression(libsArg, lists),
    banned: expandLibExpression(bannedArg, lists),
  }
}

/** 从 eslint.config.ts 文本提取全部 `layer('name', libs, banned, label)` 调用（注释不参与） */
function readLayerCalls(
  configText: string,
  lists: Record<string, string[] | undefined>,
): ILayerCall[] {
  const text = stripComments(configText)
  const calls: ILayerCall[] = []
  const needle = 'layer('
  let from = 0

  for (;;) {
    const index = text.indexOf(needle, from)
    if (index < 0) break

    const bodyStart = index + needle.length
    from = bodyStart
    // 跳过函数定义 `function layer(name: ...)` 等非调用形态：调用第一参数必须是名字面量
    if (!/^\s*'/.test(text.slice(bodyStart))) continue

    const { body, endIndex } = readParenBody(text, bodyStart)
    calls.push(parseLayerCall(splitTopLevelArgs(body), lists))
    from = endIndex + 1
  }

  return calls
}

/** 定位指定 layer 调用的括号位置与参数（用于篡改自测；找不到返回 null） */
function findLayerCall(
  configText: string,
  layerName: string,
): { bodyStart: number; endIndex: number; args: string[] } | null {
  const text = stripComments(configText)
  // `\s*` 覆盖格式化器把 `layer(\n  'name', …)` 拆行的情况：参数间的空白与换行不是语义
  const match = new RegExp(`layer\\(\\s*'${layerName}'`).exec(text)
  if (!match) return null

  const bodyStart = match.index + 'layer('.length
  const { body, endIndex } = readParenBody(text, bodyStart)
  return { bodyStart, endIndex, args: splitTopLevelArgs(body) }
}

/** 从 start 起读到顶层的 `,` 或闭 `}`（跳过字符串 / 模板串内的符号），返回表达式文本 */
function readExpressionUntilTopLevelComma(text: string, start: number): string {
  let depth = 0
  let quote: string | null = null

  for (let i = start; i < text.length; i++) {
    const char = text[i]

    if (quote !== null) {
      if (char === '\\') {
        i++
        continue
      }
      if (char === quote) quote = null
      continue
    }

    if (char === "'" || char === '"' || char === '`') {
      quote = char
      continue
    }

    if (char === '(' || char === '[' || char === '{') {
      depth++
      continue
    }

    if (char === ')' || char === ']') {
      depth--
      continue
    }

    if (char === '}') {
      if (depth === 0) return text.slice(start, i).trim()
      depth--
      continue
    }

    if (char === ',' && depth === 0) return text.slice(start, i).trim()
  }

  expect.fail('layer() 函数体的 files 表达式没有在顶层逗号 / 闭花括号处结束')
}

/**
 * `layer()` 函数体的 `files:` 派生式 —— 防函数体被改坏：每个 layer 的 files 必须覆盖
 * `libs/<lib>/**` 下的全部 `.ts`，派生式一旦被改窄（漏 lib / 换扩展名 / 固定成单 lib），
 * 分层规则覆盖的 lib 集合就会静默缩水。
 */
function readLayerHelperFilesExpression(configText: string): string {
  const text = stripComments(configText)
  const helperStart = text.indexOf('function layer(')
  if (helperStart < 0) expect.fail('eslint.config.ts 里找不到 layer() 函数定义')
  const filesIndex = text.indexOf('files:', helperStart)
  if (filesIndex < 0) expect.fail('layer() 函数体里找不到 files: 派生式')
  return readExpressionUntilTopLevelComma(text, filesIndex + 'files:'.length)
}

/**
 * 从 `libs.map(lib => \`...\`)` 派生式解出 glob 模板；形状不符直接 fail（不静默跳过）。
 *
 * 参数两侧的括号**可省可带**：格式化器会把单参数箭头函数写成 `(lib) =>`，两者语义相同。
 */
function readFilesTemplate(filesExpression: string): string {
  const match = /^libs\.map\(\(?lib\)? => `([^`]*)`\)$/.exec(filesExpression.replace(/\s+/g, ' '))
  if (!match) {
    expect.fail(
      `layer() 函数体的 files 派生式应是 libs.map(lib => \`...\`)，实际：${filesExpression}`,
    )
  }
  const [, template = ''] = match
  return template
}

/** 把指定 layer 的第三参数（banned）改写成字面量数组 —— 供「注入篡改必红」自测 */
function rewriteLayerBanned(
  configText: string,
  layerName: string,
  banned: readonly string[],
): string {
  const text = stripComments(configText)
  const call = findLayerCall(text, layerName)
  if (!call) expect.fail(`找不到 layer('${layerName}', ...) 调用`)
  if (call.args.length !== 4)
    expect.fail(`layer('${layerName}', ...) 应有 4 个参数，实际 ${call.args.length} 个`)

  const literal = `[${banned.map((name) => `'${name}'`).join(', ')}]`
  const rewrittenArgs = call.args.map((arg, index) => (index === 2 ? literal : arg))
  return `${text.slice(0, call.bodyStart)}${rewrittenArgs.join(', ')}${text.slice(call.endIndex)}`
}

/**
 * 分层矩阵（按名字序硬编码）：eslint.config.ts 是接线真源，本矩阵是「按 ADR 0022 应该长什么样」
 * 的独立表述。新增 lib 时两边都要改，忘了改哪边本守卫都会红。
 */
const LAYER_MATRIX = [
  { name: 'infra', libs: ['config', 'const', 'db', 'decorators', 'pipes', 'types', 'utils'] },
  // F-14 / Q8a：技术层拆「设施 / 装配内核」两条 —— rank 上 base 低于 assemble，
  // 允许边只有 assemble → base 单向（ip 不得引 crud/list 等内核 lib）。
  // oxfmt-ignore：**必须保持单行** —— scaffold 的 insertMatrixRow 按
  // `{ name: 'x', libs: [` … `] }` 的文本形态插行，换行会让 `pnpm walnut scaffold:lib` 失效。
  // oxfmt-ignore
  { name: 'tech-base', libs: ['als', 'blpath', 'cookie', 'crypto', 'lock', 'queue', 'sse', 'cache', 'throttle', 'mailer', 'sms', 'rsa', 'ip'] },
  { name: 'tech-assemble', libs: ['repository', 'list', 'crud', 'scope-resolver', 'token'] },
  { name: 'identity', libs: ['identity'] },
  { name: 'system', libs: ['system'] },
  { name: 'auth', libs: ['auth'] },
  { name: 'security', libs: ['security'] },
  { name: 'guards', libs: ['guards'] },
  { name: 'app-domain', libs: ['app-domain'] },
] as const

/** exceptions 与 infra 同 rank，唯一例外是允许 blpath（异常过滤器需要 skip 名单）。 */
const EXCEPTION_LAYER = {
  name: 'infra-exceptions',
  rank: 0,
  libs: ['exceptions'],
  allowedExtra: ['blpath'],
} as const

/** `layer()` 函数体的 files 派生式应生成的 glob 模板（模板变量名固定为 `lib`） */
const EXPECTED_FILES_TEMPLATE = `libs/\${lib}/**/*.ts`

/**
 * 接线对账的纯函数形态（空数组 = 通过）：调用数 / files 派生式 / lib 归属 / banned 集合
 * 全部按 LAYER_MATRIX 校验。抽成函数是为了「注入篡改必红」自测能跑同一套判定 ——
 * 篡改过的文本必须让本函数返回问题，而不是静默通过。
 */
function collectWiringProblems(configText: string): string[] {
  const lists = readLayerLists(configText)
  const calls = readLayerCalls(configText, lists)
  const problems: string[] = []

  // a) layer(...) 调用数固定为 9 层 + infra-exceptions 例外行（注释里的示例文本已被剥掉）
  if (calls.length !== 10)
    problems.push(`layer(...) 调用数应为 10（9 层 + infra-exceptions），实际 ${calls.length}`)

  // b) 每层 files ≡ 该层每个 lib 的 `libs/<lib>/**` 全部 `.ts`：layer() 函数体的派生式被改窄时这里红
  const filesTemplate = readFilesTemplate(readLayerHelperFilesExpression(configText))
  if (filesTemplate !== EXPECTED_FILES_TEMPLATE)
    problems.push(
      `layer() 函数体的 files 模板 [${filesTemplate}] 应为 [${EXPECTED_FILES_TEMPLATE}]`,
    )
  for (const call of calls) {
    const files = call.libs.map((lib) => filesTemplate.replace(/\$\{lib\}/g, lib))
    const expected = call.libs.map((lib) => `libs/${lib}/**/*.ts`)
    if (JSON.stringify(files) !== JSON.stringify(expected))
      problems.push(`layer ${call.name} 的 files [${files.join(', ')}] ≠ libs/<lib>/**/*.ts 全集`)
  }

  // c) layer 调用顺序与矩阵（名字序）一致；exceptions 是唯一的精确例外行
  const nonExceptionCalls = calls.filter((call) => call.name !== EXCEPTION_LAYER.name)
  const actualLayerNames = nonExceptionCalls.map((call) => call.name)
  if (JSON.stringify(actualLayerNames) !== JSON.stringify(LAYER_MATRIX.map((row) => row.name)))
    problems.push(
      `layer 调用顺序 [${actualLayerNames.join(', ')}] ≠ 矩阵 [${LAYER_MATRIX.map((row) => row.name).join(', ')}]`,
    )

  // fail-closed 的 libsBoundaryConfig 不是 layer(...) 形态，不在本对账内；每个 lib 必须恰好登记一次
  const layerLibs = calls.flatMap((call) => call.libs)
  const duplicateLibs = layerLibs.filter((name, index) => layerLibs.indexOf(name) !== index)
  if (duplicateLibs.length > 0)
    problems.push(
      `同一 lib 出现在多个 layer 的 libs 数组：${[...new Set(duplicateLibs)].join(', ')}`,
    )

  const matrixLibs = [...LAYER_MATRIX.flatMap((row) => row.libs), ...EXCEPTION_LAYER.libs].sort()
  if (JSON.stringify([...new Set(layerLibs)].sort()) !== JSON.stringify(matrixLibs))
    problems.push(
      `layer libs 并集 [${[...new Set(layerLibs)].sort().join(', ')}] ≠ 矩阵 [${matrixLibs.join(', ')}]`,
    )

  // 每层的 libs ≡ 矩阵对应行；exceptions 行单独对账
  for (const row of LAYER_MATRIX) {
    const call = calls.find((item) => item.name === row.name)
    if (!call) {
      problems.push(`找不到 layer('${row.name}', ...) 调用`)
      continue
    }
    if (JSON.stringify([...call.libs].sort()) !== JSON.stringify([...row.libs].sort()))
      problems.push(
        `layer ${row.name} 的 libs [${call.libs.join(', ')}] ≠ 矩阵 [${row.libs.join(', ')}]`,
      )
  }
  const exceptionCall = calls.find((call) => call.name === EXCEPTION_LAYER.name)
  if (!exceptionCall) {
    problems.push(`找不到 layer('${EXCEPTION_LAYER.name}', ...) 调用`)
  } else if (
    JSON.stringify([...exceptionCall.libs].sort()) !==
    JSON.stringify([...EXCEPTION_LAYER.libs].sort())
  ) {
    problems.push(
      `layer ${EXCEPTION_LAYER.name} 的 libs [${exceptionCall.libs.join(', ')}] ≠ 矩阵 [${EXCEPTION_LAYER.libs.join(', ')}]`,
    )
  }

  // d) 每层 banned ≡ rank(target) > rank(source) 的全部 lib（exceptions 例外行再减 allowedExtra）
  const rankOf = (name: string): number =>
    name === EXCEPTION_LAYER.name
      ? EXCEPTION_LAYER.rank
      : LAYER_MATRIX.findIndex((row) => row.name === name)

  for (const call of calls) {
    const rank = rankOf(call.name)
    if (rank < 0) {
      problems.push(`未知 layer：${call.name}`)
      continue
    }

    const expected = [
      ...new Set(
        LAYER_MATRIX.slice(rank + 1)
          .flatMap((row) => row.libs)
          .filter(
            (lib) =>
              !(
                call.name === EXCEPTION_LAYER.name &&
                (EXCEPTION_LAYER.allowedExtra as readonly string[]).includes(lib)
              ),
          ),
      ),
    ].sort()
    const actual = [...call.banned].sort()

    if (new Set(call.banned).size !== call.banned.length)
      problems.push(`layer ${call.name} 的 banned 有重复项：[${call.banned.join(', ')}]`)
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      problems.push(
        `layer ${call.name} 的 banned [${actual.join(', ')}] ≠ 矩阵推导 [${expected.join(', ')}]`,
      )
  }

  return problems
}

// ─── 用例 ────────────────────────────────────────────────────────────────────────

describe('lib 注册一致性 drift 守卫（libs 目录 ↔ 各注册面，纯 fs，零装载）', () => {
  const actualLibs = readActualLibNames()

  it('磁盘真源非空（libs/ 目录没了或全部漏建 index.ts 时，本守卫必须失效报警而不是静默通过）', () => {
    expect(actualLibs.length).toBeGreaterThan(0)
  })

  it('① tsconfig.json paths ≡ 磁盘 libs（键集合 + 值指向 libs/<name>/src）', () => {
    const tsconfig = readJson<ITsconfigJson>('tsconfig.json')
    const paths = tsconfig.compilerOptions.paths
    expect(aliasLibNames(paths)).toEqual(actualLibs)

    // 键集合相等挡不住「键对了、值指错」（例如复制粘贴后值仍指向别的 lib）：
    // 逐个别名断言值恰好是它自己的源码目录，`/*` 变体同理。
    const problems: string[] = []
    for (const name of actualLibs) {
      const rootAlias = `@walnut-server/${name}`
      const subAlias = `@walnut-server/${name}/*`
      const rootTargets = paths[rootAlias]
      const subTargets = paths[subAlias]

      if (JSON.stringify(rootTargets) !== JSON.stringify([`./libs/${name}/src`]))
        problems.push(
          `${rootAlias} 应指向 [./libs/${name}/src]，实际 ${JSON.stringify(rootTargets)}`,
        )
      if (JSON.stringify(subTargets) !== JSON.stringify([`./libs/${name}/src/*`]))
        problems.push(
          `${subAlias} 应指向 [./libs/${name}/src/*]，实际 ${JSON.stringify(subTargets)}`,
        )
    }

    expect(problems).toEqual([])
  })

  it('② 三份 nest json 的 filenames 是折叠通配形态，projects 只剩三个组合入口', () => {
    const problems: string[] = []

    for (const configPath of NEST_CLI_CONFIGS) {
      const config = readJson<INestCliJson>(configPath)
      problems.push(
        ...collectFilenamesProblems(configPath, config.compilerOptions.builder.options.filenames),
      )
      problems.push(...collectProjectProblems(configPath, config.projects))
    }

    expect(problems).toEqual([])
  })

  it('② 自测：filenames 去掉 libs / projects 少一个入口都必须报红（证明结构对账非空转）', () => {
    const config = readJson<INestCliJson>('infra/nest/dev.json')
    const withoutLibs = config.compilerOptions.builder.options.filenames.filter(
      (entry) => entry !== 'libs',
    )
    expect(withoutLibs.length).toBe(config.compilerOptions.builder.options.filenames.length - 1)
    expect(collectFilenamesProblems('infra/nest/dev.json', withoutLibs)).not.toEqual([])

    const rest = { ...config.projects }
    delete rest.worker
    expect(Object.keys(rest)).toEqual(['api', 'cli'])
    expect(collectProjectProblems('infra/nest/dev.json', rest)).not.toEqual([])
  })

  it('③ 三份 app tsconfig 的 include 保留折叠通配（入口自己的 src + libs 通配）', () => {
    const problems: string[] = []
    for (const { path } of APP_INCLUDE_REQUIRED) {
      const config = readJson<{ include: string[] }>(path)
      problems.push(...collectAppIncludeProblems(path, config.include))
    }
    expect(problems).toEqual([])
  })

  it('③ 自测：删掉 libs 通配后必须报红（该入口的 TS 程序会静默缩水）', () => {
    const config = readJson<{ include: string[] }>('apps/cli/tsconfig.app.json')
    const dropped = config.include.filter((entry) => entry !== '../../libs/*/src/**/*')
    expect(dropped.length).toBe(config.include.length - 1)
    expect(collectAppIncludeProblems('apps/cli/tsconfig.app.json', dropped)).not.toEqual([])
  })

  it('④ eslint.config.ts 的分层名单（含 exceptions 例外行）并集 ≡ 磁盘 libs，且无重复', () => {
    const configText = readServerFile('eslint.config.ts')
    const lists = readLayerLists(configText)

    const collected = Object.values(lists).flat()
    const duplicates = collected.filter((name, index) => collected.indexOf(name) !== index)
    expect(duplicates, '同一 lib 被登记进多个分层（或同一层里重复）').toEqual([])
    expect(
      [...new Set(collected)].sort((a, b) => (a ?? '').localeCompare(b ?? '')),
      'eslint 分层名单并集',
    ).toEqual(actualLibs)
  })

  it('④ 接线对账：layer(...) 调用数 = 10，lib 归属 / banned 集合 / files 派生式 ≡ 分层矩阵', () => {
    const configText = readServerFile('eslint.config.ts')
    const calls = readLayerCalls(configText, readLayerLists(configText))
    expect(
      calls.length,
      'layer(...) 调用数（9 层 + infra-exceptions 例外行；注释里的示例不算）',
    ).toBe(10)
    expect(collectWiringProblems(configText)).toEqual([])
  })

  it('④ 接线对账自测：把 tech-base 层 banned 删一项后必须报红（证明对账不是空转）', () => {
    const configText = readServerFile('eslint.config.ts')
    const calls = readLayerCalls(configText, readLayerLists(configText))
    const techBaseCall = calls.find((call) => call.name === 'tech-base')
    if (!techBaseCall) expect.fail('找不到 tech-base 层')
    expect(techBaseCall.banned.length).toBeGreaterThan(1)

    // 篡改文本：banned 从「名单 spread」变成缺一项的字面量数组 —— 判定必须发现 banned ≠ 矩阵推导
    const tamperedText = rewriteLayerBanned(configText, 'tech-base', techBaseCall.banned.slice(1))
    const problems = collectWiringProblems(tamperedText)
    expect(
      problems.some((problem) => problem.includes('tech-base') && problem.includes('banned')),
    ).toBe(true)
  })
})
