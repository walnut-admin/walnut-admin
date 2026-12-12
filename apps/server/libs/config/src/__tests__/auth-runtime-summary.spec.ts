import { describe, expect, it } from 'vitest'
import { buildAuthConfig } from '../modules/auth.config'
import { authRuntimeWarnings, formatAuthRuntimeSummary } from '../utils/auth-runtime-summary'

/**
 * 启动摘要 `[AuthConfig]`：只打印生效值 + 来源（env / default），可 grep、可对账。
 * 绝不打印任何 secret（AT/RT 签名密钥、OAuth clientSecret、Opaque/加密根都不在摘要面）。
 * K6 后摘要只保留 `admissionMode` 一个准入轴；旧开关 / obligations 已删除。
 */
describe('auth-runtime-summary：启动摘要纯函数', () => {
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

  it('显式设置 admission mode → 摘要打印生效值与来源', () => {
    const line = formatAuthRuntimeSummary(buildAuthConfig({ AUTH_ADMISSION_MODE: 'entry' }), {
      nodeEnv: 'development',
    })

    expect(line).toContain('admissionMode=entry(source=env)')
  })

  it('旧开关出现不改变摘要（K6：忽略 + warn 由 main 输出）', () => {
    const line = formatAuthRuntimeSummary(
      buildAuthConfig({
        AUTH_REALM_ENFORCE: '1',
        AUTH_CLIENT_ENFORCE: '1',
        AUTH_ADMISSION_OBLIGATIONS: 'policy',
      }),
      { nodeEnv: 'production' },
    )

    expect(line).toContain('admissionMode=observe(source=default)')
    expect(line).not.toContain('realmEnforce')
    expect(line).not.toContain('clientEnforce')
    expect(line).not.toContain('obligations')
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

  it('prod observe → warn；prod 显式非 observe / dev / stage → 无 warn', () => {
    expect(
      authRuntimeWarnings(buildAuthConfig({}), { nodeEnv: 'production' }).join('\n'),
    ).toContain('AUTH_ADMISSION_MODE=observe')

    expect(
      authRuntimeWarnings(buildAuthConfig({ AUTH_ADMISSION_MODE: 'default-deny' }), {
        nodeEnv: 'production',
      }),
    ).toEqual([])
    expect(authRuntimeWarnings(buildAuthConfig({}), { nodeEnv: 'development' })).toEqual([])
    expect(authRuntimeWarnings(buildAuthConfig({}), { nodeEnv: 'stage' })).toEqual([])
  })
})
