/**
 * `pnpm-workspace.yaml` 的 `catalog:` `pnpm-lock.yaml` 的锁步体检。
 *
 * ## 它防的是哪一种失败
 *
 * 「升级一个依赖」在本仓的正常动作是**改 `pnpm-workspace.yaml` 里 catalog 的一行**
 * （`catalogMode: strict` 下这是唯一的入口）。若只提交了 catalog 那一行、**没带上锁文件的更新**：
 * 本地一切正常，CI 却死在 `pnpm install --frozen-lockfile`，而且 pnpm 的报错**不会告诉你是哪一条**
 * （它只说 lockfile 不是最新的）。
 *
 * ## 为什么必须比 **HEAD 里那一对**，而不是工作区
 *
 * 这是本门禁最容易做错、也最容易做成「恒关」的地方。实测（2026-09-23）：
 * **pnpm 12 默认会在跑任何脚本之前自动 install**（`verifyDepsBeforeRun` 未设置时的默认行为）。
 * 于是：
 *
 * | 调用路径 | 能看到不一致吗 |
 * |---|---|
 * | `pnpm lint:lockfile`（prepush / CI / 发版电池走的都是这条） | **看不到** —— pnpm 先把锁文件改对了才轮到门禁 |
 * | `node bin/check-catalog-lockstep.ts`（绕过 pnpm） | 看得到 |
 *
 * 也就是说：只看工作区的话，这段门禁**永远绿**，属于「恒关的门禁 = 没有门禁」。
 * 而 `git show HEAD:…` 拿到的是**即将被 CI 检出的那一对**，与 pnpm 的自动 install 无关
 * —— 这才是 CI 真正会炸的那个组合。
 *
 * ## 为什么只比 `catalogs:` 段，不去解析 importers
 *
 * pnpm 12 的锁文件是**两段式 YAML**：第一段是根桩（`importers` 里只有 `.`），真正的数据在第二段
 * （本仓 `catalogs:` 在 165 行、第二段 `importers:` 在 897 行）。而第二段的
 * `catalogs.default.<包名>` 里 pnpm 自己记了 `specifier`（= 声明值）与 `version`（= 解析值）
 * —— 拿它跟 `pnpm-workspace.yaml` 一比就是答案，不必啃 1 MB 的 `importers`。实测 16ms。
 *
 * ## 被同名 `overrides` 覆盖的 catalog 条目
 *
 * pnpm 12 对「catalog 里有、顶层 `overrides:` 里也有同名条目」的依赖**不写锁文件的 `catalogs:` 段**
 * （覆盖值只记在 `overrides:` 段）。2026-11-28 的 `typescript`（TNB 转正，fc786d47）就是这个形态：
 * catalog 声明 243 条，锁文件 `catalogs:` 只有 242 条，旧判据因此误报「锁文件里没有」。
 * 修法（方案 a）：声明条目若在锁文件 `overrides:` 段有同名条目，视为**已锁定**，拿 `overrides:`
 * 的值参与比对 —— 覆盖值同样是「锁文件对这条依赖的解析结果」，catalog 改了而锁文件没跟上时照样红。
 * 判据的其余部分（未锁定、版本不一致、多余锁定）原样保留，**不弱化门禁**。
 *
 * ## scoped `overrides`（`pkg@range` selector）
 *
 * pnpm 12 的 override 键可以是 `pkg@range`（只钉「声明落在 range 内」的父包）。这种形态下
 * 锁文件同样**不写**同名 catalog 条目，而 `overrides:` 段的键是 `@babel/core@^7` 而不是裸
 * `@babel/core` —— 按同名匹配的旧判据会把 catalog 里的 `@babel/core` 误报成「锁文件里没有」。
 *
 * 判定按 selector 的真实语义，而不是「有 scoped override 就绿灯」：
 * ① catalog 声明值落在 selector 范围内 ⇒ 直接声明者也会被钉到 override 值，两者不一致即漂移；
 * ② 锁文件 `packages:` 里该包名的每个解析版本，若落在某个 selector 范围内，就必须等于该
 *    override 的值（否则是 override 没生效 / 锁文件过期）。落在范围外的版本（如 weapp-vite
 *    的 `^8` 声明解析出的 8.1.5 不被 `^7` 命中）本来就不该被钉，放行。
 * 两条都只读锁文件里已有的记录；范围匹配只实现 selector 实际会出现的语法子集，不引入依赖。
 *
 * ## `overrides:` 本身也要两侧对称
 *
 * 只读锁文件的 `overrides:` 有一个漏报面：**workspace 侧改了 override、锁文件没跟上**时，
 * catalog 段可能完全没变化（被覆盖的条目本来就不进 `catalogs:`），上面的逐条比对会一条都不报。
 * 所以 workspace yaml 的顶层 `overrides:` 与锁文件的 `overrides:` 也做对称比对：
 * 多值 / 少值 / 值不同都报（`overrides-lockstep`）。这与「catalog 声明改了、锁文件没跟上」是同一类
 * 失败：工作区看着对，CI 的 `--frozen-lockfile` 红。
 *
 * ## 判据刻意宽松的地方（宁可漏报不可误报）
 *
 * `version` 那条只对**看起来是精确版本**的声明生效：声明里带 `^` `~` `>` `<` `*` `|` 或 `x`
 * 时跳过版本比对（那种情况解析值与声明值本来就不该相等，比了必误报）。本仓 `saveExact: true`，
 * 243 条全是精确版本，所以这条宽松目前是纯保险。
 * **同名 override 的覆盖值比对同口径**：catalog 声明是范围时跳过值比对（override 常常是
 * `npm:` 别名或解析后的精确版，范围声明下两者本来就不该相等）。
 * **inline 嵌套对象值（`b: {x: 1}`）两侧都跳过**：它不是「版本值」，做字符串比对必误报；
 * 本仓没有这种形态，遇到时按「不比」处理（不静默当成覆盖成立，也不是红）。
 */
