/**
 * `contract:diff` 的机械审计：两条 oasdiff 通道的 argv、统计行解析、CI / 本地的分派口径、
 * 已批准 breaking 账本的形态。真跑（git show 基线 + oasdiff）由命令自己承担；这里钉的是
 * 「判据形态」——例如 docker 通道漏挂载、`--fail-on` 漏写（1.41.0 实测默认不断红），
 * 症状都是「门禁永远绿」。
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  APPROVED_BREAKINGS_FILE,
  DEFAULT_OASDIFF_DOCKER_IMAGE,
  FAIL_ON,
  isCi,
  oasdiffArgs,
  parseTally,
} from '../contract-diff.ts'

const files = {
  base: path.join(REPO_ROOT, 'tmp', 'base.json'),
  revision: path.join(REPO_ROOT, 'tmp', 'current.json'),
  approved: path.join(REPO_ROOT, 'tmp', 'approved-breakings.txt'),
}

describe('oasdiffArgs —— 两条获取通道', () => {
  it('本机二进制：breaking + 两个文件 + 显式 fail-on ERR + err-ignore', () => {
    expect(oasdiffArgs('binary', files)).toEqual([
      'breaking',
      files.base,
      files.revision,
      '--fail-on',
      'ERR',
      '--err-ignore',
      files.approved,
    ])
  })

  it('docker：挂载临时目录到 /specs，容器内用绝对路径，入口仍是 oasdiff', () => {
    const argv = oasdiffArgs('docker', files)
    expect(argv.slice(0, 2)).toEqual(['run', '--rm'])
    expect(argv).toContain(`${path.dirname(files.base)}:/specs`)
    expect(argv).toContain(DEFAULT_OASDIFF_DOCKER_IMAGE)
    expect(argv).toContain('/specs/base.json')
    expect(argv).toContain('/specs/current.json')
    expect(argv).toContain('/specs/approved-breakings.txt')
    expect(argv).toContain('--fail-on')
    expect(argv).toContain(FAIL_ON)
  })

  it('镜像可被环境变量覆盖（本地 docker 回退不锁死 tag）', () => {
    expect(oasdiffArgs('docker', files, 'tufin/oasdiff:v1.41.0')).toContain('tufin/oasdiff:v1.41.0')
  })

  it('不依赖 oasdiff 的默认 fail-on：argv 里必须显式写出来', () => {
    // 1.41.0 实测：不给 --fail-on 时只打印统计、退出码 0 —— 那会让这段门禁永远绿
    for (const kind of ['binary', 'docker'] as const) {
      expect(oasdiffArgs(kind, files)).toContain('--fail-on')
    }
  })
})

describe('parseTally —— 统计行', () => {
  it('多条目：changes / error / warning / info', () => {
    expect(parseTally('119 changes: 39 error, 80 warning, 0 info')).toEqual({
      changes: 119,
      errors: 39,
      warnings: 80,
      infos: 0,
    })
  })

  it('单条目走单数形态', () => {
    expect(parseTally('1 change: 1 error, 0 warning, 0 info')).toEqual({
      changes: 1,
      errors: 1,
      warnings: 0,
      infos: 0,
    })
  })

  it('零差异（`No changes detected`）读成全 0，而不是「读不到」', () => {
    expect(parseTally('No changes detected')).toEqual({
      changes: 0,
      errors: 0,
      warnings: 0,
      infos: 0,
    })
  })

  it('读不到统计行 ⇒ null（调用方用通用文案兜底，不瞎猜）', () => {
    expect(parseTally('')).toBeNull()
    expect(parseTally('something went wrong')).toBeNull()
  })
})

describe('isCi —— 本地跳过 / CI 判红的分派开关', () => {
  it('isCi：GITHUB_ACTIONS=true（大小写不敏感）才算 CI', () => {
    expect(isCi({ GITHUB_ACTIONS: 'true' })).toBe(true)
    expect(isCi({ GITHUB_ACTIONS: 'TRUE' })).toBe(true)
    expect(isCi({ GITHUB_ACTIONS: 'false' })).toBe(false)
    expect(isCi({})).toBe(false)
  })
})

describe('已批准 breaking 账本', () => {
  const lines = readFileSync(path.join(REPO_ROOT, APPROVED_BREAKINGS_FILE), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'))

  it('不是空表（空表 = 当前分支相对 main 的 39 条已批准 breaking 没人记账）', () => {
    expect(lines.length).toBeGreaterThan(0)
  })

  it('每条都是 `METHOD /path <说明>` 形态（err-ignore 的匹配靠这三段）', () => {
    const bad = lines.filter(
      (line) => !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \/\S+ \S+/.test(line.trim()),
    )
    expect(bad).toEqual([])
  })
})
