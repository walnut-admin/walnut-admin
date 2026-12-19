import { Buffer } from 'node:buffer'

/** 登录 / 找回 DTO 上可用的标识字段（按优先级） */
const RISK_IDENTIFIER_FIELDS = ['userName', 'emailAddress', 'phoneNumber', 'identifier'] as const

/**
 * 从 Google FedCM 的 `credential`（id_token）里解出稳定的非凭据标识（`sub`）。
 * **绝不把原始 credential 当作 identifier / 落入日志或缓存键**：id_token 是长串
 * 凭据材料。这里只做 payload 解析（不验签 —— RiskGuard 只用于评分查历史失败计数，
 * 不是认证点）；解析失败 / 无 sub 返回 undefined（宁可不评分也不写原文凭据）。
 */
export function extractWalnutAdminGoogleCredentialIdentifier(
  credential: unknown,
): string | undefined {
  if (typeof credential !== 'string' || credential === '') {
    return undefined
  }

  try {
    const payloadSegment = credential.split('.')[1]
    if (payloadSegment === undefined || payloadSegment === '') {
      return undefined
    }

    const payload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8')) as {
      sub?: unknown
    }

    if (typeof payload.sub === 'string' && payload.sub !== '') {
      return `google:${payload.sub}`
    }
  } catch {
    // 非 JWT / 畸形 payload：不作为标识（不回落原文 credential）
  }

  return undefined
}

/**
 * 风控失败登录计数用的请求标识提取（RiskGuard 查询与 auth log 失败采集共用的唯一真源）：
 * 只取明确的标识字段（按固定优先级）；Google 登录仅在无其他标识字段时从 id_token
 * payload 的 `sub` 生成 `google:<sub>` 稳定标识，原始 credential 永不进入 identifier。
 */
export function extractWalnutAdminRiskIdentifier(body: unknown): string | undefined {
  if (body === null || typeof body !== 'object') {
    return undefined
  }

  const record = body as Record<string, unknown>
  for (const field of RISK_IDENTIFIER_FIELDS) {
    const value = record[field]
    if (typeof value === 'string' && value.trim() !== '') {
      return value.trim()
    }
  }

  return extractWalnutAdminGoogleCredentialIdentifier(record.credential)
}