import { execFileSync } from 'node:child_process'

import { PreconditionError, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

export interface Finding {
  rule: string
  detail: string
}

/** 取一个顶层键的正文行（到下一个顶层键为止），返回 `[起始行号(1-based), 行数组]` */
export function topLevelSection(
  text: string,
  key: string,
  which: 'first' | 'last' = 'first',
): { startLine: number; lines: string[] } | null {
  const lines = text.split('\n')
  const hits = lines.map((l, i) => (l.startsWith(`${key}:`) ? i : -1)).filter((i) => i >= 0)
  if (hits.length === 0) return null
  const start = which === 'last' ? hits[hits.length - 1]! : hits[0]!
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i]!)) {
      end = i
      break
    }
  }
  return { startLine: start + 2, lines: lines.slice(start + 1, end) }
}

const unquote = (s: string) => s.replace(/^['"]|['"]$/g, '')

/**
 * 拆 `  键: 值` 形态的行。
 *
 * 手写而不是一条正则打到底：`\s*(.+?)\s*$` 这类写法会被
 * `regexp/no-super-linear-backtracking` 判为可多项式回溯（本仓已有先例）。
 * 返回 `null` 表示这一行不是「两个空格缩进的键值对」。
 */
function splitIndentedKV(line: string, indent: number): { key: string; value: string } | null {
  if (line.length <= indent) return null
  const pad = ' '.repeat(indent)
  if (!line.startsWith(pad)) return null
  const body = line.slice(indent)
  const head = body[0]!
  if (head === ' ' || head === '#' || head === '-') return null
  // 键到第一个冒号为止（值里也可能有冒号，所以只切第一个）
  const colon = body.indexOf(':')
  if (colon <= 0) return null
  return { key: body.slice(0, colon), value: body.slice(colon + 1).trim() }
}

/** `pnpm-workspace.yaml` 的 `catalog:` → 包名到声明值 */
export function parseDeclaredCatalog(workspaceYaml: string): Map<string, string> {
  const sec = topLevelSection(workspaceYaml, 'catalog')
  const out = new Map<string, string>()
  if (!sec) return out
  for (const l of sec.lines) {
    const kv = splitIndentedKV(l, 2)
    // 名字必须**剥引号**：catalog 里 `'@scope/name': 1.0.0` 是常见写法。
    // 不剥会与锁文件那侧（已剥）对不上 —— 实测 243 条里会误报 97 条。
    if (kv && kv.value !== '') out.set(unquote(kv.key), kv.value)
  }
  return out
}

/** 锁文件**第二段**的 `catalogs.default.<包名>.{specifier,version}` */
export function parseLockedCatalog(
  lockfile: string,
): Map<string, { specifier?: string; version?: string }> {
  // 取**最后**一次出现的 `catalogs:` —— 两段式锁文件里只有第二段是真的
  const sec = topLevelSection(lockfile, 'catalogs', 'last')
  const out = new Map<string, { specifier?: string; version?: string }>()
  if (!sec) return out
  let cur: string | null = null
  for (const l of sec.lines) {
    // `  default:`（本仓只有默认 catalog；named catalog 出现时这里会重置，属可接受的漏报）
    if (splitIndentedKV(l, 4) === null && /^ {2}\S/.test(l)) {
      cur = null
      continue
    }
    const named = splitIndentedKV(l, 4)
    if (named && named.value === '') {
      cur = unquote(named.key)
      out.set(cur, {})
      continue
    }
    const kv = splitIndentedKV(l, 6)
    if (kv && cur && (kv.key === 'specifier' || kv.key === 'version'))
      out.get(cur)![kv.key] = unquote(kv.value)
  }
  return out
}

/**
 * inline 嵌套对象值（`b: {x: 1}`）不是可比的版本值：跳过比对（见文件头「判据刻意宽松」）。
 * 只认单行 `{...}`：多行嵌套对象在 splitIndentedKV 那层就落不到「键值对」分支。
 */
function isInlineObjectValue(value: string): boolean {
  return value.startsWith('{') && value.endsWith('}')
}

/**
 * 锁文件顶层的 `overrides:` → 包名到覆盖值。
 *
 * 被同名覆盖的 catalog 条目**不会**出现在 `catalogs:` 段里（见文件头），所以它必须单独读。
 * 只取单行 `  包名: 值` 形态；inline 嵌套对象值（`b: {x: 1}`）跳过比对。多行嵌套对象
 * （`pkg:` 下再缩进）本来就不会命中这个解析器；遇到时按「没覆盖」处理 —— 会回到旧判据
 * 报「锁文件里没有」，宁可误报也不静默放过。
 */
export function parseLockedOverrides(lockfile: string): Map<string, string> {
  // 两段式锁文件里 `overrides:` 只在根桩那一段出现；取 `last` 与 catalogs 的取法保持一致
  const sec = topLevelSection(lockfile, 'overrides', 'last')
  const out = new Map<string, string>()
  if (!sec) return out
  for (const l of sec.lines) {
    const kv = splitIndentedKV(l, 2)
    if (kv && kv.value !== '' && !isInlineObjectValue(kv.value))
      out.set(unquote(kv.key), unquote(kv.value))
  }
  return out
}

/**
 * `pnpm-workspace.yaml` 的顶层 `overrides:` → 包名到覆盖值。
 *
 * 与 `parseLockedOverrides` 同形，供「两侧对称比对」使用（见文件头）：workspace 侧改了
 * override 而没跑 install 时，锁文件不会变，必须由这次比对报出来。
 */
export function parseDeclaredOverrides(workspaceYaml: string): Map<string, string> {
  const sec = topLevelSection(workspaceYaml, 'overrides')
  const out = new Map<string, string>()
  if (!sec) return out
  for (const l of sec.lines) {
    const kv = splitIndentedKV(l, 2)
    if (kv && kv.value !== '' && !isInlineObjectValue(kv.value))
      out.set(unquote(kv.key), unquote(kv.value))
  }
  return out
}

/** 声明值是精确版本吗（带范围符的跳过版本比对，见文件头「判据刻意宽松」） */
export function isExactVersion(v: string): boolean {
  return !/[\^~><*|]|\bx\b/i.test(v)
}

/**
 * 拆 `overrides:` 的 `pkg@range` selector；裸包名与 `parent>child` 返回 `null`。
 *
 * 用**最后一个** `@` 切分：scoped 包名本身以 `@` 开头（`@babel/core@^7`），最后一个 `@`
 * 才是 name / range 的分界。`parent>child` 是「只改某个父包下的依赖」，不是本包 catalog
 * 条目的覆盖证据，按 `null` 处理（保守地回到旧判据）。
 */
export function parseOverrideSelector(key: string): { name: string; range: string } | null {
  if (key.includes('>')) return null
  const at = key.lastIndexOf('@')
  if (at <= 0) return null
  return { name: key.slice(0, at), range: key.slice(at + 1) }
}

/** semver 的「部分版本」：selector 允许 `^7` / `<12` 这种缺 minor/patch 的写法 */
interface PartialVersion {
  major: number
  minor: number | null
  patch: number | null
  pre: string | null
}

interface FilledVersion {
  major: number
  minor: number
  patch: number
  pre: string | null
}

// 可选段各以不同分隔符（`.` / `-` / `+`）开头，不存在可多项式回溯的歧义
const PARTIAL_VERSION =
  /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9a-z][0-9a-z.-]*))?(?:\+[0-9a-z.-]+)?$/i

