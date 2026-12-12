import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { writeAuthMetadataReport } from './auth-metadata.report'

/**
 * `pnpm walnut auth:manifest` 的执行面：由 tooling 命令经 Vitest 拉起，不在常规
 * `pnpm --filter @walnut/server test` 里跑（`AUTH_MANIFEST_OUT` 未设置时整组跳过）。
 *
 * 为什么借 Vitest：清单生成器要解析 `@walnut/contract` / `@walnut-server/*` 源码别名，
 * 仓内唯一具备这套解析能力的执行器就是 Vitest（不用 tsx / 手写 loader）。
 */

const outPath = process.env.AUTH_MANIFEST_OUT

describe.skipIf(outPath === undefined || outPath === '')('auth 覆盖清单生成', () => {
  it('写出清单，且扫描面有牙 + 零缺失', () => {
    const manifest = writeAuthMetadataReport(outPath!)

    expect(manifest.totals.handlers, JSON.stringify(manifest.totals)).toBeGreaterThan(0)
    expect(manifest.totals.controllers, JSON.stringify(manifest.totals)).toBeGreaterThan(0)
    expect(manifest.sourceDigest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(manifest.allZero, JSON.stringify(manifest.totals)).toBe(true)
  })
})
