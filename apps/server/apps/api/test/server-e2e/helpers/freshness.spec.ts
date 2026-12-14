import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertServerDistFresh,
  findNewestServerSourceFile,
  SERVER_E2E_SKIP_FRESHNESS_ENV,
} from './freshness'

/**
 * dist 新鲜度守卫的单测：源码改了但没重建时，真实 server e2e 必须启动前 fail，
 * 而不是对着旧 dist 跑出绿。
 */

const tempRoots: string[] = []

function createServerRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'walnut-se2e-freshness-'))
  tempRoots.push(root)
  return root
}

/** 写文件并把 mtime 固定到指定时刻（秒级精度足够区分先后） */
function writeWithMtime(file: string, mtimeMs: number, content = 'export {}\n'): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content)
  utimesSync(file, mtimeMs / 1000, mtimeMs / 1000)
}

function entryPathOf(root: string): string {
  return path.join(root, 'dist/apps/api/src/main.js')
}

const BASE = Date.UTC(2026, 0, 1, 0, 0, 0)

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('assertServerDistFresh', () => {
  it('产物晚于全部源码 → 通过（含 apps/api/src、libs、migrations 三层）', () => {
    const root = createServerRoot()
    writeWithMtime(path.join(root, 'apps/api/src/main.ts'), BASE)
    writeWithMtime(path.join(root, 'libs/auth/src/auth.service.ts'), BASE + 1_000)
    writeWithMtime(path.join(root, 'apps/api/migrations/1700000000000-init.ts'), BASE + 2_000)
    writeWithMtime(entryPathOf(root), BASE + 3_000)

    expect(() => assertServerDistFresh({ serverRoot: root, skip: false })).not.toThrow()
  })

  it('源码晚于产物 → 抛错并提示 build 命令（不静默测试旧产物）', () => {
    const root = createServerRoot()
    writeWithMtime(entryPathOf(root), BASE)
    writeWithMtime(path.join(root, 'apps/api/src/modules/auth/auth.service.ts'), BASE + 5_000)

    expect(() => assertServerDistFresh({ serverRoot: root, skip: false })).toThrow(
      /dist 产物不新鲜[\s\S]*pnpm --filter @walnut\/server build/,
    )
  })

  it('测试文件（*.spec.ts / __tests__）更新不触发重建要求', () => {
    const root = createServerRoot()
    writeWithMtime(entryPathOf(root), BASE + 1_000)
    writeWithMtime(path.join(root, 'apps/api/src/demo.ts'), BASE)
    writeWithMtime(path.join(root, 'apps/api/src/demo.spec.ts'), BASE + 5_000)
    writeWithMtime(path.join(root, 'apps/api/src/__tests__/demo.ts'), BASE + 6_000)

    expect(() => assertServerDistFresh({ serverRoot: root, skip: false })).not.toThrow()
    expect(findNewestServerSourceFile(root)?.relativePath).toBe('apps/api/src/demo.ts')
  })

  it('产物缺失 → 抛错并提示 build 命令', () => {
    const root = createServerRoot()
    writeWithMtime(path.join(root, 'apps/api/src/main.ts'), BASE)

    expect(() => assertServerDistFresh({ serverRoot: root, skip: false })).toThrow(
      /找不到构建产物[\s\S]*pnpm --filter @walnut\/server build/,
    )
  })

  it('skip=1 仅供诊断：陈旧产物也不抛错', () => {
    const root = createServerRoot()
    writeWithMtime(entryPathOf(root), BASE)
    writeWithMtime(path.join(root, 'apps/api/src/main.ts'), BASE + 5_000)

    expect(() => assertServerDistFresh({ serverRoot: root, skip: true })).not.toThrow()
  })

  it('源码目录不存在 / 为空 → 不误杀（由构建产物存在性单独判定）', () => {
    const root = createServerRoot()
    writeWithMtime(entryPathOf(root), BASE)

    expect(findNewestServerSourceFile(root)).toBeNull()
    expect(() => assertServerDistFresh({ serverRoot: root, skip: false })).not.toThrow()
  })

  it('报告跳过的 env 名是稳定常量（脚本 / 文档共用）', () => {
    expect(SERVER_E2E_SKIP_FRESHNESS_ENV).toBe('SERVER_E2E_SKIP_FRESHNESS')
  })
})
