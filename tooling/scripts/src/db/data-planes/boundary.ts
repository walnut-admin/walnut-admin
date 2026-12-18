/**
 * Migration 边界门禁（`lint:db-migrations`）。
 *
 * 用户 2026-12-18 口径：
 * - migration **只做结构**；不新增数据回填 migration（数据变更走数据平面 manifest / seed）；
 * - 历史 34 个 migration **冻结只读**（不篡改、暂不改名；后续 lead 统一改名）—— 按**内容 hash + 旧路径**认账本，
 *   改名（内容不变）仍然放行；
 * - **新增** migration 文件名必须是日期型 `YYYYMMDD-Name.ts` 或 `YYYYMMDDHHmmss-Name.ts`，
 *   类名后缀与文件名前缀（按 TypeORM 要求的 13 位数字）一致；禁止新的 13 位 epoch 时间戳。
 *
 * 关于「13 位」：TypeORM `MigrationExecutor` 固定取 `migrationClassName.slice(-13)` 解析 timestamp
 * （见 `typeorm/migration/MigrationExecutor.js`），因此类名最后 13 个字符必须是数字，且须 ≥ 历史
 * epoch 时间戳才能保证 `getLatestTimestampMigration` / `migration:revert` 的顺序正确。
 * 日期型文件名的确定性映射（本门禁强制）：
 *   - `20261218-Foo.ts`        → class `Foo2026121800000`（日期 8 位后补 5 个 0；date + 00000）
 *   - `20261218143000-Foo.ts`  → class `Foo2026121814300`（14 位前缀截到前 13 位）
 * 即 `expectedSuffix = prefix.padEnd(13, '0').slice(0, 13)`；类名 `slice(-13)` 必须等于它。
 * （8 位日期本身作类名后缀会让 TypeORM `slice(-13)` 含类名字符 → NaN；14 位原样后缀会得到 <1e12 的
 *  timestamp，被旧 13 位 epoch 压住、revert 会选错迁移。故必须做这层确定性归一。）
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LEGACY_MIGRATIONS, type LegacyMigration } from './legacy-migrations.ts'

const DML_PATTERN = /\b(insert\s+into|update\s+(?:"[^"]+"|[a-z_][\w.]*)\s+set|delete\s+from)\b/gi
const CLASS_PATTERN = /export\s+class\s+([A-Za-z_$][\w$]*)\s+implements\s+MigrationInterface\b/g
const NEW_FILE_PATTERN = /^(\d{8})(\d{6})?-(.+)\.ts$/

/** 去掉 TS 注释后再扫 DML，避免注释里提到 SQL 造成误报（字符串字面量里的 SQL 仍会被抓到）。 */
export function stripTsComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
}

/** 源文件里是否出现 DML（INSERT / UPDATE ... SET / DELETE）。 */
export function findDml(source: string): string[] {
  const stripped = stripTsComments(source)
  return [...stripped.matchAll(DML_PATTERN)].map((match) => match[0].replace(/\s+/g, ' '))
}

export interface MigrationBoundaryViolation {
  rule:
    | 'legacy-modified'
    | 'legacy-missing'
    | 'data-migration'
    | 'filename-date'
    | 'class-missing'
    | 'class-suffix'
  file: string
  message: string
}

export interface MigrationBoundaryFile {
  file: string
  sha256: string
  legacy: boolean
  legacyOriginalPath?: string
  dml: string[]
}

export interface MigrationBoundaryReport {
  dir: string
  files: MigrationBoundaryFile[]
  violations: MigrationBoundaryViolation[]
  warnings: string[]
  legacyCount: number
  newCount: number
}

/** 解析日期型文件名 → 允许的 13 位类名后缀；不合法返回 null。 */
export function parseDatedMigrationFilename(file: string): {
  date: string
  time?: string
  name: string
  expectedClassSuffix: string
} | null {
  const match = NEW_FILE_PATTERN.exec(file)
  if (match === null) return null
  const date = match[1]!
  const time = match[2]
  const name = match[3]!
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(4, 6))
  const day = Number(date.slice(6, 8))
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  )
    return null
  if (time !== undefined) {
    const hh = Number(time.slice(0, 2))
    const mm = Number(time.slice(2, 4))
    const ss = Number(time.slice(4, 6))
    if (hh > 23 || mm > 59 || ss > 59) return null
  }
  const prefix = `${date}${time ?? ''}`
  return {
    date,
    time,
    name,
    expectedClassSuffix: prefix.padEnd(13, '0').slice(0, 13),
  }
}

/**
 * 扫描 migration 目录并校验。纯函数（文件 I/O 只在目录内），可注入 baseline 供测试。
 * 不修改任何文件。
 */
