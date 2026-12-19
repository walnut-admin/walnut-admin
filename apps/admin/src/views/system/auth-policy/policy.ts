import type {
  IWalnutAdminClientPolicyOnNewLogin,
  IWalnutAdminClientPolicyReplaceScope,
  IWalnutAdminClientPolicySource,
  IWalnutAdminClientType,
  IWalnutAdminLoginChannel,
  IWalnutAdminRealm,
} from '@walnut/contract'
import type { PolicyTranslator } from './messages'
import type {
  AuthClientPolicyStatusRequest,
  AuthClientPolicyUpdateRequest,
  AuthClientPolicyView,
} from '@/api/system/auth-policy'
import type { IAppResponseError } from '@/utils/http/types'
import {
  CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_MAX_SESSIONS_MAX,
  CLIENT_POLICY_MAX_SESSIONS_MIN,
  CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_REASON_MAX_LENGTH,
  CLIENT_POLICY_REASON_MIN_LENGTH,
  ClientPolicySource,
  ClientTypeList,
  isValidAllowedLoginChannels,
  LoginChannel,
  RealmList,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { defaultPolicyTranslator } from './messages'

/** PATCH 可写的配置字段（`status` 走独立启停端点，不在这里） */
export const POLICY_CONFIG_FIELDS = [
  'allowConcurrent',
  'shareToken',
  'maxSessions',
  'onNewLogin',
  'replaceScope',
  'absoluteTtlSeconds',
  'allowedLoginChannels',
  'requireDevice',
  'requireSign',
  'requireCap',
  'requireMfa',
  'requireMfaSetup',
] as const

export type PolicyConfigField = (typeof POLICY_CONFIG_FIELDS)[number]
export type PolicyNumberField = 'maxSessions' | 'absoluteTtlSeconds'
export type PolicyTagType = 'default' | 'primary' | 'info' | 'success' | 'warning' | 'error'

export interface PolicyBooleanEditorField {
  /** true = 显式写入行；false = 继承（env / 默认） */
  override: boolean
  value: boolean
}

export interface PolicyNumberEditorField {
  override: boolean
  value: number | null
}

export interface PolicyEnumEditorField<TValue extends string> {
  override: boolean
  value: TValue
}

export interface PolicyChannelsEditorField {
  override: boolean
  value: IWalnutAdminLoginChannel[]
}

export interface PolicyEditorState {
  allowConcurrent: PolicyBooleanEditorField
  shareToken: PolicyBooleanEditorField
  maxSessions: PolicyNumberEditorField
  onNewLogin: PolicyEnumEditorField<IWalnutAdminClientPolicyOnNewLogin>
  replaceScope: PolicyEnumEditorField<IWalnutAdminClientPolicyReplaceScope>
  absoluteTtlSeconds: PolicyNumberEditorField
  allowedLoginChannels: PolicyChannelsEditorField
  requireDevice: PolicyBooleanEditorField
  requireSign: PolicyBooleanEditorField
  requireCap: PolicyBooleanEditorField
  requireMfa: PolicyBooleanEditorField
  requireMfaSetup: PolicyBooleanEditorField
}

const LOGIN_CHANNEL_ORDER: readonly IWalnutAdminLoginChannel[] = Object.values(LoginChannel)

/** 按 contract LoginChannel 顺序规范化通道数组，便于稳定展示 / 比较 */
export function orderLoginChannels(
  channels: readonly IWalnutAdminLoginChannel[],
): IWalnutAdminLoginChannel[] {
  return [...channels].sort(
    (left, right) => LOGIN_CHANNEL_ORDER.indexOf(left) - LOGIN_CHANNEL_ORDER.indexOf(right),
  )
}

function sameStringArray(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

export type PolicyUpdateConfigFields = Omit<
  AuthClientPolicyUpdateRequest,
  'expectedVersion' | 'reason'
>

function isRowSource(view: AuthClientPolicyView, field: PolicyConfigField): boolean {
  return view.sources[field] === ClientPolicySource.ROW
}

/**
 * 由响应视图生成编辑态：`sources[field] === 'row'` 才是显式配置；
 * env / default / invalid 都是继承态（编辑时不改就绝不下发，保住继承语义）。
 */
export function createPolicyEditorState(view: AuthClientPolicyView): PolicyEditorState {
  const explicit = (field: PolicyConfigField) => isRowSource(view, field)

  return {
    allowConcurrent: { override: explicit('allowConcurrent'), value: view.allowConcurrent },
    shareToken: { override: explicit('shareToken'), value: view.shareToken },
    maxSessions: { override: explicit('maxSessions'), value: view.maxSessions },
    onNewLogin: { override: explicit('onNewLogin'), value: view.onNewLogin },
    replaceScope: { override: explicit('replaceScope'), value: view.replaceScope },
    absoluteTtlSeconds: {
      override: explicit('absoluteTtlSeconds'),
      value: view.absoluteTtlSeconds,
    },
    allowedLoginChannels: {
      override: explicit('allowedLoginChannels'),
      value: orderLoginChannels(view.allowedLoginChannels),
    },
    requireDevice: { override: explicit('requireDevice'), value: view.requireDevice },
    requireSign: { override: explicit('requireSign'), value: view.requireSign },
    requireCap: { override: explicit('requireCap'), value: view.requireCap },
    requireMfa: { override: explicit('requireMfa'), value: view.requireMfa },
    requireMfaSetup: { override: explicit('requireMfaSetup'), value: view.requireMfaSetup },
  }
}

/** 用最新响应视图覆盖编辑态（重新打开 / 切换行时清掉上一次未保存的修改）。 */
export function syncPolicyEditorState(
  target: PolicyEditorState,
  view: AuthClientPolicyView,
): PolicyEditorState {
  return Object.assign(target, createPolicyEditorState(view))
}

/**
 * 变更原因校验（与 server `assertReason` 同口径：trim 后 4..200 个非空白字符）。
 *
 * @returns 错误文案；合法时返回 null
 */
export function validateReason(
  reason: unknown,
  t: PolicyTranslator = defaultPolicyTranslator,
): string | null {
  const value = typeof reason === 'string' ? reason.trim() : ''

  if (value.length < CLIENT_POLICY_REASON_MIN_LENGTH) {
    return t('validationReasonMin', { min: CLIENT_POLICY_REASON_MIN_LENGTH })
  }

  if (value.length > CLIENT_POLICY_REASON_MAX_LENGTH) {
    return t('validationReasonMax', { max: CLIENT_POLICY_REASON_MAX_LENGTH })
  }

  return null
}

/** 乐观锁版本校验（0 = 缺行 upsert；其余必须是非负整数） */
export function validateExpectedVersion(
  version: unknown,
  t: PolicyTranslator = defaultPolicyTranslator,
): string | null {
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    return t('validationVersionInvalid')
  }

  return null
}

export function validateNumberFieldValue(
  field: PolicyNumberField,
  value: number | null,
  t: PolicyTranslator = defaultPolicyTranslator,
): string | null {
  if (field === 'maxSessions') {
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < CLIENT_POLICY_MAX_SESSIONS_MIN ||
      value > CLIENT_POLICY_MAX_SESSIONS_MAX
    ) {
      return t('validationMaxSessionsRange', {
        min: CLIENT_POLICY_MAX_SESSIONS_MIN,
        max: CLIENT_POLICY_MAX_SESSIONS_MAX,
      })
    }

    return null
  }

  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS ||
    value > CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS
  ) {
    return t('validationAbsoluteTtlRange', {
      min: CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
      max: CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
    })
  }

  return null
}