function parsePartialVersion(v: string): PartialVersion | null {
  const m = PARTIAL_VERSION.exec(v.trim())
  if (m === null) return null
  return {
    major: Number(m[1]),
    minor: m[2] === undefined ? null : Number(m[2]),
    patch: m[3] === undefined ? null : Number(m[3]),
    pre: m[4] ?? null,
  }
}

/** 部分版本补零成可比较的三段（`^7` 的下界就是 7.0.0） */
function filled(v: PartialVersion): FilledVersion {
  return { major: v.major, minor: v.minor ?? 0, patch: v.patch ?? 0, pre: v.pre }
}

/** semver 的 prerelease 优先级：数字段按数值、字母段按字典序；release 高于同版本 prerelease */
function comparePrerelease(a: string, b: string): number {
  const pa = a.split('.')
  const pb = b.split('.')
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i]
    const y = pb[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) {
      const d = Number(x) - Number(y)
      if (d !== 0) return Math.sign(d)
    } else if (nx) return -1
    else if (ny) return 1
    else {
      const d = x.localeCompare(y)
      if (d !== 0) return Math.sign(d)
    }
  }
  return 0
}

function compareVersions(a: FilledVersion, b: FilledVersion): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    const d = a[key] - b[key]
    if (d !== 0) return Math.sign(d)
  }
  if (a.pre === b.pre) return 0
  if (a.pre === null) return 1
  if (b.pre === null) return -1
  return comparePrerelease(a.pre, b.pre)
}

