import type {
  IWalnutAdminPolicyCenterBoundaryClass,
  IWalnutAdminPolicyCenterEffectiveItem,
  IWalnutAdminPolicyCenterMode,
  IWalnutAdminPolicyCenterRevisionKind,
  IWalnutAdminPolicyCenterValueSource,
} from '@walnut/contract'
import type { PolicyCenterTextKey, PolicyCenterTranslator } from './messages'
import type {
  PolicyCenterCatalog,
  PolicyCenterDescriptor,
  PolicyCenterEffectiveItem,
  PolicyCenterEffectiveQuery,
  PolicyCenterExceptionItem,
  PolicyCenterFamilyUpdateRequest,
  PolicyCenterModeUpdateRequest,
  PolicyCenterRevision,
  PolicyCenterRevisionDiff,
  PolicyCenterRevisionQuery,
  PolicyCenterRollbackRequest,
  PolicyCenterScope,
  PolicyCenterSimulateRequest,
  PolicyCenterSimulateSection,
  PolicyCenterSimulationSummary,
} from '@/api/system/policy-center'
import type { IAppResponseError } from '@/utils/http/types'
import {
  CLIENT_POLICY_REASON_MAX_LENGTH,
  CLIENT_POLICY_REASON_MIN_LENGTH,
  ClientTypeList,
  isWalnutAdminClientType,
  isWalnutAdminRealm,
  PolicyCenterBoundaryClass,
  PolicyCenterMode,
  PolicyCenterValueSource,
  RealmList,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { defaultPolicyCenterTranslator } from './messages'

export const POLICY_CLIENT_KEY = 'auth.client-policy'

export const POLICY_BOUNDARY_ORDER: readonly IWalnutAdminPolicyCenterBoundaryClass[] = [
  PolicyCenterBoundaryClass.INVARIANT,
  PolicyCenterBoundaryClass.BOUNDED_TUNABLE,
  PolicyCenterBoundaryClass.TIME_BOUND_EXCEPTION,
  PolicyCenterBoundaryClass.BOOTSTRAP_KILL_SWITCH,
]

export const POLICY_SOURCE_ORDER: readonly IWalnutAdminPolicyCenterValueSource[] = [
  PolicyCenterValueSource.CLIENT_POLICY,
  PolicyCenterValueSource.POLICY_CENTER,
  PolicyCenterValueSource.LEGACY_APP_SETTING,
  PolicyCenterValueSource.CONTRACT,
  PolicyCenterValueSource.ENV,
  PolicyCenterValueSource.DEFAULT,
  PolicyCenterValueSource.INVALID,
  PolicyCenterValueSource.READ_FAILED,
]

export const POLICY_REVISION_KIND_ORDER: readonly IWalnutAdminPolicyCenterRevisionKind[] = [
  'client-policy',
  'family-value',
  'mode',
]

export const POLICY_SIMULATE_SECTIONS: readonly PolicyCenterSimulateSection[] = [
  'clientPolicies',
  'appSettings',
  'loginEntries',
  'registrations',
  'obligations',
  'mfa',
  'qrConfirmations',
]

export const POLICY_SIMULATE_PLACEHOLDERS: Record<PolicyCenterSimulateSection, string> = {
  clientPolicies: '[{"realm":"admin","clientType":"admin-web","patch":{"requireMfa":false}}]',
  appSettings: '[{"key":"app.auth.qr","value":1}]',
  loginEntries: '[{"realm":"admin","clientType":"admin-web","channel":"opaque"}]',
  registrations: '[{"channel":"opaque","clientType":"miniapp","newUserSignup":true}]',
  obligations: '[{"realm":"admin","clientType":"admin-web","occurrence":"sign"}]',
  mfa: '[{"realm":"admin","clientType":"admin-web","effectiveRoleNames":["admin"]}]',
  qrConfirmations:
    '[{"targetRealm":"admin","allowedRealms":["admin","app"],"confirmerRealm":"admin","confirmerClientType":"admin-web"}]',
}

export const POLICY_SIMULATE_SECTION_LABEL_KEYS: Record<
  PolicyCenterSimulateSection,
  PolicyCenterTextKey
> = {
  clientPolicies: 'simulateSectionClientPolicies',
  appSettings: 'simulateSectionAppSettings',
  loginEntries: 'simulateSectionLoginEntries',
  registrations: 'simulateSectionRegistrations',
  obligations: 'simulateSectionObligations',
  mfa: 'simulateSectionMfa',
  qrConfirmations: 'simulateSectionQrConfirmations',
}

// ── 权限 ──────────────────────────────────────────────────────────────────────

export type PolicyCenterBlockedReason = 'visitor' | 'list'

export interface PolicyCenterAccessInput {
  visitorOnly: boolean
  hasList: boolean
  hasRead: boolean
  hasUpdate: boolean
  hasSimulate: boolean
  hasRollback: boolean
}

export interface PolicyCenterAccessState {
  visitorOnly: boolean
  canFetchList: boolean
  canRead: boolean
  canUpdate: boolean
  canSimulate: boolean
  canRollback: boolean
  blockedReason: PolicyCenterBlockedReason | null
}

/**
 * 页面权限与 visitor 只读判定：端点全部挂 `@VisitorDeny`（含 list/read），visitor-only
 * 即使权限串带 `:list`/`:read` 也不能请求；缺 list 同样不请求。其余动作对应独立权限码。
 */
export function resolvePolicyCenterAccess(input: PolicyCenterAccessInput): PolicyCenterAccessState {
  if (input.visitorOnly) {
    return {
      visitorOnly: true,
      canFetchList: false,
      canRead: false,
      canUpdate: false,
      canSimulate: false,
      canRollback: false,
      blockedReason: 'visitor',
    }
  }

  if (!input.hasList) {
    return {
      visitorOnly: false,
      canFetchList: false,
      canRead: false,
      canUpdate: false,
      canSimulate: false,
      canRollback: false,
      blockedReason: 'list',
    }
  }

  return {
    visitorOnly: false,
    canFetchList: true,
    canRead: input.hasRead,
    canUpdate: input.hasUpdate,
    canSimulate: input.hasSimulate,
    canRollback: input.hasRollback,
    blockedReason: null,
  }
}

// ── 规范化 / 格式化 ────────────────────────────────────────────────────────────

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 与 server `canonicalPolicyJson` 同口径的稳定序列化（对象键排序） */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

export function canonicalScopeKey(scope: PolicyCenterScope | undefined | null): string {
  return stableStringify(scope ?? {})
}

export function formatPolicyValueCompact(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined) return 'null'
  try {
    return JSON.stringify(value) ?? 'null'
  } catch {
    return String(value)
  }
}

