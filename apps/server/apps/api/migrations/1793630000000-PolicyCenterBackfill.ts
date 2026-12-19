// type-only：typeorm 是 CJS 包，本文件经 Node 原生类型剥离按 ESM 加载，具名值导入
// 无法静态解析（cjs-module-lexer 认不出 tslib 星转载出的名字）；类型导入剥离后零运行时依赖。
import type { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Policy Center 遗留 `app_setting` 一次性回填：
 * - 复制 16 个已迁移策略键到 `sys_policy_value`（已有权威行不覆盖）；
 * - 按 schema 归一：数字字符串归一、门控缺失补 failClosed、调参缺失补默认、未知字段丢弃；
 * - 畸形 JSON / schema 非法 / 非字符串旧值写 `failClosedValue` 并记日志（不跳过、不阻断）；
 * - 幂等 `ON CONFLICT DO NOTHING`；不删除旧 `app_setting`；DOWN 为 no-op。
 */

type IFieldSpec =
  | { type: 'number'; integer?: boolean; min?: number; max?: number }
  | { type: 'string'; pattern?: RegExp; nonEmpty?: boolean }
  | { type: 'enum'; enumValues: readonly string[] }

type IFamilySpec =
  | {
      kind: 'object'
      fields: Record<string, IFieldSpec>
      defaults: Record<string, unknown>
      failClosedDefaults?: Record<string, unknown>
      required?: readonly string[]
    }
  | { kind: 'array'; minItems?: number; maxItems?: number }
  | { kind: 'number'; integer?: boolean; min?: number; max?: number }

/** 安全门控字段缺失时用 failClosedValue 补齐（不得按宽松默认值打开通道） */
const SECURITY_GATE_FIELDS: ReadonlySet<string> = new Set([
  'authEnable',
  'sendEnable',
  'newUserSignup',
  'register',
  'forget',
  'change',
])

const MIGRATED_KEYS = [
  'app.auth.opaque',
  'app.auth.email',
  'app.auth.phone',
  'app.auth.wechat',
  'app.auth.qrcode',
  'app.auth.deviceLogin',
  'app.auth.mfa',
  'app.auth.github',
  'app.auth.gitee',
  'app.auth.google',
  'app.global.capjs.config',
  'app.global.forceQuit.config',
  'app.global.ipBlackList',
  'app.global.osWhiteList',
  'app.global.browserWhiteList',
  'app.functional.role',
] as const

const FORCE_QUIT_STRATEGIES = [
  'FORCE_IMMEDIATE_SIGNOUT',
  'FORCE_COUNTDOWN_MODAL',
  'MANUAL_COUNTDOWN_MODAL',
] as const

const FORCE_QUIT_DEFAULT: Record<string, string> = {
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
}

const FORCE_QUIT_FIELDS: Record<string, IFieldSpec> = Object.fromEntries(
  Object.keys(FORCE_QUIT_DEFAULT).map((key) => [
    key,
    { type: 'enum', enumValues: FORCE_QUIT_STRATEGIES },
  ]),
)

const OTP_FIELDS: Record<string, IFieldSpec> = {
  authEnable: { type: 'number', integer: true, min: 0, max: 1 },
  sendEnable: { type: 'number', integer: true, min: 0, max: 1 },
  verifyFigure: { type: 'number', integer: true, min: 4, max: 8 },
  verifyTtl: { type: 'number', integer: true, min: 30, max: 3600 },
  sendLimit: { type: 'number', integer: true, min: 1, max: 1000 },
  sendTtl: { type: 'number', integer: true, min: 10, max: 86400 },
  newUserSignup: { type: 'number', integer: true, min: 0, max: 1 },
  dailyLimit: { type: 'number', integer: true, min: 0, max: 1000000 },
}

const OTP_DEFAULT = {
  authEnable: 1,
  sendEnable: 1,
  verifyFigure: 6,
  verifyTtl: 300,
  sendLimit: 5,
  sendTtl: 600,
  newUserSignup: 0,
  dailyLimit: 0,
}

const OTP_FAIL_CLOSED = {
  authEnable: 0,
  sendEnable: 0,
  verifyFigure: 6,
  verifyTtl: 300,
  sendLimit: 5,
  sendTtl: 600,
  newUserSignup: 0,
  dailyLimit: 0,
}

const BOOL_01: IFieldSpec = { type: 'number', integer: true, min: 0, max: 1 }

const CAPJS_DEFAULT = {
  count: 10,
  size: 16,
  difficulty: 4,
  ttl: 3600,
  throttleLimit: 4,
  throttleTtl: 60,
}

const ROLE_FAIL_CLOSED = {
  scope: 'global',
  globalValue: 'switchable',
  localKey: 'roleMode',
  defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
}

const FAMILY_SPECS: Record<string, IFamilySpec> = {
  'app.auth.opaque': {
    kind: 'object',
    fields: {
      authEnable: BOOL_01,
      register: BOOL_01,
      forget: BOOL_01,
      change: BOOL_01,
    },
    defaults: { authEnable: 1, register: 1, forget: 1, change: 1 },
    failClosedDefaults: { authEnable: 0, register: 0, forget: 0, change: 0 },
  },
  'app.auth.email': {
    kind: 'object',
    fields: OTP_FIELDS,
    defaults: OTP_DEFAULT,
    failClosedDefaults: OTP_FAIL_CLOSED,
  },
  'app.auth.phone': {
    kind: 'object',
    fields: OTP_FIELDS,
    defaults: OTP_DEFAULT,
    failClosedDefaults: OTP_FAIL_CLOSED,
  },
  'app.auth.wechat': {
    kind: 'object',
    fields: {
      authEnable: BOOL_01,
      newUserSignup: BOOL_01,
      loginLimit: { type: 'number', integer: true, min: 1, max: 100000 },
      loginTtl: { type: 'number', integer: true, min: 1, max: 3600 },
    },
    defaults: { authEnable: 0, newUserSignup: 1, loginLimit: 20, loginTtl: 60 },
    failClosedDefaults: { authEnable: 0, newUserSignup: 0, loginLimit: 20, loginTtl: 60 },
  },
  'app.auth.qrcode': { kind: 'number', integer: true, min: 0, max: 1 },
  'app.auth.deviceLogin': { kind: 'number', integer: true, min: 0, max: 1 },
  'app.auth.mfa': {
    kind: 'object',
    fields: { methodsRequiredCount: { type: 'number', integer: true, min: 1, max: 3 } },
    defaults: { methodsRequiredCount: 1 },
    failClosedDefaults: { methodsRequiredCount: 1 },
  },
  'app.auth.github': {
    kind: 'object',
    fields: { authEnable: BOOL_01, newUserSignup: BOOL_01 },
    defaults: { authEnable: 1, newUserSignup: 0 },
    failClosedDefaults: { authEnable: 0, newUserSignup: 0 },
  },
  'app.auth.gitee': {
    kind: 'object',
    fields: { authEnable: BOOL_01, newUserSignup: BOOL_01 },
    defaults: { authEnable: 1, newUserSignup: 0 },
    failClosedDefaults: { authEnable: 0, newUserSignup: 0 },
  },
  'app.auth.google': {
    kind: 'object',
    fields: { authEnable: BOOL_01, newUserSignup: BOOL_01 },
    defaults: { authEnable: 1, newUserSignup: 0 },
    failClosedDefaults: { authEnable: 0, newUserSignup: 0 },
  },
  'app.global.capjs.config': {
    kind: 'object',
    fields: {
      count: { type: 'number', integer: true, min: 1, max: 1000 },
      size: { type: 'number', integer: true, min: 4, max: 128 },
      difficulty: { type: 'number', integer: true, min: 1, max: 10 },
      ttl: { type: 'number', integer: true, min: 1, max: 86400 },
      throttleLimit: { type: 'number', integer: true, min: 1, max: 10000 },
      throttleTtl: { type: 'number', integer: true, min: 1, max: 86400 },
    },
    defaults: CAPJS_DEFAULT,
    failClosedDefaults: CAPJS_DEFAULT,
  },
  'app.global.forceQuit.config': {
    kind: 'object',
    fields: FORCE_QUIT_FIELDS,
    defaults: FORCE_QUIT_DEFAULT,
    failClosedDefaults: FORCE_QUIT_DEFAULT,
  },
  'app.global.ipBlackList': { kind: 'array', minItems: 0, maxItems: 10000 },
  'app.global.osWhiteList': { kind: 'array', minItems: 1, maxItems: 200 },
  'app.global.browserWhiteList': { kind: 'array', minItems: 1, maxItems: 200 },
  'app.functional.role': {
    kind: 'object',
    fields: {
      scope: {
        type: 'enum',
        enumValues: ['global', 'scope'],
      },
      globalValue: {
        type: 'enum',
        enumValues: ['combinable', 'switchable'],
      },
      localKey: { type: 'string', nonEmpty: true },
      defaultRole: { type: 'string', pattern: /^[0-9a-f-]{36}$/i },
    },
    defaults: {
      scope: 'global',
      globalValue: 'combinable',
      localKey: 'roleMode',
      defaultRole: 'd6e8ca57-1faf-56d7-b090-9ff0c0b78ce6',
    },
    failClosedDefaults: ROLE_FAIL_CLOSED,
    required: ['scope', 'globalValue', 'defaultRole'],
  },
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeNumber(value: unknown): unknown {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed)
  }
  return value
}

