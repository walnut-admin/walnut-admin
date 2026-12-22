/**
 * `pnpm walnut lint:evidence` —— 验证证据覆盖门禁（矩阵 ↔ docs 引用 ↔ 策略 / Guard 真源）。
 *
 * 核对：TSV ↔ errors/matrix.md 码集合；production+Web UI 可见码必须 docs 内嵌且 round13 证据被引用；
 * /media 无死链 / 孤儿（只 allowlist 元数据）；registry family key / catalogVersion ↔ policy-matrix；
 * libs/guards 文件 ↔ guard-matrix；evidence 新页在 sidebar 可达。
 * 只读、无 --fix：数据对不上时改矩阵或补 docs 引用，不放宽 allowlist。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

/** 本门禁读到的所有仓库相对路径（测试 fixture 复用同一套路径） */
export const EVIDENCE_GATE_PATHS = {
  contentDir: 'apps/docs/src/zh-CN/content',
  publicDir: 'apps/docs/src/public',
  errorMatrixMd: 'apps/docs/src/zh-CN/content/errors/matrix.md',
  round13Dir: 'apps/docs/src/public/media/round13',
  round13Index: 'apps/docs/src/public/media/round13/index.json',
  round16Dir: 'apps/docs/src/public/media/round16',
  errorCodeTsv: 'apps/docs/src/public/media/round16/evidence/error-code-matrix.tsv',
  policyMatrix: 'apps/docs/src/public/media/round16/evidence/policy-matrix.json',
  guardMatrix: 'apps/docs/src/public/media/round16/evidence/guard-matrix.json',
  videoPlan: 'apps/docs/src/public/media/round16/evidence/video-plan.json',
  policyRegistry: 'apps/server/libs/auth/src/modules/policy-center/policy-center.registry.ts',
  guardSourceDir: 'apps/server/libs/guards/src/guards',
  sidebar: 'apps/docs/.vitepress/config/zh.ts',
} as const

/** 新增 md 证据一起进分母：缺页面 / 没进 sidebar 都算不可达 */
export const REQUIRED_DOC_PAGES = [
  { file: 'testing/verification-evidence.md', link: '/content/testing/verification-evidence' },
  { file: 'errors/evidence-web-toasts.md', link: '/content/errors/evidence-web-toasts' },
  { file: 'errors/evidence-v3.md', link: '/content/errors/evidence-v3' },
  { file: 'errors/evidence-native.md', link: '/content/errors/evidence-native' },
] as const

export const ERROR_CODE_TSV_COLUMNS = [
  'code',
  'evidence',
  'web_ui',
  'web_status',
  'desktop_status',
  'mp_ui',
  'mp_status',
  'mo_ui',
  'mo_status',
] as const

export type ErrorCodeTsvColumn = (typeof ERROR_CODE_TSV_COLUMNS)[number]

export interface ErrorCodeRow extends Record<ErrorCodeTsvColumn, string> {}

export const EVIDENCE_VALUES: ReadonlySet<string> = new Set([
  'production',
  'drill-only',
  'reserved',
])

/** Web UI 真正对用户可见的形态；`none` / `console` 是 silent 或仅日志，不要求 docs 截图 */
export const WEB_UI_VISIBLE: ReadonlySet<string> = new Set(['toast', 'inline', 'modal', 'page'])
export const WEB_UI_VALUES: ReadonlySet<string> = new Set([...WEB_UI_VISIBLE, 'none', 'console'])

export const WEB_STATUS_VALUES: ReadonlySet<string> = new Set([
  'success-n/a',
  'docs-screenshot',
  'docs-screenshot+network',
  'docs-legacy-screenshot',
  'docs-network-only',
  'index-only',
  'none',
  'drill-only',
  'reserved',
])

/** docs 内嵌口径：docs-screenshot / docs-screenshot+network / docs-legacy-screenshot / docs-network-only */
export function isDocsWebStatus(status: string): boolean {
  return status.startsWith('docs-')
}

/** Desktop 与 Web 共用 admin 构建；Web 有 docs 证据时 Desktop 记 shared-build-docs-*（推断，非直采） */
export function isSharedBuildDocsStatus(status: string): boolean {
  return status.startsWith('shared-build-docs-')
}

/**
 * 孤儿媒体 allowlist（只放元数据，不放截图 / 录屏 / 证据 JSON）：
 * - round13：index.json（机器索引）与 README.md；
 * - round16：README 类复现说明、evidence/ 下的机器矩阵、native-gaps.* 缺口快照。
 */
export const ROUND13_METADATA_ALLOWLIST: readonly string[] = ['README.md', 'index.json']

export function isRound16Metadata(rel: string): boolean {
  return (
    rel === 'README.md' ||
    rel.endsWith('/README.md') ||
    rel.startsWith('evidence/') ||
    rel.startsWith('native-gaps.')
  )
}

