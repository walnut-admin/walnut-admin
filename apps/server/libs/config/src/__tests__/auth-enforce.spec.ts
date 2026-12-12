import { plainToClass } from 'class-transformer'
import { validateSync } from 'class-validator'
import { describe, expect, it } from 'vitest'
import { buildAuthConfig } from '../modules/auth.config'
import {
  assertAuthObserveAllowedInProd,
  readAuthAdmissionMode,
  readAuthAdmissionObligations,
} from '../utils/auth-enforce'
import { assertAuthEnforceEnv, EnvironmentVariables, validateConfig } from '../validation'
// class-transformer 的装饰器元数据依赖 reflect-metadata（app 侧由 main.ts 引入，单测需自带）
import 'reflect-metadata'

/**
 * 强制开关解析：未设置 = 观察；0/1/true/false 大小写不敏感；脏值启动失败并点名 env。
 * 另守数值 / 枚举 env 在 schema 层的校验（0 合法，负数 / 非数字拒绝）。
 */
describe('auth enforce：开关解析与 explicit 标记', () => {
  it('未设置 → 观察模式且 explicit=false（默认行为零变化）', () => {
    const config = buildAuthConfig({})

    expect(config.client.realmEnforce).toBe(false)
    expect(config.client.clientEnforce).toBe(false)
    expect(config.client.realmEnforceExplicit).toBe(false)
    expect(config.client.clientEnforceExplicit).toBe(false)
  })

  it.each(['1', 'true', 'TRUE', 'True', ' true '])(
    'realm enforce %s → enforce + explicit=true',
    (value) => {
      const config = buildAuthConfig({ AUTH_REALM_ENFORCE: value })

      expect(config.client.realmEnforce).toBe(true)
      expect(config.client.realmEnforceExplicit).toBe(true)
    },
  )

  it.each(['0', 'false', 'FALSE', ' false '])(
    'client enforce %s → observe + explicit=true（显式关闭不是「未配置」）',
    (value) => {
      const config = buildAuthConfig({ AUTH_CLIENT_ENFORCE: value })

      expect(config.client.clientEnforce).toBe(false)
      expect(config.client.clientEnforceExplicit).toBe(true)
    },
  )

  it.each(['yes', 'on', '2', 'enforce'])('脏值 %s → 启动失败且点名 env', (value) => {
    expect(() => buildAuthConfig({ AUTH_REALM_ENFORCE: value })).toThrow(/AUTH_REALM_ENFORCE/)
    expect(() => buildAuthConfig({ AUTH_CLIENT_ENFORCE: value })).toThrow(/AUTH_CLIENT_ENFORCE/)
  })

  it('错误信息给出可执行的合法值域（0/1/true/false）', () => {
    expect(() => buildAuthConfig({ AUTH_REALM_ENFORCE: 'yes' })).toThrow(/0\/1\/true\/false/)
  })
})

/**
 * 数值 / 枚举 env 在启动 schema 层受校验：此前 `AUTH_RT_REUSE_GRACE_SECONDS=-1`
 * 会被 `readNumber` 静默回落 10，部署以为「关掉了宽限」实际没有。
 */
const NUMERIC_ENVS = [
  'AUTH_RT_REUSE_GRACE_SECONDS',
  'AUTH_CLIENT_MAX_SESSIONS',
  'AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN',
  'AUTH_DEFAULT_ABSOLUTE_TTL_APP',
] as const

function envErrors(field: string, value: string) {
  return validateSync(
    plainToClass(EnvironmentVariables, { [field]: value }, { enableImplicitConversion: true }),
    { skipMissingProperties: false },
  ).filter((error) => error.property === field)
}

