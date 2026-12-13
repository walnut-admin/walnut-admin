import type { IAuthMetadataReport } from './auth-metadata.report'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  computeAuthAdmissionSourceDigest,
  listAuthAdmissionSourceFiles,
  resolveAuthAdmissionSourceDigest,
} from '@walnut-server/config/utils/auth-admission-source-digest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildAuthMetadataReportJson,
  isAuthMetadataIsoTimestamp,
  writeAuthMetadataReport,
} from './auth-metadata.report'

/**
 * K6 清单落盘面：形状、幂等、digest 稳定性。
 *
 * 启动闸的判定（零值伪造 / digest 不匹配 / allow-stale）在
 * `libs/config/src/__tests__/auth-enforce.spec.ts`；这里只钉生成器的契约。
 */

const FIXED_TIME = '2026-12-13T00:00:00.000Z'
const DIGEST_A = `sha256:${'a'.repeat(64)}`
const DIGEST_B = `sha256:${'b'.repeat(64)}`

function reportWith(
  totals: Partial<IAuthMetadataReport['totals']> = {},
  generatedAt = FIXED_TIME,
): IAuthMetadataReport {
  return {
    generatedAt,
    totals: {
      handlers: 243,
      controllers: 55,
      missingRealm: 0,
      missingClient: 0,
      missingCategory: 0,
      classLevelPublicNotNarrowed: 0,
      publicMissingReason: 0,
      sockets: 1,
      socketMessageHandlers: 1,
      socketsUncovered: 0,
      ...totals,
    },
    groups: [],
    sockets: [],
  }
}

/** 最小源码树 fixture：两个有效文件 + 各类必须排除的文件 */
function makeSourceTree(root: string): void {
  mkdirSync(join(root, 'apps', 'api', 'src'), { recursive: true })
  mkdirSync(join(root, 'libs', 'foo', 'src'), { recursive: true })
  mkdirSync(join(root, 'libs', 'config', 'src'), { recursive: true })
  mkdirSync(join(root, 'libs', 'foo', 'src', '__tests__'), { recursive: true })
  mkdirSync(join(root, 'apps', 'api', 'src', 'node_modules'), { recursive: true })
  mkdirSync(join(root, 'apps', 'api', 'src', 'dist'), { recursive: true })

  // 源码树识别标记（与真实仓库同名；dist 只有 .js，不会被误判）
  writeFileSync(join(root, 'apps', 'api', 'src', 'main.ts'), 'export {}\n')
  writeFileSync(join(root, 'libs', 'config', 'src', 'index.ts'), 'export {}\n')
  writeFileSync(join(root, 'apps', 'api', 'src', 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(root, 'libs', 'foo', 'src', 'b.ts'), 'export const b = 2\n')
  // 以下都必须被排除
  writeFileSync(join(root, 'apps', 'api', 'src', 'a.spec.ts'), 'x')
  writeFileSync(join(root, 'apps', 'api', 'src', 'a.test.ts'), 'x')
  writeFileSync(join(root, 'apps', 'api', 'src', 'types.d.ts'), 'x')
  writeFileSync(join(root, 'apps', 'api', 'src', 'node_modules', 'dep.ts'), 'x')
  writeFileSync(join(root, 'apps', 'api', 'src', 'dist', 'built.ts'), 'x')
  writeFileSync(join(root, 'libs', 'foo', 'src', '__tests__', 'b.spec.ts'), 'x')
}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'walnut-auth-manifest-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('清单 JSON：形状与 allZero', () => {
  it('报告 totals 映射为清单 totals，零缺失 → allZero=true', () => {
    const manifest = buildAuthMetadataReportJson(reportWith(), DIGEST_A, FIXED_TIME)

    expect(manifest).toEqual({
      generatedAt: FIXED_TIME,
      sourceDigest: DIGEST_A,
      totals: {
        handlers: 243,
        controllers: 55,
        missingRealm: 0,
        missingCategory: 0,
        missingPublicReason: 0,
        classPublicUnscoped: 0,
        socketUncovered: 0,
      },
      allZero: true,
    })
  })

  it.each([
    ['missingRealm', 'missingRealm'],
    ['missingCategory', 'missingCategory'],
    ['missingPublicReason', 'publicMissingReason'],
    ['classPublicUnscoped', 'classLevelPublicNotNarrowed'],
    ['socketUncovered', 'socketsUncovered'],
  ] as const)('%s 非零 → allZero=false', (manifestKey, reportKey) => {
    const manifest = buildAuthMetadataReportJson(
      reportWith({ [reportKey]: 2 }),
      DIGEST_A,
      FIXED_TIME,
    )

    expect(manifest.totals[manifestKey]).toBe(2)
    expect(manifest.allZero).toBe(false)
  })

  it('同源码同 digest + 同 generatedAt → 字节稳定', () => {
    const a = JSON.stringify(
      buildAuthMetadataReportJson(reportWith(), DIGEST_A, FIXED_TIME),
      null,
      2,
    )
    const b = JSON.stringify(
      buildAuthMetadataReportJson(reportWith(), DIGEST_A, FIXED_TIME),
      null,
      2,
    )

    expect(a).toBe(b)
  })

  it('generatedAt 判据是严格 ISO（启动闸共用）', () => {
    expect(isAuthMetadataIsoTimestamp(FIXED_TIME)).toBe(true)
    expect(isAuthMetadataIsoTimestamp('2026-12-13')).toBe(false)
    expect(isAuthMetadataIsoTimestamp('not-a-date')).toBe(false)
    expect(isAuthMetadataIsoTimestamp(undefined)).toBe(false)
  })
})