export function formatPolicyValueJson(value: unknown): string {
  if (value === undefined) return 'null'
  try {
    return JSON.stringify(value, null, 2) ?? 'null'
  } catch {
    return String(value)
  }
}

export function formatDateTime(value: string | null | undefined, locale?: string | null): string {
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

export function formatScope(
  scope: PolicyCenterScope | undefined | null,
  t: PolicyCenterTranslator = defaultPolicyCenterTranslator,
): string {
  const entries = Object.entries(scope ?? {}).filter(
    ([, value]) => value !== undefined && value !== null && value !== '',
  )
  if (entries.length === 0) return t('scopeGlobal')

  return entries
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(', ')
}

export function isoToTimestamp(value: string | null | undefined): number | null {
  if (!value) return null
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}

export function timestampToIso(value: number | null | undefined): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export function clonePolicyValue<T>(value: T): T {
  if (value === undefined || value === null) return value
  try {
    return JSON.parse(JSON.stringify(value)) as T
  } catch {
    return value
  }
}

// ── 目录合并 / 分组 ────────────────────────────────────────────────────────────

export type PolicyCenterReadOnlyReason =
  | 'invariant'
  | 'non-editable'
  | 'dedicated-endpoint'
  | 'missing-descriptor'

/**
 * 策略族是否允许经策略中心 `PATCH app-settings` 写值；不允许时给出只读原因。
 *
 * `auth.client-policy` 在 descriptor 上 `editable=true`（写入走既有 Auth Policy 专用端点，
 * 经 revision hook 记录历史），这里必须按 `dedicated-endpoint` 只读处理，不能误开通用编辑。
 */
export function resolveFamilyReadOnlyReason(
  descriptor: PolicyCenterDescriptor | null | undefined,
): PolicyCenterReadOnlyReason | null {
  if (!descriptor) return 'missing-descriptor'
  if (descriptor.boundaryClass === PolicyCenterBoundaryClass.INVARIANT) return 'invariant'
  if (!descriptor.editable) return 'non-editable'
  if (descriptor.key === POLICY_CLIENT_KEY) return 'dedicated-endpoint'
  return null
}

export function isPolicyFamilyValueEditable(
  descriptor: PolicyCenterDescriptor | null | undefined,
): boolean {
  return resolveFamilyReadOnlyReason(descriptor) === null
}

export interface PolicyCatalogRow {
  key: string
  scope: PolicyCenterScope
  scopeKey: string
  descriptor: PolicyCenterDescriptor | null
  effective: PolicyCenterEffectiveItem | null
  readOnlyReason: PolicyCenterReadOnlyReason | null
  writable: boolean
}

export function buildCatalogRows(
  descriptors: readonly PolicyCenterDescriptor[],
  effectiveItems: readonly IWalnutAdminPolicyCenterEffectiveItem[],
): PolicyCatalogRow[] {
  const descriptorByKey = new Map(descriptors.map((descriptor) => [descriptor.key, descriptor]))
  const effectiveByKey = new Map<string, IWalnutAdminPolicyCenterEffectiveItem[]>()

  for (const item of effectiveItems) {
    const bucket = effectiveByKey.get(item.key) ?? []
    bucket.push(item)
    effectiveByKey.set(item.key, bucket)
  }

  const rows: PolicyCatalogRow[] = []
  const pushRow = (
    key: string,
    descriptor: PolicyCenterDescriptor | null,
    effective: IWalnutAdminPolicyCenterEffectiveItem | null,
  ) => {
    const scope = effective?.scope ?? {}
    const readOnlyReason = resolveFamilyReadOnlyReason(descriptor)
    rows.push({
      key,
      scope,
      scopeKey: canonicalScopeKey(scope),
      descriptor,
      effective,
      readOnlyReason,
      writable: readOnlyReason === null,
    })
  }

  for (const descriptor of descriptors) {
    const items = effectiveByKey.get(descriptor.key) ?? []
    if (items.length === 0) {
      pushRow(descriptor.key, descriptor, null)
      continue
    }
    for (const item of items) {
      pushRow(descriptor.key, descriptor, item)
    }
  }

  // 防御：effective 返回了目录里没有的策略族（例如目录版本漂移），仍然展示并标只读
  for (const [key, items] of effectiveByKey) {
    if (descriptorByKey.has(key)) continue
    for (const item of items) pushRow(key, null, item)
  }

  return rows
}

export type PolicyCatalogGroupBy = 'boundary' | 'source'

export interface PolicyCatalogGroup {
  key: string
  rows: PolicyCatalogRow[]
}

function orderIndex(order: readonly string[], value: string): number {
  const index = order.indexOf(value)
  return index === -1 ? Number.MAX_SAFE_INTEGER : index
}

function sortGroupRows(rows: PolicyCatalogRow[]): PolicyCatalogRow[] {
  return [...rows].sort((left, right) => {
    const groupDiff = (left.descriptor?.group ?? '').localeCompare(right.descriptor?.group ?? '')
    if (groupDiff !== 0) return groupDiff
    const keyDiff = left.key.localeCompare(right.key)
    if (keyDiff !== 0) return keyDiff
    return left.scopeKey.localeCompare(right.scopeKey)
  })
}

/**
 * 按边界类别或有效值来源分组（满足 catalog + effective 的分组展示）：
 * - boundary：分组键 = descriptor.boundaryClass（缺 descriptor 归 unknown）；
 * - source：分组键 = effective.source（缺 effective 归 unknown）；
 * 已知分组按 contract 枚举顺序，unknown 最后；组内按 family group → key → scope 排序。
 */
export function groupPolicyRows(
  rows: readonly PolicyCatalogRow[],
  groupBy: PolicyCatalogGroupBy,
): PolicyCatalogGroup[] {
  const buckets = new Map<string, PolicyCatalogRow[]>()
  for (const row of rows) {
    const key =
      groupBy === 'source'
        ? (row.effective?.source ?? 'unknown')
        : (row.descriptor?.boundaryClass ?? 'unknown')
    const bucket = buckets.get(key) ?? []
    bucket.push(row)
    buckets.set(key, bucket)
  }

  const priority = groupBy === 'source' ? POLICY_SOURCE_ORDER : POLICY_BOUNDARY_ORDER
  const keys = [...buckets.keys()].sort((left, right) => {
    if (left === 'unknown' && right !== 'unknown') return 1
    if (right === 'unknown' && left !== 'unknown') return -1
    const orderDiff = orderIndex(priority, left) - orderIndex(priority, right)
    if (orderDiff !== 0) return orderDiff
    return left.localeCompare(right)
  })

  return keys.map((key) => ({
    key,
    rows: sortGroupRows(buckets.get(key) ?? []),
  }))
}

// ── 有效值查询 / 模式行 ────────────────────────────────────────────────────────

export function buildEffectiveQuery(filters: {
  key?: string | null
  realm?: string | null
  clientType?: string | null
}): PolicyCenterEffectiveQuery {
  const query: PolicyCenterEffectiveQuery = {}
  const key = filters.key?.trim()
  const realm = filters.realm?.trim()
  const clientType = filters.clientType?.trim()
  if (key) query.key = key
  if (realm) query.realm = realm
  if (clientType) query.clientType = clientType
  return query
}

export interface PolicyModeRow {
  key: string
  scope: PolicyCenterScope
  scopeKey: string
  descriptor: PolicyCenterDescriptor | null
  effective: IWalnutAdminPolicyCenterEffectiveItem | null
}

/**
 * 可配置模式的策略族行（descriptor.observeAllowed=true）：
 * 按 effective 的 key+scope 展开（auth.client-policy 每 (realm, clientType) 一行）；
 * 若某个允许 observe 的族暂时没有 effective 项，也补一行默认 enforce 以便操作。
 */
export function buildModeRows(
  descriptors: readonly PolicyCenterDescriptor[],
  effectiveItems: readonly IWalnutAdminPolicyCenterEffectiveItem[],
): PolicyModeRow[] {
  const observeAllowed = new Map(
    descriptors
      .filter((descriptor) => descriptor.observeAllowed)
      .map((descriptor) => [descriptor.key, descriptor]),
  )
  const rows: PolicyModeRow[] = []
  const seen = new Set<string>()
  const pushRow = (
    key: string,
    descriptor: PolicyCenterDescriptor | null,
    effective: IWalnutAdminPolicyCenterEffectiveItem | null,
  ) => {
    const scope = effective?.scope ?? {}
    const scopeKey = canonicalScopeKey(scope)
    const rowId = `${key}:${scopeKey}`
    if (seen.has(rowId)) return
    seen.add(rowId)
    rows.push({ key, scope, scopeKey, descriptor, effective })
  }

  for (const item of effectiveItems) {
    pushRow(item.key, observeAllowed.get(item.key) ?? null, item)
  }
  for (const [key, descriptor] of observeAllowed) {
    if (!rows.some((row) => row.key === key)) pushRow(key, descriptor, null)
  }

  return rows
    .filter((row) => row.descriptor?.observeAllowed === true)
    .sort((left, right) => {
      const keyDiff = left.key.localeCompare(right.key)
      if (keyDiff !== 0) return keyDiff
      return left.scopeKey.localeCompare(right.scopeKey)
    })
}

// ── 校验通用 ──────────────────────────────────────────────────────────────────

/** 变更原因校验（与 server `assertReason` 同口径：trim 后 4..200 个字符）。 */
export function validateReason(
  reason: unknown,
  t: PolicyCenterTranslator = defaultPolicyCenterTranslator,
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

/** 乐观锁版本校验（0 = 缺行 / 无历史；其余必须是非负整数） */
export function validateExpectedVersion(
  version: unknown,
  t: PolicyCenterTranslator = defaultPolicyCenterTranslator,
): string | null {
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    return t('validationVersionInvalid')
  }
  return null
}

// ── 策略族值 schema / 表单 ─────────────────────────────────────────────────────

export interface PolicyFieldSpec {
  type?: string
  integer?: boolean
  min?: number
  max?: number
  enumValues?: readonly string[]
  items?: string
  minItems?: number
  maxItems?: number
  nullable?: boolean
  pattern?: unknown
}

export interface PolicyValueSchemaView {
  kind?: string
  fields?: Record<string, PolicyFieldSpec>
  required?: readonly string[]
  integer?: boolean
  min?: number
  max?: number
  enumValues?: readonly string[]
  items?: string
  minItems?: number
  maxItems?: number
  pattern?: unknown
}

export function getPolicySchema(descriptor: PolicyCenterDescriptor): PolicyValueSchemaView {
  const raw = descriptor.schema
  if (!isPlainRecord(raw)) return {}
  return raw as PolicyValueSchemaView
}

export function getPolicySchemaFields(
  schema: PolicyValueSchemaView,
): Record<string, PolicyFieldSpec> {
  return isPlainRecord(schema.fields) ? (schema.fields as Record<string, PolicyFieldSpec>) : {}
}

function pushFieldValidationError(
  spec: PolicyFieldSpec,
  value: unknown,
  field: string,
  t: PolicyCenterTranslator,
  errors: string[],
): void {
  if (value === null || value === undefined) {
    if (!spec.nullable) errors.push(t('validationValueRequired', { field }))
    return
  }

  switch (spec.type) {
    case 'boolean':
      if (typeof value !== 'boolean') errors.push(t('validationValueBoolean', { field }))
      return
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        errors.push(t('validationValueNumber', { field }))
        return
      }
      if (spec.integer === true && !Number.isInteger(value)) {
        errors.push(t('validationValueInteger', { field }))
      }
      if (spec.min !== undefined && value < spec.min) {
        errors.push(t('validationValueMin', { field, min: spec.min }))
      }
      if (spec.max !== undefined && value > spec.max) {
        errors.push(t('validationValueMax', { field, max: spec.max }))
      }
      return
    }
    case 'string':
      if (typeof value !== 'string') errors.push(t('validationValueString', { field }))
      return
    case 'enum':
      if (typeof value !== 'string' || !(spec.enumValues ?? []).includes(value)) {
        errors.push(
          t('validationValueEnum', { field, values: (spec.enumValues ?? []).join(' / ') }),
        )
      }
      return
    case 'array': {
      if (!Array.isArray(value)) {
        errors.push(t('validationValueArray', { field }))
        return
      }
      if (spec.minItems !== undefined && value.length < spec.minItems) {
        errors.push(t('validationValueMinItems', { field, min: spec.minItems }))
      }
      if (spec.maxItems !== undefined && value.length > spec.maxItems) {
        errors.push(t('validationValueMaxItems', { field, max: spec.maxItems }))
      }
      if (spec.items === 'string' && value.some((item) => typeof item !== 'string')) {
        errors.push(t('validationValueArrayItem', { field }))
      }
    }
  }
}

