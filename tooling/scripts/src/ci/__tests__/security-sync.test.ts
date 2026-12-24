/**
 * 本地核心投影 `security:sync` 的离线 / 锁步 / 漂移用例。
 *
 * 判据：① 已提交的 `osv-scanner.toml` 能由当前账本按文件头的生成日逐字重建（账本变更未
 * 重跑同步即红）；② 同步只写 OSV 投影、不 touch 可选 GitHub triage 文件；③ 同步路径不读
 * token、不调用 fetch；④ 未知参数（含刻意不提供的 `--check`）响亮失败。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { AUDIT_BASELINE_FILE } from '../audit-gate.ts'
import { buildOsvConfig, OSV_CONFIG_FILE, readSecurityLedgers } from '../security-policy.ts'
import { main, syncSecurityProjections } from '../security-sync.ts'

const OSV_PATH = path.join(REPO_ROOT, OSV_CONFIG_FILE)

function generatedOnFrom(text: string): string {
  const generatedOn = /^# 合计 .*；生成日 (\d{4}-\d{2}-\d{2})，/m.exec(text)?.[1]
  expect(generatedOn, 'osv-scanner.toml 文件头缺少生成日').toBeDefined()
  return generatedOn!
}

describe('security:sync —— 本地核心 OSV 投影', () => {
  it('已提交投影与当前账本逐字锁步；账本变化会产生可检出的漂移文本', () => {
    const ledgers = readSecurityLedgers()
    const committed = fs.readFileSync(OSV_PATH, 'utf8')
    const generatedOn = generatedOnFrom(committed)
    const rebuilt = buildOsvConfig(ledgers.exceptionEntries, ledgers.baseline, generatedOn)
    expect(rebuilt.text).toBe(committed)

    const drifted = buildOsvConfig(
      ledgers.exceptionEntries,
      [
        ...ledgers.baseline,
        { ghsa: 'GHSA-0000-0000-0001', pkg: 'fixture-pkg', reason: 'drift fixture' },
      ],
      generatedOn,
    )
    expect(drifted.text).not.toBe(committed)
    expect(drifted.text).toContain('GHSA-0000-0000-0001')
  })

  it('只写 osv-scanner.toml，不读 token、不调用 fetch（临时 repo 根离线执行）', () => {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-security-sync-'))
    const savedToken = process.env.GITHUB_TOKEN
    const savedGhToken = process.env.GH_TOKEN
    const originalFetch = globalThis.fetch
    try {
      fs.copyFileSync(
        path.join(REPO_ROOT, 'dependency-exceptions.yaml'),
        path.join(repoRoot, 'dependency-exceptions.yaml'),
      )
      fs.mkdirSync(path.dirname(path.join(repoRoot, AUDIT_BASELINE_FILE)), { recursive: true })
      fs.copyFileSync(
        path.join(REPO_ROOT, AUDIT_BASELINE_FILE),
        path.join(repoRoot, AUDIT_BASELINE_FILE),
      )
      delete process.env.GITHUB_TOKEN
      delete process.env.GH_TOKEN
      globalThis.fetch = (() => {
        throw new Error('security:sync 不允许网络请求')
      }) as typeof fetch

      const result = syncSecurityProjections({ repoRoot, generatedOn: '2026-12-24' })
      expect(result.baselinePresent).toBe(true)
      expect(result.generatedOn).toBe('2026-12-24')
      expect(result.file).toBe(path.join(repoRoot, OSV_CONFIG_FILE))

      const written = fs.readFileSync(result.file, 'utf8')
      expect(written).toBe(result.config.text)
      expect(written).toContain('audit-baseline.json')
      expect(written).not.toContain('上游无补丁')
      expect(written).not.toContain('文件尾「残余」注释')
      // 同步只写核心 OSV 投影：不创建可选 GitHub triage 产物。
      expect(
        fs.existsSync(path.join(repoRoot, 'tooling/scripts/src/ci/dependabot-triage-rule.txt')),
      ).toBe(false)
    } finally {
      globalThis.fetch = originalFetch
      if (savedToken === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = savedToken
      if (savedGhToken === undefined) delete process.env.GH_TOKEN
      else process.env.GH_TOKEN = savedGhToken
      fs.rmSync(repoRoot, { recursive: true, force: true })
    }
  })

  it('拒绝未知参数（含刻意不提供的 --check）', () => {
    expect(() => main(['--check'])).toThrow(/不接受参数/)
    expect(() => main(['--emit-triage-rule'])).toThrow(/不接受参数/)
  })

  it('本地核心模块不 import GitHub 适配器、不读 token', () => {
    for (const file of ['security-policy.ts', 'security-sync.ts']) {
      const source = fs.readFileSync(path.join(REPO_ROOT, 'tooling/scripts/src/ci', file), 'utf8')
      expect(source).not.toMatch(/from ['"][^'"]*github/)
      expect(source).not.toContain('GITHUB_TOKEN')
      expect(source).not.toContain('security-reconcile')
    }
  })
})
