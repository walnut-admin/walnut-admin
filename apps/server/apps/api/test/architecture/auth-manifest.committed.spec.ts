import type { IAuthMetadataManifest } from './auth-metadata.report'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import {
  AUTH_ADMISSION_SOURCE_DIGEST_PATTERN,
  computeAuthAdmissionSourceDigest,
} from '@walnut-server/config/utils/auth-admission-source-digest'
import { describe, expect, it } from 'vitest'
import {
  AUTH_METADATA_MANIFEST_MISSING_KEYS,
  isAuthMetadataIsoTimestamp,
} from './auth-metadata.report'

/**
 * 已提交清单（`apps/server/auth-admission-coverage.json`）的过期门禁。
 *
 * 生产 all/default-deny 启动闸会比对清单的 `sourceDigest`；这里把同一判定前移到
 * `pnpm test`：改了 controller / libs 源码却忘了重新生成清单时当场失败，而不是等生产启动。
 * LINK: apps/docs/src/zh-CN/content/backend/permissions/runbook.md
 */

// vitest 的 cwd 是 apps/server（`pnpm --filter @walnut/server test` 与 CI 的 turbo test 都这样跑）
const SERVER_ROOT = resolve(process.cwd())
const MANIFEST_PATH = resolve(SERVER_ROOT, 'auth-admission-coverage.json')

/** 与 digest 工具识别源码树的标记一致：cwd 跑偏时先在这里红 */
const SERVER_ROOT_MARKERS = ['apps/api/src/main.ts', 'libs/config/src/index.ts'] as const

const MANIFEST_TOTALS_KEYS = [
  'handlers',
  'controllers',
  'missingRealm',
  'missingCategory',
  'missingPublicReason',
  'classPublicUnscoped',
  'socketUncovered',
] as const

const REGENERATE_HINT = '源码已改，先跑 `pnpm walnut auth:manifest` 并提交清单。'

function readCommittedManifest(): IAuthMetadataManifest {
  try {
    return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as IAuthMetadataManifest
  } catch (error) {
    throw new Error(`读不到已提交的清单 ${MANIFEST_PATH}。${REGENERATE_HINT}`, { cause: error })
  }
}

describe('已提交清单：落点', () => {
  it('就在默认落点（repo 相对 apps/server/auth-admission-coverage.json）', () => {
    for (const marker of SERVER_ROOT_MARKERS) {
      expect(existsSync(resolve(SERVER_ROOT, marker)), `cwd 不是 apps/server：缺少 ${marker}`).toBe(
        true,
      )
    }

    const repoRoot = resolve(SERVER_ROOT, '..', '..')
    expect(existsSync(resolve(repoRoot, 'pnpm-workspace.yaml'))).toBe(true)
    expect(resolve(repoRoot, 'apps', 'server', 'auth-admission-coverage.json')).toBe(MANIFEST_PATH)
    expect(
      existsSync(MANIFEST_PATH),
      `缺少默认落点的清单：${MANIFEST_PATH}（改过 --out 就把文件放回默认落点）`,
    ).toBe(true)
  })
})

describe('已提交清单：形状', () => {
  it('generatedAt 严格 ISO，sourceDigest 形如 sha256:<64hex>', () => {
    const manifest = readCommittedManifest()

    expect(isAuthMetadataIsoTimestamp(manifest.generatedAt), manifest.generatedAt).toBe(true)
    expect(manifest.sourceDigest, manifest.sourceDigest).toMatch(
      AUTH_ADMISSION_SOURCE_DIGEST_PATTERN,
    )
  })

  it('totals 恰有七个非负整数键，扫描面非空', () => {
    const manifest = readCommittedManifest()
    expect(
      manifest.totals !== null && typeof manifest.totals === 'object',
      '清单缺少 totals 对象',
    ).toBe(true)

    expect(Object.keys(manifest.totals).sort()).toEqual([...MANIFEST_TOTALS_KEYS].sort())
    for (const key of MANIFEST_TOTALS_KEYS) {
      const value = manifest.totals[key]
      expect(Number.isInteger(value), `${key}=${String(value)} 不是整数`).toBe(true)
      expect(value, `${key}=${String(value)} 不是非负整数`).toBeGreaterThanOrEqual(0)
    }

    expect(manifest.totals.handlers, JSON.stringify(manifest.totals)).toBeGreaterThan(0)
    expect(manifest.totals.controllers, JSON.stringify(manifest.totals)).toBeGreaterThan(0)
  })

  it('五个缺失计数全为 0，allZero=true', () => {
    const manifest = readCommittedManifest()

    for (const key of AUTH_METADATA_MANIFEST_MISSING_KEYS) {
      expect(manifest.totals[key], JSON.stringify(manifest.totals)).toBe(0)
    }
    expect(manifest.allZero, JSON.stringify(manifest.totals)).toBe(true)
  })
})

describe('已提交清单：与当前源码同步', () => {
  it('sourceDigest == 现算 digest（过期清单必须重新生成）', () => {
    const manifest = readCommittedManifest()
    const currentDigest = computeAuthAdmissionSourceDigest(SERVER_ROOT)

    expect(
      manifest.sourceDigest,
      `提交的 auth-admission-coverage.json 已过期：` +
        `sourceDigest=${manifest.sourceDigest}，当前源码=${currentDigest}。${REGENERATE_HINT}`,
    ).toBe(currentDigest)
  })
})
