import type { Recordable } from 'easy-fns-ts'
import { createHash } from 'node:crypto'
import cloneDeep from 'lodash/cloneDeep.js'
import isNil from 'lodash/isNil.js'
import { regexMap } from './regex'

const DEFAULT_SENSITIVE_KEYS = [
  'password',
  'pass',
  'token',
  'accessToken',
  'refreshToken',
  'apiKey',
  'secret',
  'privateKey',
  'email',
  'emailAddress',
  'phone',
  'phoneNumber',
  'idCard',
  // 凭据 / 一次性验证码（含微信换绑手机号的 new/old phone code）
  'credential',
  'credentialToken',
  'credential_token',
  'newPhoneCode',
  'new_phone_code',
  'oldPhoneCode',
  'old_phone_code',
  'currentPhoneCode',
]

const sensitiveRegexMap = {
  // code / credential 也走整值掩码：phoneCode / newPhoneCode 不能被 phone 分支的
  // 手机号局部掩码原样放行（OTP 不是手机号）
  pass: /pass|token|key|secret|credential|code/i,
  email: /email/i,
  phone: /phone/i,
}

/**
 * @description 日志标识只留长度 + sha256 前缀：可跨日志关联排障，但无法还原原文
 * （掩码会保留局部字符）。下沉 utils 供 cache/sms 复用；auth 的 log-privacy 只做 re-export。
 */
export function digestLogIdentifier(value: string): string {
  if (value === '') {
    return 'len=0'
  }

  const digest = createHash('sha256').update(value).digest('hex').slice(0, 12)

  return `len=${value.length},sha256:${digest}`
}

/**
 * @description 邮箱展示掩码：local 段保留前 1-2 个字符、其余逐字符打 `*`，`@domain` 原样。
 * local 段 ≤2 个字符时没有可掩部分，原样返回；`+` `.` `%` `-` 与字母数字同属保留前缀的
 * 字符类，会占用保留位（如 `a+b@example.com` → `a+*@example.com`）。
 */
export function maskEmail(email: string): string {
  if (!email) return ''

  return email.replace(
    regexMap.emailOffSensitive,
    (_, a: string, b: string, c: string) => a + b.replace(/./g, '*') + c,
  )
}

export function maskPhone(phone: string): string {
  if (!phone) return ''

  return phone.replace(regexMap.phoneNumberSensitive, '$1****$2')
}

/**
 * @description recursively mask sensitive fields in an object
 * @param obj any object
 * @param extraKeys extra sensitive fields (optional)
 */
export function maskSensitiveFields<T extends Record<string, any>>(
  obj: T,
  extraKeys: string[] = [],
) {
  const sensitiveKeys = new Set(
    [...DEFAULT_SENSITIVE_KEYS, ...extraKeys].map((k) => k.toLowerCase()),
  )
  const visited = new WeakSet<Recordable>()

  function walk(target: Recordable): Recordable {
    if (isNil(target) || typeof target !== 'object') return target

    if (visited.has(target)) return target
    visited.add(target)

    if (Array.isArray(target)) {
      return target.map(walk)
    }

    if (
      target instanceof Date ||
      target instanceof RegExp ||
      target instanceof Map ||
      target instanceof Set ||
      typeof target === 'function'
    ) {
      return target
    }

    // （历史注记：MongoDB ObjectId 实例的 toString 特判已随 Phase 5a 摘除 mongoose 一并移除
    // —— 全仓不再产生 ObjectId 实例，id 一律是 uuid 字符串，走下方的通用键遍历即可。）

    const result: Recordable = {}

    for (const key of Object.keys(target)) {
      const value = target[key] as Recordable

      if (sensitiveKeys.has(key.toLowerCase())) {
        if (sensitiveRegexMap.pass.test(key)) {
          result[key] = '[MASKED]'
        } else if (sensitiveRegexMap.email.test(key) && typeof value === 'string') {
          result[key] = maskEmail(value)
        } else if (sensitiveRegexMap.phone.test(key) && typeof value === 'string') {
          result[key] = maskPhone(value)
        } else {
          result[key] = '[MASKED]'
        }
      } else {
        result[key] = walk(value)
      }
    }

    return result
  }

  const cloned = cloneDeep(obj)

  return walk(cloned)
}

/**
 * @description 身份标识展示掩码（user_identity 专用；libs 解耦随身份内核下沉）。
 *
 * 从 app 的 SharedMaskService.maskIdentityValue 逐句搬入：phoneNumber / emailAddress /
 * idCard / password 四类，其余类型原样返回。SharedMaskService 侧改为单行委托，行为零变化。
 */
