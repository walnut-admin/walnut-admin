/**
 * Prod → Demo 隐私模式：
 * - `keep`（默认，2026-12-18 用户拍板）：Demo 本地库**保留真实业务值**，只在本地 Demo 库留存、
 *   不进 git、不再反射回 Prod；凭据/密钥/会话/环境私有表仍由 catalog **永不跨环境**；
 *   报告/审计/日志只写计数/哈希/ID 摘要（不写行值）；backup 是 gitignored 本地敏感文件、不得上传 artifact。
 * - `redact`（可选 `--privacy redact`）：下面的引用保持假名化 + 掩码，用于可选脱敏导出。
 *
 * 与 `db:export:pg --anonymize` 的按「键名掩码」不同：回灌要**保持跨表引用**，所以链接标识
 * （user_name / device_id / visitor_id / device_name / employee_no …）用**确定性 HMAC 假名**：
 * 同一个原值在 sys_user / sys_log_auth / sys_user_device / sys_device / app_monitor_user 里
 * 得到同一个假名（JOIN 仍成立），并且固定 key 让重跑幂等（不会每次变成新假名）。
 *
 * 硬规则（任何模式都不放松）：凭据/密钥/会话表在 catalog 里已被禁止跨环境，本模块只处理被允许的
 * 运行态表；`privacy=none` 也仍然只处理 runtime 允许表。
 */
import { createHmac } from 'node:crypto'
import { maskEmail, maskIp, maskPhone, maskValue } from '../anonymize.ts'
import { looksLikeEmail, looksLikeIp, looksLikePhone } from '../anonymize.ts'
import { sha256Hex } from './checksum.ts'

export type PrivacyMode = 'keep' | 'redact'

export interface PrivacyContext {
  mode: PrivacyMode
  key: string
  keyFingerprint: string
  /** 表 → 假名列（测试/文档用） */
  pseudonymColumns: Readonly<Record<string, readonly string[]>>
}

/** 缺省 pepper：仅用于本地/无配置场景（防明文泄露，不抗有目标字典攻击）；生产请设 env。 */
export const DEFAULT_PSEUDONYM_PEPPER = 'walnut-admin-data-plane:local-dev-pepper:v1'
export const PSEUDONYM_KEY_ENV = 'DB_DATA_PLANE_PSEUDONYM_KEY'

export function resolvePseudonymKey(explicit?: string): { key: string; fingerprint: string } {
  const key = explicit ?? process.env[PSEUDONYM_KEY_ENV] ?? DEFAULT_PSEUDONYM_PEPPER
  return { key, fingerprint: sha256Hex(key).slice(0, 16) }
}

/** 各表参与 HMAC 假名化的列（链接标识 / 个人姓名 / 员工号）。 */
export const PSEUDONYM_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  sys_user: ['user_name', 'nick_name'],
  sys_device: ['device_id', 'device_name'],
  sys_user_device: ['device_id', 'device_name'],
  app_monitor_user: ['visitor_id', 'device_id'],
  sys_log_auth: ['user_name', 'identifier', 'device_id'],
  sys_log_operate: ['user_name', 'device_id'],
  sys_employee: ['employee_name', 'employee_no'],
  sys_dept: ['leader'],
}

const PSEUDONYM_KIND: Readonly<Record<string, string>> = {
  user_name: 'user',
  identifier: 'user',
  nick_name: 'nick',
  device_id: 'device_id',
  device_name: 'device_name',
  visitor_id: 'visitor',
  employee_name: 'person',
  employee_no: 'employee_no',
  leader: 'person',
}

/** 明确置 null 的高风险自由文本列（strict）。 */
const NULLED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  sys_user: ['avatar'],
  app_error: ['stack', 'raw_payload'],
  sys_log_operate: ['raw_request_data', 'raw_response_data'],
}

/** 递归掩码的 jsonb 列（strict）。 */
const JSON_MASK_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  sys_log_operate: ['request_data', 'response_data', 'snapshot_before', 'snapshot_after'],
  app_error: ['headers', 'payload'],
  sys_user_preference: ['layout'],
  sys_device: ['device_info', 'hardware_info', 'location_info', 'location_history'],
}

/** 自由文本列：只做邮箱/手机/IP 形态 scrub（strict）。 */
const TEXT_SCRUB_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  sys_user: ['description'],
  sys_role: ['description'],
  sys_post: ['remark'],
  sys_dept: ['dept_name', 'dept_code'],
  sys_log_auth: ['msg'],
  sys_log_operate: ['title', 'operation', 'url', 'invoking_method'],
  app_error: ['message', 'path', 'response_msg'],
  app_monitor_user: ['current_router'],
}