/** 按 descriptor.schema 校验值（与 server `validatePolicyValue` / `normalizeFamilyValue` 对齐） */
export function validateValueAgainstSchema(
  schema: PolicyValueSchemaView,
  value: unknown,
  t: PolicyCenterTranslator = defaultPolicyCenterTranslator,
  rootField = 'value',
): string[] {
  const errors: string[] = []

  if (schema.kind === 'object') {
    if (!isPlainRecord(value)) {
      errors.push(t('validationValueObject', { field: rootField }))
      return errors
    }
    const fields = getPolicySchemaFields(schema)
    const required = Array.isArray(schema.required) ? schema.required : []
    for (const [fieldKey, spec] of Object.entries(fields)) {
      if (Object.hasOwn(value, fieldKey)) {
        pushFieldValidationError(spec, value[fieldKey], fieldKey, t, errors)
      } else if (required.includes(fieldKey)) {
        errors.push(t('validationValueRequired', { field: fieldKey }))
      }
    }
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(fields, key)) {
        errors.push(t('validationValueUnknownField', { field: key }))
      }
    }
    return errors
  }

  if (schema.kind === 'number') {
    pushFieldValidationError(
      { type: 'number', integer: schema.integer, min: schema.min, max: schema.max },
      value,
      rootField,
      t,
      errors,
    )
    return errors
  }
  if (schema.kind === 'boolean') {
    pushFieldValidationError({ type: 'boolean' }, value, rootField, t, errors)
    return errors
  }
  if (schema.kind === 'array') {
    pushFieldValidationError(
      {
        type: 'array',
        items: schema.items ?? 'string',
        minItems: schema.minItems,
        maxItems: schema.maxItems,
      },
      value,
      rootField,
      t,
      errors,
    )
    return errors
  }
  if (schema.kind === 'string' || schema.kind === 'enum') {
    pushFieldValidationError(
      { type: schema.kind, enumValues: schema.enumValues, pattern: schema.pattern },
      value,
      rootField,
      t,
      errors,
    )
    return errors
  }
  if (schema.kind === 'matrix' || schema.kind === 'client-policy') {
    if (!isPlainRecord(value)) {
      errors.push(t('validationValueObject', { field: rootField }))
    }
    return errors
  }

  return errors
}