describe('数值 / 枚举 env 的启动校验', () => {
  it.each(NUMERIC_ENVS)('数值 %s=0 合法（0 是明确语义值，不是「未配置」）', (field) => {
    expect(envErrors(field, '0')).toEqual([])
  })

  it.each(NUMERIC_ENVS)('数值 %s=-1 → Min 报错', (field) => {
    const errors = envErrors(field, '-1')

    expect(errors).toHaveLength(1)
    expect(errors[0]?.constraints?.min).toBeDefined()
  })

  it.each(NUMERIC_ENVS)('数值 %s=abc → IsInt 报错（不静默回落默认值）', (field) => {
    const errors = envErrors(field, 'abc')

    expect(errors).toHaveLength(1)
    expect(errors[0]?.constraints?.isInt).toBeDefined()
  })

  it('枚举 AUTH_CLIENT_ON_NEW_LOGIN 只接受 reject/replace/allow', () => {
    expect(envErrors('AUTH_CLIENT_ON_NEW_LOGIN', 'replace')).toEqual([])
    expect(envErrors('AUTH_CLIENT_ON_NEW_LOGIN', 'weird')).toHaveLength(1)
  })

  it('枚举 AUTH_CLIENT_REPLACE_SCOPE 只接受 same_client/all_clients', () => {
    expect(envErrors('AUTH_CLIENT_REPLACE_SCOPE', 'all_clients')).toEqual([])
    expect(envErrors('AUTH_CLIENT_REPLACE_SCOPE', 'weird')).toHaveLength(1)
  })

  it('assertAuthEnforceEnv：未设置 / 合法值放行，脏值抛受控错误', () => {
    expect(() => assertAuthEnforceEnv({})).not.toThrow()
    expect(() =>
      assertAuthEnforceEnv({ AUTH_REALM_ENFORCE: '1', AUTH_CLIENT_ENFORCE: 'false' }),
    ).not.toThrow()
    expect(() => assertAuthEnforceEnv({ AUTH_CLIENT_ENFORCE: 'yes' })).toThrow(
      /AUTH_CLIENT_ENFORCE/,
    )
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

  it('max sessions / 绝对上限的空串 → 各自默认值', () => {
    expect(buildAuthConfig({ AUTH_CLIENT_MAX_SESSIONS: '' }).client.fallbackMaxSessions).toBe(5)
    expect(buildAuthConfig({ AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN: '' }).client.absoluteTtlAdmin).toBe(
      7 * 24 * 60 * 60,
    )
    expect(buildAuthConfig({ AUTH_DEFAULT_ABSOLUTE_TTL_APP: '' }).client.absoluteTtlApp).toBe(
      30 * 24 * 60 * 60,
    )
  })
})

describe('prod 未显式设置强制开关：机械闸（D-1）', () => {
  it('production + 两个都未设置 → 启动失败，点名两个 env 与豁免键', () => {
    expect(() => assertAuthObserveAllowedInProd({ NODE_ENV: 'production' })).toThrow(
      /AUTH_ALLOW_OBSERVE_IN_PROD/,
    )
    expect(() => assertAuthObserveAllowedInProd({ NODE_ENV: 'production' })).toThrow(
      /AUTH_CLIENT_ENFORCE/,
    )
    expect(() => assertAuthObserveAllowedInProd({ NODE_ENV: 'production' })).toThrow(
      /AUTH_REALM_ENFORCE/,
    )
  })

  it.each([
    [{ AUTH_REALM_ENFORCE: '0' }, /AUTH_CLIENT_ENFORCE/],
    [{ AUTH_CLIENT_ENFORCE: '1' }, /AUTH_REALM_ENFORCE/],
  ])('production + 只设置一个 → 点名缺失项 %j', (extra, pattern) => {
    expect(() => assertAuthObserveAllowedInProd({ NODE_ENV: 'production', ...extra })).toThrow(
      pattern,
    )
  })

  it('production + 两个都显式设置（含 0）→ 放行', () => {
    expect(() =>
      assertAuthObserveAllowedInProd({
        NODE_ENV: 'production',
        AUTH_REALM_ENFORCE: '0',
        AUTH_CLIENT_ENFORCE: '0',
      }),
    ).not.toThrow()
  })

  it('allow observe in prod=1 显式豁免 → 放行', () => {
    expect(() =>
      assertAuthObserveAllowedInProd({
        NODE_ENV: 'production',
        AUTH_ALLOW_OBSERVE_IN_PROD: '1',
      }),
    ).not.toThrow()
  })

  it('dev / stage 未设置 → 放行（默认观察行为不变）', () => {
    expect(() => assertAuthObserveAllowedInProd({ NODE_ENV: 'development' })).not.toThrow()
    expect(() => assertAuthObserveAllowedInProd({ NODE_ENV: 'stage' })).not.toThrow()
    expect(() => assertAuthObserveAllowedInProd({})).not.toThrow()
  })

  it('豁免键脏值 → 受控报错', () => {
    expect(() =>
      assertAuthObserveAllowedInProd({
        NODE_ENV: 'production',
        AUTH_ALLOW_OBSERVE_IN_PROD: 'yes',
      }),
    ).toThrow(/AUTH_ALLOW_OBSERVE_IN_PROD/)
  })

  it('validateConfig 接线：production + 两开关都未设置时先于类校验抛错', () => {
    expect(() =>
      validateConfig({
        NODE_ENV: 'production',
        DATABASE_PG_APP_USER: 'walnut_app',
        DATABASE_PG_APP_PASS: 'a-strong-production-password',
      }),
    ).toThrow(/AUTH_ALLOW_OBSERVE_IN_PROD/)
  })
})

/**
 * K2 · AUTH_ADMISSION_MODE 解析口径：
 * - 默认 observe（**禁止**从 AUTH_REALM_ENFORCE / AUTH_CLIENT_ENFORCE 推导）；
 * - entry 只在显式设置时生效；all / default-deny 先解析、留给 K4 / K5；
 * - 脏值启动失败并点名 env；空串视同未配置。
 */
describe('aUTH_ADMISSION_MODE：默认 observe、显式 entry、脏值启动失败', () => {
  it('未设置 / 空串 → observe 且 explicit=false', () => {
    expect(readAuthAdmissionMode(undefined)).toEqual({ mode: 'observe', explicit: false })
    expect(readAuthAdmissionMode('')).toEqual({ mode: 'observe', explicit: false })
    expect(readAuthAdmissionMode('   ')).toEqual({ mode: 'observe', explicit: false })
  })

  it('buildAuthConfig 默认 observe（旧开关全开也不推导 mode）', () => {
    expect(buildAuthConfig({}).admission).toMatchObject({
      mode: 'observe',
      explicit: false,
      obligations: 'legacy',
    })
    expect(
      buildAuthConfig({
        AUTH_REALM_ENFORCE: '1',
        AUTH_CLIENT_ENFORCE: '1',
      }).admission,
    ).toMatchObject({ mode: 'observe', explicit: false, obligations: 'legacy' })
  })

  it.each(['entry', 'ENTRY', ' entry '])('显式 %s → entry + explicit=true', (value) => {
    expect(buildAuthConfig({ AUTH_ADMISSION_MODE: value }).admission).toMatchObject({
      mode: 'entry',
      explicit: true,
      obligations: 'legacy',
    })
  })

  it('all / default-deny 可解析（K4 / K5 才消费）', () => {
    expect(buildAuthConfig({ AUTH_ADMISSION_MODE: 'all' }).admission.mode).toBe('all')
    expect(buildAuthConfig({ AUTH_ADMISSION_MODE: 'default-deny' }).admission.mode).toBe(
      'default-deny',
    )
  })

  it('脏值 → 启动失败且点名 env / 合法值域', () => {
    expect(() => buildAuthConfig({ AUTH_ADMISSION_MODE: 'enforce' })).toThrow(/AUTH_ADMISSION_MODE/)
    expect(() => buildAuthConfig({ AUTH_ADMISSION_MODE: 'enforce' })).toThrow(
      /observe\/entry\/all\/default-deny/,
    )
  })

  it('assertAuthEnforceEnv 接线：AUTH_ADMISSION_MODE 脏值也抛错', () => {
    expect(() => assertAuthEnforceEnv({ AUTH_ADMISSION_MODE: 'on' })).toThrow(/AUTH_ADMISSION_MODE/)
  })

  it('schema 层：AUTH_ADMISSION_MODE 只接受四个受控值', () => {
    expect(envErrors('AUTH_ADMISSION_MODE', 'entry')).toEqual([])
    expect(envErrors('AUTH_ADMISSION_MODE', 'observe')).toEqual([])
    expect(envErrors('AUTH_ADMISSION_MODE', 'all')).toEqual([])
    expect(envErrors('AUTH_ADMISSION_MODE', 'default-deny')).toEqual([])
    expect(envErrors('AUTH_ADMISSION_MODE', 'enforce')).toHaveLength(1)
  })
})

/**
 * K3 · AUTH_ADMISSION_OBLIGATIONS 解析口径（独立开关，不从 mode / 旧开关推导）：
 * - 未设置 / 空串 = legacy（默认）；policy 显式才生效；
 * - 脏值启动失败并点名 env；大小写不敏感。
 */
describe('aUTH_ADMISSION_OBLIGATIONS：默认 legacy、显式 policy、脏值启动失败', () => {
  it('未设置 / 空串 → legacy 且 explicit=false', () => {
    expect(readAuthAdmissionObligations(undefined)).toEqual({ mode: 'legacy', explicit: false })
    expect(readAuthAdmissionObligations('')).toEqual({ mode: 'legacy', explicit: false })
    expect(readAuthAdmissionObligations('   ')).toEqual({ mode: 'legacy', explicit: false })
  })

  it('不从 AUTH_ADMISSION_MODE / 两个旧开关推导：它们全开也不改变 obligations', () => {
    expect(
      buildAuthConfig({
        AUTH_ADMISSION_MODE: 'entry',
        AUTH_REALM_ENFORCE: '1',
        AUTH_CLIENT_ENFORCE: '1',
      }).admission,
    ).toMatchObject({ obligations: 'legacy', obligationsExplicit: false })
  })

  it.each(['policy', 'POLICY', ' policy '])('显式 %s → policy + explicit=true', (value) => {
    expect(buildAuthConfig({ AUTH_ADMISSION_OBLIGATIONS: value }).admission).toMatchObject({
      obligations: 'policy',
      obligationsExplicit: true,
    })
  })

  it('脏值 → 启动失败且点名 env / 合法值域', () => {
    expect(() => buildAuthConfig({ AUTH_ADMISSION_OBLIGATIONS: 'enforce' })).toThrow(
      /AUTH_ADMISSION_OBLIGATIONS/,
    )
    expect(() => assertAuthEnforceEnv({ AUTH_ADMISSION_OBLIGATIONS: 'on' })).toThrow(
      /legacy\/policy/,
    )
  })
})
