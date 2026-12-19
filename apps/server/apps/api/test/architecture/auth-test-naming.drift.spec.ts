import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 认证测试命名守卫：`describe` / `it` / `test` 标题描述行为，不携带批次编号或优先级标签
 * （这类临时编号会随批次归档腐烂，且读测试列表时看不出被测行为）。扫描面覆盖
 * auth / identity / 账号安全 API 测试、集成 / server-e2e 与 apps/api/src 单测；
 * 证据留在测试体 / 提交历史里。
 *
 * 例外：ALLOWLIST 只减不增。每条 allowlist 必须仍对应真实违规（清理后必须同步删除，
 * 否则本 spec 红），防止 allowlist 静默增长 / 留残。
 */
const SCAN_ROOTS = [
  'libs/auth/src',
  'libs/identity/src',
  'apps/api/src',
  'apps/api/test/api/auth',
  'apps/api/test/api/system/policy-center',
  'apps/api/test/api/system/user',
  'apps/api/test/api/system/auth-client-policy.api-spec.ts',
  'apps/api/test/api/system/auth-client-policy-realm-gate.api-spec.ts',
  'apps/api/test/integration',
  'apps/api/test/server-e2e',
] as const

const ALLOWLIST = new Set<string>([])

const BATCH_ID_PATTERN =
  /\b(?:R\d+(?:-[A-Za-z0-9]+)?|BE-\d+|CL-\d+|TS-\d+|W-\d+|P\d+(?:-[A-Za-z0-9]+)?|K\d+[a-z]?|F-\d+|AU-\d+|OBS-\d+|REV-[A-Z]+-\d+|D\d+[a-z]?)\b|问题\s*\d+|批次\s*\d+/g

const TEST_TITLE_PATTERN =
  /\b(?:describe|it|test)(?:\.\w+)?\(\s*(?<quote>['"`])((?:\\.|(?!\k<quote>).)*)\k<quote>/g

const TEST_FILE_PATTERN = /\.(?:spec|api-spec|int-spec)\.ts$/
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-stage'])

function walkTestFiles(target: string, out: string[] = []): string[] {
  const absolute = resolve(process.cwd(), target)

  let stats
  try {
    stats = statSync(absolute)
  } catch {
    return out
  }

  // 文件根（如 auth-client-policy.api-spec.ts）：直接收，不再 readdirSync 触发 ENOTDIR
  if (stats.isFile()) {
    if (TEST_FILE_PATTERN.test(absolute)) out.push(absolute)
    return out
  }
  if (!stats.isDirectory()) return out

  let entries
  try {
    entries = readdirSync(absolute, { withFileTypes: true })
  } catch {
    return out
  }

  for (const entry of entries) {
    const path = join(absolute, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walkTestFiles(path, out)
      continue
    }
    if (TEST_FILE_PATTERN.test(entry.name)) out.push(path)
  }

  return out
}

/** 相对路径 → 该文件所有批次编号违规（不应用 allowlist，供 monotonic 断言） */
function collectViolationsByFile(): Map<string, string[]> {
  const byFile = new Map<string, string[]>()

  for (const root of SCAN_ROOTS) {
    for (const file of walkTestFiles(root)) {
      const rel = relative(process.cwd(), file).split('\\').join('/')
      const text = readFileSync(file, 'utf8')
      const violations: string[] = []

      for (const match of text.matchAll(TEST_TITLE_PATTERN)) {
        const title = match[2] ?? ''
        BATCH_ID_PATTERN.lastIndex = 0
        if (!BATCH_ID_PATTERN.test(title)) continue
        const line = text.slice(0, match.index).split('\n').length
        violations.push(`${rel}:${line} → ${title}`)
      }

      if (violations.length > 0) byFile.set(rel, violations)
    }
  }

  return byFile
}

function findViolations(): string[] {
  const byFile = collectViolationsByFile()
  return [...byFile.entries()]
    .filter(([rel]) => !ALLOWLIST.has(rel))
    .flatMap(([, violations]) => violations)
}

describe('认证测试命名 drift：标题不含批次编号', () => {
  it('扫描面非空（目录 / 文件根 / .int-spec.ts 改坏时守卫必须失效报警）', () => {
    for (const dir of [
      'libs/auth/src',
      'libs/identity/src',
      'apps/api/src',
      'apps/api/test/api/auth',
      'apps/api/test/api/system/policy-center',
      'apps/api/test/api/system/user',
      'apps/api/test/integration',
      'apps/api/test/server-e2e',
    ]) {
      expect(walkTestFiles(dir).length, `扫描根 ${dir} 为空`).toBeGreaterThan(0)
    }
    // 文件根必须被 walker 识别（旧实现 readdirSync(file) 的 ENOTDIR 被 catch 吞掉 → 静默跳过）
    expect(walkTestFiles('apps/api/test/api/system/auth-client-policy.api-spec.ts')).toHaveLength(1)
    expect(
      walkTestFiles('apps/api/test/api/system/auth-client-policy-realm-gate.api-spec.ts'),
    ).toHaveLength(1)
    // .int-spec.ts 必须纳入扫描面
    expect(
      walkTestFiles('apps/api/test/integration').some((file) => file.endsWith('.int-spec.ts')),
    ).toBe(true)
  })

  it('allowlist 只减不增：每条仍对应真实违规（清理后必须同步移除，避免残留在 allowlist）', () => {
    const byFile = collectViolationsByFile()
    const stale = [...ALLOWLIST].filter((entry) => (byFile.get(entry)?.length ?? 0) === 0)

    expect(
      stale,
      '以下 allowlist 条目已无违规（或文件已不在扫描面）：请从 ALLOWLIST 移除；allowlist 只减不增',
    ).toEqual([])
  })

  it('allowlist 基线必须为空（只减不增：新增白名单条目会立即红，防止静默放宽）', () => {
    expect(
      ALLOWLIST.size,
      'ALLOWLIST 当前基线为 0；请把测试标题改成行为命名，而不是往白名单里加条目',
    ).toBe(0)
  })

  it('describe/it/test 标题以行为命名，不含 R1/R2/BE/TS/P/W/K/F/AU 等批次编号', () => {
    expect(
      findViolations(),
      '请把测试标题改成行为描述（批次编号留在注释 / 提交历史里）；allowlist 只减不增',
    ).toEqual([])
  })
})