export interface JsonParseResult {
  ok: boolean
  value?: unknown
  error?: string
}

export function parseJsonValue(
  text: string,
  t: PolicyCenterTranslator = defaultPolicyCenterTranslator,
): JsonParseResult {
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch (error) {
    return {
      ok: false,
      error: t('validationInvalidJson', {
        detail: error instanceof Error ? error.message : String(error),
      }),
    }
  }
}

export function arrayValueToText(value: unknown): string {
  if (!Array.isArray(value)) return ''
  return value.map((item) => (typeof item === 'string' ? item : String(item))).join('\n')
}

export function arrayTextToValue(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

export type PolicyFamilyFormModel =
  | { kind: 'object'; fields: Record<string, unknown> }
  | { kind: 'scalar'; value: unknown }

function defaultFieldValue(spec: PolicyFieldSpec, fallback: unknown): unknown {
  if (fallback !== undefined) {
    return spec.type === 'array' ? arrayValueToText(fallback) : clonePolicyValue(fallback)
  }

  switch (spec.type) {
    case 'boolean':
      return false
    case 'number':
      return spec.min ?? 0
    case 'enum':
      return spec.enumValues?.[0] ?? ''
    case 'array':
      return ''
    case 'string':
      return ''
    default:
      return null
  }
}

export function getInitialFamilyValue(
  descriptor: PolicyCenterDescriptor,
  effective: IWalnutAdminPolicyCenterEffectiveItem | null | undefined,
): unknown {
  const base =
    effective?.value !== undefined && effective?.value !== null
      ? effective.value
      : descriptor.defaultValue
  return clonePolicyValue(base)
}

/**
 * 由 descriptor schema + 当前值生成表单模型。
 * 数组字段 / 标量数组用「每行一项」的文本形态落入表单，避免对复杂 JSON 手工拼数组。
 */
export function createFamilyFormModel(
  descriptor: PolicyCenterDescriptor,
  value: unknown,
): PolicyFamilyFormModel {
  const schema = getPolicySchema(descriptor)

  if (schema.kind === 'object') {
    const fieldSpecs = getPolicySchemaFields(schema)
    const source = isPlainRecord(value) ? value : {}
    const fallback = isPlainRecord(descriptor.defaultValue) ? descriptor.defaultValue : {}
    const fields: Record<string, unknown> = {}
    for (const [key, spec] of Object.entries(fieldSpecs)) {
      const raw = Object.hasOwn(source, key) ? source[key] : fallback[key]
      fields[key] = defaultFieldValue(spec, raw)
    }
    return { kind: 'object', fields }
  }

  if (schema.kind === 'array') {
    return { kind: 'scalar', value: arrayValueToText(value ?? descriptor.defaultValue) }
  }

  return { kind: 'scalar', value: clonePolicyValue(value ?? descriptor.defaultValue) }
}

/** 由表单模型组装提交值（数组文本按行解析；对象只保留 schema 声明的字段） */
export function buildValueFromFormModel(
  descriptor: PolicyCenterDescriptor,
  model: PolicyFamilyFormModel,
): unknown {
  const schema = getPolicySchema(descriptor)

  if (model.kind === 'object' && schema.kind === 'object') {
    const fieldSpecs = getPolicySchemaFields(schema)
    const value: Record<string, unknown> = {}
    for (const [key, spec] of Object.entries(fieldSpecs)) {
      if (!Object.hasOwn(model.fields, key)) continue
      const fieldValue = model.fields[key]
      value[key] =
        spec.type === 'array' && typeof fieldValue === 'string'
          ? arrayTextToValue(fieldValue)
          : clonePolicyValue(fieldValue)
    }
    return value
  }

  if (model.kind === 'scalar') {
    if (schema.kind === 'array' && typeof model.value === 'string') {
      return arrayTextToValue(model.value)
    }
    return clonePolicyValue(model.value)
  }

  return clonePolicyValue(undefined)
}

export function fieldSpecHints(
  spec: PolicyFieldSpec,
  required: boolean,
  t: PolicyCenterTranslator = defaultPolicyCenterTranslator,
): string[] {
  const hints: string[] = []
  if (required) hints.push(t('editorFieldRequired'))

  if (spec.type === 'number') {
    if (spec.min !== undefined && spec.max !== undefined) {
      hints.push(t('editorFieldRange', { min: spec.min, max: spec.max }))
    } else if (spec.min !== undefined) {
      hints.push(t('editorFieldMin', { min: spec.min }))
    } else if (spec.max !== undefined) {
      hints.push(t('editorFieldMax', { max: spec.max }))
    }
  }
  if (spec.type === 'enum' && Array.isArray(spec.enumValues)) {
    hints.push(t('editorFieldEnum', { values: spec.enumValues.join(' / ') }))
  }
  if (spec.type === 'array' && (spec.minItems !== undefined || spec.maxItems !== undefined)) {
    hints.push(
      t('editorFieldArrayRange', {
        min: spec.minItems ?? 0,
        max: spec.maxItems ?? '∞',
      }),
    )
  }

  return hints
}

export interface FamilyUpdateBuildInput {
  descriptor: PolicyCenterDescriptor
  effective: IWalnutAdminPolicyCenterEffectiveItem | null | undefined
  value: unknown
  reason: unknown
}

export interface FamilyUpdateBuildResult {
  payload: PolicyCenterFamilyUpdateRequest | null
  errors: string[]
}

/** 组装 `PATCH /system/policy-center/app-settings` 请求体（只含有界可调族 + CAS + reason） */
export function buildFamilyUpdateRequest(
  input: FamilyUpdateBuildInput,
  t: PolicyCenterTranslator = defaultPolicyCenterTranslator,
): FamilyUpdateBuildResult {
  const errors: string[] = []
  const editable = isPolicyFamilyValueEditable(input.descriptor)

  if (!editable) errors.push(t('validationNotEditable'))

  const expectedVersion = input.effective?.version ?? 0
  const versionError = validateExpectedVersion(expectedVersion, t)
  if (versionError) errors.push(versionError)

  const reasonError = validateReason(input.reason, t)
  if (reasonError) errors.push(reasonError)

  if (editable) {
    const schema = getPolicySchema(input.descriptor)
    const schemaErrors = validateValueAgainstSchema(schema, input.value, t, input.descriptor.key)
    errors.push(...schemaErrors)

    if (schemaErrors.length === 0) {
      const currentValue =
        input.effective?.value !== undefined ? input.effective.value : input.descriptor.defaultValue
      if (stableStringify(input.value) === stableStringify(currentValue)) {
        errors.push(t('validationNoChanges'))
      }
    }
  }

  if (errors.length > 0) {
    return { payload: null, errors }
  }

  return {
    payload: {
      key: input.descriptor.key,
      value: input.value as PolicyCenterFamilyUpdateRequest['value'],
      expectedVersion,
      reason: (input.reason as string).trim(),
    },
    errors: [],
  }
}

// ── 错误处理 ──────────────────────────────────────────────────────────────────

/** 乐观锁版本冲突（server 40003 BAD_REQUEST_DATA_STALE） */
export function isPolicyCenterConflictError(error: unknown): boolean {
  return (
    (error as IAppResponseError | null | undefined)?.code ===
    WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_STALE
  )
}

export function getPolicyCenterErrorMessage(error: unknown, fallback: string): string {
  const msg = (error as IAppResponseError | null | undefined)?.msg
  return typeof msg === 'string' && msg.trim().length > 0 ? msg : fallback
}

// ── 历史 / diff / 回滚 ────────────────────────────────────────────────────────

/** 与 server `computeRevisionDiff` 同口径的字段级 diff（用于展示与兜底） */
export function computeRevisionDiff(before: unknown, after: unknown): PolicyCenterRevisionDiff {
  if (isPlainRecord(before) && isPlainRecord(after)) {
    const beforeKeys = Object.keys(before)
    const afterKeys = Object.keys(after)
    const addedFields = afterKeys.filter((key) => !Object.hasOwn(before, key))
    const removedFields = beforeKeys.filter((key) => !Object.hasOwn(after, key))
    const changedFields = [...new Set([...beforeKeys, ...afterKeys])].filter(
      (key) =>
        Object.hasOwn(before, key) &&
        Object.hasOwn(after, key) &&
        stableStringify(before[key]) !== stableStringify(after[key]),
    )
    return { changedFields, addedFields, removedFields }
  }

  if (stableStringify(before) === stableStringify(after)) {
    return { changedFields: [], addedFields: [], removedFields: [] }
  }
  return { changedFields: ['$'], addedFields: [], removedFields: [] }
}

export function normalizeRevisionDiff(
  diff: PolicyCenterRevisionDiff | null | undefined,
  before: unknown,
  after: unknown,
): PolicyCenterRevisionDiff {
  if (
    isPlainRecord(diff) &&
    Array.isArray(diff.changedFields) &&
    Array.isArray(diff.addedFields) &&
    Array.isArray(diff.removedFields)
  ) {
    return {
      changedFields: diff.changedFields.map(String),
      addedFields: diff.addedFields.map(String),
      removedFields: diff.removedFields.map(String),
    }
  }
  return computeRevisionDiff(before, after)
}

export interface PolicyCenterRevisionFilterInput {
  policyKey?: string | null
  scopeKey?: string | null
  kind?: string | null
  actorId?: string | null
  from?: number | string | null
  to?: number | string | null
  page?: number
  pageSize?: number
}

function trimFilterString(value: string | null | undefined): string | undefined {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed === '' ? undefined : trimmed
}

function normalizeDateFilter(value: number | string | null | undefined): string | undefined {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return undefined
    const date = new Date(trimmed)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  }
  return undefined
}

