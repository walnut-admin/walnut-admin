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
  WARN_IGNORE_FILE,
} from '../contract-diff.ts'

const files = {
  base: path.join(REPO_ROOT, 'tmp', 'base.json'),
  revision: path.join(REPO_ROOT, 'tmp', 'current.json'),
  approved: path.join(REPO_ROOT, 'tmp', 'approved-breakings.txt'),
  warnIgnored: path.join(REPO_ROOT, 'tmp', 'warn-ignore.txt'),
}

describe('oasdiffArgs —— 两条获取通道', () => {
  it('本机二进制：breaking + 两个文件 + 显式 fail-on WARN + 两份 ignore', () => {
    expect(oasdiffArgs('binary', files)).toEqual([
      'breaking',
      files.base,
      files.revision,
      '--fail-on',
      'WARN',
      '--err-ignore',
      files.approved,
      '--warn-ignore',
      files.warnIgnored,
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
    expect(argv).toContain('/specs/warn-ignore.txt')
    expect(argv).toContain('--fail-on')
    expect(argv).toContain(FAIL_ON)
  })

  it('镜像可被环境变量覆盖（本地 docker 回退不锁死 tag）', () => {
    expect(oasdiffArgs('docker', files, 'tufin/oasdiff:v1.41.0')).toContain('tufin/oasdiff:v1.41.0')
  })

  it('不依赖 oasdiff 的默认 fail-on：argv 里必须显式写出来（C12 起档位为 WARN）', () => {
    // 1.41.0 实测：不给 --fail-on 时只打印统计、退出码 0 —— 那会让这段门禁永远绿。
    // C12 起档位收紧到 WARN：ERR 与未入账的 WARN 都必须非零退出。
    expect(FAIL_ON).toBe('WARN')
    for (const kind of ['binary', 'docker'] as const) {
      const argv = oasdiffArgs(kind, files)
      expect(argv).toContain('--fail-on')
      expect(argv[argv.indexOf('--fail-on') + 1]).toBe(FAIL_ON)
      expect(argv).toContain('--warn-ignore')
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

  it('全部 change 被两份 ignore 吃掉（`No breaking changes to report…`）也读成全 0', () => {
    // C12 收紧到 --fail-on WARN 且全部条目入账后，1.41.0 打的是这句（不是 No changes）
    expect(parseTally('No breaking changes to report, but the specs are different.')).toEqual({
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

/** 账本里的变更行（去掉空行与 # 注释） */
function ledgerLines(rel: string): string[] {
  return readFileSync(path.join(REPO_ROOT, rel), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'))
}

describe('已批准的 breaking 账本（ERR + WARN 两份）', () => {
  it('每行都是 `METHOD /path <说明>` 形态（ignore 的匹配靠这三段；空表合法）', () => {
    // 合并进 main 后整表清空（甚至删文件）是文档承诺的路径：空表 = 无已批准项，
    // contract:diff 照常按 --fail-on WARN 出结果。所以这里只钉行形态，**不**要求非空。
    for (const rel of [APPROVED_BREAKINGS_FILE, WARN_IGNORE_FILE]) {
      const bad = ledgerLines(rel).filter(
        // 允许根路径 `GET /`（`\S*`）；其余路径仍须非空且带说明。
        (line) => !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \/\S* \S+/.test(line.trim()),
      )
      expect(bad, `${rel} 有非 \`METHOD /path <说明>\` 形态的行`).toEqual([])
    }
  })

  it('warn 账本当前入账 1410 条（C0 3 / C2 20 / C6 57 / R1-K7 13 / realm-floor 44 / BE-07 1 / Round7 1 / Round12 v3 error-code enum 1265 / G1 6）—— 删行即红，证明档位确实在判 WARN', () => {
    // 这是一次性账本（合并后清空），数量在这里只是「C12 收敛 + round2 收口时的快照」；清空后本用例
    // 会随账本一起删（见文件头生命周期）。分组数比总数更重要：漏一组说明来源没对齐。
    const lines = ledgerLines(WARN_IGNORE_FILE)
    expect(lines).toHaveLength(1410)
    const addedEnumValues = lines.filter((line) => line.includes('added the new'))
    expect(addedEnumValues).toHaveLength(1321) // 原 56 + Round12 v3 error-code enum 1265（G1 是 became optional，不计入）
    // Round12：全局响应壳 code 枚举新增 40125–40129；每个端点 5 行（含 GET /），共 253 × 5。
    expect(addedEnumValues.filter((line) => /`4012[5-9]\.00`/.test(line))).toHaveLength(1265)
    // 原有 auth-log 枚举 9 条；Round12 的 5 个全局错误码另计（见上），不混入本组。
    expect(
      addedEnumValues.filter(
        (line) => line.includes('/system/log/auth') && !/`4012[5-9]\.00`/.test(line),
      ),
    ).toHaveLength(9)
    // realm-floor：4 个 auth-policy 端点 × 11 个既有来源字段（新增来源字段不构成枚举 breaking）
    const realmFloor = addedEnumValues.filter((line) => line.includes('realm-floor'))
    expect(realmFloor).toHaveLength(44)
    expect(new Set(realmFloor.map((line) => line.split(' ').slice(0, 2).join(' ')))).toEqual(
      new Set([
        'GET /system/auth/policy',
        'GET /system/auth/policy/{realm}/{clientType}',
        'PATCH /system/auth/policy/{realm}/{clientType}',
        'PATCH /system/auth/policy/{realm}/{clientType}/status',
      ]),
    )
    // C2 组：4 type-changed + 16 required-removed（locale 18 + log/operate 2）；Round7 另加 1 type-changed
    expect(lines.filter((line) => line.includes('`type` changed'))).toHaveLength(5)
    expect(lines.filter((line) => line.includes('removed the required property'))).toHaveLength(20)
    expect(lines.filter((line) => line.includes('/data/sessionKey'))).toHaveLength(4)
    // C6 57 条 + BE-07 userName request-property-removed 1 条
    expect(lines.filter((line) => line.includes('request property'))).toHaveLength(58)
    // G1：3 个 policy-center mutation 端点 × effective / mode 两个响应字段 became optional
    const becameOptional = lines.filter((line) => line.includes('became optional'))
    expect(becameOptional).toHaveLength(6)
    expect(becameOptional.filter((line) => line.includes('/data/effective'))).toHaveLength(3)
    expect(becameOptional.filter((line) => line.includes('/data/mode'))).toHaveLength(3)
    expect(new Set(becameOptional.map((line) => line.split(' ').slice(0, 2).join(' ')))).toEqual(
      new Set([
        'PATCH /system/policy-center/app-settings',
        'PATCH /system/policy-center/modes',
        'POST /system/policy-center/rollback',
      ]),
    )
  })
})
