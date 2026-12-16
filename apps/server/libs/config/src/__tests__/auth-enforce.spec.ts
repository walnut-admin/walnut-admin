import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { plainToClass } from 'class-transformer'
import { validateSync } from 'class-validator'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildAuthConfig } from '../modules/auth.config'
import {
  assertAuthAdmissionCoverageManifest,
  assertAuthObserveAllowedInProd,
  legacyAuthEnvWarnings,
  readAuthAdmissionMode,
  readAuthBooleanFlag,
} from '../utils/auth-enforce'
import { assertAuthEnforceEnv, EnvironmentVariables, validateConfig } from '../validation'
// class-transformer 的装饰器元数据依赖 reflect-metadata（app 侧由 main.ts 引入，单测需自带）
import 'reflect-metadata'

/**
 * K6 · `AUTH_ADMISSION_MODE` 唯一准入开关。
 * 旧 `AUTH_REALM_ENFORCE` / `AUTH_CLIENT_ENFORCE` / `AUTH_ADMISSION_OBLIGATIONS`
 * 被完全忽略（脏值也不失败），只产生启动 warn。
 */

const LEGACY_ENVS = [
  'AUTH_REALM_ENFORCE',
  'AUTH_CLIENT_ENFORCE',
  'AUTH_ADMISSION_OBLIGATIONS',
] as const

describe('k6 · 旧开关被忽略 + 启动 warn', () => {
  it.each(LEGACY_ENVS)('%s 任意值（含脏值）都不再参与 config / 不启动失败', (name) => {
    for (const value of ['0', '1', 'true', 'false', 'yes', 'legacy', 'policy', '']) {
      expect(() => buildAuthConfig({ [name]: value })).not.toThrow()
      expect(buildAuthConfig({ [name]: value }).admission).toEqual({
        mode: 'observe',
        explicit: false,
      })
    }
  })

  it('legacyAuthEnvWarnings 只点名实际出现的旧 env（不做值解析）', () => {
    expect(legacyAuthEnvWarnings({})).toEqual([])
    expect(legacyAuthEnvWarnings({ AUTH_ADMISSION_MODE: 'all' })).toEqual([])

    const warnings = legacyAuthEnvWarnings({
      AUTH_REALM_ENFORCE: 'yes',
      AUTH_ADMISSION_OBLIGATIONS: 'policy',
    })

    expect(warnings).toHaveLength(2)
    expect(warnings.join('\n')).toContain('AUTH_REALM_ENFORCE')
    expect(warnings.join('\n')).toContain('AUTH_ADMISSION_OBLIGATIONS')
    expect(warnings.join('\n')).not.toContain('yes')
    expect(warnings.join('\n')).not.toContain('policy')
  })

  it('assertAuthEnforceEnv 只校验 AUTH_ADMISSION_MODE，旧 env 脏值放行', () => {
    expect(() =>
      assertAuthEnforceEnv({ AUTH_REALM_ENFORCE: 'yes', AUTH_CLIENT_ENFORCE: 'on' }),
    ).not.toThrow()
    expect(() => assertAuthEnforceEnv({ AUTH_ADMISSION_MODE: 'on' })).toThrow(/AUTH_ADMISSION_MODE/)
  })
})

describe('aUTH_ADMISSION_MODE：默认 observe、显式值、脏值启动失败', () => {
  it('未设置 / 空串 → observe 且 explicit=false', () => {
    expect(readAuthAdmissionMode(undefined)).toEqual({ mode: 'observe', explicit: false })
    expect(readAuthAdmissionMode('')).toEqual({ mode: 'observe', explicit: false })
    expect(readAuthAdmissionMode('   ')).toEqual({ mode: 'observe', explicit: false })
  })

  it('buildAuthConfig 默认 observe', () => {
    expect(buildAuthConfig({}).admission).toEqual({ mode: 'observe', explicit: false })
  })

  it.each(['observe', 'entry', 'all', 'default-deny'])(
    '显式 %s → 原值 + explicit=true',
    (value) => {
      expect(buildAuthConfig({ AUTH_ADMISSION_MODE: value.toUpperCase() }).admission).toEqual({
        mode: value,
        explicit: true,
      })
    },
  )

  it('脏值 → 启动失败且点名 env / 合法值域', () => {
    expect(() => buildAuthConfig({ AUTH_ADMISSION_MODE: 'enforce' })).toThrow(/AUTH_ADMISSION_MODE/)
    expect(() => buildAuthConfig({ AUTH_ADMISSION_MODE: 'enforce' })).toThrow(
      /observe\/entry\/all\/default-deny/,
    )
  })

  it('schema 层：AUTH_ADMISSION_MODE 只接受四个受控值', () => {
    const errors = (value: string) =>
      validateSync(
        plainToClass(
          EnvironmentVariables,
          { AUTH_ADMISSION_MODE: value },
          { enableImplicitConversion: true },
        ),
        { skipMissingProperties: false },
      ).filter((error) => error.property === 'AUTH_ADMISSION_MODE')

    expect(errors('default-deny')).toEqual([])
    expect(errors('enforce')).toHaveLength(1)
  })
})

