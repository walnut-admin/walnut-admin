import { createHash, randomUUID } from 'node:crypto'
import * as process from 'node:process'
import { describe, expect, it } from 'vitest'

/**
 * 真实凭证 smoke：只验证「AppID/Secret 能到微信、错误码受控」，不伪造成功。
 * - `WECHAT_MINIAPP_SMOKE` 非 `1` → skip（有凭证也不打，防误打生产）；AppID / Secret
 *   任一为空 → skip，输出「skipped: credential missing」。
 * - 两个都有且 `=1`：用随机无效 `js_code` 调真实 code2Session，预期
 *   `errcode ∈ {40029, 40163}`；其他 errcode（40013 / 40125 / 41002 / -1）→ 失败。
 * - 失败报告只给 appid 前缀、`SHA-256(secret)` 前 8 位与 errcode，**不打印 secret / code 原文**。
 * - 不调用真实手机号接口（会产生费用）。
 * LINK: apps/docs/src/zh-CN/content/plans/auth-miniapp-wechat-plan.md §7.4
 */

const APPID = process.env.WECHAT_MINIAPP_APPID?.trim() ?? ''
const SECRET = process.env.WECHAT_MINIAPP_SECRET?.trim() ?? ''
const ENABLED = process.env.WECHAT_MINIAPP_SMOKE === '1'
const API_BASE_URL = process.env.WECHAT_MINIAPP_API_BASE_URL?.trim() || 'https://api.weixin.qq.com'

function secretFingerprint(secret: string): string {
  return `sha256:${createHash('sha256').update(secret, 'utf8').digest('hex').slice(0, 8)}`
}

function appIdPrefix(appId: string): string {
  return appId.slice(0, 6)
}

const skipReason = !ENABLED
  ? 'skipped: WECHAT_MINIAPP_SMOKE != 1（有凭证也不打真实微信）'
  : APPID === ''
    ? 'skipped: WECHAT_MINIAPP_APPID missing'
    : SECRET === ''
      ? 'skipped: WECHAT_MINIAPP_SECRET missing'
      : null

if (skipReason !== null) {
  // 报告写明「未验证」，不写成通过
  console.warn(`[wechat-smoke] ${skipReason}`)
}

describe.skipIf(skipReason !== null)('真实凭证 smoke：code2Session 无效 code', () => {
  it('无效 js_code → 受控 40029 / 40163（credential-ok）', async () => {
    const invalidCode = `smoke-invalid-${randomUUID()}`
    const url = new URL('/sns/jscode2session', API_BASE_URL)
    url.searchParams.set('appid', APPID)
    url.searchParams.set('secret', SECRET)
    url.searchParams.set('js_code', invalidCode)
    url.searchParams.set('grant_type', 'authorization_code')

    // 直接用 fetch 而不是 WechatApiService：smoke 需要保留微信 errcode 用于报告
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
    const body = (await response.json()) as { errcode?: number; errmsg?: string }

    const report = {
      appIdPrefix: appIdPrefix(APPID),
      secretFingerprint: secretFingerprint(SECRET),
      httpStatus: response.status,
      errcode: body.errcode,
      errmsgDigest:
        body.errmsg === undefined
          ? undefined
          : `sha256:${createHash('sha256').update(body.errmsg, 'utf8').digest('hex').slice(0, 8)}`,
    }

    console.info(`[wechat-smoke] report ${JSON.stringify(report)}`)

    // 失败时不打印 errmsg / secret / code 原文
    expect(body.errcode, `unexpected wechat errcode: ${String(body.errcode)}`).toBeDefined()
    expect([40_029, 40_163]).toContain(body.errcode)
  }, 15_000)
})
