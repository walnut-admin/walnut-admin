import type { AuthClientPolicySources, AuthClientPolicyView } from '@/api/system/auth-policy'
import {
  CLIENT_POLICY_MAX_SESSIONS_MAX,
  CLIENT_POLICY_MAX_SESSIONS_MIN,
  CLIENT_POLICY_REASON_MAX_LENGTH,
  CLIENT_POLICY_REASON_MIN_LENGTH,
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  ClientPolicySource,
  ClientType,
  Realm,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { translatePolicyFallback } from '../messages'
import {
  buildPolicyStatusRequest,
  buildPolicyUpdateRequest,
  collectPolicyChanges,
  createPolicyEditorState,
  findPolicyInList,
  formatPolicyUpdatedAt,
  formatTtlSeconds,
  getPolicyErrorMessage,
  isPolicyConflictError,
  orderLoginChannels,
  resolvePolicyAccess,
  sortPolicyRows,
  sourceTagType,
  syncPolicyEditorState,
  upsertPolicyInList,
  validateExpectedVersion,
  validateLoginChannelsValue,
  validateNumberFieldValue,
  validateReason,
} from '../policy'

function defaultSources(): AuthClientPolicySources {
  return {
    allowConcurrent: ClientPolicySource.DEFAULT,
    shareToken: ClientPolicySource.DEFAULT,
    maxSessions: ClientPolicySource.DEFAULT,
    onNewLogin: ClientPolicySource.DEFAULT,
    replaceScope: ClientPolicySource.DEFAULT,
    absoluteTtlSeconds: ClientPolicySource.DEFAULT,
    allowedLoginChannels: ClientPolicySource.DEFAULT,
    requireDevice: ClientPolicySource.DEFAULT,
    requireSign: ClientPolicySource.DEFAULT,
    requireCap: ClientPolicySource.DEFAULT,
    requireMfa: ClientPolicySource.DEFAULT,
    requireMfaSetup: ClientPolicySource.DEFAULT,
    status: ClientPolicySource.DEFAULT,
  }
}

function makeView(overrides: Partial<AuthClientPolicyView> = {}): AuthClientPolicyView {
  return {
    realm: Realm.ADMIN,
    clientType: ClientType.ADMIN_WEB,
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: ClientPolicyOnNewLogin.REJECT,
    replaceScope: ClientPolicyReplaceScope.SAME_CLIENT,
    absoluteTtlSeconds: 604800,
    allowedLoginChannels: ['otp', 'opaque', 'oauth', 'qr'],
    requireDevice: true,
    requireSign: true,
    requireCap: true,
    requireMfa: false,
    requireMfaSetup: true,
    status: true,
    version: 0,
    updatedAt: null,
    sources: defaultSources(),
    ...overrides,
  }
}

describe('认证策略：版本 / 原因 / 字段校验', () => {
  it('reason trim 后按 4..200 个非空白字符校验', () => {
    expect(validateReason('abcd')).toBeNull()
    expect(validateReason('  abcd  ')).toBeNull()
    expect(validateReason('x'.repeat(CLIENT_POLICY_REASON_MAX_LENGTH))).toBeNull()

    expect(validateReason('')).not.toBeNull()
    expect(validateReason('   ')).not.toBeNull()
    expect(validateReason('abc')).not.toBeNull()
    expect(validateReason('  abc  ')).not.toBeNull()
    expect(validateReason('x'.repeat(CLIENT_POLICY_REASON_MAX_LENGTH + 1))).not.toBeNull()
    expect(validateReason(`至少${CLIENT_POLICY_REASON_MIN_LENGTH}个字符`)).toBeNull()
  })

  it('expectedVersion 必须是非负整数', () => {
    expect(validateExpectedVersion(0)).toBeNull()
    expect(validateExpectedVersion(1)).toBeNull()
    expect(validateExpectedVersion(999)).toBeNull()

    expect(validateExpectedVersion(-1)).not.toBeNull()
    expect(validateExpectedVersion(1.5)).not.toBeNull()
    expect(validateExpectedVersion(Number.NaN)).not.toBeNull()
    expect(validateExpectedVersion(Number.POSITIVE_INFINITY)).not.toBeNull()
    expect(validateExpectedVersion('1')).not.toBeNull()
    expect(validateExpectedVersion(undefined)).not.toBeNull()
  })

  it('数值字段按 contract 常量校验显式值', () => {
    expect(validateNumberFieldValue('maxSessions', CLIENT_POLICY_MAX_SESSIONS_MIN)).toBeNull()
    expect(validateNumberFieldValue('maxSessions', CLIENT_POLICY_MAX_SESSIONS_MAX)).toBeNull()
    expect(validateNumberFieldValue('maxSessions', null)).not.toBeNull()
    expect(validateNumberFieldValue('maxSessions', 0)).not.toBeNull()
    expect(validateNumberFieldValue('maxSessions', 1.5)).not.toBeNull()

    expect(validateNumberFieldValue('absoluteTtlSeconds', 60)).toBeNull()
    expect(validateNumberFieldValue('absoluteTtlSeconds', 59)).not.toBeNull()
    expect(validateNumberFieldValue('absoluteTtlSeconds', null)).not.toBeNull()
  })

  it('校验与 TTL 文案可按语言翻译（en 兜底不再回落中文）', () => {
    const en = (
      key: Parameters<typeof translatePolicyFallback>[0],
      params?: Record<string, unknown>,
    ) => translatePolicyFallback(key, params, 'en_US')

    expect(validateReason('', en)).toContain('at least 4')
    expect(validateReason('x'.repeat(CLIENT_POLICY_REASON_MAX_LENGTH + 1), en)).toContain(
      'cannot exceed',
    )
    expect(validateExpectedVersion(-1, en)).toContain('Invalid policy version')
    expect(validateNumberFieldValue('maxSessions', null, en)).toContain('between')
    expect(formatTtlSeconds(3661, en)).toBe('1 hour(s) 1 minute(s) 1 second(s)')

    const view = makeView({ version: 1, status: true })
    expect(buildPolicyStatusRequest(view, true, 'reason', en).errors).toContain(
      'Policy status is unchanged',
    )
  })
})

describe('认证策略：编辑态与部分更新载荷', () => {
  it('只有 source=row 的字段初始为显式配置，其余为继承', () => {
    const view = makeView({
      sources: {
        ...defaultSources(),
        allowConcurrent: ClientPolicySource.ROW,
        maxSessions: ClientPolicySource.ENV,
        absoluteTtlSeconds: ClientPolicySource.ROW,
      },
    })

    const state = createPolicyEditorState(view)

    expect(state.allowConcurrent).toEqual({ override: true, value: true })
    expect(state.shareToken).toEqual({ override: false, value: false })
    expect(state.maxSessions).toEqual({ override: false, value: 5 })
    expect(state.absoluteTtlSeconds).toEqual({ override: true, value: 604800 })
  })

  it('未改动的继承字段不下发，显式改回继承下发 null', () => {
    const view = makeView({
      sources: {
        ...defaultSources(),
        allowConcurrent: ClientPolicySource.ROW,
        shareToken: ClientPolicySource.ENV,
      },
    })
    const state = createPolicyEditorState(view)

    expect(collectPolicyChanges(view, state)).toEqual({})

    state.allowConcurrent.override = false
    expect(collectPolicyChanges(view, state)).toEqual({ allowConcurrent: null })
  })

  it('继承字段选择显式配置时即使值等于生效值也下发；显式字段改值才下发', () => {
    const view = makeView({
      sources: {
        ...defaultSources(),
        allowConcurrent: ClientPolicySource.ROW,
        maxSessions: ClientPolicySource.DEFAULT,
        onNewLogin: ClientPolicySource.ROW,
      },
    })
    const state = createPolicyEditorState(view)

    state.shareToken.override = true
    expect(collectPolicyChanges(view, state)).toEqual({ shareToken: false })

    state.maxSessions.override = true
    state.maxSessions.value = 8
    state.onNewLogin.value = ClientPolicyOnNewLogin.ALLOW
    state.requireMfa.override = true
    state.requireMfa.value = true
    state.replaceScope.override = true
    state.replaceScope.value = ClientPolicyReplaceScope.ALL_CLIENTS

    expect(collectPolicyChanges(view, state)).toEqual({
      shareToken: false,
      maxSessions: 8,
      onNewLogin: ClientPolicyOnNewLogin.ALLOW,
      replaceScope: ClientPolicyReplaceScope.ALL_CLIENTS,
      requireMfa: true,
    })
  })

  it('absoluteTtlSeconds 继承/显式切换的 null 与数值语义正确', () => {
    const view = makeView({
      absoluteTtlSeconds: 3600,
      sources: { ...defaultSources(), absoluteTtlSeconds: ClientPolicySource.ROW },
    })
    const state = createPolicyEditorState(view)

    state.absoluteTtlSeconds.override = false
    expect(collectPolicyChanges(view, state)).toEqual({ absoluteTtlSeconds: null })

    const inheritedView = makeView({
      absoluteTtlSeconds: 2592000,
      sources: { ...defaultSources(), absoluteTtlSeconds: ClientPolicySource.DEFAULT },
    })
    const inheritedState = createPolicyEditorState(inheritedView)
    inheritedState.absoluteTtlSeconds.override = true
    inheritedState.absoluteTtlSeconds.value = 7200
    expect(collectPolicyChanges(inheritedView, inheritedState)).toEqual({
      absoluteTtlSeconds: 7200,
    })
  })

  it('syncPolicyEditorState 以最新视图重建编辑态，清除同一行对象的未保存修改（REV-CLIENT-04）', () => {
    const view = makeView({
      allowConcurrent: true,
      maxSessions: 5,
      sources: { ...defaultSources(), allowConcurrent: ClientPolicySource.ROW },
    })
    const persisted = createPolicyEditorState(view)
    const working = createPolicyEditorState(view)

    working.allowConcurrent.value = false
    working.maxSessions.override = true
    working.maxSessions.value = 99
    expect(collectPolicyChanges(view, working)).not.toEqual({})

    syncPolicyEditorState(working, view)

    expect(working).toEqual(persisted)
    expect(collectPolicyChanges(view, working)).toEqual({})
  })

  it('buildPolicyUpdateRequest 组装 trim 后的 reason 与 expectedVersion，并拒绝空变更', () => {
    const view = makeView({
      version: 3,
      sources: { ...defaultSources(), allowConcurrent: ClientPolicySource.ROW },
    })
    const state = createPolicyEditorState(view)

    const noChange = buildPolicyUpdateRequest(view, state, '调整策略')
    expect(noChange.payload).toBeNull()
    expect(noChange.errors).toContain('没有可提交的策略变更')

    state.allowConcurrent.value = false
    const result = buildPolicyUpdateRequest(view, state, '  调整并发策略  ')
    expect(result.errors).toEqual([])
    expect(result.changedFields).toEqual(['allowConcurrent'])
    expect(result.payload).toEqual({
      allowConcurrent: false,
      expectedVersion: 3,
      reason: '调整并发策略',
    })
  })

  it('buildPolicyUpdateRequest 拒绝非法 reason 与显式非法数值', () => {
    const view = makeView({ version: 0 })
    const state = createPolicyEditorState(view)

    state.maxSessions.override = true
    state.maxSessions.value = null

    const result = buildPolicyUpdateRequest(view, state, 'no')
    expect(result.payload).toBeNull()
    expect(result.errors.length).toBeGreaterThanOrEqual(2)
  })

  // F-05：启用端锁定 device/sign；绕过 UI 直接写 false 仍被前端校验拦截。
  it('启用端锁定：绕过 UI 写入 requireDevice/requireSign=false 会被拦截；停用端允许降档', () => {
    const lockedMessage = translatePolicyFallback('validationRequireDeviceSignLocked', {}, 'zh_CN')
    const activeView = makeView({
      status: true,
      sources: { ...defaultSources(), requireDevice: ClientPolicySource.ROW },
    })
    const activeState = createPolicyEditorState(activeView)
    activeState.requireDevice.value = false
    const active = buildPolicyUpdateRequest(activeView, activeState, '关闭设备校验')
    expect(active.payload).toBeNull()
    expect(active.errors).toContain(lockedMessage)

    const disabledView = makeView({
      status: false,
      sources: { ...defaultSources(), requireDevice: ClientPolicySource.ROW },
    })
    const disabledState = createPolicyEditorState(disabledView)
    disabledState.requireDevice.value = false
    const disabled = buildPolicyUpdateRequest(disabledView, disabledState, '停用端降档')
    expect(disabled.errors).toEqual([])
    expect(disabled.payload).toMatchObject({ requireDevice: false })
  })

  it('allowedLoginChannels / requireMfaSetup 按 row 来源初始化，数组浅拷贝且通道按 contract 顺序', () => {
    const view = makeView({
      allowedLoginChannels: ['qr', 'otp'],
      requireMfaSetup: false,
      sources: {
        ...defaultSources(),
        allowedLoginChannels: ClientPolicySource.ROW,
        requireMfaSetup: ClientPolicySource.ROW,
      },
    })
    const state = createPolicyEditorState(view)

    expect(state.allowedLoginChannels).toEqual({ override: true, value: ['otp', 'qr'] })
    expect(state.requireMfaSetup).toEqual({ override: true, value: false })

    // 编辑态数组与响应视图隔离，避免未保存编辑污染原对象
    state.allowedLoginChannels.value.push('wechat')
    expect(view.allowedLoginChannels).toEqual(['qr', 'otp'])
  })

  it('allowedLoginChannels：继承/显式/空数组（全禁用）的下发语义正确', () => {
    const inheritedView = makeView({
      allowedLoginChannels: ['otp', 'opaque', 'qr'],
      sources: { ...defaultSources(), allowedLoginChannels: ClientPolicySource.DEFAULT },
    })
    const state = createPolicyEditorState(inheritedView)

    // 未改动不下发；显式选择空数组 = 禁用全部通道
    state.allowedLoginChannels.override = true
    state.allowedLoginChannels.value = []
    expect(collectPolicyChanges(inheritedView, state)).toEqual({ allowedLoginChannels: [] })

    const explicitView = makeView({
      allowedLoginChannels: ['otp', 'qr'],
      sources: { ...defaultSources(), allowedLoginChannels: ClientPolicySource.ROW },
    })
    const explicitState = createPolicyEditorState(explicitView)
    expect(collectPolicyChanges(explicitView, explicitState)).toEqual({})

    // 显式值等价但顺序不同 → 规范化后视为未变化
    explicitState.allowedLoginChannels.value = ['qr', 'otp']
    expect(collectPolicyChanges(explicitView, explicitState)).toEqual({})

    explicitState.allowedLoginChannels.value = ['opaque']
    expect(collectPolicyChanges(explicitView, explicitState)).toEqual({
      allowedLoginChannels: ['opaque'],
    })

    explicitState.allowedLoginChannels.override = false
    expect(collectPolicyChanges(explicitView, explicitState)).toEqual({
      allowedLoginChannels: null,
    })
  })

  it('requireMfaSetup 与其它布尔字段同样支持继承 / 显式 / 恢复继承', () => {
    const view = makeView({
      requireMfaSetup: true,
      sources: { ...defaultSources(), requireMfaSetup: ClientPolicySource.ROW },
    })
    const state = createPolicyEditorState(view)

    expect(collectPolicyChanges(view, state)).toEqual({})

    state.requireMfaSetup.value = false
    expect(collectPolicyChanges(view, state)).toEqual({ requireMfaSetup: false })

    const inheritedView = makeView({
      requireMfaSetup: false,
      sources: { ...defaultSources(), requireMfaSetup: ClientPolicySource.DEFAULT },
    })
    const inheritedState = createPolicyEditorState(inheritedView)
    inheritedState.requireMfaSetup.override = true
    inheritedState.requireMfaSetup.value = false
    expect(collectPolicyChanges(inheritedView, inheritedState)).toEqual({ requireMfaSetup: false })
  })

  it('validateLoginChannelsValue 只接受合法且不重复的通道数组（空数组合法）', () => {
    expect(validateLoginChannelsValue([])).toBeNull()
    expect(validateLoginChannelsValue(['otp', 'qr'])).toBeNull()
    expect(validateLoginChannelsValue(['otp', 'otp'])).not.toBeNull()
    expect(validateLoginChannelsValue(['unknown'])).not.toBeNull()
    expect(validateLoginChannelsValue('otp')).not.toBeNull()
    expect(validateLoginChannelsValue(null)).not.toBeNull()

    expect(orderLoginChannels(['qr', 'otp', 'wechat'])).toEqual(['otp', 'wechat', 'qr'])
  })

  it('buildPolicyUpdateRequest 拒绝非法显式 allowedLoginChannels', () => {
    const view = makeView({
      version: 1,
      sources: { ...defaultSources(), allowedLoginChannels: ClientPolicySource.ROW },
    })
    const state = createPolicyEditorState(view)

    // 绕过 UI 直接写入重复通道：校验必须拦截
    state.allowedLoginChannels.value = ['otp', 'otp'] as never
    const result = buildPolicyUpdateRequest(view, state, '调整登录通道')
    expect(result.payload).toBeNull()
    expect(result.errors).toContain('登录通道必须是有效值且不能重复')
  })

  it('buildPolicyStatusRequest 组装启停请求并拒绝未变化/非法输入', () => {
    const view = makeView({ version: 2, status: true })

    expect(buildPolicyStatusRequest(view, true, '停用策略').errors).toContain('策略状态未变化')
    expect(buildPolicyStatusRequest(view, false, 'no').payload).toBeNull()

    const result = buildPolicyStatusRequest(view, false, '  停用该端  ')
    expect(result.errors).toEqual([])
    expect(result.payload).toEqual({
      status: false,
      expectedVersion: 2,
      reason: '停用该端',
    })

    const invalidVersion = buildPolicyStatusRequest({ ...view, version: -1 }, false, '停用该端')
    expect(invalidVersion.payload).toBeNull()
  })
})

describe('认证策略：40003 冲突与错误文案', () => {
  it('只把 40003 识别为版本冲突，并能取出响应消息', () => {
    const conflict = Object.assign(new Error('[40003] stale'), {
      code: WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_STALE,
      msg: 'expectedVersion=1, current=2',
    })
    expect(isPolicyConflictError(conflict)).toBe(true)
    expect(getPolicyErrorMessage(conflict, 'fallback')).toBe('expectedVersion=1, current=2')

    expect(isPolicyConflictError({ code: 40000, msg: 'bad' })).toBe(false)
    expect(isPolicyConflictError(new Error('network'))).toBe(false)
    expect(isPolicyConflictError(null)).toBe(false)
    expect(getPolicyErrorMessage(new Error('network'), 'fallback')).toBe('fallback')
    expect(getPolicyErrorMessage({ msg: '   ' }, 'fallback')).toBe('fallback')
  })
})

describe('认证策略：权限与 visitor 只读', () => {
  it('visitor-only 不请求也不开放任何写操作，即使权限串带 list/read', () => {
    const access = resolvePolicyAccess({
      visitorOnly: true,
      hasList: true,
      hasRead: true,
      hasUpdate: true,
    })

    expect(access).toEqual({
      visitorOnly: true,
      canFetchList: false,
      canRead: false,
      canUpdate: false,
      blockedReason: 'visitor',
    })
  })

  it('缺 list 权限时不拉取列表', () => {
    const access = resolvePolicyAccess({
      visitorOnly: false,
      hasList: false,
      hasRead: true,
      hasUpdate: true,
    })

    expect(access.blockedReason).toBe('list')
    expect(access.canFetchList).toBe(false)
    expect(access.canUpdate).toBe(false)
  })

  it('普通用户 list + read 无 update 时只读；带 update 才可编辑/启停', () => {
    expect(
      resolvePolicyAccess({
        visitorOnly: false,
        hasList: true,
        hasRead: true,
        hasUpdate: false,
      }),
    ).toEqual({
      visitorOnly: false,
      canFetchList: true,
      canRead: true,
      canUpdate: false,
      blockedReason: null,
    })

    expect(
      resolvePolicyAccess({
        visitorOnly: false,
        hasList: true,
        hasRead: true,
        hasUpdate: true,
      }),
    ).toEqual({
      visitorOnly: false,
      canFetchList: true,
      canRead: true,
      canUpdate: true,
      blockedReason: null,
    })
  })
})

describe('认证策略：列表排序 / 合并 / 展示格式化', () => {
  it('按 realm 与 clientType 的 contract 顺序稳定排序', () => {
    const appMini = makeView({ realm: Realm.APP, clientType: ClientType.MINIAPP })
    const adminDesktop = makeView({ realm: Realm.ADMIN, clientType: ClientType.ADMIN_DESKTOP })
    const adminWeb = makeView({ realm: Realm.ADMIN, clientType: ClientType.ADMIN_WEB })
    const appMobile = makeView({ realm: Realm.APP, clientType: ClientType.MOBILE_APP })

    expect(
      sortPolicyRows([appMobile, adminDesktop, appMini, adminWeb]).map(
        (row) => `${row.realm}:${row.clientType}`,
      ),
    ).toEqual(['admin:admin-web', 'admin:admin-desktop', 'app:miniapp', 'app:mobile-app'])
  })

  it('upsert 替换同 (realm, clientType) 行并保持排序，find 按联合键定位', () => {
    const adminWeb = makeView({ version: 0 })
    const adminDesktop = makeView({ clientType: ClientType.ADMIN_DESKTOP })
    const updated = { ...adminWeb, version: 2, status: false }

    const next = upsertPolicyInList([adminDesktop, adminWeb], updated)

    expect(next).toHaveLength(2)
    expect(findPolicyInList(next, Realm.ADMIN, ClientType.ADMIN_WEB)).toEqual(updated)
    expect(next[0]?.clientType).toBe(ClientType.ADMIN_WEB)

    const appended = upsertPolicyInList(
      [adminWeb],
      makeView({ realm: Realm.APP, clientType: ClientType.MINIAPP }),
    )
    expect(appended).toHaveLength(2)
    expect(appended[1]?.realm).toBe(Realm.APP)
  })

  it('ttl 秒数格式化与更新时间兜底', () => {
    expect(formatTtlSeconds(604800)).toBe('7 天')
    expect(formatTtlSeconds(3661)).toBe('1 小时 1 分 1 秒')
    expect(formatTtlSeconds(90)).toBe('1 分 30 秒')
    expect(formatTtlSeconds(60)).toBe('1 分')
    expect(formatTtlSeconds(1)).toBe('1 秒')
    expect(formatTtlSeconds(0)).toBe('-')
    expect(formatTtlSeconds(-5)).toBe('-')
    expect(formatTtlSeconds(Number.NaN)).toBe('-')

    expect(formatPolicyUpdatedAt(null)).toBe('-')
    expect(formatPolicyUpdatedAt(undefined)).toBe('-')
    expect(formatPolicyUpdatedAt('not-a-date')).toBe('-')
    expect(formatPolicyUpdatedAt('2026-12-16T00:00:00.000Z')).not.toBe('-')
    expect(formatPolicyUpdatedAt('2026-12-16T00:00:00.000Z', 'en_US')).not.toBe('-')
    expect(formatPolicyUpdatedAt('2026-12-16T00:00:00.000Z', 'not-a-locale')).not.toBe('-')
  })

  it('来源标签的 tag 类型映射', () => {
    expect(sourceTagType(ClientPolicySource.ROW)).toBe('info')
    expect(sourceTagType(ClientPolicySource.REALM_FLOOR)).toBe('warning')
    expect(sourceTagType(ClientPolicySource.ENV)).toBe('warning')
    expect(sourceTagType(ClientPolicySource.DEFAULT)).toBe('default')
    expect(sourceTagType(ClientPolicySource.INVALID)).toBe('error')
  })
})
