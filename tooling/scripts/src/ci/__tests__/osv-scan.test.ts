/**
 * osv-scanner 本地入口的纯逻辑：argv 形态与安装指引。
 *
 * 真跑扫描依赖网络到 OSV.dev 与本机二进制，不在单测里做（CI 的 weekly workflow 才是权威面）；
 * 用例钉住的是「配置必须显式传给 osv、只扫根锁、版本号在指引里可核对」。
 */

import { describe, expect, it } from 'vitest'
import {
  isCi,
  OSV_CONFIG_FILE,
  OSV_LOCKFILE,
  OSV_SCANNER_VERSION,
  osvInstallHint,
  osvScanArgs,
} from '../osv-scan.ts'

describe('osvScanArgs —— 扫描形态', () => {
  it('只扫根锁 + 显式 --config（不依赖 osv 的目录发现）', () => {
    expect(osvScanArgs()).toEqual([
      'scan',
      'source',
      '-L',
      'pnpm-lock.yaml',
      '--config',
      'osv-scanner.toml',
    ])
    expect(osvScanArgs()).not.toContain('-r')
    expect(OSV_LOCKFILE).toBe('pnpm-lock.yaml')
    expect(OSV_CONFIG_FILE).toBe('osv-scanner.toml')
  })

  it('参数可覆盖（D8 per-root 扫描 / 临时验证脚本复用）', () => {
    expect(osvScanArgs('other/pnpm-lock.yaml', 'other/osv-scanner.toml')).toEqual([
      'scan',
      'source',
      '-L',
      'other/pnpm-lock.yaml',
      '--config',
      'other/osv-scanner.toml',
    ])
  })
})

describe('osvInstallHint —— 版本钉法与通道', () => {
  it('版本与 CI / 文档同源，指引里能直接核对', () => {
    const hint = osvInstallHint()
    expect(OSV_SCANNER_VERSION).toBe('v2.7.1')
    expect(hint).toContain(OSV_SCANNER_VERSION)
    expect(hint).toContain('osv-scanner_windows_amd64.exe')
    expect(hint).toContain('osv-scanner_linux_amd64')
    expect(hint).toContain('osv-scanner_SHA256SUMS')
    expect(hint).toContain('go install')
    // 社区 npm 包装默认不用（多一层供应链面），指引里必须写明
    expect(hint).toContain('社区 npm 包装不用')
  })
})

describe('isCi —— 缺失工具的判红口径', () => {
  it('isCi 只认 GITHUB_ACTIONS=true（本地缺失走 SKIP）', () => {
    expect(isCi({ GITHUB_ACTIONS: 'true' })).toBe(true)
    expect(isCi({ GITHUB_ACTIONS: 'TRUE' })).toBe(true)
    expect(isCi({})).toBe(false)
    expect(isCi({ GITHUB_ACTIONS: 'false' })).toBe(false)
  })
})