/**
 * `libs/guards/src/guards` 里不当作「独立 guard 分支」登记的文件：
 * `auth.guard.ts` 是 Passport AuthGuard 的 mixin 工厂（登录失败审计），没有独立拒绝分支；
 * guard-matrix 的 19 个 rows 用 `libs/auth/.../jwt-access.guard.ts` 代表 JWT 层，
 * 其余 18 个 `libs/guards` 文件都在 rows 里。新增任何别的 `.guard.ts` 仍会被要求补矩阵。
 */
export const GUARD_SOURCE_ALLOWLIST: Readonly<Record<string, string>> = {
  'auth.guard.ts':
    'Passport AuthGuard mixin 工厂（失败审计），无独立拒绝分支；JWT 层由 rows 的 jwt-access.guard.ts 代表',
}

export type EvidenceRule =
  | 'media-tree-missing'
  | 'media-dead'
  | 'media-dir-dead'
  | 'media-orphan-round13'
  | 'media-orphan-round16'
  | 'media-index-unreadable'
  | 'error-code-matrix-md-unreadable'
  | 'error-code-tsv-unreadable'
  | 'error-code-tsv-header'
  | 'error-code-tsv-row'
  | 'error-code-duplicate'
  | 'error-code-missing-in-tsv'
  | 'error-code-extra-in-tsv'
  | 'error-code-unknown-value'
  | 'error-code-web-status-not-docs'
  | 'error-code-desktop-status-not-docs'
  | 'error-code-web-status-stale'
  | 'error-code-desktop-status-stale'
  | 'error-code-evidence-missing'
  | 'policy-registry-unreadable'
  | 'policy-matrix-unreadable'
  | 'policy-key-missing'
  | 'policy-version-mismatch'
  | 'policy-descriptor-mismatch'
  | 'guard-matrix-unreadable'
  | 'guard-source-missing'
  | 'guard-file-missing'
  | 'guard-file-uncovered'
  | 'guard-summary-mismatch'
  | 'video-plan-unreadable'
  | 'docs-page-missing'
  | 'docs-page-unlinked'

export interface EvidenceFinding {
  rule: EvidenceRule
  /** 相关文件（仓库相对路径）；规则不指向单一文件时省略 */
  file?: string
  message: string
}

export interface EvidenceScanStats {
  docsCount: number
  directRefs: number
  round13Files: number
  round16Files: number
  deadMedia: number
  orphanMedia: number
  errorRows: number
  matrixCodes: number
  productionCodes: number
  uiVisibleProduction: number
  uiVisibleEmbedded: number
  registryKeys: number
  policyRows: number
  policyCatalogVersion: string
  guardRows: number
  guardBranches: number
  guardSourceFiles: number
  videoPlans: number
}

export interface EvidenceScanResult {
  findings: EvidenceFinding[]
  stats: EvidenceScanStats
}

function toPosix(file: string): string {
  return file.split(path.sep).join('/')
}

function readTextFile(cwd: string, rel: string): string | null {
  try {
    return readFileSync(path.join(cwd, rel), 'utf8')
  } catch {
    return null
  }
}

/** 递归列出目录下的普通文件（相对 base 的 posix 路径，按名字排序；不跟随符号链接） */
function walkRelativeFiles(dir: string, base: string = dir): string[] {
  const files: string[] = []
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )
  for (const entry of entries) {
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walkRelativeFiles(abs, base))
    else if (entry.isFile()) files.push(toPosix(path.relative(base, abs)))
  }
  return files
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 从 markdown 挑站内 `/media/...` 引用；排除源码路径（前面是路径字符）、glob / 模板（`...`、`<`、`*`、`{}`）
 * 与句末标点。纯函数，测试 fixture 与真实扫描共用。
 */
