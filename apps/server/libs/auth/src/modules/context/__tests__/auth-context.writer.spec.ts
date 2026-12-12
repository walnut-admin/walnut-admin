import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  addAuthContextDecision,
  createAuthContext,
  freezeAuthContext,
  setAuthContextDeclaration,
  setAuthContextDevice,
  setAuthContextPolicy,
  setAuthContextRealmFacts,
  setAuthContextSession,
  setAuthContextStage,
  setAuthContextSubject,
  setAuthContextTransport,
} from '../auth-context.writer'

/**
 * K0 · AuthContext writer（唯一写入口）。
 *
 * 钉四件事：
 * 1. 空壳字段齐全且默认值稳定（middleware 只负责填 transport / declaration）；
 * 2. 每个 setter 逐字段拷贝，**不接受授权派生结论**（isRoot / isVisitorOnly /
 *    effectiveRoleNames 等，由 K1/K5 的 AuthorizationProvider 计算）；
 * 3. `freeze` 后所有写入口都抛错，嵌套事实对象同样冻结；
 * 4. subject 的类型形状只含原始事实（`expectTypeOf` 在 types:check 时生效）。
 */

const SUBJECT: IWalnutAdminAuthSubjectFacts = {
  userId: '11111111-1111-4111-8111-111111111111',
  sessionId: '22222222-2222-4222-8222-222222222222',
  deviceId: `d1_${'0123456789abcdef'.repeat(2)}`,
  realm: 'admin',
  clientType: 'admin-web',
  authzVersion: 3,
  roleIds: ['role-1'],
  roleNames: ['admin'],
  roleMode: 'combinable',
  currentRoleName: 'admin',
  mfaSetup: true,
  mfaVerified: true,
}

const DECISION: IWalnutAdminAuthDecision = {
  allow: false,
  code: 40122,
  reason: 'endpoint-client-not-allowed',
  obligations: [{ type: 'device' }],
  policyVersion: 'v1',
  stage: 'entry',
}

describe('authContextWriter：创建空壳', () => {
  it('字段齐全，transport / declaration 为稳定默认值，stage=pre-auth', () => {
    const context = createAuthContext({
      requestId: 'req-1',
      method: 'POST',
      path: '/auth/login',
    })

    expect(context.requestId).toBe('req-1')
    expect(context.method).toBe('POST')
    expect(context.path).toBe('/auth/login')
    expect(context.route).toBeNull()
    expect(context.transport).toEqual({
      ip: '',
      realIp: '',
      isPostman: false,
      isDev: false,
    })
    expect(context.declaration).toEqual({
      clientType: null,
      raw: null,
      source: 'none',
      valid: true,
      derivedRealm: 'admin',
    })
    expect(context.device).toBeNull()
    expect(context.subject).toBeNull()
    expect(context.session).toBeNull()
    expect(context.realmFacts).toBeNull()
    expect(context.policy).toBeNull()
    expect(context.obligations).toEqual([])
    expect(context.decisions).toEqual([])
    expect(context.stage).toBe('pre-auth')
    expect(context.route).toBeNull()
  })

  it('route / stage 可以由创建方指定', () => {
    const context = createAuthContext({
      requestId: 'req-2',
      method: 'GET',
      path: '/x',
      route: '/x',
      stage: 'post-auth',
    })

    expect(context.route).toBe('/x')
    expect(context.stage).toBe('post-auth')
  })
})

