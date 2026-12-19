import { AuthRoutes, SecurityRoutes } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  createEndpointResolver,
  DEFAULT_ENDPOINT_RULES,
  isRetryAllowed,
  resolveEndpointPolicy,
} from './endpoints'

describe('默认端点表（由 contract 路由常量生成）', () => {
  it('refresh：不自动 refresh / sign 重放 / 40109 自愈，静默 + sessionLifecycle', () => {
    const policy = resolveEndpointPolicy('POST', AuthRoutes.REFRESH)
    expect(policy).toMatchObject({
      refresh: 'none',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
      sessionLifecycle: true,
      silent: true,
    })
    // admin 仍要正常签名 / 带 Bearer（旧行为），默认表不关 sign/auth
    expect(policy.sign).toBe('auto')
    expect(policy.auth).toBe('auto')
  })

  it('signout：同上（自身返回 40109 不递归自愈；40102 不递归 endSession 由 revoke 请求的 endSession:none 保证）', () => {
    expect(resolveEndpointPolicy('POST', AuthRoutes.SIGNOUT)).toMatchObject({
      refresh: 'none',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
      sessionLifecycle: true,
      silent: true,
    })
  })

  it('signKey（aes-key）：不自动 sign 重放（防死结）、不 40109 自愈；refresh 允许（默认表显式 auto）', () => {
    const policy = resolveEndpointPolicy('POST', SecurityRoutes.SIGN_AES_KEY)
    expect(policy).toMatchObject({
      sign: 'none',
      refresh: 'auto',
      signRetry: 'none',
      duplicateAuthHeal: 'none',
      sessionLifecycle: true,
      silent: true,
    })
  })

  it('cAP challenge / redeem：raw、不带 auth/sign、不重试', () => {
    for (const path of [SecurityRoutes.CAP_CHALLENGE, SecurityRoutes.CAP_REDEEM]) {
      expect(resolveEndpointPolicy('POST', path)).toMatchObject({
        response: 'raw',
        auth: 'none',
        sign: 'none',
        capRetry: 'none',
        capTokenHeader: false,
        refresh: 'none',
        silent: true,
      })
    }
  })

  it('普通业务端点默认全 auto、非静默', () => {
    expect(resolveEndpointPolicy('GET', '/system/user/me/profile')).toMatchObject({
      auth: 'auto',
      sign: 'auto',
      refresh: 'auto',
      signRetry: 'auto',
      capRetry: 'auto',
      stepUpRetry: 'auto',
      deviceResetRetry: 'auto',
      duplicateAuthHeal: 'auto',
      response: 'envelope',
      silent: false,
      sessionLifecycle: false,
    })
  })

  it('40119 verify 端点自身不触发 step-up（防递归弹窗）；其它端点默认 auto', () => {
    expect(resolveEndpointPolicy('POST', SecurityRoutes.SENSITIVE_VERIFY)).toMatchObject({
      stepUpRetry: 'none',
      sign: 'auto',
      auth: 'auto',
    })
    expect(
      resolveEndpointPolicy('DELETE', '/system/user/identity/unbind/emailAddress/security'),
    ).toMatchObject({ stepUpRetry: 'auto' })
  })

  it('query 与尾斜杠归一化后匹配；method 不匹配不命中', () => {
    expect(resolveEndpointPolicy('post', `${AuthRoutes.REFRESH}?t=1`).sessionLifecycle).toBe(true)
    expect(resolveEndpointPolicy('POST', `${AuthRoutes.REFRESH}/`).sessionLifecycle).toBe(true)
  })
})

describe('端覆盖（与默认表合并，不整条替换）', () => {
  it('admin signKey override：sign auto + silent false（保留旧 admin 签名 / 提示行为）', () => {
    const resolver = createEndpointResolver([
      {
        path: SecurityRoutes.SIGN_AES_KEY,
        policy: {
          sign: 'auto',
          refresh: 'auto',
          signRetry: 'none',
          duplicateAuthHeal: 'none',
          sessionLifecycle: false,
          silent: false,
        },
      },
    ])
    const policy = resolver('POST', SecurityRoutes.SIGN_AES_KEY)
    expect(policy).toMatchObject({
      sign: 'auto',
      refresh: 'auto',
      signRetry: 'none',
      silent: false,
      sessionLifecycle: false,
    })
  })

  it('method 限定的规则只命中对应方法；同 path 不同方法各自生效', () => {
    const resolver = createEndpointResolver([
      { path: '/x/y', method: 'POST', policy: { refresh: 'none' } },
    ])
    expect(resolver('POST', '/x/y').refresh).toBe('none')
    expect(resolver('GET', '/x/y').refresh).toBe('auto')
  })

  it('默认表是只读常量（不被 resolver 修改）', () => {
    const before = JSON.stringify(DEFAULT_ENDPOINT_RULES)
    createEndpointResolver([{ path: AuthRoutes.REFRESH, policy: { silent: false } }])
    expect(JSON.stringify(DEFAULT_ENDPOINT_RULES)).toBe(before)
  })
})

describe('isRetryAllowed：请求级只能收窄，端点 none 不可被请求级放开', () => {
  const endpoint = resolveEndpointPolicy('GET', '/x') // 全 auto

  it('请求级 retry:0 / heal:false 收窄', () => {
    expect(isRetryAllowed('refresh', endpoint, { retry: { refresh: 0 } })).toBe(false)
    expect(isRetryAllowed('duplicateAuth', endpoint, { heal: { duplicateAuth: false } })).toBe(
      false,
    )
    expect(isRetryAllowed('crypto', endpoint, { heal: { crypto: false } })).toBe(false)
    expect(isRetryAllowed('refresh', endpoint, {})).toBe(true)
  })

  it('端点 none 优先：retry:1 不能把 refresh/signout 的 refresh 重放放开', () => {
    const refreshEndpoint = resolveEndpointPolicy('POST', AuthRoutes.REFRESH)
    expect(isRetryAllowed('refresh', refreshEndpoint, { retry: { refresh: 1 } })).toBe(false)
    expect(isRetryAllowed('sign', refreshEndpoint, { retry: { sign: 1 } })).toBe(false)
    expect(isRetryAllowed('duplicateAuth', refreshEndpoint, { retry: { duplicateAuth: 1 } })).toBe(
      false,
    )
  })

  it('admin override 后 signKey 仍不允许 sign 重放、但允许 refresh', () => {
    const resolver = createEndpointResolver([
      {
        path: SecurityRoutes.SIGN_AES_KEY,
        policy: {
          sign: 'auto',
          refresh: 'auto',
          signRetry: 'none',
          duplicateAuthHeal: 'none',
          sessionLifecycle: false,
          silent: false,
        },
      },
    ])
    const signKey = resolver('POST', SecurityRoutes.SIGN_AES_KEY)
    expect(isRetryAllowed('sign', signKey, {})).toBe(false)
    expect(isRetryAllowed('refresh', signKey, {})).toBe(true)
    expect(isRetryAllowed('duplicateAuth', signKey, {})).toBe(false)
  })
})
