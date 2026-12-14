/**
 * 登录标识（手机号 / 邮箱）规范化 —— **平台无关纯函数**。
 * 为什么必须跨端同一函数（写/查两侧都调它）：server 的 `sys_user_identity.value_hash` 是查找键，大小写 / `+86` /
 * 空格 / 分隔符不同即 hash 不同；app 规范化、admin 原文会各建第二个账号并绕过 40137。
 * - `email`：`trim()` + 全小写；长度 > 254 或不含 `local@domain` → 非法。
 * - `sms`：去掉空格 / `-` / `(` / `)`；`+86` / `86` + 11 位 → 11 位本地号（同历史微信 loginValue）；
 *   其他带 `+` 的国际号保留 `+{digits}`；纯 11 位数字按本地号，其余 6–20 位数字 → `+{digits}`，越界非法。
 * 非法输入**不返回空串 / 原串 / undefined**：返回 `{ ok: false, code: 'INVALID_IDENTIFIER' }`，server 唯一 adapter 转 40099。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-app-realm-otp-plan.md §3.9
 */

export type IWalnutLoginIdentifierChannel = 'sms' | 'email'

/** 规范化失败的唯一 code（server adapter 据此抛 40099） */
export const WALNUT_LOGIN_IDENTIFIER_INVALID = 'INVALID_IDENTIFIER' as const

export type IWalnutLoginIdentifierInvalidCode = typeof WALNUT_LOGIN_IDENTIFIER_INVALID

export type IWalnutLoginIdentifierResult =
  | { ok: true; value: string }
  | { ok: false; code: IWalnutLoginIdentifierInvalidCode }

const EMAIL_MAX_LENGTH = 254
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+$/
const SMS_SEPARATORS = /[\s\-()]/g
const SMS_PLUS_DIGITS = /^\+(\d{6,15})$/
const SMS_DIGITS_ONLY = /^\d{6,20}$/

function invalid(): IWalnutLoginIdentifierResult {
  return { ok: false, code: WALNUT_LOGIN_IDENTIFIER_INVALID }
}

/**
 * 规范化一个登录标识。纯函数、永不抛错：调用方必须显式处理 `ok: false`。
 */
export function normalizeLoginIdentifier(
  channel: IWalnutLoginIdentifierChannel,
  raw: string,
): IWalnutLoginIdentifierResult {
  if (typeof raw !== 'string') {
    return invalid()
  }

  if (channel === 'email') {
    const value = raw.trim().toLowerCase()

    if (value.length === 0 || value.length > EMAIL_MAX_LENGTH || !EMAIL_SHAPE.test(value)) {
      return invalid()
    }

    return { ok: true, value }
  }

  const stripped = raw.replace(SMS_SEPARATORS, '')

  if (stripped === '') {
    return invalid()
  }

  const plus = SMS_PLUS_DIGITS.exec(stripped)

  if (plus !== null) {
    const digits = plus[1] ?? ''

    // `+86` + 11 位 → 本地 11 位（历史微信手机号口径）
    if (digits.startsWith('86') && digits.length === 13) {
      return { ok: true, value: digits.slice(2) }
    }

    return { ok: true, value: `+${digits}` }
  }

  if (!SMS_DIGITS_ONLY.test(stripped)) {
    return invalid()
  }

  // `86` + 11 位（无 `+`）→ 本地 11 位
  if (stripped.length === 13 && stripped.startsWith('86')) {
    return { ok: true, value: stripped.slice(2) }
  }

  return { ok: true, value: stripped.length === 11 ? stripped : `+${stripped}` }
}

function pushUnique(target: string[], value: string): void {
  const trimmed = value.trim()

  if (trimmed !== '' && !target.includes(trimmed)) {
    target.push(trimmed)
  }
}

/**
 * 过渡期 alias 集合（canonical 在首位）：给「admin 存量原文 hash」一个回滚窗口内的
 * 兼容查找面。变体无法穷举任意分隔符 / 大小写组合，**不能替代存量迁移** ——
 * 见计划 §3.9 与 `sys_user_identity` canonical 迁移。
 */
export function getLoginIdentifierAliases(
  channel: IWalnutLoginIdentifierChannel,
  raw: string,
): string[] {
  const normalized = normalizeLoginIdentifier(channel, raw)

  if (!normalized.ok) {
    return []
  }

  const aliases: string[] = [normalized.value]

  if (typeof raw === 'string') {
    pushUnique(aliases, raw)
    pushUnique(aliases, raw.trim())
    pushUnique(aliases, raw.trim().toLowerCase())
  }

  if (channel === 'sms') {
    const stripped = typeof raw === 'string' ? raw.replace(SMS_SEPARATORS, '') : ''
    pushUnique(aliases, stripped)

    const canonical = normalized.value

    if (canonical.startsWith('+')) {
      const digits = canonical.slice(1)
      pushUnique(aliases, digits)
      pushUnique(aliases, `+${digits}`)

      if (digits.startsWith('86') && digits.length === 13) {
        const local = digits.slice(2)
        pushUnique(aliases, local)
        pushUnique(aliases, `86${local}`)
        pushUnique(aliases, `+86${local}`)
      }
    } else {
      pushUnique(aliases, `86${canonical}`)
      pushUnique(aliases, `+86${canonical}`)
    }
  }

  // alias 数量上限：输入只有一个串，变体是确定的小集合；防御异常输入撑大查找面
  return aliases.slice(0, 10)
}
