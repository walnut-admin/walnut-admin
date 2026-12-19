import { describe, expect, it } from 'vitest'
import { buildAuthConfig } from '../modules/auth.config'
import {
  authRuntimeWarnings,
  formatAuthRuntimeSummary,
  formatInstanceSummary,
} from '../utils/auth-runtime-summary'

/**
 * 启动摘要 `[AuthConfig]`：只打印生效值 + 来源（env / default），可 grep、可对账。
 * 绝不打印任何 secret（AT/RT 签名密钥、OAuth clientSecret、Opaque/加密根都不在摘要面）。
 * 摘要只保留 `admissionMode` 一个准入轴；数值为代码 / 契约默认。
 */
describe('auth-runtime-summary：启动摘要纯函数', () => {
  it('formatInstanceSummary：统一打印实例身份 / 角色 / 总线 / 指标开关（无 secret）', () => {
    const line = formatInstanceSummary({
      instanceId: 'pod-a',
      role: 'worker',
      workerStandalone: true,
      eventBusEnabled: true,
      eventBusChannel: 'WALNUT_CACHE_AUTH_EVENTS_V1',
      metricsEnabled: false,
    })
    expect(line).toContain('[Instance] id=pod-a role=worker')
    expect(line).toContain('workerStandalone=true')
    expect(line).toContain('eventBus=enabled')
    expect(line).toContain('channel=WALNUT_CACHE_AUTH_EVENTS_V1')
    expect(line).toContain('metrics=off')
  })

  it('未显式设置 → observe(source=default)，数值默认值来自 auth.config', () => {
    const line = formatAuthRuntimeSummary(buildAuthConfig({}), { nodeEnv: 'development' })

    expect(line).toContain('[AuthConfig]')
    expect(line).toContain('nodeEnv=development')
    expect(line).toContain('admissionMode=observe(source=default)')
    expect(line).not.toContain('obligations')
    expect(line).not.toContain('realmEnforce')
    expect(line).not.toContain('clientEnforce')
    expect(line).toContain('reuseGraceSeconds=10')
    expect(line).toContain('maxSessions=5')
    expect(line).toContain('absoluteTtlAdmin=604800s')
    expect(line).toContain('absoluteTtlApp=2592000s')
  })

  it('传入计算后的实例标识 → 摘要打印实例身份（无 secret）', () => {
    const line = formatAuthRuntimeSummary(buildAuthConfig({}), {
      nodeEnv: 'development',
      instanceIdentity: {
        instanceId: 'api-host-1',
        role: 'api',
        eventBusChannel: 'WALNUT_CACHE_AUTH_EVENTS_V1',
      },
    })
    expect(line).toContain('instanceId=api-host-1')
    expect(line).toContain('instanceRole=api')
    expect(line).toContain('eventBusChannel=WALNUT_CACHE_AUTH_EVENTS_V1')
  })

  it('显式设置 admission mode → 摘要打印生效值与来源', () => {
    const line = formatAuthRuntimeSummary(buildAuthConfig({ AUTH_ADMISSION_MODE: 'entry' }), {
      nodeEnv: 'development',
    })

    expect(line).toContain('admissionMode=entry(source=env)')
  })

  it('不打印任何 secret（OAuth / JWT / 加密根都不出现在摘要里）', () => {
    const secret = 'super-secret-value-should-never-appear'
    const line = formatAuthRuntimeSummary(
      buildAuthConfig({
        AUTH_GITHUB_CLIENTSECRET: secret,
        AUTH_GITEE_CLIENTSECRET: secret,
        JWT_ACCESS_TOKEN_SECRET: secret,
        JWT_REFRESH_TOKEN_SECRET: secret,
        AUTH_OPAQUE_SECRET: secret,
        MFA_ENCRYPTION_KEY: secret,
        RT_ENCRYPTION_KEY: secret,
        USER_ID_ENCRYPTION_KEY: secret,
      }),
      { nodeEnv: 'production' },
    )

    expect(line).not.toContain(secret)
  })

  it('prod observe / entry → warn；prod all / default-deny / dev / stage → 无 warn', () => {
    expect(
      authRuntimeWarnings(buildAuthConfig({}), { nodeEnv: 'production' }).join('\n'),
    ).toContain('AUTH_ADMISSION_MODE=observe')

    // AUTH-SEC-02：entry 与 observe 一样是未收紧的过渡态（生产仅限时豁免窗口允许）。
    const entryWarn = authRuntimeWarnings(buildAuthConfig({ AUTH_ADMISSION_MODE: 'entry' }), {
      nodeEnv: 'production',
    }).join('\n')
    expect(entryWarn).toContain('AUTH_ADMISSION_MODE=entry')
    expect(entryWarn).toContain('@RequireRealm / @RequireClientType')

    for (const mode of ['all', 'default-deny'] as const) {
      expect(
        authRuntimeWarnings(buildAuthConfig({ AUTH_ADMISSION_MODE: mode }), {
          nodeEnv: 'production',
        }),
      ).toEqual([])
    }
    expect(authRuntimeWarnings(buildAuthConfig({}), { nodeEnv: 'development' })).toEqual([])
    expect(authRuntimeWarnings(buildAuthConfig({}), { nodeEnv: 'stage' })).toEqual([])
    expect(
      authRuntimeWarnings(buildAuthConfig({ AUTH_ADMISSION_MODE: 'entry' }), {
        nodeEnv: 'development',
      }),
    ).toEqual([])
  })
})