/** IP / 位置 / 坐标类列（strict 掩码）。 */
const MASK_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  sys_device: ['ip', 'ip_history', 'geo_latitude', 'geo_longitude'],
  sys_log_auth: ['ip', 'location'],
  sys_log_operate: ['ip', 'location'],
  app_error: ['ip'],
  sys_dept: ['phone', 'email'],
}

function hmacHex(ctx: PrivacyContext, kind: string, value: string, length: number): string {
  return createHmac('sha256', ctx.key).update(`${kind}:${value}`).digest('hex').slice(0, length)
}

function pseudonym(ctx: PrivacyContext, kind: string, value: unknown): unknown {
  if (value === null || value === undefined) return value
  if (typeof value !== 'string') return maskValue(value)
  switch (kind) {
    case 'user':
      if (looksLikeEmail(value)) return maskEmail(value)
      if (looksLikePhone(value)) return maskPhone(value)
      return `usr_${hmacHex(ctx, 'user', value, 12)}`
    case 'nick':
      return `用户-${hmacHex(ctx, 'person', value, 6)}`
    case 'person':
      return `成员-${hmacHex(ctx, 'person', value, 6)}`
    case 'device_id':
      // 必须满足 sys_device 的 ck_device_device_id_form（^d1_[0-9a-f]{32}$）；同一原值跨表仍是同一假名
      return `d1_${hmacHex(ctx, 'device_id', value, 32)}`
    case 'device_name':
      return `设备-${hmacHex(ctx, 'device_name', value, 8)}`
    case 'visitor':
      return `vis_${hmacHex(ctx, 'visitor', value, 16)}`
    case 'employee_no':
      return `EMP-${hmacHex(ctx, 'employee_no', value, 8)}`
    default:
      return `anon_${hmacHex(ctx, kind, value, 12)}`
  }
}

/** 敏感键（snake_case / camelCase 都认）：用于嵌套 JSON 递归掩码。 */
// 请求头里的签名/设备指纹/随机数以及 authorization/cookie 也是敏感值（x-fingerprint 会与
// app_monitor_user.visitor_id 同值），不能在 redacted 副本里原样残留。
const SENSITIVE_KEY_PATTERN =
  /pass(word|wd)?|secret|cipher|token|credential|(public|private)_?key|hash$|^email|e?mail|phone|mobile|^ip$|^ip_?history$|^ip_?whitelist$|^device|device_?id|device_?name|^location|^geo|avatar|openid|unionid|nick_?name|real_?name|full_?name|^name$|identifier|visitor_?id|user_?name|employee_?name|^authorization$|^cookie$|(^|[-_])(x[-_])?(sign|signature|fingerprint|nonce)$/i

const COORD_KEY_PATTERN = /^(lat|lng|latitude|longitude|geo_?latitude|geo_?longitude)$/i

function scrubTextValue(text: string): string {
  if (text === '') return text
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (match) => maskEmail(match))
    .replace(/(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d{9}(?!\d)/g, (match) => maskPhone(match))
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (match) => maskIp(match))
}

function maskScalarForSensitiveKey(value: unknown): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map((item) => maskScalarForSensitiveKey(item))
  if (typeof value === 'object') return maskNestedObject(value as Record<string, unknown>)
  if (typeof value !== 'string') return value
  if (value === '') return value
  if (looksLikeEmail(value)) return maskEmail(value)
  if (looksLikePhone(value)) return maskPhone(value)
  if (looksLikeIp(value)) return maskIp(value)
  return `<redacted:${value.length}>`
}

function maskNestedObject(object: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(object)) {
    if (COORD_KEY_PATTERN.test(key) && typeof value === 'number') {
      out[key] = Math.round(value * 10) / 10
      continue
    }
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = maskScalarForSensitiveKey(value)
      continue
    }
    if (Array.isArray(value)) {
      out[key] = value.map((item) => maskNestedValue(item))
      continue
    }
    if (value !== null && typeof value === 'object') {
      out[key] = maskNestedValue(value)
      continue
    }
    out[key] = typeof value === 'string' ? scrubTextValue(value) : value
  }
  return out
}

function maskNestedValue(value: unknown): unknown {
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map((item) => maskNestedValue(item))
  if (typeof value === 'object') return maskNestedObject(value as Record<string, unknown>)
  if (typeof value === 'string') {
    if (looksLikeEmail(value)) return maskEmail(value)
    if (looksLikePhone(value)) return maskPhone(value)
    if (looksLikeIp(value)) return maskIp(value)
    return scrubTextValue(value)
  }
  return value
}