describe('writeAuthMetadataReport：落盘与幂等', () => {
  it('写出 { generatedAt, sourceDigest, totals, allZero }，2 空格缩进 + 末尾换行', () => {
    const outPath = join(dir, 'nested', 'auth-admission-coverage.json')
    const manifest = writeAuthMetadataReport(outPath, {
      report: reportWith(),
      sourceDigest: DIGEST_A,
      generatedAt: FIXED_TIME,
    })

    const raw = readFileSync(outPath, 'utf8')
    expect(raw.endsWith('\n')).toBe(true)
    expect(JSON.parse(raw)).toEqual(manifest)
    expect(Object.keys(manifest).sort()).toEqual([
      'allZero',
      'generatedAt',
      'sourceDigest',
      'totals',
    ])
  })

  it('同 digest 重复写同一路径 → 沿用 generatedAt（git diff 幂等）', () => {
    const outPath = join(dir, 'manifest.json')
    const first = writeAuthMetadataReport(outPath, {
      report: reportWith(),
      sourceDigest: DIGEST_A,
      generatedAt: FIXED_TIME,
    })
    const firstBytes = readFileSync(outPath, 'utf8')

    const second = writeAuthMetadataReport(outPath, {
      report: reportWith(),
      sourceDigest: DIGEST_A,
    })

    expect(second.generatedAt).toBe(first.generatedAt)
    expect(readFileSync(outPath, 'utf8')).toBe(firstBytes)
  })

  it('digest 变了 → 落新 generatedAt（不沿用旧值）', () => {
    const outPath = join(dir, 'manifest.json')
    writeAuthMetadataReport(outPath, {
      report: reportWith(),
      sourceDigest: DIGEST_A,
      generatedAt: FIXED_TIME,
    })

    const next = writeAuthMetadataReport(outPath, {
      report: reportWith(),
      sourceDigest: DIGEST_B,
    })

    expect(next.sourceDigest).toBe(DIGEST_B)
    expect(next.generatedAt).not.toBe(FIXED_TIME)
  })
})