/** 校验显式 allowedLoginChannels：合法通道枚举数组且无重复；空数组合法（禁用全部通道） */
export function validateLoginChannelsValue(
  value: unknown,
  t: PolicyTranslator = defaultPolicyTranslator,
): string | null {
  if (!Array.isArray(value) || !isValidAllowedLoginChannels(value)) {
    return t('validationAllowedLoginChannelsInvalid')
  }

  return null
}

/**
 * 校验编辑态中显式配置字段的值域（继承字段不参与校验）。
 * `status=true` 时额外拦住 requireDevice / requireSign=false（与 server validation 同口径，
 * F-05）：启用端锁定后仍在提交前拦截绕过 UI 的直接写入。
 */
export function validatePolicyEditorValues(
  state: PolicyEditorState,
  t: PolicyTranslator = defaultPolicyTranslator,
  status?: boolean,
): string[] {
  const errors: string[] = []

  if (state.maxSessions.override) {
    const error = validateNumberFieldValue('maxSessions', state.maxSessions.value, t)
    if (error) errors.push(error)
  }

  if (state.absoluteTtlSeconds.override) {
    const error = validateNumberFieldValue('absoluteTtlSeconds', state.absoluteTtlSeconds.value, t)
    if (error) errors.push(error)
  }

  if (state.allowedLoginChannels.override) {
    const error = validateLoginChannelsValue(state.allowedLoginChannels.value, t)
    if (error) errors.push(error)
  }

  if (
    status === true &&
    ((state.requireDevice.override && !state.requireDevice.value) ||
      (state.requireSign.override && !state.requireSign.value))
  ) {
    errors.push(t('validationRequireDeviceSignLocked'))
  }

  return errors
}