function normalizePageNumber(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}

export function buildPolicyCenterRevisionQuery(
  filters: PolicyCenterRevisionFilterInput,
): PolicyCenterRevisionQuery {
  const query: PolicyCenterRevisionQuery = {
    page: normalizePageNumber(filters.page, 1),
    pageSize: normalizePageNumber(filters.pageSize, 50),
  }

  const policyKey = trimFilterString(filters.policyKey)
  const scopeKey = trimFilterString(filters.scopeKey)
  const kind = trimFilterString(filters.kind)
  const actorId = trimFilterString(filters.actorId)
  const from = normalizeDateFilter(filters.from)
  const to = normalizeDateFilter(filters.to)

  if (policyKey !== undefined) query.policyKey = policyKey
  if (scopeKey !== undefined) query.scopeKey = scopeKey
  if (kind !== undefined) query.kind = kind
  if (actorId !== undefined) query.actorId = actorId
  if (from !== undefined) query.from = from
  if (to !== undefined) query.to = to

  return query
}

/** 匹配 revision 对应作用域的当前有效值项 */
export function findEffectiveItemForRevision(
  revision: Pick<PolicyCenterRevision, 'policyKey' | 'scope'>,
  effectiveItems: readonly IWalnutAdminPolicyCenterEffectiveItem[],
): IWalnutAdminPolicyCenterEffectiveItem | null {
  const targetScopeKey = canonicalScopeKey((revision.scope ?? {}) as PolicyCenterScope)
  return (
    effectiveItems.find(
      (item) => item.key === revision.policyKey && canonicalScopeKey(item.scope) === targetScopeKey,
    ) ?? null
  )
}

