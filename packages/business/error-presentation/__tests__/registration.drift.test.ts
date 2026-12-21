import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 新 business 包的**登记面**守护（照 `packages/business/README.md §5` 清单）：
 * package.json 形态 / turbo 三轴 tags / workspace fixed 组 / knip / commitlint scope /
 * release attribution / check-cycles 扫描面 / 组 README 子包表。
 *
 * 任何一项漏登记都会在这里变红（比等到 `pnpm change check` / `boundaries` / 发版归属时才炸更早）。
 */

const PACKAGE_ROOT = join(import.meta.dirname, '..')
const REPO_ROOT = join(PACKAGE_ROOT, '..', '..', '..')

function read(rel: string): string {
  return readFileSync(join(REPO_ROOT, rel), 'utf8')
}

interface Manifest {
  name?: string
  version?: string
  private?: boolean
  sideEffects?: boolean
  type?: string
  exports?: Record<string, string>
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  walnut?: Record<string, unknown>
}

const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as Manifest

describe('package.json 形态（对齐 packages/business/request；纯源码直消费）', () => {
  it('包名 @walnut/error-presentation / 与 fixed 组同版本 / private / ESM / sideEffects:false', () => {
    expect(manifest.name).toBe('@walnut/error-presentation')
    // 版本由 fixed 组统一 bump（pnpm release），断言与同组兄弟包锁步而不是写死某个版本号。
    const sibling = JSON.parse(read('packages/business/request/package.json')) as Manifest
    expect(manifest.version).toBe(sibling.version)
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(manifest.private).toBe(true)
    expect(manifest.type).toBe('module')
    expect(manifest.sideEffects).toBe(false)
  })

  it('exports：根入口 + 子路径通配都指源码（无 build 产物）', () => {
    expect(manifest.exports).toEqual({
      '.': './src/index.ts',
      './*': './src/*.ts',
    })
    expect(existsSync(join(PACKAGE_ROOT, 'src', 'index.ts'))).toBe(true)
    expect(existsSync(join(PACKAGE_ROOT, 'src', 'resolve.ts'))).toBe(true)
  })

  it('scripts 与 request 同形：build 占位 / lint / types:check / test；无 tsdown / IIFE 产物', () => {
    expect(manifest.scripts?.build).toContain('pure source')
    expect(manifest.scripts?.lint).toBeTruthy()
    expect(manifest.scripts?.['types:check']).toBe('tsrs --noEmit --pretty')
    expect(manifest.scripts?.test).toBe('vitest run')
    expect(Object.keys(manifest.scripts ?? {})).not.toContain('build:lib')
    expect(existsSync(join(PACKAGE_ROOT, 'tsdown.config.ts'))).toBe(false)
    expect(existsSync(join(PACKAGE_ROOT, 'src', 'iife.ts'))).toBe(false)
  })

  it('依赖仅 @walnut/contract（workspace:*）；devDeps 只含测试 / 类型工具链', () => {
    expect(manifest.dependencies).toEqual({ '@walnut/contract': 'workspace:*' })
    expect(Object.keys(manifest.scripts ?? {})).toEqual(
      expect.arrayContaining([
        'build',
        'clean',
        'clean:all',
        'lint',
        'lint:fix',
        'test',
        'test:watch',
        'types:check',
      ]),
    )
  })

  it('walnut 元数据标注 platform=any / runtime=none', () => {
    expect(manifest.walnut).toMatchObject({ platform: 'any', runtime: 'none' })
  })
})

describe('子包 turbo.json：三轴 tags + 空 build outputs', () => {
  // turbo.json 是 JSONC（带 `//` 注释，与 request 同形）：去掉整行注释再解析。
  const turbo = JSON.parse(
    readFileSync(join(PACKAGE_ROOT, 'turbo.json'), 'utf8').replace(/^\s*\/\/.*$/gm, ''),
  ) as {
    tags?: string[]
    tasks?: { build?: { outputs?: unknown[] } }
  }

  it('tags = kind-lib + platform-any + layer-infra（与 request 同轴）', () => {
    expect(turbo.tags).toEqual(['kind-lib', 'platform-any', 'layer-infra'])
  })

  it('build 任务是纯源码占位：outputs: []', () => {
    expect(turbo.tasks?.build?.outputs).toEqual([])
  })
})

describe('仓库登记面（漏一项会红）', () => {
  it('pnpm-workspace.yaml：fixed 组含 @walnut/error-presentation；packages 含 packages/business/*', () => {
    const workspace = read('pnpm-workspace.yaml')
    expect(workspace).toMatch(/^\s+- '@walnut\/error-presentation'$/m)
    expect(workspace).toMatch(/^\s+- 'packages\/business\/\*'$/m)
  })

  it('knip.config.ts：登记 packages/business/error-presentation 的 project', () => {
    expect(read('knip.config.ts')).toContain("'packages/business/error-presentation'")
  })

  it('commitlint-config：SCOPES 含 error-presentation', () => {
    expect(read('tooling/commitlint-config/index.ts')).toMatch(/^\s+'error-presentation',$/m)
  })

  it('release attribution：error-presentation → @walnut/error-presentation（真实包名）', () => {
    const attribution = read('tooling/release/src/release/attribution.ts')
    expect(attribution).toMatch(/'error-presentation': '@walnut\/error-presentation'/)
  })

  it('check-cycles：SCAN_ROOTS 与 WORKSPACE_SOURCES 都含本包（白名单式，漏了不进循环门禁）', () => {
    const cycles = read('tooling/scripts/src/ci/check-cycles.ts')
    expect(cycles).toContain("'packages/business/error-presentation/src'")
    expect(cycles).toMatch(
      /'@walnut\/error-presentation': 'packages\/business\/error-presentation\/src'/,
    )
  })

  it('组 README 的「当前子包」表列出本包', () => {
    const readme = read('packages/business/README.md')
    expect(readme).toContain('`@walnut/error-presentation`')
    expect(readme).toContain('error-presentation/README.md')
  })

  it('包 README 存在且写明边界（只依赖 @walnut/contract / 不 import UI·request·SDK）', () => {
    const readme = readFileSync(join(PACKAGE_ROOT, 'README.md'), 'utf8')
    expect(readme).toContain('@walnut/contract')
    expect(readme).toContain('resolveErrorPresentation')
    expect(readme).toContain('describeSessionEndNotice')
    expect(readme).toContain('@walnut/request')
  })
})
