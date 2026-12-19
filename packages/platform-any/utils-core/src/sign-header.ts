/**
 * native 会话签名 `X-Sign` 头的 wire 格式（客户端 `@walnut/sign-sdk` 构造、服务端 `SignGuard` 解析）。
 * 新格式（默认）：`v1.<kid>.<hmac>` —— v1 版本 + kid（原 `X-Sign-Key-Id`，`[\w-]{1,64}`、
 * 禁止 `.` / 空白 / 控制字符以防歧义与头注入）+ 64 位 hex HMAC-SHA256（规范小写，读取兼容大写）。
 * 旧格式（兼容窗口）：`X-Sign` 裸 hex + `X-Sign-Key-Id` 独立头；服务端按值是否 `v1.` 前缀区分。
 * 签名原文 raw 不变；kid 不参与 HMAC，仍由服务端做记录绑定 / 过期校验。
 * LINK: packages/platform-any/sdk/sign/README.md
 */

/** `X-Sign` 的 v1 信封前缀（`v1.<kid>.<hmac>`）。 */
export const NATIVE_SIGN_V1_PREFIX = 'v1.'

/** 协议版本字面量（信封第一段）。 */
export const NATIVE_SIGN_FORMAT_VERSION = 'v1'

/**
 * `kid` 合法字符集：字母 / 数字 / `_` / `-`，1..64 位（服务端签发值是 32 位小写 hex；不允许 `.`）。
 */
export const NATIVE_SIGN_KID_PATTERN = /^[\w-]{1,64}$/

/** `hmac` 合法形态：64 位十六进制（规范小写；读取兼容大写）。 */
export const NATIVE_SIGN_HMAC_PATTERN = /^[0-9a-f]{64}$/i

/** `X-Sign` 的两种 wire 形态：新信封（v1）与兼容旧格式（裸 hex）。 */
export type NativeSignHeaderFormat = 'v1' | 'legacy'

/** v1 信封解析结果：kid 与 hmac 分开返回；`signature` 参数仍只接收 hmac。 */
export interface NativeSignEnvelope {
  format: 'v1'
  kid: string
  hmac: string
}

/** 旧格式：裸 64 位 hex 签名，kid 来自 `X-Sign-Key-Id` 头（由调用方读取）。 */
export interface NativeSignLegacyHeader {
  format: 'legacy'
  hmac: string
}

export type NativeSignHeaderInvalidReason =
  | 'malformed-envelope'
  | 'invalid-kid'
  | 'invalid-hmac'
  | 'invalid-legacy-signature'

/** `parseNativeSignHeaderValue` 的判别联合结果：非法输入只给原因，不回显签名原文。 */
export type NativeSignHeaderParseResult =
  | NativeSignEnvelope
  | NativeSignLegacyHeader
  | { format: 'invalid'; reason: NativeSignHeaderInvalidReason }

/** `X-Sign` 是否为新版 v1 信封（仅看前缀；完整合法性由 {@link parseNativeSignHeaderValue} 判定）。 */
export function isNativeSignV1Value(value: string): boolean {
  return value.startsWith(NATIVE_SIGN_V1_PREFIX)
}

/**
 * 构造 v1 `X-Sign` 值：`v1.<kid>.<hmac>`。
 *
 * 输出前校验 kid / hmac：kid 必须满足 {@link NATIVE_SIGN_KID_PATTERN}，hmac 必须是 64 位 hex。
 * 不合法直接抛 `RangeError`（fail-closed：绝不发送会被歧义解析或注入的头值）。
 */
export function formatNativeSignHeaderValue(input: { kid: string; hmac: string }): string {
  if (!NATIVE_SIGN_KID_PATTERN.test(input.kid)) {
    throw new RangeError('[sign-header] invalid native sign key id')
  }
  if (!NATIVE_SIGN_HMAC_PATTERN.test(input.hmac)) {
    throw new RangeError('[sign-header] invalid native sign hmac')
  }
  return `${NATIVE_SIGN_V1_PREFIX}${input.kid}.${input.hmac}`
}

/**
 * 解析 `X-Sign` 头值（不做 HMAC 校验与 timing-safe 比较 —— 那是服务端 sign service 的职责）：
 * - 以 `v1.` 开头：必须是 `v1.<kid>.<hmac>` 三段；kid / hmac 不合法返回 `invalid`；
 * - 其它：按旧格式裸 64 位 hex 解析；不合法返回 `invalid`。
 */
export function parseNativeSignHeaderValue(value: string): NativeSignHeaderParseResult {
  if (isNativeSignV1Value(value)) {
    const rest = value.slice(NATIVE_SIGN_V1_PREFIX.length)
    const separatorIndex = rest.indexOf('.')
    if (separatorIndex === -1) {
      return { format: 'invalid', reason: 'malformed-envelope' }
    }
    const kid = rest.slice(0, separatorIndex)
    const hmac = rest.slice(separatorIndex + 1)
    if (!NATIVE_SIGN_KID_PATTERN.test(kid)) {
      return { format: 'invalid', reason: 'invalid-kid' }
    }
    if (!NATIVE_SIGN_HMAC_PATTERN.test(hmac)) {
      return { format: 'invalid', reason: 'invalid-hmac' }
    }
    return { format: 'v1', kid, hmac }
  }

  if (!NATIVE_SIGN_HMAC_PATTERN.test(value)) {
    return { format: 'invalid', reason: 'invalid-legacy-signature' }
  }

  return { format: 'legacy', hmac: value }
}