describe('数值 env 的空串语义（空键 = 未配置，不是 0）', () => {
  it('reuse 宽限空串 / 纯空白 → 10；显式 0 仍为 0', () => {
    expect(buildAuthConfig({ AUTH_RT_REUSE_GRACE_SECONDS: '' }).client.reuseGraceSeconds).toBe(10)
    expect(buildAuthConfig({ AUTH_RT_REUSE_GRACE_SECONDS: '   ' }).client.reuseGraceSeconds).toBe(
      10,
    )
    expect(buildAuthConfig({ AUTH_RT_REUSE_GRACE_SECONDS: '0' }).client.reuseGraceSeconds).toBe(0)
  })
})

describe('prod 未显式设置 AUTH_ADMISSION_MODE：机械闸', () => {
  it('production + 未设置 → 启动失败，点名 env 与豁免键', () => {
    expect(() => assertAuthObserveAllowedInProd({ NODE_ENV: 'production' })).toThrow(
      /AUTH_ADMISSION_MODE/,
    )
    expect(() => assertAuthObserveAllowedInProd({ NODE_ENV: 'production' })).toThrow(
      /AUTH_ALLOW_OBSERVE_IN_PROD/,
    )
  })

  it('production + 显式 observe（无豁免）→ 启动失败，点明 escape hatch', () => {
    expect(() =>
      assertAuthObserveAllowedInProd({
        NODE_ENV: 'production',
        AUTH_ADMISSION_MODE: 'observe',
      }),
    ).toThrow(/AUTH_ALLOW_OBSERVE_IN_PROD/)
    expect(() =>
      assertAuthObserveAllowedInProd({
        NODE_ENV: 'production',
        AUTH_ADMISSION_MODE: 'OBSERVE',
      }),
    ).toThrow(/observe/)
  })

  it('production + entry / all / default-deny → 放行（all / default-deny 覆盖清单由另一道闸校验）', () => {
    for (const mode of ['entry', 'all', 'default-deny'] as const) {
      expect(() =>
        assertAuthObserveAllowedInProd({ NODE_ENV: 'production', AUTH_ADMISSION_MODE: mode }),
      ).not.toThrow()
    }
  })

  it('allow observe in prod=1 显式豁免 → 放行（未设置 / 显式 observe 均可，仅临时窗口）', () => {
    expect(() =>
      assertAuthObserveAllowedInProd({
        NODE_ENV: 'production',
        AUTH_ALLOW_OBSERVE_IN_PROD: '1',
      }),
    ).not.toThrow()
    expect(() =>
      assertAuthObserveAllowedInProd({
        NODE_ENV: 'production',
        AUTH_ADMISSION_MODE: 'observe',
        AUTH_ALLOW_OBSERVE_IN_PROD: 'true',
      }),
    ).not.toThrow()
  })

  it('dev / stage 未设置 → 放行', () => {
    expect(() => assertAuthObserveAllowedInProd({ NODE_ENV: 'development' })).not.toThrow()
    expect(() => assertAuthObserveAllowedInProd({ NODE_ENV: 'stage' })).not.toThrow()
    expect(() => assertAuthObserveAllowedInProd({})).not.toThrow()
  })

  it('布尔豁免脏值 → 受控报错', () => {
    expect(() => readAuthBooleanFlag('yes', 'AUTH_ALLOW_OBSERVE_IN_PROD')).toThrow(
      /AUTH_ALLOW_OBSERVE_IN_PROD/,
    )
  })

  it('validateConfig 接线：production + 未设置 mode 时先于类校验抛错', () => {
    expect(() =>
      validateConfig({
        NODE_ENV: 'production',
        DATABASE_PG_APP_USER: 'walnut_app',
        DATABASE_PG_APP_PASS: 'a-strong-production-password',
      }),
    ).toThrow(/AUTH_ADMISSION_MODE/)
  })

  it('validateConfig 接线：production + 显式 observe 无豁免同样失败；带豁免放行该闸', () => {
    const base = {
      NODE_ENV: 'production',
      DATABASE_PG_APP_USER: 'walnut_app',
      DATABASE_PG_APP_PASS: 'a-strong-production-password',
    }
    expect(() => validateConfig({ ...base, AUTH_ADMISSION_MODE: 'observe' })).toThrow(/observe/)
    // 豁免后不再在该闸抛错（后续类校验因缺字段报错是另一层，断言信息不含 observe 闸文案）
    expect(() =>
      validateConfig({
        ...base,
        AUTH_ADMISSION_MODE: 'observe',
        AUTH_ALLOW_OBSERVE_IN_PROD: '1',
      }),
    ).not.toThrow(/生产禁止观察模式/)
  })
})