/** `^` 的上界（含 semver 的 0.x 规则：`^0.2.3` → `<0.3.0`） */
function caretUpper(v: PartialVersion): FilledVersion {
  if (v.major > 0) return { major: v.major + 1, minor: 0, patch: 0, pre: null }
  if (v.minor === null) return { major: 1, minor: 0, patch: 0, pre: null }
  if (v.minor > 0) return { major: 0, minor: v.minor + 1, patch: 0, pre: null }
  if (v.patch === null) return { major: 0, minor: 1, patch: 0, pre: null }
  return { major: 0, minor: 0, patch: v.patch + 1, pre: null }
}

/** `~` 的上界：`~1.2.3` → `<1.3.0`，`~1` → `<2.0.0` */
function tildeUpper(v: PartialVersion): FilledVersion {
  if (v.minor === null) return { major: v.major + 1, minor: 0, patch: 0, pre: null }
  return { major: v.major, minor: v.minor + 1, patch: 0, pre: null }
}

/** 拆比较符（`>=` 必须先于 `>` 匹配）；没有操作符时按精确版本处理 */
const COMPARATOR_OPS = ['>=', '<=', '>', '<', '=', '^', '~'] as const

function splitComparator(token: string): { op: string; body: string } | null {
  for (const op of COMPARATOR_OPS) {
    if (token.startsWith(op)) {
      const body = token.slice(op.length)
      return body === '' ? null : { op, body }
    }
  }
  return { op: '', body: token }
}

