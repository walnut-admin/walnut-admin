import { CLIENT_CAPABILITIES, ClientType, PolicyCenterBoundaryClass, Realm } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  assertCatalogCompleteness,
  isEditablePolicyFamilyKey,
  normalizeFamilyValue,
  POLICY_CATALOG_DESCRIPTORS,
  POLICY_CATALOG_HASH,
  POLICY_CENTER_CATALOG_VERSION,
  POLICY_FAMILIES,
  POLICY_FAMILY_BY_KEY,
  policyValueHash,
  validatePolicyValue,
} from '../policy-center.registry'

describe('policy center registry / catalog', () => {
  it('覆盖四类边界且目录非空；静态矩阵 / 端策略 / 迁移键均有描述符', () => {
    expect(assertCatalogCompleteness()).toEqual([])
    expect(POLICY_FAMILIES.length).toBeGreaterThan(20)
    const classes = new Set(POLICY_CATALOG_DESCRIPTORS.map((item) => item.boundaryClass))
    expect(classes).toEqual(
      new Set([
        PolicyCenterBoundaryClass.INVARIANT,
        PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
        PolicyCenterBoundaryClass.TIME_BOUND_EXCEPTION,
        PolicyCenterBoundaryClass.BOOTSTRAP_KILL_SWITCH,
      ]),
    )

    const keys = POLICY_CATALOG_DESCRIPTORS.map((item) => item.key)
    expect(new Set(keys).size).toBe(keys.length)
    for (const required of [
      'auth.realm-policy',
      'auth.client-capabilities',
      'auth.carrier-realm-ceiling',
      'auth.login-channel-policy',
      'auth.registration-policy',
      'auth.qr-confirm-matrix',
      'auth.client-policy',
      'app.auth.email',
      'app.global.capjs.config',
      'app.functional.role',
      'app.crypto.hkdfInfo',
      'auth.cleanup.retention',
      'auth.bootstrap.admission-mode',
    ]) {
      expect(POLICY_FAMILY_BY_KEY.has(required), required).toBe(true)
    }
  })

  it('每个描述符具备 owner / consumers / priority / schema / source / observeAllowed', () => {
    for (const family of POLICY_FAMILIES) {
      const d = family.descriptor
      expect(d.key.trim(), 'key').not.toBe('')
      expect(d.owner.trim(), `${d.key}.owner`).not.toBe('')
      expect(d.consumers.length, `${d.key}.consumers`).toBeGreaterThan(0)
      expect(d.priority.length, `${d.key}.priority`).toBeGreaterThan(0)
      expect(d.source.trim(), `${d.key}.source`).not.toBe('')
      expect(typeof d.observeAllowed, `${d.key}.observeAllowed`).toBe('boolean')
      expect(typeof d.editable, `${d.key}.editable`).toBe('boolean')
      expect(d.schema, `${d.key}.schema`).toBeTruthy()
    }
  })

  it('不变量/floor 恒只读且禁止 observe；有界可调允许 observe', () => {
    for (const family of POLICY_FAMILIES) {
      const d = family.descriptor
      if (d.boundaryClass === PolicyCenterBoundaryClass.INVARIANT) {
        expect(d.editable, `${d.key} invariant must not be editable`).toBe(false)
        expect(d.observeAllowed, `${d.key} invariant must be enforce only`).toBe(false)
        expect(isEditablePolicyFamilyKey(d.key)).toBe(false)
      }
      if (d.boundaryClass === PolicyCenterBoundaryClass.BOOTSTRAP_KILL_SWITCH) {
        expect(d.editable).toBe(false)
        expect(d.observeAllowed).toBe(false)
      }
      if (d.boundaryClass === PolicyCenterBoundaryClass.BOUNDED_TUNABLE) {
        expect(d.observeAllowed, `${d.key} bounded policy should allow observe`).toBe(true)
      }
    }
    expect(isEditablePolicyFamilyKey('auth.client-policy')).toBe(false)
    expect(isEditablePolicyFamilyKey('app.auth.email')).toBe(true)
    expect(isEditablePolicyFamilyKey('app.crypto.hkdfInfo')).toBe(false)
  })

  it('客户端矩阵描述符与 contract 枚举同源', () => {
    const caps = POLICY_FAMILY_BY_KEY.get('auth.client-capabilities')!
    expect(caps.descriptor.defaultValue).toBe(CLIENT_CAPABILITIES)
    for (const realm of Object.values(Realm)) {
      expect(POLICY_FAMILY_BY_KEY.get('auth.realm-policy')!.descriptor.defaultValue).toHaveProperty(
        realm,
      )
    }
    for (const clientType of Object.values(ClientType)) {
      expect(
        POLICY_FAMILY_BY_KEY.get('auth.carrier-realm-ceiling')!.descriptor.defaultValue,
      ).toHaveProperty(clientType)
    }
  })

  it('schema 校验：枚举/数值范围/数组/未知字段；旧 adminSignup 被 schema 丢弃', () => {
    const email = POLICY_FAMILY_BY_KEY.get('app.auth.email')!
    expect(validatePolicyValue(email, { authEnable: 1, verifyFigure: 6 })).toEqual([])
    expect(validatePolicyValue(email, { authEnable: 2 }).length).toBeGreaterThan(0)
    expect(validatePolicyValue(email, { verifyFigure: '6' }).length).toBeGreaterThan(0)
    expect(validatePolicyValue(email, { authEnable: 1, unknown: true }).length).toBeGreaterThan(0)

    const normalized = normalizeFamilyValue(email, {
      authEnable: 1,
      sendEnable: 1,
      verifyFigure: 6,
      verifyTtl: 300,
      sendLimit: 5,
      sendTtl: 600,
      newUserSignup: 0,
      dailyLimit: 0,
      adminSignup: 1,
    })
    expect(normalized.ok).toBe(true)
    expect(normalized.value).not.toHaveProperty('adminSignup')

    const ipList = POLICY_FAMILY_BY_KEY.get('app.global.ipBlackList')!
    expect(validatePolicyValue(ipList, ['1.1.1.1'])).toEqual([])
    expect(validatePolicyValue(ipList, ['1.1.1.1', 2]).length).toBeGreaterThan(0)

    const role = POLICY_FAMILY_BY_KEY.get('app.functional.role')!
    expect(
      validatePolicyValue(role, {
        scope: 'global',
        globalValue: 'combinable',
        localKey: 'roleMode',
        defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
      }),
    ).toEqual([])
    expect(
      validatePolicyValue(role, {
        scope: 'local',
        globalValue: 'bad',
        localKey: 'roleMode',
        defaultRole: 'not-a-uuid',
      }).length,
    ).toBeGreaterThan(0)
  })

  it('catalog 版本/哈希稳定；值哈希对键顺序不敏感，对值敏感', () => {
    expect(POLICY_CENTER_CATALOG_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    expect(POLICY_CATALOG_HASH).toMatch(/^[0-9a-f]{64}$/)
    expect(policyValueHash({ a: 1, b: 2 })).toBe(policyValueHash({ b: 2, a: 1 }))
    expect(policyValueHash({ a: 1 })).not.toBe(policyValueHash({ a: 2 }))
  })
})