/** family-value / client-policy revision 的当前版本（来自 effective 的 version） */
export function resolveCurrentVersionForRevision(
  revision: Pick<PolicyCenterRevision, 'policyKey' | 'scope'>,
  effectiveItems: readonly IWalnutAdminPolicyCenterEffectiveItem[],
): number | null {
  const item = findEffectiveItemForRevision(revision, effectiveItems)
  return item?.version ?? null
}

/** 模式类 revision 的当前版本（历史按时间倒序，第一条 mode revision 的 version = 当前 mode 行版本） */
export function resolveLatestModeRevisionVersion(
  revisions: readonly PolicyCenterRevision[],
): number {
  const latest = revisions[0]
  return latest !== undefined && Number.isInteger(latest.version) && latest.version >= 0
    ? latest.version
    : 0
}

export interface RollbackFormInput {
  target?: unknown
  expectedVersion: unknown
  reason: unknown
}

export interface RollbackBuildResult {
  payload: PolicyCenterRollbackRequest | null
  errors: string[]
}

export function buildPolicyCenterRollbackRequest(
  revisionId: string,
  input: RollbackFormInput,
  t: PolicyCenterTranslator = defaultPolicyCenterTranslator,
): RollbackBuildResult {
  const errors: string[] = []
  const trimmedRevisionId = typeof revisionId === 'string' ? revisionId.trim() : ''

  if (trimmedRevisionId === '') errors.push(t('validationRevisionIdRequired'))

  const rawTarget = input.target ?? 'before'
  if (rawTarget !== 'before' && rawTarget !== 'after') {
    errors.push(t('validationRollbackTarget'))
  }

  const versionError = validateExpectedVersion(input.expectedVersion, t)
  if (versionError) errors.push(versionError)

  const reasonError = validateReason(input.reason, t)
  if (reasonError) errors.push(reasonError)

  if (errors.length > 0) {
    return { payload: null, errors }
  }

  return {
    payload: {
      revisionId: trimmedRevisionId,
      target: rawTarget === 'after' ? 'after' : 'before',
      expectedVersion: input.expectedVersion as number,
      reason: (input.reason as string).trim(),
    },
    errors: [],
  }
}

