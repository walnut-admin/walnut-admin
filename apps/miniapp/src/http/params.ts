/**
 * 小程序 query 序列化：签名原文与真实 wire 必须共用这一份。
 * 挂在 axios `paramsSerializer` + 新层 signer + 旧拦截器回滚路径；否则带 params 的请求
 * 会签出与 wire 不一致的 query → 40112。口径：数组 `key[]=v`、嵌套 `key[b]=v`、
 * null/undefined 跳过、Date→ISO、空格 `%20`（两侧共用同一实现即可）。
 */
function appendQuery(pairs: string[], key: string, value: unknown): void {
  if (value === null || value === undefined) return

  if (Array.isArray(value)) {
    for (const item of value) appendQuery(pairs, `${key}[]`, item)
    return
  }

  if (typeof value === 'object' && !(value instanceof Date)) {
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      appendQuery(pairs, `${key}[${childKey}]`, childValue)
    }
    return
  }

  const encoded = encodeURIComponent(value instanceof Date ? value.toISOString() : String(value))
  pairs.push(`${encodeURIComponent(key)}=${encoded}`)
}

/** `params` → query 原文（不含前导 `?`）；`undefined` / `{}` / 全为空值 → `''`。 */
export function serializeMiniAppQuery(params: Record<string, unknown> | undefined): string {
  if (params === undefined) return ''

  const pairs: string[] = []
  for (const [key, value] of Object.entries(params)) appendQuery(pairs, key, value)
  return pairs.join('&')
}
