import type { runArgs } from '../../lib/child-run.ts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PreconditionError, ViolationError } from '../../lib/errors.ts'
import {
  AUTH_MANIFEST_DEFAULT_RELATIVE_PATH,
  formatAuthManifestSummary,
  generateAuthManifest,
  main,
  parseAuthManifestArgs,
} from '../manifest.ts'

/**
 * `pnpm walnut auth:manifest` 的命令层：参数、默认落点、子进程接线、读回校验。
 *
 * 真正的扫描 / 落盘在 `apps/server` 的生成器（`writeAuthMetadataReport`），其契约由
 * server 侧用例钉；这里用注入的 `run` 模拟「Vitest 写出了清单」。
 */

const FIXED_TIME = '2026-12-13T00:00:00.000Z'
const DIGEST = `sha256:${'a'.repeat(64)}`

const VALID_MANIFEST = {
  generatedAt: FIXED_TIME,
  sourceDigest: DIGEST,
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
}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'walnut-auth-manifest-cli-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('参数解析', () => {
  it('缺省落点是仓库内的 apps/server/auth-admission-coverage.json', () => {
    const repoRoot = join(dir, 'repo')
    const parsed = parseAuthManifestArgs([], { repoRoot, cwd: repoRoot })

    expect(parsed).toEqual({
      outPath: join(repoRoot, AUTH_MANIFEST_DEFAULT_RELATIVE_PATH),
      help: false,
    })
  })

  it('--out 相对路径按 cwd 解析，绝对路径原样', () => {
    const repoRoot = join(dir, 'repo')
    const cwd = join(dir, 'work')
    expect(
      parseAuthManifestArgs(['--out', 'custom/manifest.json'], {
        repoRoot,
        cwd,
      }).outPath,
    ).toBe(join(cwd, 'custom/manifest.json'))

    const absolute = join(dir, 'absolute.json')
    expect(parseAuthManifestArgs(['--out', absolute], { repoRoot }).outPath).toBe(absolute)
  })

  it('--help / -h 进入帮助模式', () => {
    expect(parseAuthManifestArgs(['--help']).help).toBe(true)
    expect(parseAuthManifestArgs(['-h']).help).toBe(true)
  })

  it('--out 缺值 / 未知参数 → 前置条件错误', () => {
    expect(() => parseAuthManifestArgs(['--out'])).toThrow(PreconditionError)
    expect(() => parseAuthManifestArgs(['--bogus'])).toThrow(/不认识的参数/)
  })
})

describe('generateAuthManifest', () => {
  function fakeRun(
    manifest: unknown,
    calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }>,
  ): typeof runArgs {
    return async (_cmd, args, options) => {
      calls.push({ args: [...args], env: options?.env ?? {} })
      const outPath = String(options?.env?.AUTH_MANIFEST_OUT)
      writeFileSync(outPath, JSON.stringify(manifest))
      return { code: 0 }
    }
  }

  it('经 @walnut/server 的 Vitest 生成器写文件，并把落点经 AUTH_MANIFEST_OUT 传下去', async () => {
    const outPath = join(dir, 'nested', 'manifest.json')
    const calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = []
    const manifest = await generateAuthManifest(
      { outPath, help: false },
      { run: fakeRun(VALID_MANIFEST, calls), pnpmBin: 'pnpm', repoRoot: join(dir, 'repo') },
    )

    expect(manifest).toEqual(VALID_MANIFEST)
    expect(readFileSync(outPath, 'utf8')).toContain(DIGEST)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.args).toEqual([
      '--filter',
      '@walnut/server',
      'exec',
      'vitest',
      'run',
      '--config',
      './apps/api/vitest.config.ts',
      'apps/api/test/architecture/auth-manifest.generate.spec.ts',
    ])
    expect(calls[0]!.env.AUTH_MANIFEST_OUT).toBe(outPath)
  })

  it('生成器没写出清单 / 形状不对 / totals 缺失 / allZero 自相矛盾 → 违规错误', async () => {
    const noopRun: typeof runArgs = async () => ({ code: 0 })
    await expect(
      generateAuthManifest(
        { outPath: join(dir, 'missing.json'), help: false },
        { run: noopRun, pnpmBin: 'pnpm', repoRoot: join(dir, 'repo') },
      ),
    ).rejects.toThrow(ViolationError)

    const cases: unknown[] = [
      { generatedAt: FIXED_TIME },
      { ...VALID_MANIFEST, totals: { handlers: 243, controllers: 55 } },
      { ...VALID_MANIFEST, totals: { ...VALID_MANIFEST.totals, missingCategory: 1 } },
    ]

    for (const [index, manifest] of cases.entries()) {
      const calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = []
      await expect(
        generateAuthManifest(
          { outPath: join(dir, `bad-${index}.json`), help: false },
          { run: fakeRun(manifest, calls), pnpmBin: 'pnpm', repoRoot: join(dir, 'repo') },
        ),
        `case ${index}`,
      ).rejects.toThrow(ViolationError)
    }
  })

  it('allZero=false → 清单仍写出，但命令以违规收场', async () => {
    const outPath = join(dir, 'not-zero.json')
    const calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = []
    const notZero = {
      ...VALID_MANIFEST,
      totals: { ...VALID_MANIFEST.totals, missingCategory: 2 },
      allZero: false,
    }

    await expect(
      main(['--out', outPath], {
        run: fakeRun(notZero, calls),
        pnpmBin: 'pnpm',
        repoRoot: join(dir, 'repo'),
      }),
    ).rejects.toThrow(/准入元数据未清零/)

    expect(JSON.parse(readFileSync(outPath, 'utf8')).totals.missingCategory).toBe(2)
  })

  it('main 成功路径打印摘要（含 digest 与计数）', async () => {
    const outPath = join(dir, 'ok.json')
    const calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = []

    await expect(
      main(['--out', outPath], {
        run: fakeRun(VALID_MANIFEST, calls),
        pnpmBin: 'pnpm',
        repoRoot: join(dir, 'repo'),
      }),
    ).resolves.toBeUndefined()
  })
})

describe('formatAuthManifestSummary', () => {
  it('仓库内路径显示为相对路径，缺计数求和', () => {
    const repoRoot = join(dir, 'repo')
    const summary = formatAuthManifestSummary(
      join(repoRoot, AUTH_MANIFEST_DEFAULT_RELATIVE_PATH),
      {
        ...VALID_MANIFEST,
        totals: { ...VALID_MANIFEST.totals, missingRealm: 1, socketUncovered: 2 },
        allZero: false,
      },
      repoRoot,
    )

    expect(summary).toContain('apps/server/auth-admission-coverage.json')
    expect(summary).toContain('missing=3')
    expect(summary).toContain(`sourceDigest=${DIGEST}`)
    expect(summary).toContain('allZero=false')
  })
})
