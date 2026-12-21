import { WalnutAdminConstMigratedAppSettingKeys } from '@walnut-server/const/app/policy-setting'
import {
  CLIENT_CAPABILITIES,
  ClientType,
  PolicyCenterBoundaryClass,
  PolicyCenterObserveStrategy,
  Realm,
} from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import {
  assertCatalogCompleteness,
  isEditablePolicyFamilyKey,
  isEnforceOnlyPolicyFamily,
  isPreviewObservePolicyFamily,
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
      'auth.observation.thresholds',
      'auth.risk.thresholds',
      'auth.session.runtime',
      'auth.event-bus.tunables',
      'auth.response-sign.runtime',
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
      expect(
        [PolicyCenterObserveStrategy.PREVIEW, PolicyCenterObserveStrategy.ENFORCE_ONLY],
        `${d.key}.observeStrategy`,
      ).toContain(d.observeStrategy)
      expect(d.observeAllowed, `${d.key}.observeAllowed should match strategy`).toBe(
        d.observeStrategy === PolicyCenterObserveStrategy.PREVIEW,
      )
      expect(typeof d.editable, `${d.key}.editable`).toBe('boolean')
      expect(d.schema, `${d.key}.schema`).toBeTruthy()
    }
  })

  it('不变量/安全族恒 enforce-only；仅 5 个运行期调参族允许 preview observe', () => {
    const previewKeys = new Set([
      'auth.cleanup.retention',
      'auth.observation.thresholds',
      'auth.risk.thresholds',
      'auth.session.runtime',
      'auth.event-bus.tunables',
    ])
    for (const family of POLICY_FAMILIES) {
      const d = family.descriptor
      if (d.boundaryClass === PolicyCenterBoundaryClass.INVARIANT) {
        expect(d.editable, `${d.key} invariant must not be editable`).toBe(false)
        expect(d.observeAllowed, `${d.key} invariant must be enforce only`).toBe(false)
        expect(d.observeStrategy, `${d.key} invariant strategy`).toBe(
          PolicyCenterObserveStrategy.ENFORCE_ONLY,
        )
        expect(isEditablePolicyFamilyKey(d.key)).toBe(false)
      }
      if (
        d.boundaryClass === PolicyCenterBoundaryClass.BOOTSTRAP_KILL_SWITCH ||
        d.boundaryClass === PolicyCenterBoundaryClass.TIME_BOUND_EXCEPTION
      ) {
        expect(d.editable).toBe(false)
        expect(d.observeAllowed).toBe(false)
        expect(d.observeStrategy).toBe(PolicyCenterObserveStrategy.ENFORCE_ONLY)
      }
      if (d.boundaryClass === PolicyCenterBoundaryClass.BOUNDED_TUNABLE) {
        const preview = previewKeys.has(d.key)
        expect(d.observeStrategy, `${d.key}.observeStrategy`).toBe(
          preview ? PolicyCenterObserveStrategy.PREVIEW : PolicyCenterObserveStrategy.ENFORCE_ONLY,
        )
        expect(d.observeAllowed, `${d.key}.observeAllowed`).toBe(preview)
        expect(isPreviewObservePolicyFamily(d.key)).toBe(preview)
        expect(isEnforceOnlyPolicyFamily(d.key)).toBe(!preview)
      }
    }
    // 安全拒绝路径族：即使可编辑也恒 enforce，不能被 observe 弱化
    for (const key of [
      'auth.client-policy',
      'app.auth.email',
      'app.auth.qrcode',
      'app.global.ipBlackList',
      'app.functional.role',
    ]) {
      expect(isPreviewObservePolicyFamily(key), key).toBe(false)
      expect(POLICY_FAMILY_BY_KEY.get(key)?.descriptor.observeAllowed, key).toBe(false)
    }
    // 运行期调参族：允许 preview observe
    for (const key of previewKeys) {
      expect(isPreviewObservePolicyFamily(key), key).toBe(true)
      expect(isEnforceOnlyPolicyFamily(key), key).toBe(false)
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

  it('迁移自 app_setting 的 16 个策略族默认值与旧 seed 语义逐项对齐，failClosedValue 保持禁用/收紧', () => {
    const expectedDefaults: Record<string, unknown> = {
      'app.auth.opaque': { authEnable: 1, register: 1, forget: 1, change: 1 },
      'app.auth.email': {
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        newUserSignup: 0,
        dailyLimit: 0,
      },
      'app.auth.phone': {
        authEnable: 1,
        sendEnable: 1,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        newUserSignup: 0,
        dailyLimit: 0,
      },
      'app.auth.wechat': { authEnable: 0, newUserSignup: 1, loginLimit: 20, loginTtl: 60 },
      'app.auth.qrcode': 0,
      'app.auth.deviceLogin': 0,
      'app.auth.mfa': { methodsRequiredCount: 1 },
      'app.auth.github': { authEnable: 1, newUserSignup: 0 },
      'app.auth.gitee': { authEnable: 1, newUserSignup: 0 },
      'app.auth.google': { authEnable: 1, newUserSignup: 0 },
      'app.global.capjs.config': {
        count: 10,
        size: 16,
        difficulty: 4,
        ttl: 3600,
        throttleLimit: 4,
        throttleTtl: 60,
      },
      'app.global.forceQuit.config': {
        updatePass: 'FORCE_IMMEDIATE_SIGNOUT',
        resetPass: 'FORCE_COUNTDOWN_MODAL',
        updateEmail: 'FORCE_COUNTDOWN_MODAL',
        updatePhoneNumber: 'FORCE_COUNTDOWN_MODAL',
        forceQuitOnline: 'FORCE_IMMEDIATE_SIGNOUT',
        forceQuitOffline: 'FORCE_COUNTDOWN_MODAL',
        currentRoleBanned: 'FORCE_IMMEDIATE_SIGNOUT',
        currentUserBanned: 'FORCE_IMMEDIATE_SIGNOUT',
        deviceBanned: 'FORCE_IMMEDIATE_SIGNOUT',
        deviceHighRisk: 'FORCE_COUNTDOWN_MODAL',
        versionUpgrade: 'MANUAL_COUNTDOWN_MODAL',
        userKickOther: 'MANUAL_COUNTDOWN_MODAL',
      },
      'app.global.ipBlackList': [],
      'app.global.osWhiteList': [
        'Mobile',
        'Mac OS',
        'Windows',
        'UNIX',
        'Linux',
        'iOS',
        'Android',
        'Ubuntu',
      ],
      'app.global.browserWhiteList': [
        'IE',
        'Safari',
        'Mobile Safari',
        'Edge',
        'Opera',
        'Chrome',
        'Mobile Chrome',
        'Firefox',
        'Samsung Browser',
        'UCBrowser',
        'WeChat',
      ],
      'app.functional.role': {
        scope: 'global',
        defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
        globalValue: 'combinable',
        localKey: 'roleMode',
      },
    }

    expect(new Set(WalnutAdminConstMigratedAppSettingKeys)).toEqual(
      new Set(Object.keys(expectedDefaults)),
    )
    for (const [key, expected] of Object.entries(expectedDefaults)) {
      const family = POLICY_FAMILY_BY_KEY.get(key)
      expect(family, key).toBeDefined()
      expect(family!.descriptor.defaultValue, `${key}.defaultValue`).toEqual(expected)
      expect(validatePolicyValue(family!, family!.descriptor.defaultValue), key).toEqual([])
    }

    // 读失败 / 非法值仍必须 fail-closed（通道关闭 / 白名单收紧为全拒绝）
    expect(POLICY_FAMILY_BY_KEY.get('app.auth.opaque')!.failClosedValue).toEqual({
      authEnable: 0,
      register: 0,
      forget: 0,
      change: 0,
    })
    for (const key of ['app.auth.email', 'app.auth.phone']) {
      expect(POLICY_FAMILY_BY_KEY.get(key)!.failClosedValue).toMatchObject({
        authEnable: 0,
        sendEnable: 0,
        newUserSignup: 0,
      })
    }
    for (const key of ['app.auth.github', 'app.auth.gitee', 'app.auth.google']) {
      expect(POLICY_FAMILY_BY_KEY.get(key)!.failClosedValue).toEqual({
        authEnable: 0,
        newUserSignup: 0,
      })
    }
    expect(POLICY_FAMILY_BY_KEY.get('app.auth.wechat')!.failClosedValue).toMatchObject({
      authEnable: 0,
      newUserSignup: 0,
    })
    expect(POLICY_FAMILY_BY_KEY.get('app.auth.qrcode')!.failClosedValue).toBe(0)
    expect(POLICY_FAMILY_BY_KEY.get('app.auth.deviceLogin')!.failClosedValue).toBe(0)
    expect(POLICY_FAMILY_BY_KEY.get('app.global.osWhiteList')!.failClosedValue).toEqual([])
    expect(POLICY_FAMILY_BY_KEY.get('app.global.browserWhiteList')!.failClosedValue).toEqual([])
    // F-02：IP 黑名单是 deny-list，读失败必须投影 deny-all 哨兵（['*']，schema 合法），
    // 而不是空数组（空数组是最宽松值，会导致整份永久黑名单静默失效）。
    const ipBlackList = POLICY_FAMILY_BY_KEY.get('app.global.ipBlackList')!
    expect(ipBlackList.failClosedValue).toEqual(['*'])
    expect(validatePolicyValue(ipBlackList, ipBlackList.failClosedValue)).toEqual([])
    expect(normalizeFamilyValue(ipBlackList, ipBlackList.failClosedValue).ok).toBe(true)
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

  // F-06：所有策略族的 failClosedValue 必须通过自身 schema（含白名单空数组 = 全部拒绝）。
  it('所有策略族的 failClosedValue 都通过自身 schema 校验（normalizeFamilyValue(...).ok）', () => {
    for (const family of POLICY_FAMILIES) {
      const normalized = normalizeFamilyValue(family, family.failClosedValue)
      const detail = normalized.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
      expect(normalized.ok, `${family.descriptor.key} failClosedValue schema: ${detail}`).toBe(true)
    }

    // 追加一道更严格的直接 schema 校验：除 3 个只读不变量族外，failClosedValue 必须逐字段通过。
    // 这 3 族的 schema 是「空字段对象」占位（payload 为 opaque 记录：注册策略 / 错误码归属 / env 存在性），
    // 既不可编辑也不经写路径 normalize；`normalizeFamilyValue(failClosedValue).ok` 已在上面全部断言。
    const opaqueInvariantKeys = new Set([
      'auth.registration-policy',
      'auth.kernel-error-ownership',
      'auth.bootstrap.env-presence',
    ])
    const directFailures = POLICY_FAMILIES.filter(
      (family) =>
        !opaqueInvariantKeys.has(family.descriptor.key) &&
        validatePolicyValue(family, family.failClosedValue).length > 0,
    ).map((family) => family.descriptor.key)
    expect(directFailures).toEqual([])
  })

  it('白名单空数组合法且语义 = 全部拒绝（OS / browser 的 failClosedValue=[] 自洽）', () => {
    for (const key of ['app.global.osWhiteList', 'app.global.browserWhiteList']) {
      const family = POLICY_FAMILY_BY_KEY.get(key)!
      expect(family.failClosedValue, key).toEqual([])
      expect((family.descriptor.schema as { minItems?: number }).minItems, key).toBe(0)
      expect(validatePolicyValue(family, []), key).toEqual([])
      expect(normalizeFamilyValue(family, []), key).toEqual({ ok: true, value: [], issues: [] })
      expect(normalizeFamilyValue(family, family.failClosedValue).ok, key).toBe(true)
      expect(validatePolicyValue(family, ['Windows']), key).toEqual([])

      // 空名单是合法的「全部拒绝」；非法元素 / 超上限仍被 schema 拒绝
      expect(validatePolicyValue(family, [1]).length, key).toBeGreaterThan(0)
      expect(
        validatePolicyValue(family, Array.from({ length: 201 }).fill('x')).length,
        key,
      ).toBeGreaterThan(0)
    }
  })

  it('normalizeFamilyValue：对象 schema 缺失字段按类型补齐（门控 failClosed / 调参 descriptor 默认）；required 缺失仍拒绝', () => {
    const observation = POLICY_FAMILY_BY_KEY.get('auth.observation.thresholds')!
    expect(normalizeFamilyValue(observation, { windowDays: 14 })).toEqual({
      ok: true,
      value: { windowDays: 14, expiryWarningDays: 7, minSamples: 100, allowDenyRate: 0 },
      issues: [],
    })

    const email = POLICY_FAMILY_BY_KEY.get('app.auth.email')!
    expect(normalizeFamilyValue(email, { authEnable: 0 })).toMatchObject({
      ok: true,
      value: {
        authEnable: 0,
        // sendEnable 是安全门控字段：缺失补 failClosed 0（不是 descriptor 默认 1）
        sendEnable: 0,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        newUserSignup: 0,
        dailyLimit: 0,
      },
    })
    // 空对象 / 只有调参字段：门控字段全部保持禁用，不会补成 authEnable 1
    const opaque = POLICY_FAMILY_BY_KEY.get('app.auth.opaque')!
    expect(normalizeFamilyValue(opaque, {})).toEqual({
      ok: true,
      value: { authEnable: 0, register: 0, forget: 0, change: 0 },
      issues: [],
    })
    expect(normalizeFamilyValue(opaque, { newUserSignup: 0 }).value).toEqual({
      authEnable: 0,
      register: 0,
      forget: 0,
      change: 0,
    })
    expect(normalizeFamilyValue(email, { newUserSignup: 0 })).toMatchObject({
      ok: true,
      value: {
        authEnable: 0,
        sendEnable: 0,
        newUserSignup: 0,
        verifyFigure: 6,
        verifyTtl: 300,
        sendLimit: 5,
        sendTtl: 600,
        dailyLimit: 0,
      },
    })
    // 调参字段仍按 descriptor 默认值补齐（observation minSamples=100）
    expect(normalizeFamilyValue(observation, {}).value).toEqual({
      windowDays: 30,
      expiryWarningDays: 7,
      minSamples: 100,
      allowDenyRate: 0,
    })
    expect(normalizeFamilyValue(POLICY_FAMILY_BY_KEY.get('app.auth.wechat')!, {}).value).toEqual({
      authEnable: 0,
      newUserSignup: 0,
      loginLimit: 20,
      loginTtl: 60,
    })
    expect(
      normalizeFamilyValue(POLICY_FAMILY_BY_KEY.get('app.auth.google')!, { authEnable: 1 }).value,
    ).toEqual({ authEnable: 1, newUserSignup: 0 })

    const forceQuit = POLICY_FAMILY_BY_KEY.get('app.global.forceQuit.config')!
    const partialForceQuit = normalizeFamilyValue(forceQuit, {
      updatePass: 'MANUAL_COUNTDOWN_MODAL',
    })
    expect(partialForceQuit.ok).toBe(true)
    expect(partialForceQuit.value).toMatchObject({
      updatePass: 'MANUAL_COUNTDOWN_MODAL',
      resetPass: 'FORCE_COUNTDOWN_MODAL',
      versionUpgrade: 'MANUAL_COUNTDOWN_MODAL',
    })
    expect(Object.keys(partialForceQuit.value as object)).toHaveLength(12)

    const capjs = POLICY_FAMILY_BY_KEY.get('app.global.capjs.config')!
    expect(normalizeFamilyValue(capjs, { count: 5, ttl: 120 })).toMatchObject({
      ok: true,
      value: {
        count: 5,
        size: 16,
        difficulty: 4,
        ttl: 120,
        throttleLimit: 4,
        throttleTtl: 60,
      },
    })

    // required 字段不参与默认合并：缺失仍 fail-closed validation
    const role = POLICY_FAMILY_BY_KEY.get('app.functional.role')!
    expect(normalizeFamilyValue(role, { scope: 'global' }).ok).toBe(false)
    expect(normalizeFamilyValue(role, { scope: 'global', globalValue: 'combinable' }).ok).toBe(
      false,
    )
  })

  it('catalog 版本/哈希稳定；值哈希对键顺序不敏感，对值敏感', () => {
    expect(POLICY_CENTER_CATALOG_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    expect(POLICY_CATALOG_HASH).toMatch(/^[0-9a-f]{64}$/)
    expect(policyValueHash({ a: 1, b: 2 })).toBe(policyValueHash({ b: 2, a: 1 }))
    expect(policyValueHash({ a: 1 })).not.toBe(policyValueHash({ a: 2 }))
  })
})

describe('auth.response-sign.runtime（响应签 v3-only 的非模式扩展策略族）', () => {
  const family = POLICY_FAMILY_BY_KEY.get('auth.response-sign.runtime')!

  it('基线可选扩展全关；无 v3 模式 / 关闭字段；editable / enforce-only / 安全分组', () => {
    expect(family).toBeDefined()
    expect(family.descriptor.group).toBe('security')
    expect(family.descriptor.editable).toBe(true)
    expect(family.descriptor.observeAllowed).toBe(false)
    expect(family.descriptor.observeStrategy).toBe(PolicyCenterObserveStrategy.ENFORCE_ONLY)
    expect(family.descriptor.defaultValue).toEqual({
      errorShell: false,
      anonymous: false,
      signFree: false,
      extraPaths: [],
    })
    expect(family.failClosedValue).toEqual(family.descriptor.defaultValue)
    expect(family.descriptor.schema.kind).toBe('object')
    if (family.descriptor.schema.kind === 'object') {
      const fields = (family.descriptor.schema.fields ?? {}) as Record<string, unknown>
      expect(Object.keys(fields)).toEqual(['errorShell', 'anonymous', 'signFree', 'extraPaths'])
      expect((family.descriptor.schema as { required?: readonly string[] }).required).toEqual([
        'errorShell',
        'anonymous',
        'signFree',
        'extraPaths',
      ])
    }
  })

  it('合法值通过校验；旧 v3 字段被拒绝 / 忽略；extraPaths 只接受受控小写前缀路径', () => {
    expect(
      validatePolicyValue(family, {
        errorShell: true,
        anonymous: false,
        signFree: true,
        extraPaths: ['/system/user/list', '/system/dept'],
      }),
    ).toEqual([])
    // v3 不再是已声明字段：validatePolicyValue 对未知字段报错（旧行经 normalizeFamilyValue 丢弃，不参与决策）。
    expect(
      validatePolicyValue(family, {
        v3: 'prefer',
        errorShell: false,
        anonymous: false,
        signFree: false,
        extraPaths: [],
      }).length,
    ).toBeGreaterThan(0)
    for (const badPath of [
      '*',
      '/system/user/../secret',
      '/system//user',
      '/System/User',
      '/system/user/',
      '/system/user?x=1',
      'system/user',
    ]) {
      expect(
        validatePolicyValue(family, {
          errorShell: false,
          anonymous: false,
          signFree: false,
          extraPaths: [badPath],
        }),
        badPath,
      ).not.toEqual([])
    }
  })

  it('extraPaths 数量上限 20；normalizeFamilyValue 拒绝未知字段 / 缺字段；缺字段走 required 失败', () => {
    const many = Array.from({ length: 21 }, (_, i) => `/p${i}`)
    expect(
      validatePolicyValue(family, {
        errorShell: false,
        anonymous: false,
        signFree: false,
        extraPaths: many,
      }).length,
    ).toBeGreaterThan(0)
    expect(normalizeFamilyValue(family, { errorShell: true }).ok).toBe(false)
    // 未知字段被丢弃（既有 normalize 语义；旧行的 v3 因此不会进入生效值），已声明字段仍严格校验。
    // 精确比对：旧行遗留的 v3 / 其它未知字段都不进入生效值。
    expect(
      normalizeFamilyValue(family, {
        errorShell: true,
        anonymous: true,
        signFree: false,
        extraPaths: ['/system/dept'],
        v3: 'prefer',
        unknown: true,
      }),
    ).toEqual({
      ok: true,
      issues: [],
      value: {
        errorShell: true,
        anonymous: true,
        signFree: false,
        extraPaths: ['/system/dept'],
      },
    })
  })
})
