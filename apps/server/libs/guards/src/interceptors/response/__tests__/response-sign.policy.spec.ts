import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  findResponseSignPolicyExtraPath,
  isValidResponseSignPolicyExtraPath,
  normalizeResponseSignRuntimePolicy,
  resolveResponseSignTarget,
  RESPONSE_SIGN_RUNTIME_POLICY_BASELINE,
} from '../response-sign.policy'
import {
  RESPONSE_SIGN_POLICY_TTL_MS,
  ResponseSignPolicyService,
} from '../response-sign.policy.service'

/**
 * 响应签 Policy Center 配置面（`auth.response-sign.runtime`）：
 * 纯归一 / extraPaths 受控校验 / 目标路径解析 / 快照服务 TTL + 单飞 + fail-closed baseline。
 */

const VALID_POLICY = {
  v3: 'prefer',
  errorShell: true,
  anonymous: true,
  signFree: true,
  extraPaths: ['/system/user/list', '/system/dept'],
} as const

function fakeEffective(value: unknown, overrides: Record<string, unknown> = {}) {
  return {
    catalogVersion: 'test',
    catalogHash: 'test',
    readFailed: false,
    items: [
      {
        key: 'auth.response-sign.runtime',
        scope: {},
        value,
        source: 'policy-center',
        version: 1,
        readFailed: false,
        updatedAt: null,
        valueHash: null,
        mode: 'enforce',
        configuredMode: 'enforce',
        modeExpiresAt: null,
        modeExpired: false,
        note: null,
        ...overrides,
      },
    ],
  }
}

describe('response-sign runtime policy：纯归一 / fail-closed baseline', () => {
  it('合法值完整归一（extraPaths 去重、保序）', () => {
    expect(
      normalizeResponseSignRuntimePolicy({
        ...VALID_POLICY,
        extraPaths: ['/system/user/list', '/system/dept', '/system/user/list'],
      }),
    ).toEqual({
      v3: 'prefer',
      errorShell: true,
      anonymous: true,
      signFree: true,
      extraPaths: ['/system/user/list', '/system/dept'],
    })
  })

  it('非法 / 缺字段 / 未知 v3 模式 / 非数组 extraPaths / 超上限 → baseline（全关）', () => {
    for (const value of [
      null,
      undefined,
      'prefer',
      [],
      {},
      { ...VALID_POLICY, v3: 'required' },
      { ...VALID_POLICY, v3: 'on' },
      { ...VALID_POLICY, errorShell: 'yes' },
      { ...VALID_POLICY, anonymous: 1 },
      { ...VALID_POLICY, signFree: null },
      { ...VALID_POLICY, extraPaths: 'not-array' },
      { ...VALID_POLICY, extraPaths: Array.from({ length: 21 }, (_, i) => `/p${i}`) },
      { ...VALID_POLICY, extraPaths: ['/system/user/list', '*'] },
      { ...VALID_POLICY, extraPaths: ['/system/user/list', '/a/../b'] },
      { ...VALID_POLICY, extraPaths: ['/system/user/list', '/a//b'] },
      { ...VALID_POLICY, extraPaths: ['/system/user/list', '/a/'] },
      { ...VALID_POLICY, extraPaths: ['/system/user/list', '/A/B'] },
    ]) {
      expect(normalizeResponseSignRuntimePolicy(value), JSON.stringify(value)).toBe(
        RESPONSE_SIGN_RUNTIME_POLICY_BASELINE,
      )
    }
  })

  it('未知字段忽略（前向兼容），不影响已声明字段严格校验', () => {
    expect(normalizeResponseSignRuntimePolicy({ ...VALID_POLICY, futureFlag: true })).toMatchObject(
      { v3: 'prefer', errorShell: true },
    )
  })

  it('extraPath 受控校验：必须归一化绝对路径、≤100 字符、无通配 / .. / // / query / 尾斜杠 / 大写', () => {
    for (const ok of ['/a', '/system/user/list', '/system/dept_1', '/x/y-z.w']) {
      expect(isValidResponseSignPolicyExtraPath(ok), ok).toBe(true)
    }
    for (const bad of [
      '',
      '/',
      'system/user',
      '/A/b',
      '/a?x=1',
      '/a/',
      '/a//b',
      '/a/../b',
      '/a/*',
      '/a b',
      `/${'a'.repeat(100)}`,
      null,
      1,
    ]) {
      expect(isValidResponseSignPolicyExtraPath(bad), String(bad)).toBe(false)
    }
  })

  it('extraPaths 前缀匹配：/a 命中 /a 与 /a/...，不命中 /ab', () => {
    expect(findResponseSignPolicyExtraPath('/system/user', ['/system/user'])).toBe('/system/user')
    expect(findResponseSignPolicyExtraPath('/system/user/list', ['/system/user'])).toBe(
      '/system/user',
    )
    expect(findResponseSignPolicyExtraPath('/system/userlist', ['/system/user'])).toBeUndefined()
  })
})