// ── 模式（observe / enforce） ─────────────────────────────────────────────────

export interface PolicyModeFormInput {
  policyKey: string
  scope?: PolicyCenterScope | null
  mode: unknown
  expiresAt?: string | null
  expectedVersion: unknown
  reason: unknown
}

export interface ModeUpdateBuildResult {
  payload: PolicyCenterModeUpdateRequest | null
  errors: string[]
}

/**
 * 组装 `PATCH /system/policy-center/modes` 请求体。
 * observe 必须提供合法且晚于 `now` 的 expiresAt；enforce 强制清空 expiresAt；
 * auth.client-policy 的 scope 需合法 realm + clientType，其余族 scope 必须为空；
 * expectedVersion 是 `sys_policy_mode` 行版本（0 = 尚无行）。
 */
export function buildModeUpdateRequest(
  input: PolicyModeFormInput,
  t: PolicyCenterTranslator = defaultPolicyCenterTranslator,
  now: Date = new Date(),
): ModeUpdateBuildResult {
  const errors: string[] = []
  const policyKey = typeof input.policyKey === 'string' ? input.policyKey.trim() : ''
  if (policyKey === '') errors.push(t('validationPolicyKeyRequired'))

  let scope: PolicyCenterScope = {}
  if (policyKey === POLICY_CLIENT_KEY) {
    const candidate = input.scope ?? {}
    if (!isWalnutAdminRealm(candidate.realm) || !isWalnutAdminClientType(candidate.clientType)) {
      errors.push(t('validationModeScopeRequired'))
    } else {
      scope = { realm: candidate.realm, clientType: candidate.clientType }
    }
  } else if (input.scope && Object.keys(input.scope).length > 0) {
    errors.push(t('validationModeScopeGlobal'))
  }

  let mode: IWalnutAdminPolicyCenterMode | null = null
  if (input.mode === PolicyCenterMode.ENFORCE || input.mode === PolicyCenterMode.OBSERVE) {
    mode = input.mode
  } else {
    errors.push(t('validationModeRequired'))
  }

  let expiresAt: string | null = null
  if (mode === PolicyCenterMode.OBSERVE) {
    const raw = typeof input.expiresAt === 'string' ? input.expiresAt.trim() : ''
    if (raw === '') {
      errors.push(t('validationModeObserveExpiryRequired'))
    } else {
      const parsed = new Date(raw)
      if (Number.isNaN(parsed.getTime())) {
        errors.push(t('validationModeObserveExpiryInvalid'))
      } else if (parsed.getTime() <= now.getTime()) {
        errors.push(t('validationModeObserveExpiryFuture'))
      } else {
        expiresAt = parsed.toISOString()
      }
    }
  }

  const versionError = validateExpectedVersion(input.expectedVersion, t)
  if (versionError) errors.push(versionError)

  const reasonError = validateReason(input.reason, t)
  if (reasonError) errors.push(reasonError)

  if (errors.length > 0 || mode === null) {
    return { payload: null, errors }
  }

  return {
    payload: {
      policyKey,
      scope: scope as PolicyCenterModeUpdateRequest['scope'],
      mode,
      expiresAt,
      expectedVersion: input.expectedVersion as number,
      reason: (input.reason as string).trim(),
    },
    errors: [],
  }
}