/** 对一行运行态数据做 strict 脱敏（返回新对象，不改原行）。 */
export function sanitizeRowStrict(
  table: string,
  row: Record<string, unknown>,
  ctx: PrivacyContext,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row }
  const pseudonymCols = PSEUDONYM_COLUMNS[table] ?? []
  for (const column of pseudonymCols) {
    if (Object.hasOwn(out, column) && out[column] !== null && out[column] !== undefined) {
      out[column] = pseudonym(ctx, PSEUDONYM_KIND[column] ?? column, out[column])
    }
  }
  for (const column of NULLED_COLUMNS[table] ?? []) {
    if (Object.hasOwn(out, column)) out[column] = null
  }
  for (const column of JSON_MASK_COLUMNS[table] ?? []) {
    if (Object.hasOwn(out, column) && out[column] !== null && out[column] !== undefined) {
      out[column] = maskNestedValue(out[column])
    }
  }
  for (const column of TEXT_SCRUB_COLUMNS[table] ?? []) {
    if (Object.hasOwn(out, column) && typeof out[column] === 'string') {
      out[column] = scrubTextValue(out[column] as string)
    }
  }
  for (const column of MASK_COLUMNS[table] ?? []) {
    if (!Object.hasOwn(out, column) || out[column] === null || out[column] === undefined) continue
    const value = out[column]
    if (column === 'geo_latitude' || column === 'geo_longitude') {
      if (typeof value === 'number') out[column] = Math.round(value * 10) / 10
      continue
    }
    if (Array.isArray(value)) {
      out[column] = value.map((item) => (typeof item === 'string' ? maskValue(item) : item))
      continue
    }
    if (column === 'phone' && typeof value === 'string' && looksLikePhone(value)) {
      out[column] = maskPhone(value)
      continue
    }
    if (column === 'email' && typeof value === 'string' && looksLikeEmail(value)) {
      out[column] = maskEmail(value)
      continue
    }
    if (column === 'ip_history' || column === 'location_history') {
      out[column] = maskValue(value)
      continue
    }
    out[column] = maskValue(value)
  }
  // 兜底：其它列里若出现明显的邮箱/手机/IP 值，也掩掉；jsonb 字段递归掩（避免新列漏网）。
  for (const [column, value] of Object.entries(out)) {
    if (value === null || value === undefined) continue
    if (
      pseudonymCols.includes(column) ||
      (NULLED_COLUMNS[table] ?? []).includes(column) ||
      (JSON_MASK_COLUMNS[table] ?? []).includes(column) ||
      (TEXT_SCRUB_COLUMNS[table] ?? []).includes(column) ||
      (MASK_COLUMNS[table] ?? []).includes(column)
    )
      continue
    if (typeof value === 'string') {
      if (looksLikeEmail(value)) out[column] = maskEmail(value)
      else if (looksLikePhone(value)) out[column] = maskPhone(value)
      else if (looksLikeIp(value)) out[column] = maskIp(value)
    } else if (typeof value === 'object' && !(value instanceof Date)) {
      out[column] = maskNestedValue(value)
    }
  }
  return out
}

/** 对一行做隐私策略分发：keep 原样保留真实业务值；redact 走引用保持脱敏。 */
export function applyPrivacy(
  table: string,
  row: Record<string, unknown>,
  ctx: PrivacyContext,
): Record<string, unknown> {
  if (ctx.mode === 'keep') return row
  return sanitizeRowStrict(table, row, ctx)
}

export function createPrivacyContext(mode: PrivacyMode, explicitKey?: string): PrivacyContext {
  const { key, fingerprint } = resolvePseudonymKey(explicitKey)
  return { mode, key, keyFingerprint: fingerprint, pseudonymColumns: PSEUDONYM_COLUMNS }
}

/**
 * 隐私自检：返回行里仍像「未脱敏直接标识」的字段（测试/报告用；不是完美 DLP，只覆盖已知形态）。
 * - 原始邮箱 / 手机号 / IPv4 形态；
 * - strict 下原值不应出现的明文字段（由调用方给禁止出现的原值列表更直接）。
 */
export function findLikelyRawPii(row: Record<string, unknown>): string[] {
  const hits: string[] = []
  for (const [column, value] of Object.entries(row)) {
    if (value === null || value === undefined) continue
    if (typeof value === 'string') {
      if (looksLikeEmail(value) || looksLikePhone(value) || looksLikeIp(value)) {
        if (!value.includes('*') && !value.startsWith('<redacted')) hits.push(column)
      }
    } else if (typeof value === 'object' && !(value instanceof Date)) {
      const text = JSON.stringify(value)
      if (
        /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(text) ||
        /(?<!\d)1[3-9]\d{9}(?!\d)/.test(text) ||
        /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(text)
      )
        hits.push(column)
    }
  }
  return hits
}