describe('源码 digest：扫描面与稳定性', () => {
  it('按相对路径字典序列出源码，排除测试 / 声明 / node_modules / dist / __tests__', () => {
    makeSourceTree(dir)

    expect(listAuthAdmissionSourceFiles(dir)).toEqual([
      'apps/api/src/a.ts',
      'apps/api/src/main.ts',
      'libs/config/src/index.ts',
      'libs/foo/src/b.ts',
    ])
    expect(computeAuthAdmissionSourceDigest(dir)).toMatch(/^sha256:[0-9a-f]{64}$/)
    // 文件内容不变 → digest 不变（创建顺序 / 遍历顺序不影响）
    expect(computeAuthAdmissionSourceDigest(dir)).toBe(computeAuthAdmissionSourceDigest(dir))
  })

  it('源码内容变化 → digest 变化', () => {
    makeSourceTree(dir)
    const before = computeAuthAdmissionSourceDigest(dir)

    writeFileSync(join(dir, 'apps', 'api', 'src', 'a.ts'), 'export const a = 3\n')

    expect(computeAuthAdmissionSourceDigest(dir)).not.toBe(before)
  })

  it('没有 pnpm-workspace 标记 → contract 目录不纳入扫描面（dist-only 镜像不报错）', () => {
    makeSourceTree(dir)
    const contractDir = join(dir, 'packages', 'platform-any', 'contract', 'src')
    mkdirSync(contractDir, { recursive: true })
    writeFileSync(join(contractDir, 'client.ts'), 'export const Realm = {}\n')

    expect(listAuthAdmissionSourceFiles(dir)).toEqual([
      'apps/api/src/a.ts',
      'apps/api/src/main.ts',
      'libs/config/src/index.ts',
      'libs/foo/src/b.ts',
    ])
  })

  it('repo root 存在 → contract 源码用仓库相对路径纳入扫描面，内容参与 digest', () => {
    makeSourceTree(dir)
    writeFileSync(join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
    const contractDir = join(dir, 'packages', 'platform-any', 'contract', 'src')
    mkdirSync(contractDir, { recursive: true })
    const clientFile = join(contractDir, 'client.ts')
    writeFileSync(clientFile, 'export const Realm = { ADMIN: "admin" } as const\n')
    // 排除规则对 contract 扫描根同样生效
    writeFileSync(join(contractDir, 'client.spec.ts'), 'x')

    expect(listAuthAdmissionSourceFiles(dir)).toEqual([
      'apps/api/src/a.ts',
      'apps/api/src/main.ts',
      'libs/config/src/index.ts',
      'libs/foo/src/b.ts',
      'packages/platform-any/contract/src/client.ts',
    ])

    const before = computeAuthAdmissionSourceDigest(dir)
    writeFileSync(clientFile, 'export const Realm = { ADMIN: "admin", APP: "app" } as const\n')

    expect(computeAuthAdmissionSourceDigest(dir)).not.toBe(before)
  })

  it('默认生成器使用与扫描器同一个文件清单（report.sourceDigest == 现算 digest）', () => {
    // 真实仓库（cwd = apps/server）；只断言同一来源，不写文件。
    const manifest = buildAuthMetadataReportJson()

    expect(manifest.sourceDigest).toBe(computeAuthAdmissionSourceDigest())
    expect(manifest.totals.handlers).toBeGreaterThan(0)
    expect(manifest.totals.controllers).toBeGreaterThan(0)
  })

  it('真实仓库：contract 源码进入扫描面（ClientType / Realm 直接决定准入语义）', () => {
    const files = listAuthAdmissionSourceFiles()

    expect(files).toContain('apps/api/src/main.ts')
    expect(files).toContain('packages/platform-any/contract/src/client.ts')
    // 排除规则对 contract 扫描根同样生效
    expect(files).not.toContain('packages/platform-any/contract/src/index.test.ts')

    expect(computeAuthAdmissionSourceDigest()).toBe(buildAuthMetadataReportJson().sourceDigest)
  })
})

describe('运行期 digest 解析：源码树 / 构建产物', () => {
  it('真实仓库（源码树）解析结果与现算一致', () => {
    expect(resolveAuthAdmissionSourceDigest()).toBe(computeAuthAdmissionSourceDigest())
  })

  it('生产镜像（无源码）从 dist 根的 auth-admission-source-digest.json 读取', () => {
    const distRoot = join(dir, 'dist')
    const moduleDir = join(distRoot, 'libs', 'config', 'src', 'utils')
    mkdirSync(moduleDir, { recursive: true })
    // dist 根同样有 apps/api/src 与 libs（.js 产物）—— 不能被误判成源码树
    mkdirSync(join(distRoot, 'apps', 'api', 'src'), { recursive: true })
    writeFileSync(join(distRoot, 'apps', 'api', 'src', 'main.js'), 'x')
    mkdirSync(join(distRoot, 'libs', 'config', 'src'), { recursive: true })
    writeFileSync(join(distRoot, 'libs', 'config', 'src', 'index.js'), 'x')
    writeFileSync(
      join(distRoot, 'auth-admission-source-digest.json'),
      JSON.stringify({ sourceDigest: DIGEST_A }),
    )

    expect(resolveAuthAdmissionSourceDigest(moduleDir)).toBe(DIGEST_A)
  })

  it('源码树存在时 artifact 不一致 → null（fail-closed，不信任陈旧 / 伪造 artifact）', () => {
    makeSourceTree(dir)
    writeFileSync(
      join(dir, 'auth-admission-source-digest.json'),
      JSON.stringify({ sourceDigest: DIGEST_B }),
    )

    expect(resolveAuthAdmissionSourceDigest(dir)).toBeNull()

    const isolated = mkdtempSync(join(tmpdir(), 'walnut-auth-digest-empty-'))
    try {
      expect(resolveAuthAdmissionSourceDigest(isolated)).toBeNull()
    } finally {
      rmSync(isolated, { recursive: true, force: true })
    }
  })

  it('源码树存在且 artifact 与源码现算一致 → 返回源码 digest', () => {
    makeSourceTree(dir)
    const sourceDigest = computeAuthAdmissionSourceDigest(dir)
    writeFileSync(join(dir, 'auth-admission-source-digest.json'), JSON.stringify({ sourceDigest }))

    expect(resolveAuthAdmissionSourceDigest(dir)).toBe(sourceDigest)
  })

  it('镜像内 dist artifact 与上层源码树冲突 → null；一致 → 源码 digest', () => {
    makeSourceTree(dir)
    const distRoot = join(dir, 'dist')
    const moduleDir = join(distRoot, 'libs', 'config', 'src', 'utils')
    mkdirSync(moduleDir, { recursive: true })
    const artifact = join(distRoot, 'auth-admission-source-digest.json')

    writeFileSync(artifact, JSON.stringify({ sourceDigest: DIGEST_B }))
    expect(resolveAuthAdmissionSourceDigest(moduleDir)).toBeNull()

    const sourceDigest = computeAuthAdmissionSourceDigest(dir)
    writeFileSync(artifact, JSON.stringify({ sourceDigest }))
    expect(resolveAuthAdmissionSourceDigest(moduleDir)).toBe(sourceDigest)
  })
})