function matchesComparator(version: FilledVersion, token: string): boolean | null {
  if (token === '*' || token === 'x' || token === 'X') return true
  const cmp = splitComparator(token)
  if (cmp === null) return null
  const partial = parsePartialVersion(cmp.body)
  if (partial === null) return null
  // semver 的范围（^ / ~ / 比较符）默认不匹配 prerelease，除非范围自身也带 prerelease；
  // 把它当作「不在覆盖范围内」放行，避免把未被钉住的预发布版本误判成 override 失效。
  if (version.pre !== null && partial.pre === null) return false
  const lower = filled(partial)
  switch (cmp.op) {
    case '^':
      return (
        compareVersions(version, lower) >= 0 && compareVersions(version, caretUpper(partial)) < 0
      )
    case '~':
      return (
        compareVersions(version, lower) >= 0 && compareVersions(version, tildeUpper(partial)) < 0
      )
    case '>=':
      return compareVersions(version, lower) >= 0
    case '>':
      return compareVersions(version, lower) > 0
    case '<=':
      return compareVersions(version, lower) <= 0
    case '<':
      return compareVersions(version, lower) < 0
    case '=':
      return compareVersions(version, lower) === 0
    default:
      // 无操作符：精确版本（`1.x` 这类前缀写法不支持，返回 null 走保守判定）
      return compareVersions(version, lower) === 0
  }
}

/**
 * `version` 是否落在 `range` 内：只实现 selector 实际会出现的语法子集
 * （`^` / `~` / `>=` `>` `<=` `<` `=` / 精确或部分版本 / `*` / `||` / 空白并列）。
 *
 * 不认识的写法返回 `null` —— 调用方按「无法证明被覆盖」处理（回到旧判据，宁可误报）。
 */
export function satisfiesRange(version: string, range: string): boolean | null {
  const partial = parsePartialVersion(version)
  if (partial === null) return null
  const v = filled(partial)
  let known = false
  for (const branch of range.split('||')) {
    const tokens = branch
      .trim()
      .split(/\s+/)
      .filter((t) => t !== '')
    if (tokens.length === 0) continue
    let matched = true
    for (const token of tokens) {
      const r = matchesComparator(v, token)
      if (r === null) return null
      if (!r) {
        matched = false
        break
      }
    }
    known = true
    if (matched) return true
  }
  return known ? false : null
}

/**
 * 锁文件第二段 `packages:` 的 `name@version` 键 → 包名到已解析版本集合。
 *
 * 只给 scoped override 的语义判定（见文件头 ②）用：裸 catalog 条目本来就由 `catalogs:`
 * 段的 specifier / version 作证，不需要这份更重的解析。
 */
export function parseLockedVersions(lockfile: string): Map<string, Set<string>> {
  // 与 dedupe 统计同口径：第一段 `packages:` 是 pnpm 自己的平台包，取 `last`
  const sec = topLevelSection(lockfile, 'packages', 'last')
  const out = new Map<string, Set<string>>()
  if (!sec) return out
  for (const l of sec.lines) {
    const kv = splitIndentedKV(l, 2)
    if (kv === null || kv.value !== '') continue
    // peer context 后缀 `(foo@1.0.0(...))` 共享同一份 tarball，不是版本的一部分
    const key = unquote(kv.key).split('(')[0]!
    const at = key.lastIndexOf('@')
    if (at <= 0) continue
    const name = key.slice(0, at)
    const version = key.slice(at + 1)
    if (parsePartialVersion(version) === null) continue
    let versions = out.get(name)
    if (versions === undefined) {
      versions = new Set()
      out.set(name, versions)
    }
    versions.add(version)
  }
  return out
}

/** 锁文件 `overrides:` 里针对 `name` 的 scoped selector（`name@range`） */
function scopedOverridesFor(
  name: string,
  overrides: Map<string, string>,
): Array<{ selector: string; range: string; value: string }> {
  const out: Array<{ selector: string; range: string; value: string }> = []
  for (const [selector, value] of overrides) {
    const parsed = parseOverrideSelector(selector)
    if (parsed !== null && parsed.name === name) out.push({ selector, range: parsed.range, value })
  }
  return out
}

/**
 * scoped override 作证时的锁步判定（见文件头）：返回第一条发现文案，`null` = 锁步。
 */
