import { describe, expect, it } from 'vitest'
import { resolveClientPolicyEnv } from '../client-policy.env'

/**
 * env 兜底解析（R2 批次 A）。
 * 判据：未设置 = undefined（与显式 false / 0 区分）；布尔只认 1/true/0/false；
 * 数值必须是整数；枚举只认 contract 值；脏值 `invalid=true` 交给 service 回落 + 记 error。
 */
describe('resolveClientPolicyEnv：可选 env 的严格解析', () => {
  it('空 env：全部 undefined 且 not invalid', () => {
    const env = resolveClientPolicyEnv({})

    const fields = Object.values(env) as Array<{ value: unknown; invalid: boolean }>

    for (const field of fields) {
      expect(field.value).toBeUndefined()
      expect(field.invalid).toBe(false)
    }
  })

  it('布尔：1/true/TRUE → true；0/false/False → false', () => {
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_ALLOW_CONCURRENT: '1' }).allowConcurrent).toEqual({
      value: true,
      invalid: false,
    })
    expect(
      resolveClientPolicyEnv({ AUTH_CLIENT_ALLOW_CONCURRENT: 'TRUE' }).allowConcurrent,
    ).toEqual({ value: true, invalid: false })
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_ALLOW_CONCURRENT: '0' }).allowConcurrent).toEqual({
      value: false,
      invalid: false,
    })
    expect(
      resolveClientPolicyEnv({ AUTH_CLIENT_ALLOW_CONCURRENT: 'False' }).allowConcurrent,
    ).toEqual({ value: false, invalid: false })
  })

  it('布尔脏值 / 空串：空串视为未配置，脏值 invalid', () => {
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_REQUIRE_SIGN: '' }).requireSign).toEqual({
      value: undefined,
      invalid: false,
    })
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_REQUIRE_SIGN: 'yes' }).requireSign).toEqual({
      value: undefined,
      invalid: true,
    })
  })

  it('数值：整数通过；0 / 负数保留数值（范围由 service 按字段判定）；非整数 invalid', () => {
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_MAX_SESSIONS: '12' }).maxSessions).toEqual({
      value: 12,
      invalid: false,
    })
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_MAX_SESSIONS: '0' }).maxSessions).toEqual({
      value: 0,
      invalid: false,
    })
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_MAX_SESSIONS: '-3' }).maxSessions).toEqual({
      value: -3,
      invalid: false,
    })
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_MAX_SESSIONS: '1.5' }).maxSessions).toEqual({
      value: undefined,
      invalid: true,
    })
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_MAX_SESSIONS: 'abc' }).maxSessions).toEqual({
      value: undefined,
      invalid: true,
    })
  })

  it('枚举：只认 contract 值', () => {
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_ON_NEW_LOGIN: 'replace' }).onNewLogin).toEqual({
      value: 'replace',
      invalid: false,
    })
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_ON_NEW_LOGIN: 'sometimes' }).onNewLogin).toEqual({
      value: undefined,
      invalid: true,
    })
    expect(
      resolveClientPolicyEnv({ AUTH_CLIENT_REPLACE_SCOPE: 'all_clients' }).replaceScope,
    ).toEqual({ value: 'all_clients', invalid: false })
    // 与启动校验同口径：大小写不敏感
    expect(resolveClientPolicyEnv({ AUTH_CLIENT_ON_NEW_LOGIN: 'REPLACE' }).onNewLogin).toEqual({
      value: 'replace',
      invalid: false,
    })
  })

  it('新增布尔 env 与既有 TTL env 同步解析', () => {
    const env = resolveClientPolicyEnv({
      AUTH_CLIENT_SHARE_TOKEN: 'true',
      AUTH_CLIENT_REQUIRE_DEVICE: 'false',
      AUTH_CLIENT_REQUIRE_CAP: '1',
      AUTH_CLIENT_REQUIRE_MFA: '0',
      AUTH_DEFAULT_ABSOLUTE_TTL_ADMIN: '600',
      AUTH_DEFAULT_ABSOLUTE_TTL_APP: '1200',
    })

    expect(env.shareToken.value).toBe(true)
    expect(env.requireDevice.value).toBe(false)
    expect(env.requireCap.value).toBe(true)
    expect(env.requireMfa.value).toBe(false)
    expect(env.absoluteTtlAdmin.value).toBe(600)
    expect(env.absoluteTtlApp.value).toBe(1200)
  })
})