function validateField(spec: IFieldSpec, value: unknown): { ok: boolean; value?: unknown } {
  if (spec.type === 'number') {
    const numeric = normalizeNumber(value)
    if (typeof numeric !== 'number' || !Number.isFinite(numeric)) return { ok: false }
    if (spec.integer === true && !Number.isInteger(numeric)) return { ok: false }
    if (spec.min !== undefined && numeric < spec.min) return { ok: false }
    if (spec.max !== undefined && numeric > spec.max) return { ok: false }
    return { ok: true, value: numeric }
  }
  if (spec.type === 'enum') {
    if (typeof value !== 'string' || !spec.enumValues.includes(value)) return { ok: false }
    return { ok: true, value }
  }
  if (typeof value !== 'string') return { ok: false }
  if (spec.nonEmpty === true && value.trim() === '') return { ok: false }
  if (spec.pattern !== undefined && !spec.pattern.test(value)) return { ok: false }
  return { ok: true, value }
}

function normalizeFamilyValue(
  spec: IFamilySpec,
  raw: unknown,
): { ok: true; value: unknown } | { ok: false; reason: string } {
  if (spec.kind === 'number') {
    const checked = validateField(
      { type: 'number', integer: spec.integer, min: spec.min, max: spec.max },
      raw,
    )
    return checked.ok
      ? { ok: true, value: checked.value }
      : { ok: false, reason: 'number out of range' }
  }
  if (spec.kind === 'array') {
    if (!Array.isArray(raw)) return { ok: false, reason: 'expected string array' }
    if (spec.minItems !== undefined && raw.length < spec.minItems) {
      return { ok: false, reason: 'array too short' }
    }
    if (spec.maxItems !== undefined && raw.length > spec.maxItems) {
      return { ok: false, reason: 'array too long' }
    }
    if (raw.some((item) => typeof item !== 'string')) {
      return { ok: false, reason: 'array items must be strings' }
    }
    return { ok: true, value: [...raw] }
  }

  if (!isPlainRecord(raw)) return { ok: false, reason: 'expected object' }
  const required = new Set(spec.required ?? [])
  const failClosedDefaults = spec.failClosedDefaults ?? spec.defaults
  const normalized: Record<string, unknown> = {}
  for (const [fieldKey, fieldSpec] of Object.entries(spec.fields)) {
    if (Object.hasOwn(raw, fieldKey)) {
      const checked = validateField(fieldSpec, raw[fieldKey])
      if (!checked.ok) return { ok: false, reason: `invalid field ${fieldKey}` }
      normalized[fieldKey] = checked.value
    } else if (required.has(fieldKey)) {
      return { ok: false, reason: `missing required field ${fieldKey}` }
    } else {
      // 安全门控字段缺失 → failClosedValue（禁用），调参字段缺失 → descriptor 默认值
      const fallback = SECURITY_GATE_FIELDS.has(fieldKey) ? failClosedDefaults : spec.defaults
      if (Object.hasOwn(fallback, fieldKey)) {
        normalized[fieldKey] = fallback[fieldKey]
      } else if (Object.hasOwn(spec.defaults, fieldKey)) {
        normalized[fieldKey] = spec.defaults[fieldKey]
      }
    }
  }
  return { ok: true, value: normalized }
}