export function checkMigrationBoundary(
  dir: string,
  baseline: readonly LegacyMigration[] = LEGACY_MIGRATIONS,
): MigrationBoundaryReport {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.ts'))
    .sort()
  const byHash = new Map(baseline.map((item) => [item.sha256, item] as const))
  const byOriginalPath = new Map(baseline.map((item) => [item.originalPath, item] as const))
  const violations: MigrationBoundaryViolation[] = []
  const warnings: string[] = []
  const reportFiles: MigrationBoundaryFile[] = []
  const hashPresent = new Set<string>()
  const baselinePathPresent = new Set<string>()

  for (const file of files) {
    const bytes = readFileSync(join(dir, file))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    hashPresent.add(sha256)
    if (byOriginalPath.has(file)) baselinePathPresent.add(file)
    const text = bytes.toString('utf8')
    const dml = findDml(text)
    const legacy = byHash.get(sha256)
    if (legacy !== undefined) {
      reportFiles.push({ file, sha256, legacy: true, legacyOriginalPath: legacy.originalPath, dml })
      if (legacy.originalPath !== file) {
        warnings.push(
          `legacy migration 已改名（内容 hash 未变，仍按 legacy 放行）：${legacy.originalPath} → ${file}`,
        )
      }
      continue
    }

    reportFiles.push({ file, sha256, legacy: false, dml })
    const original = byOriginalPath.get(file)
    if (original !== undefined) {
      violations.push({
        rule: 'legacy-modified',
        file,
        message: `${file} 是冻结的历史 migration，但内容 sha256 与 2026-12-18 账本不一致（期望 ${original.sha256.slice(0, 12)}…，实际 ${sha256.slice(0, 12)}…）。历史 migration 只读：不要修改，新增 migration 表达变更。`,
      })
      continue
    }

    // ── 新 migration 规则 ──
    if (dml.length > 0) {
      violations.push({
        rule: 'data-migration',
        file,
        message: `${file} 含数据 DML（${[...new Set(dml.map((d) => d.toUpperCase()))].join(' / ')}）—— 新 migration 只做结构；数据变更请走数据平面 manifest / seed（业务默认数据），或提交经评审的例外登记。`,
      })
    }

    const parsed = parseDatedMigrationFilename(file)
    if (parsed === null) {
      const epoch = /^(\d{13})-(.+)\.ts$/.exec(file)
      violations.push({
        rule: 'filename-date',
        file,
        message:
          epoch !== null
            ? `${file} 是 13 位 epoch 时间戳文件名（已禁止新增）；请改用日期型 YYYYMMDD-Name.ts 或 YYYYMMDDHHmmss-Name.ts（历史文件保持不动）。`
            : `${file} 文件名不是日期型；新 migration 必须命名为 YYYYMMDD-Name.ts 或 YYYYMMDDHHmmss-Name.ts。`,
      })
    }

    const classes = [...text.matchAll(CLASS_PATTERN)].map((match) => match[1]!)
    if (classes.length === 0) {
      violations.push({
        rule: 'class-missing',
        file,
        message: `${file} 找不到 \`export class X implements MigrationInterface\`，无法校验类名后缀。`,
      })
    } else if (parsed !== null) {
      for (const className of classes) {
        const suffix = className.slice(-13)
        if (!/^\d{13}$/.test(suffix) || suffix !== parsed.expectedClassSuffix) {
          violations.push({
            rule: 'class-suffix',
            file,
            message: `类名 ${className} 的最后 13 位应为 ${parsed.expectedClassSuffix}（= 文件名前缀 ${parsed.date}${parsed.time ?? ''} 按 TypeORM 13 位 timestamp 规则归一：8 位日期补 00000 / 14 位截前 13 位），实际为 ${suffix}。TypeORM 以 \`className.slice(-13)\` 解析 timestamp，且必须大于历史 epoch 以保持 revert 顺序。`,
          })
        }
      }
    }
  }

  // 账本里任何一条 hash 都应在目录里能找到（改名后内容不变仍算找到）；旧路径存在但内容被改的已经在上面报 legacy-modified。
  for (const item of baseline) {
    if (hashPresent.has(item.sha256)) continue
    if (baselinePathPresent.has(item.originalPath)) continue
    violations.push({
      rule: 'legacy-missing',
      file: item.originalPath,
      message: `冻结的历史 migration 缺失：${item.originalPath}（sha256 ${item.sha256.slice(0, 12)}…）在目录里找不到；历史只读，不应删除（若已改名，请保持内容 hash 不变）。`,
    })
  }

  return {
    dir,
    files: reportFiles,
    violations,
    warnings,
    legacyCount: reportFiles.filter((file) => file.legacy).length,
    newCount: reportFiles.filter((file) => !file.legacy).length,
  }
}
