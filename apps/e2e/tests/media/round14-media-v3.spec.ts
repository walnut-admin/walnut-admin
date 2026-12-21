/**
 * v3-only 真端影像 + 真实错误码证据（capture-only；default 栈 3001/4173）。
 * 真实 backend / 真实 v3 签名 / 真实浏览器：登录 + MFA + 首页重采；40126/40113/40125/40101/40120 自愈；
 * 40099 response-signature（真实签名响应被篡改 / 缺头）、40128 登记失败、40127 真实撤销 banner。
 * 运行：cd apps\e2e; $env:E2E_MEDIA_CAPTURE='1'; node scripts/run.ts --project=media tests/media/round14-media-v3.spec.ts
 * LINK: apps/docs/src/zh-CN/content/errors/evidence.md
 */
import type { Browser, BrowserContext, Page, Response } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { newBrowserContext, uniqueLocalIp } from '../../lib/device-fixtures.ts'
import { findUserIdByUserName, withPg } from '../../lib/pg.ts'
import { authSessionKeyPattern, scanKeys, withRedis } from '../../lib/redis.ts'
import { ServerCacheKey } from '../../lib/server-consts.ts'
import {
  LOGIN_PASSWORD_SELECTOR,
  LOGIN_USERNAME_SELECTOR,
  loginViaUI,
  settlePostLoginCap,
  SIDEBAR_MENU_SELECTOR,
  solveCapWidget,
  verifyMfaIfPresent,
} from '../../lib/ui.ts'
import { E2E_ROOT, readCredentials } from '../../scripts/env.ts'
import { expect, test } from '../fixtures.ts'

const RAW_WEB = path.resolve(
  E2E_ROOT,
  '../../verification-artifacts/2026-12-22-round13/media/raw/web',
)
const V3_DIR = path.resolve(E2E_ROOT, '../../verification-artifacts/2026-12-22-round13/v3-e2e')

interface NetEntry {
  at: string
  method: string
  path: string
  req: {
    signVersion?: string
    sign?: string
    nonce?: string
    timestamp?: string
    acceptVersion?: string
    ticket?: string
  }
  status: number
  res: {
    code?: number
    msg?: string
    reason?: string
    pending?: string
    xResponseSign?: string
  }
  error?: string
}

interface CaptureEvent {
  step: string
  kind: 'screenshot' | 'network' | 'ui-text' | 'note'
  file?: string
  code?: number
  text?: string
  note?: string
}

function flushJson(file: string, data: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
}

function startNetCapture(page: Page): { entries: NetEntry[]; stop: () => void } {
  const entries: NetEntry[] = []
  const handler = (response: Response): void => {
    void (async () => {
      try {
        const url = new URL(response.url())
        if (!url.pathname.startsWith('/api/')) return
        const request = response.request()
        const headers = request.headers()
        const resHeaders = response.headers()
        interface EnvelopeBody {
          code?: unknown
          msg?: unknown
          meta?: unknown
        }
        let body: EnvelopeBody | null = null
        try {
          body = (await response.json()) as EnvelopeBody
        } catch {
          body = null
        }
        const meta = body?.meta
        const reason =
          meta !== null && typeof meta === 'object' && 'reason' in meta
            ? String((meta as { reason?: unknown }).reason ?? '')
            : ''
        const pending =
          meta !== null && typeof meta === 'object' && 'pending' in meta
            ? String((meta as { pending?: unknown }).pending ?? '')
            : ''
        entries.push({
          at: new Date().toISOString(),
          method: request.method(),
          path: url.pathname,
          req: {
            signVersion: headers['x-sign-version'],
            sign: headers['x-sign'],
            nonce: headers['x-nonce'],
            timestamp: headers['x-timestamp'],
            acceptVersion: headers['x-response-sign-version'],
            ticket: headers['x-sign-ticket'],
          },
          status: response.status(),
          res: {
            ...(typeof body?.code === 'number' ? { code: body.code } : {}),
            ...(typeof body?.msg === 'string' ? { msg: body.msg } : {}),
            ...(reason === '' ? {} : { reason }),
            ...(pending === '' ? {} : { pending }),
            ...(resHeaders['x-response-sign'] === undefined
              ? {}
              : { xResponseSign: resHeaders['x-response-sign'] }),
          },
        })
      } catch (error) {
        entries.push({
          at: new Date().toISOString(),
          method: '?',
          path: '?',
          req: {},
          status: 0,
          res: {},
          error: error instanceof Error ? error.message.slice(0, 200) : String(error),
        })
      }
    })()
  }
  page.on('response', handler)
  return { entries, stop: () => page.off('response', handler) }
}

