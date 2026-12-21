/**
 * Device ID 形态共享判据（跨端唯一真源）。
 *
 * 服务端签发形态：`d1_` + 32 位小写 hex（16 字节随机数）。旧 64 hex、大写 hex、无前缀、空值
 * 一律拒绝。服务端 migration 的 `ck_device_device_id_form` 仍是数据库层最后一道校验；代码侧
 * （SDK / 三端 adapter / server pipe / DeviceGuard）统一消费本文件。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md
 */

/** 服务端签发 Device ID 的固定前缀。 */
export const WALNUT_DEVICE_ID_PREFIX = 'd1_'

/** 服务端签发形态：`d1_` + 32 位小写 hex（16 字节随机数）。 */
export const DEVICE_ID_PATTERN = /^d1_[0-9a-f]{32}$/

/** Device ID 形态判据（`unknown` 入参；非字符串 / 不匹配 → false）。 */
export function isValidDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID_PATTERN.test(value)
}
