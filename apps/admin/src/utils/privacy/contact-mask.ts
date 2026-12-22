/**
 * 联系方式展示脱敏（admin 只读查看用）。
 *
 * 服务端身份列表的 `maskedValue` 由 `apps/server/libs/utils/src/mask.ts#maskIdentityValue`
 * 生成；当前 `GET /system/user/:id` 不返回手机号 / 邮箱（见 `SysUserDTOSafe`）。这里做
 * 客户端兜底：即使未来该接口回传原值或掩码值，DOM 里也只允许出现脱敏结果。已含 `*`
 * 的掩码值原样返回；空值返回 `null`；无法识别的格式统一回成 `******`，绝不原样输出。
 */

function normalizeContactValue(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed || null
}

/**
 * 手机号脱敏：保留可选国家码前缀 + 前 3 后 4（对齐服务端 `maskIdentityValue('phoneNumber')`，
 * 如 `+8613812345678` → `+86138****5678`、`13812345678` → `138****5678`）。
 */
export function maskPhoneNumber(value: string | null | undefined): string | null {
  const raw = normalizeContactValue(value)
  if (!raw) return null

  // 服务端 maskedValue 已是掩码形态，直接展示（不再二次打码）
  if (raw.includes('*')) return raw

  const countryCode = raw.startsWith('+') ? raw.slice(0, Math.max(0, raw.length - 11)) : ''
  const mainNumber = countryCode ? raw.slice(-11) : raw

  // 非标准号码（过短）无法安全保留首尾，整体遮掉
  if (mainNumber.length < 7) return '******'

  return `${countryCode}${mainNumber.slice(0, 3)}****${mainNumber.slice(-4)}`
}

/**
 * 邮箱脱敏：本地部分首尾各留 1 位、其余打码，域名保留（对齐服务端
 * `maskIdentityValue('emailAddress')`；本地部分 ≤ 2 位时整体只留 `*`）。
 */
export function maskEmailAddress(value: string | null | undefined): string | null {
  const raw = normalizeContactValue(value)
  if (!raw) return null

  if (raw.includes('*')) return raw

  const atIndex = raw.lastIndexOf('@')
  if (atIndex <= 0 || atIndex === raw.length - 1) {
    // 不是可识别的邮箱形态：不冒险保留任何原文
    return '******'
  }

  const local = raw.slice(0, atIndex)
  const domain = raw.slice(atIndex + 1)

  if (local.length <= 2) return `*@${domain}`

  return `${local.charAt(0)}${'*'.repeat(local.length - 2)}${local.charAt(local.length - 1)}@${domain}`
}
