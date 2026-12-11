import { createHash } from 'node:crypto'

/**
 * P3（安全复审，2026-12-11）：日志里的身份标识（userName / email / phone）只留长度 +
 * sha256 前缀。
 *
 * 判据：同一标识仍可跨日志关联排障（确定性摘要），但**无法从日志还原原文** ——
 * 掩码（maskEmail 等）会保留局部字符，对高价值账号（管理员邮箱 / 绑定手机号）
 * 仍构成 PII 泄露面。日志只允许出现本函数输出。
 */
export function digestLogIdentifier(value: string): string {
  if (value === '') {
    return 'len=0'
  }

  const digest = createHash('sha256').update(value).digest('hex').slice(0, 12)

  return `len=${value.length},sha256:${digest}`
}