/**
 * 计算部分更新载荷里的配置字段差异：
 * - 继承且原本就继承 → 不下发（避免把 env/默认固化成行值）；
 * - 原本显式、现在选择继承 → 下发 `null`（恢复继承）；
 * - 显式 → 原值未变则不下发；变了（或原本继承）则下发新值。
 */
export function collectPolicyChanges(
  view: AuthClientPolicyView,
  state: PolicyEditorState,
): PolicyUpdateConfigFields {
  const changes: Record<string, unknown> = {}

  for (const field of POLICY_CONFIG_FIELDS) {
    const fieldState = state[field] as { override: boolean; value: unknown }
    const explicitBefore = isRowSource(view, field)

    if (!fieldState.override) {
      if (explicitBefore) changes[field] = null
      continue
    }

    const nextValue =
      field === 'allowedLoginChannels'
        ? orderLoginChannels(
            Array.isArray(fieldState.value) ? (fieldState.value as IWalnutAdminLoginChannel[]) : [],
          )
        : fieldState.value
    const previousValue = view[field]

    const unchanged =
      explicitBefore &&
      (Array.isArray(nextValue) && Array.isArray(previousValue)
        ? sameStringArray(nextValue, previousValue)
        : nextValue === previousValue)

    if (unchanged) continue

    changes[field] = nextValue
  }

  return changes as PolicyUpdateConfigFields
}

export interface PolicyUpdateBuildResult {
  payload: AuthClientPolicyUpdateRequest | null
  changedFields: PolicyConfigField[]
  errors: string[]
}

/** 组装 PATCH 请求体（只含变更字段 + expectedVersion + trim 后的 reason） */
export function buildPolicyUpdateRequest(
  view: AuthClientPolicyView,
  state: PolicyEditorState,
  reason: string,
  t: PolicyTranslator = defaultPolicyTranslator,
): PolicyUpdateBuildResult {
  const errors: string[] = []

  const versionError = validateExpectedVersion(view.version, t)
  if (versionError) errors.push(versionError)

  const reasonError = validateReason(reason, t)
  if (reasonError) errors.push(reasonError)

  errors.push(...validatePolicyEditorValues(state, t, view.status))

  const changes = collectPolicyChanges(view, state)
  const changedFields = Object.keys(changes) as PolicyConfigField[]

  if (changedFields.length === 0) {
    errors.push(t('editorNoChanges'))
  }

  if (errors.length > 0) {
    return { payload: null, changedFields, errors }
  }

  return {
    payload: {
      ...changes,
      expectedVersion: view.version,
      reason: reason.trim(),
    },
    changedFields,
    errors: [],
  }
}

export interface PolicyStatusBuildResult {
  payload: AuthClientPolicyStatusRequest | null
  errors: string[]
}

/** 组装启停请求体（状态未变化时拒绝提交） */
export function buildPolicyStatusRequest(
  view: AuthClientPolicyView,
  nextStatus: boolean,
  reason: string,
  t: PolicyTranslator = defaultPolicyTranslator,
): PolicyStatusBuildResult {
  const errors: string[] = []

  const versionError = validateExpectedVersion(view.version, t)
  if (versionError) errors.push(versionError)

  const reasonError = validateReason(reason, t)
  if (reasonError) errors.push(reasonError)

  if (nextStatus === view.status) {
    errors.push(t('validationStatusUnchanged'))
  }

  if (errors.length > 0) {
    return { payload: null, errors }
  }

  return {
    payload: {
      status: nextStatus,
      expectedVersion: view.version,
      reason: reason.trim(),
    },
    errors: [],
  }
}

/** 乐观锁版本冲突（server 40003 BAD_REQUEST_DATA_STALE） */
export function isPolicyConflictError(error: unknown): boolean {
  return (
    (error as IAppResponseError | null | undefined)?.code ===
    WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_STALE
  )
}

/** 从响应拦截器抛出的错误里取业务文案，取不到时回落调用方文案 */
export function getPolicyErrorMessage(error: unknown, fallback: string): string {
  const msg = (error as IAppResponseError | null | undefined)?.msg
  return typeof msg === 'string' && msg.trim().length > 0 ? msg : fallback
}