export function maskIdentityValue(type: string, value: string): string {
  if (type === 'phoneNumber') {
    const countryCode = value.startsWith('+') ? value.slice(0, value.length - 11) : ''
    const mainNumber = countryCode ? value.slice(value.length - 11) : value
    return `${countryCode}${mainNumber.slice(0, 3)}****${mainNumber.slice(-4)}`
  }

  if (type === 'emailAddress') {
    const [local = '', domain = ''] = value.split('@')
    if (local.length <= 2) {
      return `*@${domain}`
    }
    return `${local.charAt(0)}${'*'.repeat(local.length - 2)}${local.charAt(local.length - 1)}@${domain}`
  }

  if (type === 'idCard') {
    if (value.length === 18) {
      return `${value.slice(0, 6)}********${value.slice(-4)}`
    }
    return `${value.slice(0, 4)}****${value.slice(-4)}`
  }

  if (type === 'password') {
    return '********'
  }

  return value
}

/**
 * 认证面入站载荷的敏感键（logger / operate-log / error reporter 共用）。
 * 不并入 `DEFAULT_SENSITIVE_KEYS`：全局默认键也作用在 operate-log 快照上，业务字段 `code` 会被误伤。
 */
export const REQUEST_LOG_SENSITIVE_KEYS = [
  'code',
  'js_code',
  'phoneCode',
  'loginCode',
  'bindTicket',
  'access_token',
  'state',
  'ticket',
  'nonce',
  'sign',
  'signature',
  'verifyCode',
  'identifier',
  'userName',
  'reauthToken',
  'resetToken',
  // OPAQUE registration record：与 sys_user_identity.value 是同一份凭据材料
  'finish',
  // D4a 设备一键登录 claim 的一次性秘密；日志 / 审计不得落原文
  'verifier',
  // Google FedCM id_token / 通用凭据字段
  'credential',
  'credentialToken',
  'credential_token',
  'idToken',
  'id_token',
  // 微信换绑手机号的验证码（旧号 / 新号 / 通用别名）
  'newPhoneCode',
  'new_phone_code',
  'oldPhoneCode',
  'old_phone_code',
  'currentPhoneCode',
  'current_phone_code',
  'phoneVerifyCode',
  'phone_verify_code',
] as const

const REQUEST_LOG_SENSITIVE_KEY_SET = new Set(
  REQUEST_LOG_SENSITIVE_KEYS.map((key) => key.toLowerCase()),
)

function maskExactRequestKeys(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== 'object') return value

  // maskSensitiveFields 的 WeakSet 保护不覆盖第二遍遍历，自建防环
  if (seen.has(value)) return '[Circular]'
  seen.add(value)

  if (Array.isArray(value)) return value.map((item) => maskExactRequestKeys(item, seen))

  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Map ||
    value instanceof Set
  ) {
    return value
  }

  const result: Recordable = {}

  for (const [key, entry] of Object.entries(value)) {
    result[key] = REQUEST_LOG_SENSITIVE_KEY_SET.has(key.toLowerCase())
      ? '[MASKED]'
      : maskExactRequestKeys(entry, seen)
  }

  return result
}

/**
 * 入站请求载荷脱敏：默认键 + 请求面敏感键，并对请求面键再做一次整值掩码。
 * `phoneCode` 必须整值盖掉：`maskSensitiveFields` 对含 `phone` 的键走手机号局部掩码，
 * OTP 验证码不是手机号时 `maskPhone` 会原样返回。
 */
export function maskRequestSensitiveFields(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value

  const masked = maskSensitiveFields(value as Recordable, [...REQUEST_LOG_SENSITIVE_KEYS])

  return maskExactRequestKeys(masked)
}

/**
 * 错误 message / stack 的 `key=value` 清洗（PG 唯一键 detail 会把 `(jti)=(...)` 原文带出）。
 * 只收高风险凭据键；`code` / `state` 这类通用词不纳入，避免误伤普通错误文案。
 */
const SENSITIVE_TEXT_KEYS = [
  'jti',
  'rtJti',
  'atJti',
  'refreshToken',
  'refresh_token',
  'accessToken',
  'access_token',
  'sessionKey',
  'session_key',
  'password',
  'passwd',
  'secret',
  'verifyCode',
  'verify_code',
  'reauthToken',
  'resetToken',
  'reset_token',
  'finish',
  'verifier',
  'js_code',
  'phoneCode',
  'newPhoneCode',
  'new_phone_code',
  'oldPhoneCode',
  'old_phone_code',
  'currentPhoneCode',
  'current_phone_code',
  'phoneVerifyCode',
  'phone_verify_code',
  'loginCode',
  'credential',
  'credentialToken',
  'credential_token',
  'idToken',
  'id_token',
  'bindTicket',
  'ticket',
  'nonce',
  'signature',
  'identifier',
  'userName',
] as const

const SENSITIVE_TEXT_PATTERN = new RegExp(
  `(\\b(?:${SENSITIVE_TEXT_KEYS.join('|')})['"]?\\)?\\s*[=:]\\s*)(['"]?)[^'"\\s,)]+\\2`,
  'gi',
)

/** 清洗错误文本里的凭据值；空串原样返回。 */
export function scrubSensitiveLogText(text: string): string {
  if (text === '') return text

  return text.replace(SENSITIVE_TEXT_PATTERN, '$1$2[MASKED]$2')
}