async function waitForNet(
  entries: NetEntry[],
  predicate: (entry: NetEntry) => boolean,
  timeoutMs = 30_000,
): Promise<NetEntry> {
  const started = Date.now()
  for (;;) {
    const hit = entries.find(predicate)
    if (hit !== undefined) return hit
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `[round14-v3] 等待网络事件超时（${timeoutMs}ms）；最近条目：${JSON.stringify(
          entries.slice(-8).map((entry) => ({
            path: entry.path,
            code: entry.res.code,
            reason: entry.res.reason,
            signVersion: entry.req.signVersion,
          })),
        )}`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

function flipSignal(sign: string | undefined): string {
  const match = /^(v3\.[^.]+\.)(.+)$/.exec(sign ?? '')
  if (match === null)
    throw new Error(`[round14-v3] X-Sign 不是 v3 信封：${(sign ?? '').slice(0, 12)}`)
  const sig = match[2] ?? ''
  const first = sig[0] === 'A' ? 'B' : 'A'
  return `${match[1] ?? ''}${first}${sig.slice(1)}`
}

interface V3Session {
  context: BrowserContext
  page: Page
  deviceId: string
  realIp: string
  net: { entries: NetEntry[]; stop: () => void }
}

async function waitBootSignSettled(page: Page): Promise<void> {
  const input = page.locator(LOGIN_USERNAME_SELECTOR).first()
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const failed = page.getByText('应用启动失败').first()
    await Promise.race([
      input.waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {}),
      failed.waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {}),
    ])
    if (await input.isVisible().catch(() => false)) break
    await page.reload()
    await page.waitForTimeout(1500)
    if (attempt === 2) throw new Error('[round14-v3] /auth 启动失败：sign 步骤连续 3 次超时')
  }
  for (let i = 0; i < 14; i += 1) {
    if (
      await page
        .locator('cap-widget')
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await solveCapWidget(page, { timeoutMs: 60_000 })
      await page.waitForTimeout(1500)
      return
    }
    await page.waitForTimeout(500)
    if (i >= 4) return
  }
}

/** 开新设备 + 捕获网络；不登录（供 test 1 分步截图 / 其余用例先装路由再登录） */
async function openV3Device(browser: Browser): Promise<V3Session> {
  const realIp = uniqueLocalIp()
  const context = await newBrowserContext(browser, { realIp })
  const page = await context.newPage()
  const net = startNetCapture(page)
  await page.goto('/auth')
  // 等设备登记完成（localStorage 里出现 d1_ 设备 id）
  await page.waitForFunction(
    () => {
      const keys = Object.keys(window.localStorage)
      return keys.some((key) => key.startsWith('WA__GEO_IP_DEVICE_ID'))
    },
    undefined,
    { timeout: 30_000 },
  )
  await waitBootSignSettled(page)
  const cookie = await context.cookies()
  const deviceCookie = cookie.find((item) => item.name === 'DEVICE_ID')
  const cookieValue = deviceCookie?.value ?? ''
  // cookie 值为 `s%3A<deviceId>.<sig>` 或 `<deviceId>.<sig>`；只取 deviceId 段
  const decoded = decodeURIComponent(cookieValue)
  const rawId = decoded.startsWith('s:') ? decoded.slice(2) : decoded
  const deviceId = rawId.split('.')[0] ?? ''
  if (!/^d1_[0-9a-f]{32}$/.test(deviceId)) {
    throw new Error(`[round14-v3] 无法解析 DEVICE_ID cookie（长度=${cookieValue.length}）`)
  }
  return { context, page, deviceId, realIp, net }
}

async function loginV3(browser: Browser): Promise<V3Session> {
  const session = await openV3Device(browser)
  await loginViaUI(session.page)
  await session.page.waitForTimeout(800)
  return session
}

/** 直接改本设备当前会话记录（server 真实读 Redis）：删 sessionKeys / 设 revoked。 */
async function mutateSessionKeys(
  deviceId: string,
  mutate: (value: Record<string, unknown>) => void,
): Promise<number> {
  const credentials = readCredentials()
  const userId = await withPg((pg) => findUserIdByUserName(pg, credentials.userName))
  return withRedis(async (client) => {
    const keys = await scanKeys(client, authSessionKeyPattern(deviceId))
    let changed = 0
    for (const key of keys) {
      const raw = await client.get(key)
      if (raw === null) continue
      const content = JSON.parse(raw) as { v?: Record<string, unknown> }
      if (content.v === undefined) continue
      if (userId !== null && !key.includes(`:${userId}:`)) continue
      mutate(content.v)
      const ttl = await client.ttl(key)
      if (ttl > 0) await client.set(key, JSON.stringify(content), { EX: ttl })
      else await client.set(key, JSON.stringify(content))
      changed += 1
    }
    return changed
  })
}