describe('authContextWriter：字段写入', () => {
  it('transport / declaration 由 middleware 填写（非法声明保留 raw + valid=false）', () => {
    const context = createAuthContext({ requestId: 'r', method: 'POST', path: '/x' })

    setAuthContextTransport(context, {
      ip: '10.0.0.1',
      realIp: '203.0.113.10',
      isPostman: true,
      isDev: false,
    })
    setAuthContextDeclaration(context, {
      clientType: null,
      raw: 'not-a-client',
      source: 'header',
      valid: false,
      derivedRealm: 'admin',
    })

    expect(context.transport).toEqual({
      ip: '10.0.0.1',
      realIp: '203.0.113.10',
      isPostman: true,
      isDev: false,
    })
    expect(context.declaration.valid).toBe(false)
    expect(context.declaration.raw).toBe('not-a-client')
  })

  it('device / subject / session / realmFacts / policy 写入后为拷贝（改入参不回写上下文）', () => {
    const context = createAuthContext({ requestId: 'r', method: 'POST', path: '/x' })

    const roleIds = ['role-1']
    const subject = { ...SUBJECT, roleIds }
    setAuthContextDevice(context, {
      deviceId: SUBJECT.deviceId,
      source: 'cookie',
      verified: true,
      state: 'active',
    })
    setAuthContextSubject(context, subject)
    setAuthContextSession(context, {
      realm: 'admin',
      clientType: 'admin-web',
      absoluteExpiresAt: 1_760_000_000_000,
    })
    setAuthContextRealmFacts(context, {
      tokenRealm: 'admin',
      tokenClientType: 'admin-web',
      sessionRealm: 'admin',
      sessionClientType: 'admin-web',
      derivedRealm: 'admin',
      consistent: true,
    })
    setAuthContextPolicy(context, {
      entry: null,
      subject: null,
      source: 'default',
      version: 1,
    })

    roleIds.push('role-2')

    expect(context.device).toEqual({
      deviceId: SUBJECT.deviceId,
      source: 'cookie',
      verified: true,
      state: 'active',
    })
    expect(context.subject?.roleIds).toEqual(['role-1'])
    expect(context.session?.absoluteExpiresAt).toBe(1_760_000_000_000)
    expect(context.realmFacts?.consistent).toBe(true)
    expect(context.policy?.source).toBe('default')
  })

  it('subject 不接受授权派生结论：运行时多余字段被丢弃（类型层由 expectTypeOf 钉住）', () => {
    const context = createAuthContext({ requestId: 'r', method: 'POST', path: '/x' })

    // 模拟绕过类型检查的调用方（如历史快照对象直接透传）
    const withComputed = {
      ...SUBJECT,
      isRoot: true,
      isVisitorOnly: false,
      effectiveRoleNames: ['admin', 'ops'],
      effectiveRoleMode: 'all',
    } as unknown as IWalnutAdminAuthSubjectFacts

    setAuthContextSubject(context, withComputed)

    expect(context.subject).not.toHaveProperty('isRoot')
    expect(context.subject).not.toHaveProperty('isVisitorOnly')
    expect(context.subject).not.toHaveProperty('effectiveRoleNames')
    expect(context.subject).not.toHaveProperty('effectiveRoleMode')
    expect(Object.keys(context.subject ?? {}).sort()).toEqual(
      [
        'authzVersion',
        'clientType',
        'currentRoleName',
        'deviceId',
        'mfaSetup',
        'mfaVerified',
        'realm',
        'roleIds',
        'roleMode',
        'roleNames',
        'sessionId',
        'userId',
      ].sort(),
    )
  })

  it('subject 的类型形状只含原始事实（P0：不含 isRoot / isVisitorOnly / effective*）', () => {
    expectTypeOf<keyof IWalnutAdminAuthSubjectFacts>().toEqualTypeOf<
      | 'userId'
      | 'sessionId'
      | 'deviceId'
      | 'realm'
      | 'clientType'
      | 'authzVersion'
      | 'roleIds'
      | 'roleNames'
      | 'roleMode'
      | 'currentRoleName'
      | 'mfaSetup'
      | 'mfaVerified'
    >()
  })

  it('decision append-only：追加后条目立即冻结，且不影响先前条目', () => {
    const context = createAuthContext({ requestId: 'r', method: 'POST', path: '/x' })
    addAuthContextDecision(context, DECISION)
    addAuthContextDecision(context, { ...DECISION, allow: true, code: undefined })

    expect(context.decisions).toHaveLength(2)
    expect(context.decisions[0]?.allow).toBe(false)
    expect(context.decisions[1]?.allow).toBe(true)
    expect(Object.isFrozen(context.decisions[0])).toBe(true)
    expect(Object.isFrozen(context.decisions[0]?.obligations)).toBe(true)
  })
})