function checkScopedOverride(
  name: string,
  catalogValue: string,
  scoped: Array<{ selector: string; range: string; value: string }>,
  resolvedVersions: ReadonlySet<string> | undefined,
): string | null {
  // 范围声明与解析值本来就不该相等（与同名 override 分支同口径）：selector 存在即可作证
  if (!isExactVersion(catalogValue)) return null

  // ① catalog 直接声明者是否也被 selector 命中：命中的话拿到的是 override 值
  for (const s of scoped) {
    const covers = satisfiesRange(catalogValue, s.range)
    if (covers === null)
      return `\`${name}\`：catalog 声明 ${catalogValue}，但无法解析锁文件 override 的 selector \`${s.selector}\`（无法证明它被覆盖）`
    if (covers && s.value !== catalogValue)
      return `\`${name}\`：catalog 声明 ${catalogValue}，但 scoped override \`${s.selector}\` 把直接声明者钉到 ${s.value}`
  }

  // ② 每个已解析版本：落在 selector 范围内就必须等于 override 值（否则 override 没生效）
  if (resolvedVersions !== undefined) {
    for (const version of resolvedVersions) {
      if (version === catalogValue) continue
      for (const s of scoped) {
        // `npm:` 别名 / 范围值无法与本包解析出的版本直接比（宁可漏报）
        if (parsePartialVersion(s.value) === null) continue
        const covered = satisfiesRange(version, s.range)
        if (covered === null)
          return `\`${name}\`：锁文件解析出 ${version}，但无法解析 scoped override \`${s.selector}\` 的范围`
        if (covered) {
          if (version !== s.value)
            return `\`${name}\`：锁文件解析出 ${version}，落在 scoped override \`${s.selector}\`（→ ${s.value}）范围内，override 未生效`
          break
        }
      }
    }
  }
  return null
}

/** 纯函数：两份文本 → 发现列表（与 IO、git 无关，便于单测） */
export function compareCatalogs(workspaceYaml: string, lockfile: string): Finding[] {
  const declared = parseDeclaredCatalog(workspaceYaml)
  const locked = parseLockedCatalog(lockfile)
  // 被同名 override 覆盖的 catalog 条目不会写进 catalogs: 段，改由 overrides: 段作证
  const overrides = parseLockedOverrides(lockfile)
  // override 自身也要两侧对称：workspace 改了没跑 install 时锁文件不会变
  const declaredOverrides = parseDeclaredOverrides(workspaceYaml)

  // 前置条件：解析不出来说明格式变了，**不能当成「都对」**（那正是假绿的形态）
  if (declared.size === 0)
    return [
      {
        rule: 'precondition',
        detail: 'pnpm-workspace.yaml 里解析不出任何 catalog 条目（格式变了？）',
      },
    ]
  if (locked.size === 0)
    return [
      {
        rule: 'precondition',
        detail: 'pnpm-lock.yaml 的第二段里解析不出 catalogs 条目（锁文件格式变了？）',
      },
    ]

  const findings: Finding[] = []
  // 只在真遇到「catalog 有、锁文件 catalogs 没有、也不是裸 override」时才啃 packages:
  // （1.4 MB 的锁文件没必要为每一条 catalog 都扫一遍）
  let resolvedVersions: Map<string, Set<string>> | null = null
  for (const [name, v] of declared) {
    const lk = locked.get(name)
    if (!lk) {
      const ov = overrides.get(name)
      if (ov === undefined) {
        // scoped override（`name@range`）同样会让 pnpm 省略同名 catalog 条目
        const scoped = scopedOverridesFor(name, overrides)
        if (scoped.length === 0) {
          findings.push({
            rule: 'catalog-lockstep',
            detail: `catalog 声明了 \`${name}\`（${v}）但锁文件里没有`,
          })
          continue
        }
        resolvedVersions ??= parseLockedVersions(lockfile)
        const detail = checkScopedOverride(name, v, scoped, resolvedVersions.get(name))
        if (detail !== null) findings.push({ rule: 'catalog-lockstep', detail })
        continue
      }
      // 同名 override 就是锁文件对这条依赖的解析结果：值一致才算锁步。
      // 这条只比一个值（没有 catalogs: 那侧的 specifier/version 两重校验），
      // 但覆盖值本身就是一个完整 specifier，直接比是唯一可比的判据。
      // 与 catalogs 分支同口径：声明是范围时跳过值比对（override 常是 npm: 别名 /
      // 解析后的精确版，范围声明下本来就不该相等；比了必误报）。
      if (isExactVersion(v) && ov !== v)
        findings.push({
          rule: 'catalog-lockstep',
          detail: `\`${name}\`：catalog 声明 ${v}，锁文件同名 override 记为 ${ov}`,
        })
      continue
    }
    if (lk.specifier !== v)
      findings.push({
        rule: 'catalog-lockstep',
        detail: `\`${name}\`：catalog 声明 ${v}，锁文件记的 specifier 是 ${lk.specifier}`,
      })
    if (isExactVersion(v) && lk.version !== v)
      findings.push({
        rule: 'catalog-lockstep',
        detail: `\`${name}\`：catalog 声明 ${v}，锁文件解析出 ${lk.version}`,
      })
  }
  for (const name of locked.keys()) {
    if (!declared.has(name))
      findings.push({ rule: 'catalog-lockstep', detail: `锁文件里有 \`${name}\` 但 catalog 已删` })
  }

  // workspace `overrides:` ↔ 锁文件 `overrides:`：多值 / 少值 / 值不同都报。
  // 这一面 catalog 循环看不见（被覆盖条目不进 catalogs:），漏了它就是「改了 override 没跑 install」的假绿。
  for (const [name, v] of declaredOverrides) {
    const ov = overrides.get(name)
    if (ov === undefined) {
      findings.push({
        rule: 'overrides-lockstep',
        detail: `workspace overrides 声明了 \`${name}\`（${v}）但锁文件 overrides 里没有`,
      })
      continue
    }
    if (ov !== v)
      findings.push({
        rule: 'overrides-lockstep',
        detail: `\`${name}\`：workspace overrides 记为 ${v}，锁文件 overrides 记为 ${ov}`,
      })
  }
  for (const name of overrides.keys()) {
    if (!declaredOverrides.has(name))
      findings.push({
        rule: 'overrides-lockstep',
        detail: `锁文件 overrides 里有 \`${name}\` 但 workspace overrides 已删`,
      })
  }
  return findings
}

