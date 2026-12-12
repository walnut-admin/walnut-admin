import { describe, expect, it } from 'vitest'
import { buildAuthConfig } from '../modules/auth.config'
import { authRuntimeWarnings, formatAuthRuntimeSummary } from '../utils/auth-runtime-summary'

/**
 * 启动摘要 `[AuthConfig]`：只打印生效值 + 来源（env / default），可 grep、可对账。
 * 绝不打印任何 secret（AT/RT 签名密钥、OAuth clientSecret、Opaque/加密根都不在摘要面）。
 * prod 未显式设置强制开关时只给 warn，不阻断启动。
 */
describe('auth-runtime-summary：启动摘要纯函数', () => {
  it('未显式设置 → observe(source=default)，数值默认值来自 auth.config', () => {
    const line = formatAuthRuntimeSummary(buildAuthConfig({}), { nodeEnv: 'development' })

    expect(line).toContain('[AuthConfig]')
    expect(line).toContain('nodeEnv=development')
    expect(line).toContain('admissionMode=observe(source=default)')
    expect(line).toContain('obligations=legacy(source=default)')
    expect(line).toContain('realmEnforce=observe(source=default)')
    expect(line).toContain('clientEnforce=observe(source=default)')
    expect(line).toContain('reuseGraceSeconds=10')
    expect(line).toContain('maxSessions=5')
    expect(line).toContain('absoluteTtlAdmin=604800s')
    expect(line).toContain('absoluteTtlApp=2592000s')
  })

  it('显式设置 admission mode / obligations → 摘要打印生效值与来源', () => {
    const line = formatAuthRuntimeSummary(
      buildAuthConfig({
        AUTH_ADMISSION_MODE: 'entry',
        AUTH_ADMISSION_OBLIGATIONS: 'policy',
      }),
      { nodeEnv: 'development' },
    )

    expect(line).toContain('admissionMode=entry(source=env)')
    expect(line).toContain('obligations=policy(source=env)')
  })

  it('显式设置 → enforce(source=env) / 显式关闭 → observe(source=env)', () => {
    const config = buildAuthConfig({
      AUTH_REALM_ENFORCE: '1',
      AUTH_CLIENT_ENFORCE: 'false',
    })
    const line = formatAuthRuntimeSummary(config, { nodeEnv: 'production' })

    expect(line).toContain('realmEnforce=enforce(source=env)')
    expect(line).toContain('clientEnforce=observe(source=env)')
    expect(line).toContain('nodeEnv=production')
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

  it('prod 未显式设置 → warn 短信（点名两个 env 与 runbook），不阻断启动', () => {
    const warnings = authRuntimeWarnings(buildAuthConfig({}), { nodeEnv: 'production' })

    expect(warnings).toHaveLength(2)
    expect(warnings.join('\n')).toContain('AUTH_REALM_ENFORCE')
    expect(warnings.join('\n')).toContain('AUTH_CLIENT_ENFORCE')
    expect(warnings.join('\n')).toContain('runbook')
  })

  it('prod 显式设置 → 无 warn；dev/stage 未设置 → 无 warn', () => {
    const explicit = buildAuthConfig({
      AUTH_REALM_ENFORCE: '1',
      AUTH_CLIENT_ENFORCE: '1',
    })
    expect(authRuntimeWarnings(explicit, { nodeEnv: 'production' })).toEqual([])

    expect(authRuntimeWarnings(buildAuthConfig({}), { nodeEnv: 'development' })).toEqual([])
    expect(authRuntimeWarnings(buildAuthConfig({}), { nodeEnv: 'stage' })).toEqual([])
  })
})