describe('k6 · 覆盖清单启动闸（production all / default-deny）', () => {
  let dir: string
  let manifestPath: string

  const MANIFEST_DIGEST = `sha256:${'a'.repeat(64)}`
  const MANIFEST_TIME = '2026-12-13T00:00:00.000Z'
  /** 固定注入的「当前时间」；日期判据用 UTC 日终，可精确测边界 */
  const FIXED_NOW = (): number => Date.parse('2026-12-13T12:00:00.000Z')
  const FUTURE_UNTIL = '2099-12-31'
  const EXPIRED_UNTIL = '2000-01-01'

  interface IManifestOverrides {
    totals?: Record<string, unknown>
    dropTotals?: readonly string[]
    generatedAt?: unknown
    sourceDigest?: unknown
    allZero?: unknown
  }

  function buildManifest(overrides: IManifestOverrides = {}) {
    const totals: Record<string, unknown> = {
      handlers: 243,
      controllers: 55,
      missingRealm: 0,
      missingCategory: 0,
      missingPublicReason: 0,
      classPublicUnscoped: 0,
      socketUncovered: 0,
      ...overrides.totals,
    }
    for (const key of overrides.dropTotals ?? []) delete totals[key]

    return {
      generatedAt: 'generatedAt' in overrides ? overrides.generatedAt : MANIFEST_TIME,
      sourceDigest: 'sourceDigest' in overrides ? overrides.sourceDigest : MANIFEST_DIGEST,
      totals,
      allZero: 'allZero' in overrides ? overrides.allZero : true,
    }
  }

  function writeManifest(name: string, content: unknown): string {
    const path = join(dir, name)
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
    return path
  }

  /** 跑一次启动闸；返回收集到的 warn（缺省注入「当前代码 digest = MANIFEST_DIGEST」） */
  function runGate(
    path: string,
    env: Record<string, unknown> = {},
    options: {
      currentSourceDigest?: string | null
      now?: () => number
    } = {},
  ): string[] {
    const warnings: string[] = []
    assertAuthAdmissionCoverageManifest(
      {
        NODE_ENV: 'production',
        AUTH_ADMISSION_MODE: 'all',
        AUTH_ADMISSION_COVERAGE_MANIFEST: path,
        ...env,
      },
      {
        currentSourceDigest: MANIFEST_DIGEST,
        warn: (message) => warnings.push(message),
        ...options,
      },
    )
    return warnings
  }

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'walnut-auth-manifest-'))
    manifestPath = writeManifest('ok.json', buildManifest())
  })

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('非 production / observe / entry 不要求清单', () => {
    expect(() => assertAuthAdmissionCoverageManifest({ AUTH_ADMISSION_MODE: 'all' })).not.toThrow()
    expect(() =>
      assertAuthAdmissionCoverageManifest({
        NODE_ENV: 'production',
        AUTH_ADMISSION_MODE: 'observe',
      }),
    ).not.toThrow()
    expect(() =>
      assertAuthAdmissionCoverageManifest({
        NODE_ENV: 'production',
        AUTH_ADMISSION_MODE: 'entry',
      }),
    ).not.toThrow()
  })

  it('production + all / default-deny 缺清单 → 启动失败', () => {
    for (const mode of ['all', 'default-deny']) {
      expect(() =>
        assertAuthAdmissionCoverageManifest({ NODE_ENV: 'production', AUTH_ADMISSION_MODE: mode }),
      ).toThrow(/AUTH_ADMISSION_COVERAGE_MANIFEST/)
    }
  })

  it('清单文件不存在 / 非法 JSON / 缺 totals / totals 非对象 → 启动失败', () => {
    expect(() => runGate(join(dir, 'missing.json'))).toThrow(/无法读取/)

    const invalid = writeManifest('invalid.json', '{not-json')
    expect(() => runGate(invalid)).toThrow(/无法读取/)

    const noTotals = writeManifest('no-totals.json', { generatedAt: MANIFEST_TIME })
    expect(() => runGate(noTotals)).toThrow(/缺少 totals/)

    const arrayTotals = writeManifest('array-totals.json', {
      generatedAt: MANIFEST_TIME,
      sourceDigest: MANIFEST_DIGEST,
      totals: [],
      allZero: true,
    })
    expect(() => runGate(arrayTotals)).toThrow(/缺少 totals/)
  })

  it('totals 不完整 / 老字段名（classLevelPublicNotNarrowed）→ 启动失败', () => {
    const missingKey = writeManifest(
      'missing-key.json',
      buildManifest({ dropTotals: ['controllers'] }),
    )
    expect(() => runGate(missingKey)).toThrow(/totals 不完整或非法/)

    const oldShape = writeManifest('old-shape.json', {
      generatedAt: MANIFEST_TIME,
      sourceDigest: MANIFEST_DIGEST,
      totals: {
        handlers: 243,
        controllers: 55,
        missingRealm: 0,
        missingCategory: 0,
        publicMissingReason: 0,
        classLevelPublicNotNarrowed: 0,
        socketsUncovered: 0,
      },
      allZero: true,
    })
    expect(() => runGate(oldShape)).toThrow(/totals 不完整或非法/)
  })

  it('零值伪造：handlers=0 / controllers=0 → 启动失败', () => {
    for (const key of ['handlers', 'controllers'] as const) {
      const path = writeManifest(`zero-${key}.json`, buildManifest({ totals: { [key]: 0 } }))
      expect(() => runGate(path), key).toThrow(/扫描面为空/)
    }
  })

  it('缺失计数 > 0（任一）→ 启动失败，并点名计数', () => {
    for (const key of [
      'missingRealm',
      'missingCategory',
      'missingPublicReason',
      'classPublicUnscoped',
      'socketUncovered',
    ] as const) {
      const path = writeManifest(`missing-${key}.json`, buildManifest({ totals: { [key]: 2 } }))
      expect(() => runGate(path), key).toThrow(/项准入元数据缺失/)
      expect(() => runGate(path), key).toThrow(new RegExp(key))
    }
  })

  it('allZero 与实际计数不一致 → 启动失败（手写 true 掩盖不了）', () => {
    const path = writeManifest(
      'all-zero-lie.json',
      buildManifest({ totals: { missingCategory: 1 }, allZero: true }),
    )
    expect(() => runGate(path)).toThrow(/项准入元数据缺失/)

    const zeroButFalse = writeManifest('all-zero-false.json', buildManifest({ allZero: false }))
    expect(() => runGate(zeroButFalse)).toThrow(/allZero=false 与实际计数不一致/)
  })

  it('generatedAt 不是严格 ISO → 启动失败', () => {
    for (const generatedAt of ['2026-12-13', 'not-a-date', undefined, 12345]) {
      const path = writeManifest(
        `bad-time-${String(generatedAt)}.json`,
        buildManifest({ generatedAt }),
      )
      expect(() => runGate(path), String(generatedAt)).toThrow(/generatedAt 不是严格 ISO/)
    }
  })

  it('sourceDigest 缺失 / 形态非法 → 启动失败（不受 allow-stale 影响）', () => {
    for (const sourceDigest of [undefined, '', 'abc', 'sha256:XYZ']) {
      const path = writeManifest(
        `bad-digest-${String(sourceDigest)}.json`,
        buildManifest({ sourceDigest }),
      )
      expect(() => runGate(path), String(sourceDigest)).toThrow(/sourceDigest 缺失或非法/)
      expect(
        () =>
          runGate(
            path,
            {
              AUTH_ADMISSION_MANIFEST_ALLOW_STALE: '1',
              AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL: FUTURE_UNTIL,
            },
            { now: FIXED_NOW },
          ),
        String(sourceDigest),
      ).toThrow(/sourceDigest 缺失或非法/)
    }
  })

  it('合法清单（handlers/controllers > 0、零缺失、digest 匹配）→ 放行', () => {
    expect(() => runGate(manifestPath)).not.toThrow()
    expect(runGate(manifestPath)).toEqual([])
  })

  it('digest 不匹配 → 启动失败；allow-stale=1 + 未过期有效期 → warn 放行', () => {
    expect(() =>
      runGate(manifestPath, {}, { currentSourceDigest: `sha256:${'b'.repeat(64)}` }),
    ).toThrow(/与当前代码不匹配/)

    expect(() => runGate(manifestPath, {}, { currentSourceDigest: null })).toThrow(
      /无法确定当前代码的源码 digest/,
    )

    const warnings = runGate(
      manifestPath,
      {
        AUTH_ADMISSION_MANIFEST_ALLOW_STALE: 'true',
        AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL: FUTURE_UNTIL,
      },
      { currentSourceDigest: `sha256:${'b'.repeat(64)}`, now: FIXED_NOW },
    )
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('AUTH_ADMISSION_MANIFEST_ALLOW_STALE')
    expect(warnings[0]).toContain('跳过覆盖清单源码绑定校验')
    expect(warnings[0]).toContain(FUTURE_UNTIL)
    expect(warnings[0]).toContain('到期')
  })

  it('allow-stale 脏值 → 启动失败（不静默回落）', () => {
    expect(() => runGate(manifestPath, { AUTH_ADMISSION_MANIFEST_ALLOW_STALE: 'yes' })).toThrow(
      /AUTH_ADMISSION_MANIFEST_ALLOW_STALE/,
    )
  })

  it('allow-stale=1 必须同时设置未过期的 ALLOW_STALE_UNTIL', () => {
    // 缺有效期：永久豁免不可用
    expect(() =>
      runGate(manifestPath, { AUTH_ADMISSION_MANIFEST_ALLOW_STALE: '1' }, { now: FIXED_NOW }),
    ).toThrow(/AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL/)

    // 已过期：同样启动失败（即使 digest 匹配也不能带着过期豁免跑）
    expect(() =>
      runGate(
        manifestPath,
        {
          AUTH_ADMISSION_MANIFEST_ALLOW_STALE: '1',
          AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL: EXPIRED_UNTIL,
        },
        { now: FIXED_NOW },
      ),
    ).toThrow(/已过期/)

    // 非法格式 / 不存在的日期：启动失败
    for (const until of ['2099/12/31', '2099-12-31T00:00:00Z', '2099-02-31', 'tomorrow']) {
      expect(
        () =>
          runGate(
            manifestPath,
            {
              AUTH_ADMISSION_MANIFEST_ALLOW_STALE: '1',
              AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL: until,
            },
            { now: FIXED_NOW },
          ),
        until,
      ).toThrow(/ALLOW_STALE_UNTIL/)
    }
  })

  it('allow-stale until 边界：UTC 当日仍有效，次日 00:00Z 即过期', () => {
    const env = {
      AUTH_ADMISSION_MANIFEST_ALLOW_STALE: '1',
      AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL: '2026-12-13',
    }

    expect(() =>
      runGate(manifestPath, env, {
        currentSourceDigest: `sha256:${'b'.repeat(64)}`,
        now: () => Date.parse('2026-12-13T23:59:59.999Z'),
      }),
    ).not.toThrow()

    expect(() =>
      runGate(manifestPath, env, {
        currentSourceDigest: `sha256:${'b'.repeat(64)}`,
        now: () => Date.parse('2026-12-14T00:00:00.000Z'),
      }),
    ).toThrow(/已过期/)
  })

  it('allow-stale 未启用时出现 ALLOW_STALE_UNTIL → 只 warn（遗留配置不静默）', () => {
    const warnings = runGate(
      manifestPath,
      { AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL: FUTURE_UNTIL },
      { now: FIXED_NOW },
    )

    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL')
    expect(warnings[0]).toContain('未启用')

    // 显式 false 同样视为未启用（只 warn，不影响 digest 匹配的启动）
    expect(() =>
      runGate(
        manifestPath,
        {
          AUTH_ADMISSION_MANIFEST_ALLOW_STALE: '0',
          AUTH_ADMISSION_MANIFEST_ALLOW_STALE_UNTIL: FUTURE_UNTIL,
        },
        { now: FIXED_NOW },
      ),
    ).not.toThrow()
  })

  it('allow-stale 有效期规则只作用于生产 all / default-deny', () => {
    // observe 不读清单：allow-stale 缺有效期也不启动失败
    expect(() =>
      assertAuthAdmissionCoverageManifest({
        NODE_ENV: 'production',
        AUTH_ADMISSION_MODE: 'observe',
        AUTH_ADMISSION_MANIFEST_ALLOW_STALE: '1',
      }),
    ).not.toThrow()

    // 非生产环境同理
    expect(() =>
      assertAuthAdmissionCoverageManifest({
        AUTH_ADMISSION_MODE: 'all',
        AUTH_ADMISSION_MANIFEST_ALLOW_STALE: '1',
      }),
    ).not.toThrow()
  })
})
