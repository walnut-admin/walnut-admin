/**
 * `contract:diff` 的机械审计：两条 oasdiff 通道的 argv、统计行解析、CI / 本地的分派口径、
 * 已批准 breaking 账本的形态。真跑（git show 基线 + oasdiff）由命令自己承担；这里钉的是
 * 「判据形态」——例如 docker 通道漏挂载、`--fail-on` 漏写（1.41.0 实测默认不断红），
 * 症状都是「门禁永远绿」。
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  APPROVED_BREAKINGS_FILE,
  DEFAULT_OASDIFF_DOCKER_IMAGE,
  FAIL_ON,
  isCi,
  oasdiffArgs,
  parseTally,
  resolveDockerImage,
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

describe('resolveDockerImage —— OASDIFF_DOCKER_IMAGE 覆盖（不是注释里的空承诺）', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('未设置 / 空串 / 纯空白都落到默认镜像', () => {
    expect(resolveDockerImage({})).toBe(DEFAULT_OASDIFF_DOCKER_IMAGE)
    expect(resolveDockerImage({ OASDIFF_DOCKER_IMAGE: '' })).toBe(DEFAULT_OASDIFF_DOCKER_IMAGE)
    expect(resolveDockerImage({ OASDIFF_DOCKER_IMAGE: '   ' })).toBe(DEFAULT_OASDIFF_DOCKER_IMAGE)
  })

  it('覆盖值去首尾空白后生效（钉版本 tag / 换镜像源）', () => {
    expect(resolveDockerImage({ OASDIFF_DOCKER_IMAGE: ' tufin/oasdiff:v1.41.0 ' })).toBe(
      'tufin/oasdiff:v1.41.0',
    )
  })

  it('默认参数读 process.env（vi.stubEnv 走真实取值路径）', () => {
    vi.stubEnv('OASDIFF_DOCKER_IMAGE', 'example.test/oasdiff:pinned')
    expect(resolveDockerImage()).toBe('example.test/oasdiff:pinned')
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

  it('每行都是 `METHOD /path <说明>` 形态（err-ignore 的匹配靠这三段；空表合法）', () => {
    // 合并进 main 后整表清空（甚至删文件）是文档承诺的路径：空表 = 无已批准项，
    // contract:diff 照常按 --fail-on ERR 出结果。所以这里只钉行形态，**不**要求非空。
    const bad = lines.filter(
      (line) => !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \/\S+ \S+/.test(line.trim()),
    )
    expect(bad).toEqual([])
  })
})
