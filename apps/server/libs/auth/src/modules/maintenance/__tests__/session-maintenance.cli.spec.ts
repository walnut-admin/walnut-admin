import type { ISessionMaintenanceReport } from '../session-maintenance.dto'
import { describe, expect, it } from 'vitest'
import {
  assertSessionMaintenanceTarget,
  formatSessionMaintenanceApply,
  formatSessionMaintenanceJson,
  formatSessionMaintenancePreview,
  formatSessionMaintenanceStats,
  parseSessionMaintenanceArgv,
  serializeSessionMaintenanceReport,
  serializeSessionMaintenanceResult,
} from '../session-maintenance.cli'

/**
 * 存量清理 CLI 的纯参数解析与输出格式：默认 dry-run，`--apply` 才写；
 * `--json` 只序列化白名单字段（jti / encrypted_token 不外泄）；
 * `--stats` 打 `[AuthMetrics] active_sessions`。
 */
const UUID_WITH_HYPHENS = '22222222-2222-4222-8222-222222222222'

describe('parseSessionMaintenanceArgv：默认 dry-run', () => {
  it('无参数 → preview + 人读输出', () => {
    expect(parseSessionMaintenanceArgv([])).toEqual({
      mode: 'preview',
      json: false,
      help: false,
      yes: false,
    })
  })

  it('--dry-run 显式声明观察模式（与默认同义）', () => {
    expect(parseSessionMaintenanceArgv(['--dry-run']).mode).toBe('preview')
  })

  it('--apply 必须带 --yes 才写', () => {
    expect(parseSessionMaintenanceArgv(['--apply', '--yes'])).toMatchObject({
      mode: 'apply',
      yes: true,
    })
  })

  it('--apply 缺 --yes → 拒绝（破坏性操作没有隐式确认）', () => {
    expect(() => parseSessionMaintenanceArgv(['--apply'])).toThrow(/--yes/)
  })

  it('--stats 打活跃会话基线', () => {
    expect(parseSessionMaintenanceArgv(['--stats']).mode).toBe('stats')
  })

  it('忽略 pnpm 透传的 -- 分隔符', () => {
    expect(parseSessionMaintenanceArgv(['--', '--apply', '--json', '--yes'])).toEqual({
      mode: 'apply',
      json: true,
      help: false,
      yes: true,
    })
  })

  it('--json 只影响输出格式', () => {
    expect(parseSessionMaintenanceArgv(['--json'])).toEqual({
      mode: 'preview',
      json: true,
      help: false,
      yes: false,
    })
  })

  it('--user 归一为无连字符小写；--device 原样保留', () => {
    const options = parseSessionMaintenanceArgv([
      '--user',
      UUID_WITH_HYPHENS.toUpperCase(),
      '--device',
      'd1_abcdefabcdefabcdefabcdefabcdefab',
    ])

    expect(options.userId).toBe(UUID_WITH_HYPHENS.replaceAll('-', ''))
    expect(options.deviceId).toBe('d1_abcdefabcdefabcdefabcdefabcdefab')
  })

  it('--expect-db / --expect-host 解析为目标断言', () => {
    expect(
      parseSessionMaintenanceArgv([
        '--apply',
        '--yes',
        '--expect-db',
        'walnut_pg',
        '--expect-host',
        'db.internal',
      ]),
    ).toMatchObject({
      mode: 'apply',
      expectDb: 'walnut_pg',
      expectHost: 'db.internal',
    })
  })

  it('--help / -h 输出帮助', () => {
    expect(parseSessionMaintenanceArgv(['--help']).help).toBe(true)
    expect(parseSessionMaintenanceArgv(['-h']).help).toBe(true)
  })
})

describe('parseSessionMaintenanceArgv：非法输入拒绝（不静默）', () => {
  it.each([
    [['--apply', '--dry-run'], /不能同时/],
    [['--apply'], /--yes/],
    [['--expect-db'], /--expect-db 缺少/],
    [['--expect-host'], /--expect-host 缺少/],
    [['--stats', '--apply'], /--stats/],
    [['--stats', '--user', UUID_WITH_HYPHENS], /--stats/],
    [['--unknown'], /不认识的参数/],
    [['--user'], /--user 缺少/],
    [['--device'], /--device 缺少/],
    [['--user', 'not-a-uuid'], /--user 必须是 UUID/],
    [['stray'], /位置参数/],
  ])('argv=%j → 抛错 %s', (argv, pattern) => {
    expect(() => parseSessionMaintenanceArgv(argv)).toThrow(pattern)
  })
})