/** 读 `HEAD` 里的一个文件（即将被 CI 检出的那一份） */
export function readHeadBlob(relPath: string, cwd = REPO_ROOT): string | null {
  try {
    return execFileSync('git', ['show', `HEAD:${relPath}`], {
      cwd,
      maxBuffer: 1 << 28,
      encoding: 'utf8',
    })
  } catch {
    return null
  }
}

/**
 * 比对的是 **HEAD 里那一对**（见文件头「为什么必须比 HEAD」）。
 * 工作区那份只用于「HEAD 读不到」时的兜底诊断，**不作为判据**。
 */
export function collectFindings(cwd = REPO_ROOT): Finding[] {
  const ws = readHeadBlob('pnpm-workspace.yaml', cwd)
  const lock = readHeadBlob('pnpm-lock.yaml', cwd)

  if (ws === null || lock === null) {
    return [
      {
        rule: 'precondition',
        detail: `读不到 HEAD 里的 ${ws === null ? 'pnpm-workspace.yaml' : 'pnpm-lock.yaml'} —— 需要一个至少有一次提交的 git 仓库（这是「检出即 CI 会炸」的判据来源）`,
      },
    ]
  }
  return compareCatalogs(ws, lock)
}

export function main(): void {
  const findings = collectFindings()
  const precondition = findings.filter((f) => f.rule === 'precondition')

  if (precondition.length > 0) {
    throw new PreconditionError(`${precondition.map((f) => `  ${f.detail}`).join('\n')}`)
  }
  if (findings.length === 0) {
    line('ok', 'catalog ↔ 锁文件（HEAD 里那一对）：全部锁步')
    return
  }
  lineErr(
    'violation',
    `HEAD 里的 catalog 与锁文件有 ${findings.length} 处不一致 —— CI 会在 \`pnpm install --frozen-lockfile\` 阶段失败（它的报错不会说清是哪一条）：\n`,
  )
  for (const f of findings) err(`  [${f.rule}] ${f.detail}`)
  err('\n修法：在工作区跑一次 `pnpm install`，把 `pnpm-lock.yaml` 一起提交。')
  throw new ViolationError(`catalog 与锁文件有 ${findings.length} 处不一致（明细见上）`)
}