describe('resolveResponseSignTarget：shared 下界 + env extra + policy extra', () => {
  it('shared 白名单命中优先（ruleId=规则 id）；env extra 次之；policy extra 最后', () => {
    expect(resolveResponseSignTarget('GET', '/auth/keys', [])).toMatchObject({
      ruleId: 'auth-keys',
      source: 'shared',
    })
    expect(resolveResponseSignTarget('GET', '/system/user/list', ['/system/user/list'])).toEqual({
      ruleId: 'extra:/system/user/list',
      source: 'env-extra',
    })
    expect(resolveResponseSignTarget('GET', '/system/user/list', [], ['/system/user'])).toEqual({
      ruleId: 'policy-extra:/system/user',
      source: 'policy-extra',
    })
    expect(resolveResponseSignTarget('GET', '/system/user/list', [])).toBeUndefined()
  })

  it('policy extra 仅影响显式传入的解析（旧端不传 = 不生效）；方法规则仍适用', () => {
    expect(resolveResponseSignTarget('GET', '/system/user', [], ['/system/user'])).toBeDefined()
    expect(resolveResponseSignTarget('GET', '/auth/keys/?x=1', [])).toMatchObject({
      ruleId: 'auth-keys',
    })
  })
})

describe('responseSignPolicyService：15s TTL / 单飞 / fail-closed baseline', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('无 PolicyCenterService（测试 / 最小上下文）→ baseline，永不抛', async () => {
    await expect(new ResponseSignPolicyService().getSnapshot()).resolves.toBe(
      RESPONSE_SIGN_RUNTIME_POLICY_BASELINE,
    )
  })

  it('读取有效值 + 15s 内缓存命中（只读一次）+ 过期后重读', async () => {
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const getEffective = vi.fn(async () => fakeEffective(VALID_POLICY))
    const service = new ResponseSignPolicyService({ getEffective } as never)

    await expect(service.getSnapshot()).resolves.toMatchObject({ v3: 'prefer', errorShell: true })
    await service.getSnapshot()
    await service.getSnapshot()
    expect(getEffective).toHaveBeenCalledTimes(1)

    now += RESPONSE_SIGN_POLICY_TTL_MS - 1
    await service.getSnapshot()
    expect(getEffective).toHaveBeenCalledTimes(1)

    now += 1
    await service.getSnapshot()
    expect(getEffective).toHaveBeenCalledTimes(2)
  })

  it('并发请求单飞：同一时刻只触发一次 getEffective', async () => {
    let release: (value: unknown) => void = () => {}
    const pending = new Promise((resolve) => {
      release = resolve
    })
    const getEffective = vi.fn(async () => pending as never)
    const service = new ResponseSignPolicyService({ getEffective } as never)
    const a = service.getSnapshot()
    const b = service.getSnapshot()
    const c = service.getSnapshot()
    release(fakeEffective(VALID_POLICY))
    await expect(Promise.all([a, b, c])).resolves.toEqual([
      expect.objectContaining({ v3: 'prefer' }),
      expect.objectContaining({ v3: 'prefer' }),
      expect.objectContaining({ v3: 'prefer' }),
    ])
    expect(getEffective).toHaveBeenCalledTimes(1)
  })

  it('读失败 / readFailed / source=read-failed / invalid / 缺 item → baseline（不抛）', async () => {
    const cases: unknown[] = [
      { getEffective: async () => fakeEffective(VALID_POLICY, { readFailed: true }) },
      {
        getEffective: async () =>
          fakeEffective(RESPONSE_SIGN_RUNTIME_POLICY_BASELINE, { source: 'read-failed' }),
      },
      {
        getEffective: async () =>
          fakeEffective(RESPONSE_SIGN_RUNTIME_POLICY_BASELINE, { source: 'invalid' }),
      },
      { getEffective: async () => ({ ...fakeEffective(VALID_POLICY), items: [] }) },
      { getEffective: async () => ({ ...fakeEffective(VALID_POLICY), readFailed: true }) },
      {
        getEffective: async () => {
          throw new Error('db down')
        },
      },
    ]
    for (const center of cases) {
      const service = new ResponseSignPolicyService(center as never)
      await expect(service.getSnapshot()).resolves.toBe(RESPONSE_SIGN_RUNTIME_POLICY_BASELINE)
    }
  })

  it('invalidate() 后立即重读（测试 / 运维显式失效）', async () => {
    const getEffective = vi.fn(async () => fakeEffective(VALID_POLICY))
    const service = new ResponseSignPolicyService({ getEffective } as never)
    await service.getSnapshot()
    service.invalidate()
    await service.getSnapshot()
    expect(getEffective).toHaveBeenCalledTimes(2)
  })
})