function report(): ISessionMaintenanceReport {
  return {
    total: 1,
    byClientType: { miniapp: 1 },
    byRealm: { app: 1 },
    byReason: { user_realm_mismatch: 1 },
    userIds: ['u1'],
    deviceIds: ['d1'],
    rows: [
      {
        id: 'r1',
        userId: 'u1',
        deviceId: 'd1',
        clientType: 'miniapp',
        realm: 'app',
        userRealm: 'admin',
        sessionId: 's1',
        expiredAt: new Date('2026-12-18T00:00:00.000Z'),
        createdAt: new Date('2026-12-11T00:00:00.000Z'),
        reasons: ['user_realm_mismatch'],
      },
    ],
  }
}

const TARGET = { host: 'db.internal', port: 5432, database: 'walnut_pg', role: 'walnut' }

describe('apply 目标断言（--expect-db / --expect-host）', () => {
  it('不传 expect → 放行（dry-run / 明确知道目标时）', () => {
    expect(() =>
      assertSessionMaintenanceTarget(
        { mode: 'apply', json: false, help: false, yes: true },
        TARGET,
      ),
    ).not.toThrow()
  })

  it('expect 匹配 → 放行', () => {
    expect(() =>
      assertSessionMaintenanceTarget(
        {
          mode: 'apply',
          json: false,
          help: false,
          yes: true,
          expectDb: 'walnut_pg',
          expectHost: 'db.internal',
        },
        TARGET,
      ),
    ).not.toThrow()
  })

  it.each([
    [{ expectDb: 'other_db' }, /expect-db/],
    [{ expectHost: 'other-host' }, /expect-host/],
  ])('expect 不匹配 → 拒绝 %j', (extra, pattern) => {
    expect(() =>
      assertSessionMaintenanceTarget(
        { mode: 'apply', json: false, help: false, yes: true, ...extra },
        TARGET,
      ),
    ).toThrow(pattern)
  })

  it('target 信封进入 JSON（含 role，不含 password）', () => {
    const json = formatSessionMaintenanceJson(
      serializeSessionMaintenanceResult(TARGET, serializeSessionMaintenanceReport(report())),
    )

    expect(json).toContain('"target"')
    expect(json).toContain('"database": "walnut_pg"')
    expect(json).toContain('"role": "walnut"')
    expect(json).not.toContain('password')
  })
})

describe('输出格式：人读摘要 / JSON 白名单', () => {
  it('preview 人读摘要含 dry-run 与 total，并明确提示未写入', () => {
    const text = formatSessionMaintenancePreview(report())

    expect(text).toContain('[SessionMaintenance] dry-run')
    expect(text).toContain('total=1')
    expect(text).toContain('--apply')
  })

  it('apply 摘要含 revoked / sessionKeysRevoked / failures', () => {
    const text = formatSessionMaintenanceApply({
      ...report(),
      revoked: 1,
      sessionKeysRevoked: 1,
      sessionKeysRetried: 0,
      sessionKeyDeleteFailures: 0,
      failedSessionKeys: [],
    })

    expect(text).toContain('[SessionMaintenance] apply')
    expect(text).toContain('revoked=1')
    expect(text).toContain('sessionKeysRevoked=1')
    expect(text).toContain('sessionKeysRetried=0')
    expect(text).toContain('sessionKeyDeleteFailures=0')
  })

  it('apply 摘要列出失败会话键并提示可重跑重试', () => {
    const text = formatSessionMaintenanceApply({
      ...report(),
      revoked: 1,
      sessionKeysRevoked: 0,
      sessionKeysRetried: 0,
      sessionKeyDeleteFailures: 1,
      failedSessionKeys: [{ userId: 'u1', deviceId: 'd1', sessionId: 's1' }],
    })

    expect(text).toContain('failedSessionKeys=')
    expect(text).toContain('"sessionId":"s1"')
    expect(text).toContain('forceQuitOnline')
  })

  it('stats 摘要以 [AuthMetrics] active_sessions 开头', () => {
    const text = formatSessionMaintenanceStats({
      total: 2,
      byClientType: { 'admin-web': 1, miniapp: 1 },
      byRealm: { admin: 1, app: 1 },
    })

    expect(text).toContain('[AuthMetrics] active_sessions total=2')
    expect(text).toContain('"admin-web":1')
  })

  it('json 只序列化白名单字段：上游混入的 jti / encryptedToken 不外泄', () => {
    const hostile = report()
    ;(hostile.rows[0] as never as Record<string, unknown>).jti = 'raw-jti-value'
    ;(hostile.rows[0] as never as Record<string, unknown>).encryptedToken = 'raw-token-value'

    const serialized = serializeSessionMaintenanceReport(hostile)
    const json = formatSessionMaintenanceJson(serialized)

    expect(json).not.toContain('raw-jti-value')
    expect(json).not.toContain('raw-token-value')
    expect(json).not.toContain('jti')
  })
})