export type PolicyBlockedReason = 'visitor' | 'list'

export interface PolicyAccessInput {
  visitorOnly: boolean
  hasList: boolean
  hasRead: boolean
  hasUpdate: boolean
}

export interface PolicyAccessState {
  visitorOnly: boolean
  canFetchList: boolean
  canRead: boolean
  canUpdate: boolean
  blockedReason: PolicyBlockedReason | null
}

/**
 * 页面权限与 visitor 只读判定。
 *
 * 策略端点在 server 侧全部挂 `@VisitorDeny`（含 list/read）：visitor-only 即使权限串里
 * 带 `:list`/`:read` 也不能请求，直接走受控只读提示；普通用户缺 list 时同样不请求。
 */
export function resolvePolicyAccess(input: PolicyAccessInput): PolicyAccessState {
  if (input.visitorOnly) {
    return {
      visitorOnly: true,
      canFetchList: false,
      canRead: false,
      canUpdate: false,
      blockedReason: 'visitor',
    }
  }

  if (!input.hasList) {
    return {
      visitorOnly: false,
      canFetchList: false,
      canRead: false,
      canUpdate: false,
      blockedReason: 'list',
    }
  }

  return {
    visitorOnly: false,
    canFetchList: true,
    canRead: input.hasRead,
    canUpdate: input.hasUpdate,
    blockedReason: null,
  }
}

/** 列表稳定排序：先 realm（RealmList 顺序），再 clientType（ClientTypeList 顺序） */
export function sortPolicyRows(rows: readonly AuthClientPolicyView[]): AuthClientPolicyView[] {
  return [...rows].sort((a, b) => {
    const realmDiff = RealmList.indexOf(a.realm) - RealmList.indexOf(b.realm)
    if (realmDiff !== 0) return realmDiff

    return ClientTypeList.indexOf(a.clientType) - ClientTypeList.indexOf(b.clientType)
  })
}

export function findPolicyInList(
  rows: readonly AuthClientPolicyView[],
  realm: IWalnutAdminRealm,
  clientType: IWalnutAdminClientType,
): AuthClientPolicyView | undefined {
  return rows.find((row) => row.realm === realm && row.clientType === clientType)
}

/** 本地合并 mutation 响应：同 (realm, clientType) 替换，否则追加，并保持稳定排序 */
export function upsertPolicyInList(
  rows: readonly AuthClientPolicyView[],
  updated: AuthClientPolicyView,
): AuthClientPolicyView[] {
  const exists = rows.some(
    (row) => row.realm === updated.realm && row.clientType === updated.clientType,
  )

  const next = exists
    ? rows.map((row) =>
        row.realm === updated.realm && row.clientType === updated.clientType ? updated : row,
      )
    : [...rows, updated]

  return sortPolicyRows(next)
}

/** 绝对会话 TTL（秒）的可读展示；非法值返回 '-' */
export function formatTtlSeconds(
  seconds: number,
  t: PolicyTranslator = defaultPolicyTranslator,
): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '-'

  const units: [number, 'ttlDay' | 'ttlHour' | 'ttlMinute' | 'ttlSecond'][] = [
    [86400, 'ttlDay'],
    [3600, 'ttlHour'],
    [60, 'ttlMinute'],
    [1, 'ttlSecond'],
  ]

  let remaining = Math.floor(seconds)
  const parts: string[] = []

  for (const [size, key] of units) {
    const count = Math.floor(remaining / size)
    if (count > 0) {
      parts.push(t(key, { count }))
      remaining -= count * size
    }
  }

  return parts.join(' ') || '-'
}

/** 行更新时间；null / 非法时间返回 '-'。传入 locale 时按当前界面语言格式化。 */
export function formatPolicyUpdatedAt(
  value: string | null | undefined,
  locale?: string | null,
): string {
  if (!value) return '-'

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '-'

  const tag = locale?.trim() ? locale.replace(/_/g, '-') : undefined
  if (!tag) return date.toLocaleString()

  try {
    return date.toLocaleString(tag)
  } catch {
    return date.toLocaleString()
  }
}

export function sourceTagType(source: IWalnutAdminClientPolicySource): PolicyTagType {
  switch (source) {
    case ClientPolicySource.ROW:
      return 'info'
    case ClientPolicySource.REALM_FLOOR:
      return 'warning'
    case ClientPolicySource.ENV:
      return 'warning'
    case ClientPolicySource.INVALID:
      return 'error'
    default:
      return 'default'
  }
}