export function extractMediaRefs(markdown: string): string[] {
  const refs: string[] = []
  for (const match of markdown.matchAll(/\/media\/[^\s`'")\]>|，。；、）】》]+/g)) {
    const at = match.index ?? 0
    if (at > 0 && /[\w./-]/.test(markdown[at - 1]!)) continue
    const ref = match[0].replace(/[.,;:!?，。；、）】》]+$/, '')
    if (ref.includes('...') || /[*<>{}]/.test(ref)) continue
    if (ref === '/media' || ref === '/media/') continue
    refs.push(ref)
  }
  return refs
}

/** `/media/...` → docs public 下的绝对路径；越出 public 根则返回 null */
function resolvePublicUrl(cwd: string, url: string): string | null {
  if (!url.startsWith('/media/')) return null
  const publicRoot = path.resolve(cwd, EVIDENCE_GATE_PATHS.publicDir)
  const resolved = path.resolve(publicRoot, ...url.slice(1).split('/'))
  if (resolved !== publicRoot && !resolved.startsWith(publicRoot + path.sep)) return null
  return resolved
}

export function parseErrorCodeMatrix(text: string): { codes: string[]; duplicates: string[] } {
  const lines = text.split(/\r?\n/)
  const variantAt = lines.findIndex((line) => /^##\s*关键变体/.test(line))
  const region = variantAt === -1 ? lines : lines.slice(0, variantAt)
  const codes: string[] = []
  const duplicates: string[] = []
  const seen = new Set<string>()
  for (const line of region) {
    const match = /^\|\s*`?(\d{5})`?\s*\|/.exec(line)
    if (!match) continue
    const code = match[1]!
    if (seen.has(code)) {
      if (!duplicates.includes(code)) duplicates.push(code)
      continue
    }
    seen.add(code)
    codes.push(code)
  }
  return { codes, duplicates }
}

export function parseErrorCodeTsv(text: string): {
  rows: ErrorCodeRow[]
  findings: EvidenceFinding[]
} {
  const findings: EvidenceFinding[] = []
  const file = EVIDENCE_GATE_PATHS.errorCodeTsv
  const lines = text.split(/\r?\n/)
  let header: string[] | null = null
  const rows: ErrorCodeRow[] = []
  const seen = new Map<string, number>()

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!
    if (rawLine.trim() === '') continue
    const cells = rawLine.split('\t').map((cell) => cell.trim())
    if (header === null) {
      header = cells
      if (cells.join('\t') !== ERROR_CODE_TSV_COLUMNS.join('\t')) {
        findings.push({
          rule: 'error-code-tsv-header',
          file,
          message: `表头必须是 ${ERROR_CODE_TSV_COLUMNS.join('/')}，实际是 ${cells.join('/')}`,
        })
        return { rows: [], findings }
      }
      continue
    }
    if (cells.length !== ERROR_CODE_TSV_COLUMNS.length) {
      findings.push({
        rule: 'error-code-tsv-row',
        file,
        message: `第 ${i + 1} 行有 ${cells.length} 列，应为 ${ERROR_CODE_TSV_COLUMNS.length} 列`,
      })
      continue
    }
    const row = Object.fromEntries(
      ERROR_CODE_TSV_COLUMNS.map((column, index) => [column, cells[index]!]),
    ) as unknown as ErrorCodeRow
    if (!/^\d{5}$/.test(row.code)) {
      findings.push({
        rule: 'error-code-tsv-row',
        file,
        message: `第 ${i + 1} 行的 code ${JSON.stringify(row.code)} 不是 5 位错误码`,
      })
      continue
    }
    const firstLine = seen.get(row.code)
    if (firstLine !== undefined) {
      findings.push({
        rule: 'error-code-duplicate',
        file,
        message: `错误码 ${row.code} 在 TSV 第 ${firstLine} 行与第 ${i + 1} 行重复`,
      })
      continue
    }
    seen.set(row.code, i + 1)
    if (!EVIDENCE_VALUES.has(row.evidence)) {
      findings.push({
        rule: 'error-code-unknown-value',
        file,
        message: `${row.code} 行的 evidence=${row.evidence} 不在 ${[...EVIDENCE_VALUES].join('/')} 内`,
      })
    }
    if (!WEB_UI_VALUES.has(row.web_ui)) {
      findings.push({
        rule: 'error-code-unknown-value',
        file,
        message: `${row.code} 行的 web_ui=${row.web_ui} 不在 ${[...WEB_UI_VALUES].join('/')} 内`,
      })
    }
    if (!WEB_STATUS_VALUES.has(row.web_status) && !isDocsWebStatus(row.web_status)) {
      findings.push({
        rule: 'error-code-unknown-value',
        file,
        message: `${row.code} 行的 web_status=${row.web_status} 不是已知状态（docs-* 或 ${[...WEB_STATUS_VALUES].join('/')}）`,
      })
    }
    rows.push(row)
  }

  if (header === null) {
    findings.push({
      rule: 'error-code-tsv-unreadable',
      file,
      message: 'TSV 为空：缺少表头与数据行',
    })
  }
  return { rows, findings }
}

export interface PolicyRegistryScan {
  keys: string[]
  version: string | null
}

/**
 * 从 registry 源码文本里抽 family key 与 catalogVersion（tooling 不 import server 运行时代码）。
 * 只扫 POLICY_FAMILIES 声明到 POLICY_CATALOG_HASH 之间，避免把别处的 `key:` 字段误当 family。
 */
export function parsePolicyRegistry(text: string): PolicyRegistryScan {
  const version = /POLICY_CENTER_CATALOG_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(text)?.[1] ?? null
  const start = text.indexOf('POLICY_FAMILIES')
  const end = start === -1 ? -1 : text.indexOf('POLICY_CATALOG_HASH', start)
  const scope = start === -1 ? text : text.slice(start, end === -1 ? undefined : end)
  const keys: string[] = []
  for (const match of scope.matchAll(/^\s*key:\s*['"]([^'"]+)['"]/gm)) keys.push(match[1]!)
  return { keys: [...new Set(keys)], version }
}

interface MediaScan {
  findings: EvidenceFinding[]
  docsCount: number
  directRefs: number
  round13Files: number
  round16Files: number
  existingFileRefs: Set<string>
  round13ByCode: Map<string, string[]>
}

function scanMedia(cwd: string): MediaScan {
  const findings: EvidenceFinding[] = []
  const directRefs = new Map<string, string[]>()
  const dirRefs = new Map<string, string[]>()
  const contentDir = path.join(cwd, EVIDENCE_GATE_PATHS.contentDir)
  let mdFiles: string[] = []
  try {
    mdFiles = walkRelativeFiles(contentDir).filter((file) => file.endsWith('.md'))
  } catch {
    findings.push({
      rule: 'media-tree-missing',
      file: EVIDENCE_GATE_PATHS.contentDir,
      message: '找不到 docs content 目录，无法扫描 /media 引用',
    })
  }

  for (const rel of mdFiles) {
    let text: string
    try {
      text = readFileSync(path.join(contentDir, rel), 'utf8')
    } catch {
      continue
    }
    const docPath = `${EVIDENCE_GATE_PATHS.contentDir}/${rel}`
    for (const url of extractMediaRefs(text)) {
      const bucket = url.endsWith('/') ? dirRefs : directRefs
      bucket.set(url, [...(bucket.get(url) ?? []), docPath])
    }
  }

  const existingFileRefs = new Set<string>()
  for (const [url, docs] of directRefs) {
    const abs = resolvePublicUrl(cwd, url)
    if (abs !== null && existsSync(abs) && statSync(abs).isFile()) {
      existingFileRefs.add(url)
      continue
    }
    findings.push({
      rule: 'media-dead',
      file: docs[0]!,
      message: `docs 引用了不存在的媒体 ${url}（${docs.length} 处引用）`,
    })
  }

  // 目录式引用只有在「目录存在 + 其中至少一个文件被 docs 直接引用」时才算有效入口
  for (const [url, docs] of dirRefs) {
    const abs = resolvePublicUrl(cwd, url)
    if (abs === null || !existsSync(abs) || !statSync(abs).isDirectory()) {
      findings.push({
        rule: 'media-dir-dead',
        file: docs[0]!,
        message: `docs 引用了不存在的媒体目录 ${url}`,
      })
      continue
    }
    const hasDirectChild = [...directRefs.keys()].some(
      (candidate) => candidate.startsWith(url) && candidate !== url,
    )
    if (!hasDirectChild) {
      findings.push({
        rule: 'media-dir-dead',
        file: docs[0]!,
        message: `媒体目录 ${url} 存在，但 docs 没有直接引用其中任何文件（目录占位不能替代具体证据入口）`,
      })
    }
  }

  const scanOrphans = (
    dirRel: string,
    urlPrefix: string,
    isMetadata: (rel: string) => boolean,
    rule: 'media-orphan-round13' | 'media-orphan-round16',
  ): string[] => {
    let files: string[]
    try {
      files = walkRelativeFiles(path.join(cwd, dirRel))
    } catch {
      findings.push({
        rule: 'media-tree-missing',
        file: dirRel,
        message: `找不到媒体目录 ${dirRel}`,
      })
      return []
    }
    for (const rel of files) {
      if (isMetadata(rel)) continue
      if (directRefs.has(`${urlPrefix}${rel}`)) continue
      findings.push({
        rule,
        file: `${dirRel}/${rel}`,
        message: `媒体文件没有被任何 docs 页面直接引用（${urlPrefix}${rel}）；请补 docs 链接，或确认它属于元数据 allowlist`,
      })
    }
    return files
  }

  const round13Files = scanOrphans(
    EVIDENCE_GATE_PATHS.round13Dir,
    '/media/round13/',
    (rel) => ROUND13_METADATA_ALLOWLIST.includes(rel),
    'media-orphan-round13',
  )
  const round16Files = scanOrphans(
    EVIDENCE_GATE_PATHS.round16Dir,
    '/media/round16/',
    isRound16Metadata,
    'media-orphan-round16',
  )

  // round13/index.json：错误码 → 证据文件的权威映射（code 可为 null 的流程类条目跳过）
  const round13ByCode = new Map<string, string[]>()
  const rawIndex = readTextFile(cwd, EVIDENCE_GATE_PATHS.round13Index)
  if (rawIndex === null) {
    findings.push({
      rule: 'media-index-unreadable',
      file: EVIDENCE_GATE_PATHS.round13Index,
      message: '读不到 round13/index.json：无法按 code 核对 docs 内嵌证据',
    })
  } else {
    try {
      const parsed = JSON.parse(rawIndex) as { items?: unknown }
      if (!Array.isArray(parsed.items)) throw new TypeError('缺少 items 数组')
      for (const item of parsed.items) {
        if (typeof item !== 'object' || item === null) continue
        const { code, files } = item as { code?: unknown; files?: unknown }
        if (code === null || code === undefined || !Array.isArray(files)) continue
        const key = String(code)
        const bucket = round13ByCode.get(key) ?? []
        for (const file of files) {
          if (typeof file === 'string' && file !== '')
            bucket.push(`/media/round13/${file.replace(/^\/+/, '')}`)
        }
        round13ByCode.set(key, bucket)
      }
    } catch (error) {
      findings.push({
        rule: 'media-index-unreadable',
        file: EVIDENCE_GATE_PATHS.round13Index,
        message: `round13/index.json 解析失败：${errorText(error)}`,
      })
    }
  }

  return {
    findings,
    docsCount: mdFiles.length,
    directRefs: directRefs.size,
    round13Files: round13Files.length,
    round16Files: round16Files.length,
    existingFileRefs,
    round13ByCode,
  }
}

interface ErrorCodeScan {
  findings: EvidenceFinding[]
  errorRows: number
  matrixCodes: number
  productionCodes: number
  uiVisibleProduction: number
  uiVisibleEmbedded: number
}

function scanErrorCodes(cwd: string, media: MediaScan): ErrorCodeScan {
  const findings: EvidenceFinding[] = []
  const file = EVIDENCE_GATE_PATHS.errorCodeTsv
  const rawTsv = readTextFile(cwd, file)
  let rows: ErrorCodeRow[] = []
  if (rawTsv === null) {
    findings.push({
      rule: 'error-code-tsv-unreadable',
      file,
      message: '读不到 error-code-matrix.tsv：错误码证据矩阵缺失',
    })
  } else {
    const parsed = parseErrorCodeTsv(rawTsv)
    rows = parsed.rows
    findings.push(...parsed.findings)
  }

  const rawMatrix = readTextFile(cwd, EVIDENCE_GATE_PATHS.errorMatrixMd)
  let matrixCodes: string[] = []
  if (rawMatrix === null) {
    findings.push({
      rule: 'error-code-matrix-md-unreadable',
      file: EVIDENCE_GATE_PATHS.errorMatrixMd,
      message: '读不到 errors/matrix.md：无法核对错误码集合一致性',
    })
  } else {
    const matrix = parseErrorCodeMatrix(rawMatrix)
    matrixCodes = matrix.codes
    if (matrixCodes.length === 0) {
      findings.push({
        rule: 'error-code-matrix-md-unreadable',
        file: EVIDENCE_GATE_PATHS.errorMatrixMd,
        message: 'errors/matrix.md 的全量矩阵里解析不到任何 5 位码（表结构变了或文件为空）',
      })
    }
    for (const code of matrix.duplicates) {
      findings.push({
        rule: 'error-code-duplicate',
        file: EVIDENCE_GATE_PATHS.errorMatrixMd,
        message: `错误码 ${code} 在全量矩阵里出现多次（关键变体表只应在「关键变体」小节）`,
      })
    }
  }

  if (matrixCodes.length > 0 && rows.length > 0) {
    const tsvCodes = new Set(rows.map((row) => row.code))
    const matrixCodeSet = new Set(matrixCodes)
    for (const code of matrixCodes) {
      if (!tsvCodes.has(code)) {
        findings.push({
          rule: 'error-code-missing-in-tsv',
          file,
          message: `errors/matrix.md 有 ${code}，但 error-code-matrix.tsv 没有；新增/改动错误码后请同步证据矩阵`,
        })
      }
    }
    for (const code of tsvCodes) {
      if (!matrixCodeSet.has(code)) {
        findings.push({
          rule: 'error-code-extra-in-tsv',
          file,
          message: `error-code-matrix.tsv 有 ${code}，但 errors/matrix.md 的全量矩阵没有；请核对码表或删掉多余行`,
        })
      }
    }
  }

  const referencedEvidence = (code: string): string[] =>
    (media.round13ByCode.get(code) ?? []).filter((url) => media.existingFileRefs.has(url))

  let productionCodes = 0
  let uiVisibleProduction = 0
  let uiVisibleEmbedded = 0
  for (const row of rows) {
    if (row.evidence !== 'production') continue
    productionCodes += 1
    const uiVisible = WEB_UI_VISIBLE.has(row.web_ui)
    const refs = referencedEvidence(row.code)

    if (uiVisible) {
      uiVisibleProduction += 1
      const webDocs = isDocsWebStatus(row.web_status)
      const desktopDocs = isSharedBuildDocsStatus(row.desktop_status)
      if (webDocs && desktopDocs && refs.length > 0) uiVisibleEmbedded += 1
      if (!webDocs) {
        findings.push({
          rule: 'error-code-web-status-not-docs',
          file,
          message: `${row.code} 是 production 且 Web UI 可见（${row.web_ui}），web_status=${row.web_status} 不是 docs-*；docs 补链后应更新 TSV`,
        })
      }
      if (!desktopDocs) {
        findings.push({
          rule: 'error-code-desktop-status-not-docs',
          file,
          message: `${row.code} 是 production 且 Web UI 可见（${row.web_ui}），desktop_status=${row.desktop_status} 应为 shared-build-docs-*（共享构建沿用 Web 的 docs 证据）`,
        })
      }
      if (refs.length === 0) {
        findings.push({
          rule: 'error-code-evidence-missing',
          file,
          message: `${row.code}（${row.web_ui}）标为 docs 证据，但按 round13/index.json 的 code→files 映射找不到被 docs 直接引用的证据文件；请把证据链进 docs 或修正矩阵`,
        })
      }
    } else if (refs.length > 0) {
      // 非 UI 码（silent / 变体图）不强制有截图，但 docs 已引用证据时 TSV 状态不能还写 index-only
      if (!isDocsWebStatus(row.web_status)) {
        findings.push({
          rule: 'error-code-web-status-stale',
          file,
          message: `${row.code} 的 round13 证据已被 docs 引用（${refs[0]}），但 web_status=${row.web_status} 仍非 docs-*；请按 docs 实际引用更新 TSV`,
        })
      }
      if (!isSharedBuildDocsStatus(row.desktop_status)) {
        findings.push({
          rule: 'error-code-desktop-status-stale',
          file,
          message: `${row.code} 的 round13 证据已被 docs 引用（${refs[0]}），但 desktop_status=${row.desktop_status} 还不是 shared-build-docs-*`,
        })
      }
    }
  }

  return {
    findings,
    errorRows: rows.length,
    matrixCodes: matrixCodes.length,
    productionCodes,
    uiVisibleProduction,
    uiVisibleEmbedded,
  }
}

interface PolicyScan {
  findings: EvidenceFinding[]
  registryKeys: number
  policyRows: number
  catalogVersion: string
}

function scanPolicy(cwd: string): PolicyScan {
  const findings: EvidenceFinding[] = []
  const registryFile = EVIDENCE_GATE_PATHS.policyRegistry
  const rawRegistry = readTextFile(cwd, registryFile)
  let keys: string[] = []
  let version: string | null = null
  if (rawRegistry === null) {
    findings.push({
      rule: 'policy-registry-unreadable',
      file: registryFile,
      message: '读不到 policy-center.registry.ts：无法核对策略 family key',
    })
  } else {
    const parsed = parsePolicyRegistry(rawRegistry)
    keys = parsed.keys
    version = parsed.version
    if (keys.length === 0) {
      findings.push({
        rule: 'policy-registry-unreadable',
        file: registryFile,
        message:
          'registry 里解析不到任何 family key（POLICY_FAMILIES 结构变了？）；正则失效时不能静默通过',
      })
    }
    if (version === null) {
      findings.push({
        rule: 'policy-registry-unreadable',
        file: registryFile,
        message: 'registry 里解析不到 POLICY_CENTER_CATALOG_VERSION；无法核对目录版本',
      })
    }
  }

  const matrixFile = EVIDENCE_GATE_PATHS.policyMatrix
  const rawMatrix = readTextFile(cwd, matrixFile)
  let matrixRows: { key?: unknown }[] = []
  let matrixReadable = false
  let matrixVersion: unknown = null
  let matrixDescriptors: unknown = null
  if (rawMatrix === null) {
    findings.push({
      rule: 'policy-matrix-unreadable',
      file: matrixFile,
      message: '读不到 policy-matrix.json：策略覆盖矩阵缺失',
    })
  } else {
    try {
      const parsed = JSON.parse(rawMatrix) as {
        rows?: unknown
        catalogVersion?: unknown
        descriptors?: unknown
      }
      if (!Array.isArray(parsed.rows) || parsed.rows.length === 0) {
        throw new TypeError('rows 不是非空数组')
      }
      matrixRows = parsed.rows as { key?: unknown }[]
      matrixVersion = parsed.catalogVersion
      matrixDescriptors = parsed.descriptors
      matrixReadable = true
    } catch (error) {
      findings.push({
        rule: 'policy-matrix-unreadable',
        file: matrixFile,
        message: `policy-matrix.json 结构不可用：${errorText(error)}`,
      })
    }
  }

  if (matrixReadable) {
    const rowKeys = new Set(
      matrixRows.map((row) => (typeof row?.key === 'string' ? row.key : '')).filter(Boolean),
    )
    for (const key of keys) {
      if (rowKeys.has(key)) continue
      findings.push({
        rule: 'policy-key-missing',
        file: matrixFile,
        message: `registry 的 family key ${key} 不在 policy-matrix.json 的 rows 里；新增策略族请重跑证据审计并更新矩阵`,
      })
    }
    if (version !== null && matrixVersion !== version) {
      findings.push({
        rule: 'policy-version-mismatch',
        file: matrixFile,
        message: `policy-matrix.json 的 catalogVersion=${JSON.stringify(matrixVersion)} 与 registry 的 ${version} 不一致`,
      })
    }
    if (typeof matrixDescriptors === 'number' && matrixDescriptors !== matrixRows.length) {
      findings.push({
        rule: 'policy-descriptor-mismatch',
        file: matrixFile,
        message: `policy-matrix.json 的 descriptors=${matrixDescriptors} 与 rows=${matrixRows.length} 不一致；矩阵头与行数要同步`,
      })
    }
  }

  return {
    findings,
    registryKeys: keys.length,
    policyRows: matrixRows.length,
    catalogVersion: version ?? '?',
  }
}

interface GuardScan {
  findings: EvidenceFinding[]
  guardRows: number
  guardBranches: number
  guardSourceFiles: number
}

function scanGuards(cwd: string): GuardScan {
  const findings: EvidenceFinding[] = []
  const matrixFile = EVIDENCE_GATE_PATHS.guardMatrix
  const raw = readTextFile(cwd, matrixFile)
  let guardRows = 0
  let guardBranches = 0
  const coveredFiles = new Set<string>()
  let guardMatrixReadable = false

  if (raw === null) {
    findings.push({
      rule: 'guard-matrix-unreadable',
      file: matrixFile,
      message: '读不到 guard-matrix.json：Guard 分支覆盖矩阵缺失',
    })
  } else {
    try {
      const parsed = JSON.parse(raw) as {
        rows?: unknown
        summary?: unknown
      }
      if (!Array.isArray(parsed.rows) || parsed.rows.length === 0) {
        throw new TypeError('rows 不是非空数组')
      }
      guardMatrixReadable = true
      let branchesValid = true
      parsed.rows.forEach((rawRow, index) => {
        if (typeof rawRow !== 'object' || rawRow === null) {
          findings.push({
            rule: 'guard-matrix-unreadable',
            file: matrixFile,
            message: `guard-matrix.json rows[${index}] 不是对象`,
          })
          branchesValid = false
          return
        }
        const row = rawRow as { file?: unknown; branches?: unknown }
        if (typeof row.file !== 'string' || row.file === '') {
          findings.push({
            rule: 'guard-matrix-unreadable',
            file: matrixFile,
            message: `guard-matrix.json rows[${index}] 缺少 file 路径`,
          })
          branchesValid = false
        } else {
          coveredFiles.add(row.file)
          if (!existsSync(path.join(cwd, row.file))) {
            findings.push({
              rule: 'guard-file-missing',
              file: row.file,
              message: `guard-matrix.json 引用的 guard 文件不存在（${row.file}）；文件改名/删除后请更新矩阵`,
            })
          }
        }
        if (!Array.isArray(row.branches)) {
          findings.push({
            rule: 'guard-matrix-unreadable',
            file: matrixFile,
            message: `guard-matrix.json rows[${index}] 缺少 branches 数组`,
          })
          branchesValid = false
          return
        }
        guardBranches += row.branches.length
      })
      guardRows = parsed.rows.length

      const summary = parsed.summary
      if (typeof summary === 'object' && summary !== null) {
        const { coreGuardFiles, branchesEnumerated } = summary as {
          coreGuardFiles?: unknown
          branchesEnumerated?: unknown
        }
        if (typeof coreGuardFiles === 'number' && coreGuardFiles !== guardRows) {
          findings.push({
            rule: 'guard-summary-mismatch',
            file: matrixFile,
            message: `guard-matrix.json summary.coreGuardFiles=${coreGuardFiles} 与 rows=${guardRows} 不一致`,
          })
        }
        if (
          typeof branchesEnumerated === 'number' &&
          branchesValid &&
          branchesEnumerated !== guardBranches
        ) {
          findings.push({
            rule: 'guard-summary-mismatch',
            file: matrixFile,
            message: `guard-matrix.json summary.branchesEnumerated=${branchesEnumerated} 与 rows 的 branches 合计 ${guardBranches} 不一致`,
          })
        }
      }
    } catch (error) {
      findings.push({
        rule: 'guard-matrix-unreadable',
        file: matrixFile,
        message: `guard-matrix.json 结构不可用：${errorText(error)}`,
      })
    }
  }

  // libs/guards 下的每个 .guard.ts 都必须在 rows 里登记（新增 guard 文件不更新矩阵 → 红）
  let sourceFiles: string[] = []
  try {
    sourceFiles = readdirSync(path.join(cwd, EVIDENCE_GATE_PATHS.guardSourceDir))
      .filter((name) => name.endsWith('.guard.ts'))
      .sort()
  } catch {
    findings.push({
      rule: 'guard-source-missing',
      file: EVIDENCE_GATE_PATHS.guardSourceDir,
      message: `读不到 libs/guards 源码目录（${EVIDENCE_GATE_PATHS.guardSourceDir}）`,
    })
  }
  // 矩阵本身读不出来时只报根因，不再把全部 guard 文件误报成「未登记」
  if (guardMatrixReadable) {
    for (const name of sourceFiles) {
      const file = `${EVIDENCE_GATE_PATHS.guardSourceDir}/${name}`
      if (coveredFiles.has(file)) continue
      if (Object.hasOwn(GUARD_SOURCE_ALLOWLIST, name)) continue
      findings.push({
        rule: 'guard-file-uncovered',
        file,
        message: `新增的 guard 文件 ${file} 不在 guard-matrix.json 的 rows 里；请列出关键分支与证据缺口`,
      })
    }
  }

  return { findings, guardRows, guardBranches, guardSourceFiles: sourceFiles.length }
}

interface VideoPlanScan {
  findings: EvidenceFinding[]
  videoPlans: number
}

function scanVideoPlan(cwd: string): VideoPlanScan {
  const findings: EvidenceFinding[] = []
  const file = EVIDENCE_GATE_PATHS.videoPlan
  const raw = readTextFile(cwd, file)
  let videoPlans = 0
  if (raw === null) {
    findings.push({
      rule: 'video-plan-unreadable',
      file,
      message: '读不到 video-plan.json：录屏计划矩阵缺失',
    })
  } else {
    try {
      const parsed = JSON.parse(raw) as { videos?: unknown }
      if (!Array.isArray(parsed.videos) || parsed.videos.length === 0) {
        throw new TypeError('videos 不是非空数组')
      }
      videoPlans = parsed.videos.length
    } catch (error) {
      findings.push({
        rule: 'video-plan-unreadable',
        file,
        message: `video-plan.json 结构不可用：${errorText(error)}`,
      })
    }
  }
  return { findings, videoPlans }
}

function scanReachability(cwd: string): EvidenceFinding[] {
  const findings: EvidenceFinding[] = []
  const sidebar = readTextFile(cwd, EVIDENCE_GATE_PATHS.sidebar) ?? ''
  for (const page of REQUIRED_DOC_PAGES) {
    const file = `${EVIDENCE_GATE_PATHS.contentDir}/${page.file}`
    if (!existsSync(path.join(cwd, file))) {
      findings.push({
        rule: 'docs-page-missing',
        file,
        message: `证据入口页 ${file} 不存在；新增证据页后必须落盘并登记 sidebar`,
      })
    }
    if (!sidebar.includes(page.link)) {
      findings.push({
        rule: 'docs-page-unlinked',
        file: EVIDENCE_GATE_PATHS.sidebar,
        message: `sidebar 没有登记 ${page.link}；新证据页/验证手册必须可达`,
      })
    }
  }
  return findings
}

export function collectEvidenceFindings(cwd: string = REPO_ROOT): EvidenceScanResult {
  const media = scanMedia(cwd)
  const codes = scanErrorCodes(cwd, media)
  const policy = scanPolicy(cwd)
  const guards = scanGuards(cwd)
  const video = scanVideoPlan(cwd)
  const reachability = scanReachability(cwd)
  const findings = [
    ...media.findings,
    ...codes.findings,
    ...policy.findings,
    ...guards.findings,
    ...video.findings,
    ...reachability,
  ]
  return {
    findings,
    stats: {
      docsCount: media.docsCount,
      directRefs: media.directRefs,
      round13Files: media.round13Files,
      round16Files: media.round16Files,
      deadMedia: findings.filter((f) => f.rule === 'media-dead' || f.rule === 'media-dir-dead')
        .length,
      orphanMedia: findings.filter(
        (f) => f.rule === 'media-orphan-round13' || f.rule === 'media-orphan-round16',
      ).length,
      errorRows: codes.errorRows,
      matrixCodes: codes.matrixCodes,
      productionCodes: codes.productionCodes,
      uiVisibleProduction: codes.uiVisibleProduction,
      uiVisibleEmbedded: codes.uiVisibleEmbedded,
      registryKeys: policy.registryKeys,
      policyRows: policy.policyRows,
      policyCatalogVersion: policy.catalogVersion,
      guardRows: guards.guardRows,
      guardBranches: guards.guardBranches,
      guardSourceFiles: guards.guardSourceFiles,
      videoPlans: video.videoPlans,
    },
  }
}

export function main(): void {
  const result = collectEvidenceFindings()
  const { stats } = result

  out(
    `验证证据覆盖检查：${stats.docsCount} 篇 docs、${stats.directRefs} 个 /media 直接引用（round13 ${stats.round13Files} 文件 / round16 ${stats.round16Files} 文件）`,
  )
  out(
    `  错误码：TSV ${stats.errorRows} 行（production ${stats.productionCodes}，其中 production+UI 可见 ${stats.uiVisibleProduction}）；errors/matrix.md ${stats.matrixCodes} 码；docs 内嵌 + 证据引用齐全 ${stats.uiVisibleEmbedded}/${stats.uiVisibleProduction}`,
  )
  out(
    `  媒体：死链 ${stats.deadMedia}、孤儿 ${stats.orphanMedia}；策略：registry ${stats.registryKeys} keys ↔ policy-matrix ${stats.policyRows} rows（catalog ${stats.policyCatalogVersion}）；Guard：${stats.guardRows} rows / ${stats.guardBranches} 分支 ↔ ${stats.guardSourceFiles} 个 libs/guards 文件；录屏计划 ${stats.videoPlans} 项`,
  )

  if (result.findings.length === 0) {
    line(
      'ok',
      '证据覆盖矩阵、媒体引用、策略键与文档可达性一致：没有发现缺码 / 缺证据 / 孤儿媒体 / 死链 / 策略漂移。',
    )
    return
  }

  const limit = 40
  for (const finding of result.findings.slice(0, limit)) {
    lineErr('violation', `${finding.file ?? 'repo'} [${finding.rule}] ${finding.message}`)
  }
  if (result.findings.length > limit) err(`… 另有 ${result.findings.length - limit} 处`)
  err('')
  err(
    '修法：新增错误码 / 策略族 / guard 文件后，同步更新 /media/round16/evidence/ 的矩阵与 TSV 状态；',
  )
  err('新增截图 / 录屏必须被 docs 页面直接引用（content 下 md 的 /media/... 链接），不要留孤儿；')
  err('docs 已引用的证据若矩阵仍写 index-only，按实际引用更新 web_status / desktop_status。')
  err('不要靠放宽 allowlist 让门禁变绿：allowlist 只放矩阵 / README / native-gaps 这类元数据。')
  throw new ViolationError(`验证证据门禁有 ${result.findings.length} 处问题（明细见上）`)
}