describe('authContextWriter：freeze', () => {
  it('冻结上下文与所有嵌套事实对象', () => {
    const context = createAuthContext({ requestId: 'r', method: 'POST', path: '/x' })
    setAuthContextTransport(context, {
      ip: '10.0.0.1',
      realIp: '203.0.113.10',
      isPostman: false,
      isDev: false,
    })
    setAuthContextDevice(context, {
      deviceId: SUBJECT.deviceId,
      source: 'cookie',
      verified: true,
      state: 'active',
    })
    setAuthContextSubject(context, SUBJECT)
    setAuthContextSession(context, { realm: 'admin', clientType: 'admin-web' })
    setAuthContextRealmFacts(context, {
      tokenRealm: 'admin',
      tokenClientType: 'admin-web',
      sessionRealm: 'admin',
      sessionClientType: 'admin-web',
      derivedRealm: 'admin',
      consistent: true,
    })
    setAuthContextPolicy(context, {
      entry: null,
      subject: null,
      source: 'default',
      version: 1,
    })
    addAuthContextDecision(context, DECISION)

    const frozen = freezeAuthContext(context)

    expect(frozen).toBe(context)
    expect(Object.isFrozen(context)).toBe(true)
    expect(Object.isFrozen(context.transport)).toBe(true)
    expect(Object.isFrozen(context.declaration)).toBe(true)
    expect(Object.isFrozen(context.device)).toBe(true)
    expect(Object.isFrozen(context.subject)).toBe(true)
    expect(Object.isFrozen(context.subject?.roleIds)).toBe(true)
    expect(Object.isFrozen(context.subject?.roleNames)).toBe(true)
    expect(Object.isFrozen(context.session)).toBe(true)
    expect(Object.isFrozen(context.realmFacts)).toBe(true)
    expect(Object.isFrozen(context.policy)).toBe(true)
    expect(Object.isFrozen(context.obligations)).toBe(true)
    expect(Object.isFrozen(context.decisions)).toBe(true)
    expect(Object.isFrozen(context.decisions[0])).toBe(true)
  })

  it('freeze 后所有 setter / addDecision 都抛错', () => {
    const context = freezeAuthContext(
      createAuthContext({ requestId: 'r', method: 'POST', path: '/x' }),
    )

    expect(() =>
      setAuthContextTransport(context, {
        ip: '1',
        realIp: '1',
        isPostman: false,
        isDev: false,
      }),
    ).toThrow(TypeError)
    expect(() =>
      setAuthContextDeclaration(context, {
        clientType: null,
        raw: null,
        source: 'none',
        valid: true,
        derivedRealm: 'admin',
      }),
    ).toThrow(TypeError)
    expect(() =>
      setAuthContextDevice(context, {
        deviceId: SUBJECT.deviceId,
        source: 'cookie',
        verified: true,
      }),
    ).toThrow(TypeError)
    expect(() => setAuthContextSubject(context, SUBJECT)).toThrow(TypeError)
    expect(() =>
      setAuthContextSession(context, { realm: 'admin', clientType: 'admin-web' }),
    ).toThrow(TypeError)
    expect(() =>
      setAuthContextRealmFacts(context, {
        tokenRealm: 'admin',
        tokenClientType: 'admin-web',
        sessionRealm: 'admin',
        sessionClientType: 'admin-web',
        derivedRealm: 'admin',
        consistent: true,
      }),
    ).toThrow(TypeError)
    expect(() =>
      setAuthContextPolicy(context, {
        entry: null,
        subject: null,
        source: 'default',
        version: 1,
      }),
    ).toThrow(TypeError)
    expect(() => setAuthContextStage(context, 'post-auth')).toThrow(TypeError)
    expect(() => addAuthContextDecision(context, DECISION)).toThrow(TypeError)
  })

  it('freeze 后嵌套字段的直接赋值同样抛错（strict mode）', () => {
    const context = freezeAuthContext(
      createAuthContext({ requestId: 'r', method: 'POST', path: '/x' }),
    )

    expect(() => {
      context.transport.ip = '192.0.2.1'
    }).toThrow(TypeError)
    expect(() => {
      context.declaration.valid = false
    }).toThrow(TypeError)
  })

  it('freeze 幂等：重复调用不抛错也不改变引用', () => {
    const context = createAuthContext({ requestId: 'r', method: 'POST', path: '/x' })

    expect(freezeAuthContext(freezeAuthContext(context))).toBe(context)
  })
})