async function writeCaptureLog(
  name: string,
  events: CaptureEvent[],
  net: NetEntry[],
): Promise<void> {
  flushJson(path.join(RAW_WEB, name), {
    schema: 'round14-v3-media-capture-v1',
    generatedAt: new Date().toISOString(),
    commit: '452f51b5a',
    events,
    network: net,
  })
}

test.describe('Round14 media v3 · 真实 v3 登录 / 自愈 / 失败', { tag: '@media' }, () => {
  test('v3 登录 + MFA + 首页（真实 UI / 真实 v3 网络）', async ({ browser }) => {
    test.setTimeout(240_000)
    const events: CaptureEvent[] = []
    const credentials = readCredentials()
    const session = await openV3Device(browser)
    const { page, context, net } = session
    try {
      await page.waitForTimeout(800)
      await page.screenshot({ path: path.join(RAW_WEB, 'flows/login-v3/01-login-page.png') })
      events.push({
        step: 'login-page',
        kind: 'screenshot',
        file: 'flows/login-v3/01-login-page.png',
        note: '真实 /auth（v3-only 构建）；网络捕获记录 boot 阶段 v3-pre / 响应签头',
      })

      await page.locator(LOGIN_USERNAME_SELECTOR).first().fill(credentials.userName)
      await page.locator(LOGIN_PASSWORD_SELECTOR).first().fill(credentials.password)
      await page.locator(LOGIN_PASSWORD_SELECTOR).first().press('Enter')
      await settlePostLoginCap(page)

      let mfaVisible = false
      try {
        await page.waitForURL((url) => url.pathname === '/mfa-verified', { timeout: 25_000 })
        mfaVisible = true
      } catch {
        mfaVisible = false
      }
      if (mfaVisible) {
        await page.waitForTimeout(700)
        await page.screenshot({ path: path.join(RAW_WEB, 'flows/login-v3/02-mfa-verified.png') })
        events.push({
          step: 'mfa-verified',
          kind: 'screenshot',
          file: 'flows/login-v3/02-mfa-verified.png',
          note: '真实 /mfa-verified（MFA-pending 阶段：请求用 pk1 v3-pre，响应无响应签）',
        })
        await verifyMfaIfPresent(page, credentials.totpSecret)
      }

      await page.waitForURL((url) => url.pathname !== '/auth' && url.pathname !== '/mfa-verified', {
        timeout: 45_000,
      })
      await page
        .locator(SIDEBAR_MENU_SELECTOR)
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await page.waitForTimeout(1000)
      await page.screenshot({ path: path.join(RAW_WEB, 'flows/login-v3/03-home-after-login.png') })
      events.push({
        step: 'home-after-login',
        kind: 'screenshot',
        file: 'flows/login-v3/03-home-after-login.png',
        note: '真实 TOTP 通过 → 会话 key 登记后 sk1 v3 请求 → 首页',
      })

      // 等首轮 sk1 请求/响应签落定
      await waitForNet(
        net.entries,
        (entry) =>
          entry.path.endsWith('/system/user/lock/read') && entry.res.xResponseSign !== undefined,
        20_000,
      ).catch(() => {})

      const api = net.entries.filter((entry) => entry.error === undefined && entry.method !== '?')
      const signed = api.filter((entry) => entry.req.signVersion === '3')
      const pk1 = signed.filter((entry) => (entry.req.sign ?? '').includes('pk1-'))
      const sk1 = signed.filter((entry) => (entry.req.sign ?? '').includes('sk1-'))
      const responseSigned = api.filter((entry) => entry.res.xResponseSign !== undefined)
      const acceptV3 = api.filter((entry) => entry.req.acceptVersion === '3')
      const signedWithoutAccept = signed.filter((entry) => entry.req.acceptVersion !== '3')
      const non20000 = api.filter(
        (entry) => entry.res.code !== undefined && entry.res.code !== 20000,
      )
      // 登录/MFA 链路的预期负码：40115（MFA 未验证 → /mfa-verified）、40116（CAP 需交互 → 解后重放）
      const expectedFlowCodes = [40115, 40116]
      const unexpectedNon20000 = non20000.filter(
        (entry) => !expectedFlowCodes.includes(entry.res.code ?? 0),
      )
      // 说明：/api/<appId>/envelope/ 是 vendor 监控 SDK 的 beacon（无签名/无 accept 头），
      // 不属于 v3 请求层；这里只对「带 X-Sign-Version 的真实业务请求」做严格断言。
      const summary = {
        apiRequests: api.length,
        signedV3: signed.length,
        signedV3Pre: pk1.length,
        signedV3Session: sk1.length,
        acceptVersion3: acceptV3.length,
        signedWithoutAcceptVersion3: signedWithoutAccept.length,
        responseSignedV3: responseSigned.length,
        nonV3SignVersions: api.filter(
          (entry) => entry.req.signVersion !== undefined && entry.req.signVersion !== '3',
        ).length,
        v2Envelopes: api.filter((entry) => (entry.req.sign ?? '').startsWith('v2.')).length,
        non20000: non20000.map((entry) => ({
          path: entry.path,
          code: entry.res.code,
          reason: entry.res.reason,
        })),
        unexpectedNon20000: unexpectedNon20000.map((entry) => ({
          path: entry.path,
          code: entry.res.code,
        })),
      }
      events.push({ step: 'v3-network-summary', kind: 'network', note: JSON.stringify(summary) })
      console.log(`[round14-v3-login] ${JSON.stringify(summary)}`)
      writeCaptureLog('capture-log-v3-login.json', events, net.entries)

      expect(mfaVisible, '真实 UI 登录应经过 /mfa-verified').toBe(true)
      expect(summary.signedV3Pre, '应观察到 pk1 v3-pre 请求').toBeGreaterThan(0)
      expect(summary.signedV3Session, '应观察到 sk1 v3 请求').toBeGreaterThan(0)
      expect(
        summary.signedWithoutAcceptVersion3,
        'v3 签名请求都应带 X-Response-Sign-Version: 3',
      ).toBe(0)
      expect(summary.nonV3SignVersions, '不应有非 3 的 X-Sign-Version').toBe(0)
      expect(summary.v2Envelopes, '不应有 v2 信封').toBe(0)
      expect(summary.responseSignedV3, '应有真实 v3 响应签（lock/read 白名单）').toBeGreaterThan(0)
      expect(
        summary.unexpectedNon20000,
        '登录/MFA 全链除 40115/40116 外不应有非 20000 业务码',
      ).toEqual([])
      expect(
        non20000.some((entry) => entry.res.code === 40115),
        '应观察到 MFA 守卫 40115（真实）',
      ).toBe(true)
      expect(
        non20000.some((entry) => entry.res.code === 40116),
        '应观察到 CAP 交互 40116（真实）',
      ).toBe(true)
    } finally {
      net.stop()
      await context.close()
    }
  })

  test('v3 自愈链：40126 重签 / 40113 重签 / 40125 会话 key 补齐（真实触发）', async ({
    browser,
  }) => {
    test.setTimeout(300_000)
    const events: CaptureEvent[] = []
    const session = await loginV3(browser)
    const { page, context, deviceId, net } = session
    try {
      const listMatch = (url: URL) => url.pathname.endsWith('/api/system/user/list')
      let tamper: 'signature' | 'timestamp' | 'bad-at' | null = null
      await context.route(listMatch, async (route) => {
        const headers: Record<string, string> = {
          ...route.request().headers(),
          'x-forwarded-for': session.realIp,
        }
        if (tamper === 'signature') {
          tamper = null
          headers['x-sign'] = flipSignal(headers['x-sign'])
        } else if (tamper === 'timestamp') {
          tamper = null
          headers['x-timestamp'] = String(Date.now() - 20 * 60 * 1000)
        } else if (tamper === 'bad-at') {
          tamper = null
          headers.authorization = 'Bearer invalid.tampered.token'
        }
        await route.continue({ headers })
      })

      // A. 40126：篡改 X-Sign 签名 → 服务端 40126 signature_invalid → 客户端 resign 一次 → 20000
      tamper = 'signature'
      await page.goto('/system/user')
      const hit40126 = await waitForNet(
        net.entries,
        (entry) =>
          entry.path.endsWith('/system/user/list') &&
          entry.res.code === 40126 &&
          entry.res.reason === 'signature_invalid',
        30_000,
      )
      const healed40126 = await waitForNet(
        net.entries,
        (entry) =>
          entry.path.endsWith('/system/user/list') &&
          entry.res.code === 20000 &&
          entry.at >= hit40126.at && // 同一秒串行比较：用数组顺序更可靠（下方断言）
          net.entries.indexOf(entry) > net.entries.indexOf(hit40126),
        40_000,
      )
      events.push({
        step: '40126-resign',
        kind: 'network',
        code: 40126,
        note: `真实触发：首次列表请求 X-Sign 被篡改 → 40126 signature_invalid (meta.reason) → 客户端 resign 重签一次 → 同端点 20000。tampered 请求 signVersion=${hit40126.req.signVersion}，重试 nonce 变化=${hit40126.req.nonce !== healed40126.req.nonce}`,
      })
      console.log(
        `[round14-v3-heal] 40126 → 20000 ok nonceChanged=${hit40126.req.nonce !== healed40126.req.nonce}`,
      )

      // B. 40113：篡改 X-Timestamp 到 20 分钟前 → 服务端 40113（越窗）→ 客户端 sign 重放（不失效材料）→ 20000
      await page.goto('/')
      await page.waitForTimeout(600)
      tamper = 'timestamp'
      await page.goto('/system/user')
      const hit40113 = await waitForNet(
        net.entries,
        (entry) => entry.path.endsWith('/system/user/list') && entry.res.code === 40113,
        30_000,
      )
      const healed40113 = await waitForNet(
        net.entries,
        (entry) =>
          entry.path.endsWith('/system/user/list') &&
          entry.res.code === 20000 &&
          net.entries.indexOf(entry) > net.entries.indexOf(hit40113),
        40_000,
      )
      events.push({
        step: '40113-resign',
        kind: 'network',
        code: 40113,
        note: `真实触发：首次列表请求 X-Timestamp 改到 20 分钟前（签名仍为旧 ts）→ 40113 越窗 → 客户端 sign 重放一次 → 20000。重试 nonce 变化=${hit40113.req.nonce !== healed40113.req.nonce}`,
      })
      console.log(
        `[round14-v3-heal] 40113 → 20000 ok nonceChanged=${hit40113.req.nonce !== healed40113.req.nonce}`,
      )

      await page.waitForTimeout(500)
      await page.screenshot({
        path: path.join(RAW_WEB, 'flows/login-v3/04-healed-system-user.png'),
      })
      events.push({
        step: 'healed-system-user',
        kind: 'screenshot',
        file: 'flows/login-v3/04-healed-system-user.png',
        note: '40126/40113 真实自愈后页面仍正常（无弹窗/无登出）；40101 / 40120 由 probe-v3-errors.json 真触发并经 refresh 自愈',
      })

      // F. 40125 no_session_key（服务端会话 key 丢失、客户端本地仍 active）：真实触发 → 观察是否自愈。
      //    实测：sessionKeyHeal.ensure() 命中本地 active 记录 → 不发起 challenge/register → 重放仍 40125
      //    → 预算耗尽 → 通知并抛错；未自动恢复（F-V3-1）。
      const changed = await mutateSessionKeys(deviceId, (value) => {
        delete value.sessionKeys
      })
      events.push({
        step: '40125-state-prepared',
        kind: 'note',
        note: `受控服务端状态：删除本设备当前会话记录的 sessionKeys（保留会话，Redis 键=${changed} 个）；非伪造响应。`,
      })
      expect(changed, '应找到并修改本设备的当前会话记录').toBeGreaterThan(0)
      await page.goto('/system/user')
      const hit40125 = await waitForNet(
        net.entries,
        (entry) => entry.res.code === 40125 && entry.res.reason === 'no_session_key',
        35_000,
      )
      await page.waitForTimeout(3000)
      const after40125 = net.entries.slice(net.entries.indexOf(hit40125) + 1)
      const registerAfter40125 = after40125.filter((entry) =>
        entry.path.endsWith('/auth/session-key/register'),
      )
      const statusAfter40125 = after40125.filter((entry) =>
        entry.path.endsWith('/auth/session-key/status'),
      )
      const total40125 = net.entries.filter((entry) => entry.res.code === 40125).length
      let toast40125 = ''
      try {
        const toast = page.locator('.w-message').first()
        await toast.waitFor({ state: 'visible', timeout: 10_000 })
        toast40125 = ((await toast.textContent()) ?? '').replace(/\s+/g, ' ').trim()
        await page.screenshot({
          path: path.join(RAW_WEB, 'errors/40125-no-session-key-not-healed.png'),
        })
        events.push({
          step: '40125-no-session-key-divergence',
          kind: 'ui-text',
          code: 40125,
          text: toast40125,
          note: `真实触发 40125 no_session_key 共 ${total40125} 次 → 客户端 sessionKeyHeal 未发起 status/register（status=${statusAfter40125.length}，register=${registerAfter40125.length}）→ 未自动恢复（F-V3-1）。`,
        })
      } catch (error) {
        events.push({
          step: '40125-no-session-key-divergence',
          kind: 'network',
          code: 40125,
          note: `真实触发 40125 no_session_key 共 ${total40125} 次；未捕获 .w-message：${error instanceof Error ? error.message.slice(0, 160) : String(error)}；statusAfter=${statusAfter40125.length} registerAfter=${registerAfter40125.length}`,
        })
      }
      console.log(
        `[round14-v3-heal] 40125 no_session_key divergence: total=${total40125} statusAfter=${statusAfter40125.length} registerAfter=${registerAfter40125.length} toast=${JSON.stringify(toast40125)}`,
      )
      events.push({
        step: '40125-finding-F-V3-1',
        kind: 'note',
        note: 'F-V3-1（自愈缺口）：sessionKeyHeal.ensure() 直接复用本地 active key（manager.ensureRegistered 本地命中即返回、不查 status）→ 服务端 sessionKeys 缺失时 40125 不会触发重新登记，重放再次 40125 后耗尽；建议 ensure 前 reconcile/status（none → 丢弃本地 key 重新 register）。产品未改，已建 task。',
      })

      writeCaptureLog('capture-log-v3-heal.json', events, net.entries)
      expect(hit40126.res.reason).toBe('signature_invalid')
      expect(
        registerAfter40125,
        '40125 no_session_key 分歧场景未触发重新登记（F-V3-1 证据；修好后此断言应改为有 register）',
      ).toHaveLength(0)
    } finally {
      session.net.stop()
      await context.close()
    }
  })

  test('v3 客户端失败面：40099 响应签篡改/缺头（真实响应）、40128 真实登记失败、40127 真实撤销 banner', async ({
    browser,
  }) => {
    test.setTimeout(360_000)
    const events: CaptureEvent[] = []
    const session = await loginV3(browser)
    const { page, context, deviceId, net } = session
    try {
      // 先让首轮 sk1 登记 + 响应签请求发生
      await page.goto('/system/user')
      await page.waitForTimeout(1500)

      // A. 40099 response-signature：真实 /system/user/lock/read 响应（带 v3 响应签）被篡改 body → 客户端验签失败 → toast。
      const lockMatch = (url: URL) => url.pathname.endsWith('/api/system/user/lock/read')
      let tamperMode: 'body' | 'missing-header' | null = 'body'
      await context.route(lockMatch, async (route) => {
        if (tamperMode === null) {
          await route.continue({
            headers: { ...route.request().headers(), 'x-forwarded-for': session.realIp },
          })
          return
        }
        const real = await route.fetch()
        const headers: Record<string, string> = { ...real.headers() }
        delete headers['content-length']
        delete headers['content-encoding']
        const text = await real.text()
        if (tamperMode === 'body') {
          const parsed = JSON.parse(text) as { data?: Record<string, unknown>; code?: number }
          parsed.data = { ...(parsed.data ?? {}), tampered: 'round14-v3' }
          await route.fulfill({ status: real.status(), headers, body: JSON.stringify(parsed) })
        } else {
          delete headers['x-response-sign']
          await route.fulfill({ status: real.status(), headers, body: text })
        }
      })

      tamperMode = 'body'
      await page.reload()
      const toastBody = page.locator('.w-message').first()
      let bodyToast = ''
      try {
        await toastBody.waitFor({ state: 'visible', timeout: 20_000 })
        bodyToast = ((await toastBody.textContent()) ?? '').replace(/\s+/g, ' ').trim()
        await page.waitForTimeout(500)
        await page.screenshot({
          path: path.join(RAW_WEB, 'errors/40099-response-signature-tampered.png'),
        })
        events.push({
          step: '40099-response-signature-tampered',
          kind: 'ui-text',
          code: 40099,
          text: bodyToast,
          note: '真实 v3 响应（/system/user/lock/read 20000 带 X-Response-Sign v3）在传输中被改 body（保留原签名）→ 客户端验签失败 → 40099 stage=response-signature → Web toast。',
        })
      } catch (error) {
        events.push({
          step: '40099-response-signature-tampered-NO-TOAST',
          kind: 'note',
          code: 40099,
          note: `未捕获到 .w-message toast：${error instanceof Error ? error.message.slice(0, 200) : String(error)}`,
        })
      }
      console.log(`[round14-v3-fail] 40099 tampered toast=${JSON.stringify(bodyToast)}`)

      // B. 40099 缺响应签头（真实响应去掉 X-Response-Sign）→ 强制层 missing → 40099 fail-closed。
      await page.goto('/')
      await page.waitForTimeout(800)
      tamperMode = 'missing-header'
      await page.reload()
      let missingToast = ''
      try {
        await page.locator('.w-message').first().waitFor({ state: 'visible', timeout: 20_000 })
        missingToast = ((await page.locator('.w-message').first().textContent()) ?? '')
          .replace(/\s+/g, ' ')
          .trim()
        await page.waitForTimeout(500)
        await page.screenshot({
          path: path.join(RAW_WEB, 'errors/40099-response-signature-missing.png'),
        })
        events.push({
          step: '40099-response-signature-missing',
          kind: 'ui-text',
          code: 40099,
          text: missingToast,
          note: '真实 v3 响应去掉 X-Response-Sign 头（保留 body）→ 会话白名单强制层 missing → 40099 stage=response-signature → Web toast。',
        })
      } catch (error) {
        events.push({
          step: '40099-response-signature-missing-NO-TOAST',
          kind: 'note',
          code: 40099,
          note: `未捕获到 .w-message toast：${error instanceof Error ? error.message.slice(0, 200) : String(error)}`,
        })
      }
      console.log(`[round14-v3-fail] 40099 missing toast=${JSON.stringify(missingToast)}`)
      tamperMode = null
      await context.unroute(lockMatch)

      // C. 40128 浏览器侧真实触发不可达（F-V3-1）：40125 no_session_key 时 ensure 复用本地 active key、
      //    不发起 challenge/register → 没有可篡改 PoP 的 register 请求。真实 40128 由 probe 的
      //    pop_invalid / challenge_invalid 覆盖；既有 toast 图仍为 injected-response；不伪造。
      events.push({
        step: '40128-real-register-not-reached',
        kind: 'note',
        code: 40128,
        note: '真实 UI 路径未触发 40128：40125 no_session_key 后客户端未发起 register（F-V3-1，见 capture-log-v3-heal.json）→ 无 register 请求可篡改；真实 40128 见 probe-v3-errors.json（pop_invalid / challenge_invalid），既有 toast 图仍为 injected-response。',
      })
      console.log('[round14-v3-fail] 40128 real UI path not reached (F-V3-1); probe covers 40128')
      await page.waitForTimeout(300)

      // D. 40127 真实撤销：把会话 sessionKeys.state 置 revoked → 下一次请求 → 40127 key_state_revoked → 终态 → /auth banner。
      const revoked = await mutateSessionKeys(deviceId, (value) => {
        value.sessionKeys = { state: 'revoked', activeKid: '', registeredAt: 0, keys: [] }
      })
      events.push({
        step: '40127-state-prepared',
        kind: 'note',
        note: `受控服务端状态：将本设备当前会话 sessionKeys.state 置 revoked（Redis 键=${revoked} 个，保留会话记录）；下一次请求由真实 SignGuard 返回 40127。`,
      })
      await page.goto('/system/user').catch(() => {})
      const hit40127 = await waitForNet(
        net.entries,
        (entry) => entry.res.code === 40127 && entry.res.reason === 'key_state_revoked',
        30_000,
      ).catch(() => null)
      let bannerText = ''
      let landedAuth = false
      try {
        await page.waitForURL((url) => url.pathname === '/auth', { timeout: 30_000 })
        landedAuth = true
        const notice = page.getByTestId('login-notice')
        await notice.waitFor({ state: 'visible', timeout: 20_000 })
        bannerText = ((await notice.textContent()) ?? '').replace(/\s+/g, ' ').trim()
        await page.waitForTimeout(500)
        await page.screenshot({
          path: path.join(RAW_WEB, 'errors/40127-key-state-revoked-real.png'),
        })
        events.push({
          step: '40127-real-revoked-banner',
          kind: 'ui-text',
          code: 40127,
          text: bannerText,
          note: `真实触发：sessionKeys.state=revoked → 下次请求 40127 key_state_revoked → 客户端终态清态 → /auth login-notice banner；命中=${hit40127?.res.code ?? '未观察到'}。`,
        })
      } catch (error) {
        events.push({
          step: '40127-real-revoked-banner-FAILED',
          kind: 'note',
          code: 40127,
          note: `真实 40127 流程未落到 /auth banner：url=${page.url()} hit=${JSON.stringify(hit40127?.res)} err=${error instanceof Error ? error.message.slice(0, 200) : String(error)}`,
        })
      }
      console.log(
        `[round14-v3-fail] 40127 hit=${JSON.stringify(hit40127?.res)} landedAuth=${landedAuth} banner=${JSON.stringify(bannerText)}`,
      )

      writeCaptureLog('capture-log-v3-failures.json', events, net.entries)
      expect(landedAuth, '真实 40127 应回到 /auth').toBe(true)
      expect(
        bannerText,
        '真实 40127 应显示 login-notice banner（含「会话签名密钥已失效」）',
      ).toContain('会话签名密钥已失效')
    } finally {
      session.net.stop()
      await context.close()
    }
  })

  test('v3-pre 40125 preauth_key_required 自愈：删设备 pk1 → reload → 40125 → 重新登记 pk1 → 重放 20000', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const events: CaptureEvent[] = []
    const session = await openV3Device(browser)
    const { page, context, deviceId, net } = session
    try {
      const preauthKey = `${ServerCacheKey.PREFIX}_${ServerCacheKey.SECURITY_SIGN_PREAUTH_KEY}:${deviceId}`
      const deleted = await withRedis(async (client) => client.del(preauthKey))
      events.push({
        step: 'preauth-key-deleted',
        kind: 'note',
        note: `受控服务端状态：删除设备 pk1 缓存键（${ServerCacheKey.PREFIX}_${ServerCacheKey.SECURITY_SIGN_PREAUTH_KEY}:<deviceId>，del=${deleted}）；保留设备 cookie；下一次 v3-pre 请求由真实 SignGuard 返回 40125。`,
      })
      expect(deleted, '应删除设备 pre-auth key 缓存').toBeGreaterThan(0)
      // 公开 / 匿名读端点是 sign-free 的（locale/设置/能力），只有登录这种需要 v3-pre 的请求才会命中。
      const credentials = readCredentials()
      await page.locator(LOGIN_USERNAME_SELECTOR).first().fill(credentials.userName)
      await page.locator(LOGIN_PASSWORD_SELECTOR).first().fill(credentials.password)
      await page.locator(LOGIN_PASSWORD_SELECTOR).first().press('Enter')
      await settlePostLoginCap(page)
      const hit40125 = await waitForNet(
        net.entries,
        (entry) => entry.res.code === 40125 && entry.res.reason === 'preauth_key_required',
        35_000,
      )
      await waitForNet(
        net.entries,
        (entry) =>
          entry.path.endsWith('/security/sign/initial') &&
          entry.res.code === 20000 &&
          net.entries.indexOf(entry) > net.entries.indexOf(hit40125),
        30_000,
      )
      const replay20000 = await waitForNet(
        net.entries,
        (entry) =>
          entry.path.endsWith('/auth/opaque/login/start') &&
          entry.res.code === 20000 &&
          net.entries.indexOf(entry) > net.entries.indexOf(hit40125),
        35_000,
      )
      events.push({
        step: '40125-preauth-key-heal',
        kind: 'network',
        code: 40125,
        note: `真实触发：删设备 pk1 后提交登录 → /auth/opaque/login/start 先 40125 preauth_key_required → sessionKeyHeal.ensure() 走 ensurePreAuthKeyRegistered（/security/sign/initial 20000）→ 新 pk1 重签重放登录 20000（${replay20000.path}）。`,
      })
      const mfaVisible = await verifyMfaIfPresent(page, credentials.totpSecret)
      await page.waitForURL((url) => url.pathname !== '/auth' && url.pathname !== '/mfa-verified', {
        timeout: 45_000,
      })
      await page
        .locator(SIDEBAR_MENU_SELECTOR)
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await page.waitForTimeout(600)
      await page.screenshot({ path: path.join(RAW_WEB, 'flows/login-v3/05-preauth-key-heal.png') })
      events.push({
        step: 'preauth-key-heal-page',
        kind: 'screenshot',
        file: 'flows/login-v3/05-preauth-key-heal.png',
        note: 'v3-pre 40125 preauth_key_required 自愈后继续登录（TOTP → 首页），链路正常',
      })
      console.log(
        '[round14-v3-preauth] 40125 preauth_key_required → sign/initial → login replay 20000 → home ok',
      )
      writeCaptureLog('capture-log-v3-preauth-heal.json', events, net.entries)
      expect(hit40125.res.reason).toBe('preauth_key_required')
      expect(mfaVisible, '自愈后应继续到 /mfa-verified').toBe(true)
    } finally {
      net.stop()
      await context.close()
    }
  })
})

test.afterAll(() => {
  // 确保目录存在（空跑时不写文件也无妨）
  mkdirSync(V3_DIR, { recursive: true })
})