// ── 限时例外 ──────────────────────────────────────────────────────────────────

export function formatPolicyExceptionDetails(
  details: PolicyCenterExceptionItem['details'],
): string {
  return formatPolicyValueJson(details)
}

// ── 仿真 / 干跑 ───────────────────────────────────────────────────────────────

export interface PolicyCenterSimulateFormState {
  matrix: boolean
  capabilities: boolean
  sections: Record<PolicyCenterSimulateSection, string>
}

export function createEmptyPolicySimulateFormState(): PolicyCenterSimulateFormState {
  const sections = Object.fromEntries(
    POLICY_SIMULATE_SECTIONS.map((section) => [section, '']),
  ) as Record<PolicyCenterSimulateSection, string>
  return { matrix: true, capabilities: false, sections }
}

export interface SimulateBuildResult {
  payload: PolicyCenterSimulateRequest | null
  errors: string[]
}

/**
 * 校验并组装 simulate 请求体：
 * - 每段留空 → 不提交该段；非空 → 必须能 JSON.parse 且是数组；
 * - matrix / capabilities 总是显式发送（matrix 缺省 true，显式 false 才能关闭矩阵）；
 * - 任何语法/形状错误都在前端拦截，不发送半成品请求。
 */
export function buildPolicyCenterSimulateRequest(
  state: PolicyCenterSimulateFormState,
  t: PolicyCenterTranslator = defaultPolicyCenterTranslator,
): SimulateBuildResult {
  const errors: string[] = []
  const payload: PolicyCenterSimulateRequest = {
    matrix: state.matrix,
    capabilities: state.capabilities,
  }

  for (const section of POLICY_SIMULATE_SECTIONS) {
    const text = state.sections[section]?.trim() ?? ''
    if (text === '') continue
    const label = t(POLICY_SIMULATE_SECTION_LABEL_KEYS[section])

    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch (error) {
      errors.push(
        t('simulateInvalidSectionJson', {
          section: label,
          detail: error instanceof Error ? error.message : String(error),
        }),
      )
      continue
    }

    if (!Array.isArray(parsed)) {
      errors.push(t('simulateSectionMustBeArray', { section: label }))
      continue
    }

    ;(payload as Record<string, unknown>)[section] = parsed
  }

  if (errors.length > 0) {
    return { payload: null, errors }
  }

  return { payload, errors: [] }
}

export function filterSimulateSamples<T extends { changed: boolean }>(
  samples: readonly T[],
  changedOnly: boolean,
): T[] {
  return changedOnly ? samples.filter((sample) => sample.changed) : [...samples]
}

export interface SimulationSummaryCard {
  key: string
  label: string
  value: number
}

/** 仿真结果摘要卡片映射（纯函数，供组件渲染与单测覆盖） */
export function buildSimulationSummaryCards(
  summary: PolicyCenterSimulationSummary | null | undefined,
  t: PolicyCenterTranslator = defaultPolicyCenterTranslator,
): SimulationSummaryCard[] {
  if (!summary) return []

  return [
    { key: 'total', label: t('simulateSummaryTotal'), value: summary.total },
    { key: 'changed', label: t('simulateSummaryChanged'), value: summary.changed },
    {
      key: 'allowedBefore',
      label: t('simulateSummaryAllowedBefore'),
      value: summary.allowedBefore,
    },
    { key: 'allowedAfter', label: t('simulateSummaryAllowedAfter'), value: summary.allowedAfter },
    { key: 'deniedDelta', label: t('simulateSummaryDeniedDelta'), value: summary.deniedDelta },
  ]
}

// ── 供 UI 复用的枚举选项列表 ──────────────────────────────────────────────────

export const POLICY_REALM_OPTIONS = RealmList.map((value) => ({ value, label: value }))
export const POLICY_CLIENT_TYPE_OPTIONS = ClientTypeList.map((value) => ({ value, label: value }))

export function catalogKeyOptions(
  catalog: PolicyCenterCatalog | null | undefined,
): { value: string; label: string }[] {
  return (catalog?.descriptors ?? []).map((descriptor) => ({
    value: descriptor.key,
    label: descriptor.key,
  }))
}