function failClosedValueOf(spec: IFamilySpec): unknown {
  if (spec.kind === 'array') return []
  if (spec.kind === 'number') return 0
  return spec.failClosedDefaults ?? spec.defaults
}

function parseLegacyJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) }
  } catch {
    return { ok: false }
  }
}

export class PolicyCenterBackfill1793630000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    const keyList = [...MIGRATED_KEYS]
    const legacyRows: Array<{ setting_key?: unknown; setting_value?: unknown }> =
      await queryRunner.query(
        `SELECT setting_key, setting_value FROM app_setting
          WHERE setting_key = ANY($1::text[])
          ORDER BY setting_key`,
        [keyList],
      )
    if (!Array.isArray(legacyRows) || legacyRows.length === 0) return

    const existingRows: Array<{ policy_key?: unknown }> = await queryRunner.query(
      'SELECT policy_key FROM sys_policy_value WHERE policy_key = ANY($1::text[])',
      [keyList],
    )
    const existingKeys = new Set(
      (Array.isArray(existingRows) ? existingRows : [])
        .map((row) => row.policy_key)
        .filter((key): key is string => typeof key === 'string'),
    )

    for (const row of legacyRows) {
      if (typeof row.setting_key !== 'string') continue
      const settingKey = row.setting_key
      if (existingKeys.has(settingKey)) continue
      const spec = FAMILY_SPECS[settingKey]
      if (spec === undefined) continue

      let persistedValue: unknown
      if (typeof row.setting_value !== 'string') {
        console.warn(
          `[179363 PolicyCenterBackfill] invalid legacy value type for key=${settingKey}; persisting failClosedValue`,
        )
        persistedValue = failClosedValueOf(spec)
      } else {
        const parsed = parseLegacyJson(row.setting_value)
        if (!parsed.ok) {
          console.warn(
            `[179363 PolicyCenterBackfill] malformed JSON legacy app_setting key=${settingKey}; persisting failClosedValue`,
          )
          persistedValue = failClosedValueOf(spec)
        } else {
          const normalized = normalizeFamilyValue(spec, parsed.value)
          if (!normalized.ok) {
            console.warn(
              `[179363 PolicyCenterBackfill] invalid legacy app_setting key=${settingKey} reason=${normalized.reason}; persisting failClosedValue`,
            )
            persistedValue = failClosedValueOf(spec)
          } else {
            persistedValue = normalized.value
          }
        }
      }
      await queryRunner.query(
        `INSERT INTO sys_policy_value (policy_key, value, version)
         VALUES ($1, $2::jsonb, 1)
         ON CONFLICT (policy_key) DO NOTHING`,
        [settingKey, JSON.stringify(persistedValue)],
      )
      existingKeys.add(settingKey)
    }
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // 数据回填不可安全逆转：sys_policy_value 在上线后可能已被策略中心更新/新增审计，
    // 删除会丢失权威配置。保留表数据（与 179347 数据归一 same 口径）。
  }
}
