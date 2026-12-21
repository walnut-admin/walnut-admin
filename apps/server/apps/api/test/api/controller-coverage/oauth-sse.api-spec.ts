import type { NestExpressApplication } from '@nestjs/platform-express'
import { randomUUID } from 'node:crypto'
import * as http from 'node:http'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { AppTechSseService } from '@walnut-server/sse'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { WalnutAdminSseEvents } from '@walnut/contract/sse'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, WalnutApiClient } from '../helpers/api-client'
import { createApiApp } from '../helpers/create-api-app'
import { WALNUT_TEST_USER_AGENT } from '../helpers/sign-handshake'

/**
 * controller coverage：`GET /auth/oauth/{github,gitee}/sse/{fp}` 的真实 HTTP SSE 流。
 * 真实 App + 真实 Node HTTP 连接 + 真实 `AppTechSseService` 频道（不 mock controller/service）：
 * 断言 `text/event-stream` 帧、频道由服务端签名 DEVICE_ID cookie 推导、断开后释放；另覆盖
 * 缺 cookie→40605、`clientType=miniapp`→40122、非法端→40099、admin-desktop→允许。
 */
const SSE_PROVIDERS = [
  {
    provider: 'github',
    event: WalnutAdminSseEvents.OAUTH_GITHUB,
    ssePathPrefix: '/auth/oauth/github/sse/fp-',
    channel: (deviceId: string) => `oauth/github/device/${deviceId}`,
  },
  {
    provider: 'gitee',
    event: WalnutAdminSseEvents.OAUTH_GITEE,
    ssePathPrefix: '/auth/oauth/gitee/sse/fp-',
    channel: (deviceId: string) => `oauth/gitee/device/${deviceId}`,
  },
] as const

interface DeliveredFrame {
  success: boolean
  message: string
  data: { event: string; accessToken: string; sessionKey: string }
}

interface SseDeliveryResult {
  status: number
  contentType: string
  frame: DeliveredFrame
}

/** 轮询等待：SSE 的响应头要等第一帧 `commitHeaders()` 才写，因此用服务端真实推送做同步点。 */
async function waitUntil(predicate: () => boolean, timeoutMs = 3_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return predicate()
}

describe('Round12 controller coverage：OAuth SSE（真实 HTTP 流 + 频道绑定 + 拒绝路径）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  let sseService: AppTechSseService
  let port = 0
  let cookieHeader = ''

  const seed8 = randomUUID().slice(0, 8)

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    sseService = app.get(AppTechSseService)

    // 真实监听端口：SSE 响应永不自然结束，supertest 会等 response end，因此用 Node http 客户端手动收帧/断开。
    await app.listen(0, '127.0.0.1')
    const address = app.getHttpServer().address()
    if (address === null || typeof address === 'string') {
      throw new Error('[controller-coverage/oauth-sse] app.listen(0) did not expose a TCP port')
    }
    port = address.port

    // 真实握手拿到的全部 cookie（DEVICE_ID / CAPJS_TOKEN / RT_JTI / SIGN_TICKET，dev 前缀 __Host-）。
    cookieHeader = Object.values(WalnutAdminConstCookieKeys)
      .map((name) => {
        const value = api.getCookie(name)
        return value === undefined ? null : `${name}=${value}`
      })
      .filter((pair): pair is string => pair !== null)
      .join('; ')

    expect(cookieHeader).toContain(`${WalnutAdminConstCookieKeys.DEVICE_ID}=`)
  })

  afterAll(async () => {
    if (api !== undefined) {
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(seed8, api.deviceId)
    }
    await app.close()
  })

  /**
   * 打开真实 SSE 连接并等待第一帧。`sendToClient` 在 Subject 订阅完成前就会返回 true（handler 同步
   * createClient，Nest 稍后才订阅 observable），所以 25ms 轮询重发直到收到帧；收到同一 payload 即成功。
   */
  async function subscribeAndReceive(
    provider: (typeof SSE_PROVIDERS)[number],
    payload: DeliveredFrame,
    query = '',
  ): Promise<SseDeliveryResult> {
    const channelKey = provider.channel(api.deviceId)
    const path = api.apiPath(`${provider.ssePathPrefix}${seed8}${query}`)

    return new Promise<SseDeliveryResult>((resolve, reject) => {
      let settled = false
      let sent = 0
      let emitted = 0
      let lastSendError = ''
      let poll: NodeJS.Timeout | undefined
      let timer: NodeJS.Timeout | undefined
      let req: http.ClientRequest | undefined

      const finish = (error?: unknown, result?: SseDeliveryResult) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        if (poll !== undefined) clearInterval(poll)
        req?.destroy()
        if (error !== undefined) reject(error)
        else resolve(result!)
      }

      timer = setTimeout(() => {
        finish(
          new Error(
            `[controller-coverage/oauth-sse] ${provider.provider} timed out: sent=${sent} emitted=${emitted} error=${lastSendError}`,
          ),
        )
      }, 20_000)

      req = http.get(
        {
          host: '127.0.0.1',
          port,
          path,
          headers: {
            'user-agent': WALNUT_TEST_USER_AGENT,
            'x-fingerprint': randomUUID(),
            Cookie: cookieHeader,
          },
        },
        (res) => {
          res.setEncoding('utf8')
          let buffer = ''
          res.on('data', (chunk: string) => {
            buffer += chunk
            const match = /(?:^|\n)data: (.+)\n/.exec(buffer)
            if (match !== null && match[1] !== undefined) {
              try {
                finish(undefined, {
                  status: res.statusCode ?? 0,
                  contentType: String(res.headers['content-type'] ?? ''),
                  frame: JSON.parse(match[1]) as DeliveredFrame,
                })
              } catch (error) {
                finish(error)
              }
            }
          })
          res.on('error', (error) => finish(error))
          res.on('end', () => {
            finish(
              new Error(
                `[controller-coverage/oauth-sse] ${provider.provider} stream ended without a data frame (buffer=${JSON.stringify(buffer)})`,
              ),
            )
          })
        },
      )

      req.on('error', (error) => finish(error))

      poll = setInterval(() => {
        if (settled) return
        try {
          const delivered = sseService.sendToClient(channelKey, payload)
          sent += 1
          if (delivered) emitted += 1
        } catch (error) {
          lastSendError = error instanceof Error ? error.message : String(error)
        }
      }, 25)
    })
  }

  for (const provider of SSE_PROVIDERS) {
    it(`${provider.provider}：订阅真实 SSE 流 → 收到 data 帧（event=${provider.event}）；断开后频道释放`, async () => {
      const payload: DeliveredFrame = {
        success: true,
        message: 'success',
        data: {
          event: provider.event,
          accessToken: `at-${provider.provider}-${seed8}`,
          sessionKey: `sk-${provider.provider}-${seed8}`,
        },
      }

      // 另一个 provider 的频道此时无人订阅（频道键按 provider + 服务端 deviceId 隔离）。
      const otherProvider = SSE_PROVIDERS.find((item) => item.provider !== provider.provider)!
      expect(sseService.sendToClient(otherProvider.channel(api.deviceId), payload)).toBe(false)

      const result = await subscribeAndReceive(provider, payload)

      expect(result.status).toBe(200)
      expect(result.contentType).toContain('text/event-stream')
      expect(result.frame).toEqual(payload)
      expect(result.frame.data.event).toBe(provider.event)

      // 断开后服务端 res.on('close') → client.close() → refs 0 → 频道被移除：再推返回 false。
      const released = await waitUntil(
        () => sseService.sendToClient(provider.channel(api.deviceId), payload) === false,
      )
      expect(released, 'channel must be released after the SSE client disconnects').toBe(true)
    })
  }

  it('缺 DEVICE_ID cookie → 40605（DeviceGuard 先拒绝，不会建立 SSE 流；fp URL 段不能替代 cookie）', async () => {
    const deviceCookieName = WalnutAdminConstCookieKeys.DEVICE_ID
    const saved = api.getCookie(deviceCookieName)
    expect(saved, 'handshake must yield a signed DEVICE_ID cookie').toBeDefined()

    try {
      api.dropCookie(deviceCookieName)
      for (const provider of SSE_PROVIDERS) {
        const res = await api.unsigned('GET', api.apiPath(`${provider.ssePathPrefix}${seed8}`))
        expect(bodyOf(res).code, `${provider.provider} sse without DEVICE_ID`).toBe(
          WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED,
        )
      }
    } finally {
      api.setCookie(deviceCookieName, saved!)
    }
  })

  it('SSE 端点端白名单：clientType=miniapp → 40122（admin-web/admin-desktop only），非法 clientType → 40099', async () => {
    for (const provider of SSE_PROVIDERS) {
      const miniappRes = await api.unsigned(
        'GET',
        api.apiPath(`${provider.ssePathPrefix}${seed8}?clientType=miniapp`),
      )
      expect(bodyOf(miniappRes).code, `${provider.provider} sse miniapp`).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED,
      )

      const invalidRes = await api.unsigned(
        'GET',
        api.apiPath(`${provider.ssePathPrefix}${seed8}?clientType=smart-fridge`),
      )
      expect(bodyOf(invalidRes).code, `${provider.provider} sse invalid clientType`).toBe(
        WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR,
      )
    }
  })

  it('声明 clientType=admin-desktop（端白名单内）仍能订阅并收到帧', async () => {
    const provider = SSE_PROVIDERS[0]
    const payload: DeliveredFrame = {
      success: true,
      message: 'success',
      data: { event: provider.event, accessToken: 'at-desktop', sessionKey: 'sk-desktop' },
    }

    const result = await subscribeAndReceive(provider, payload, '?clientType=admin-desktop')
    expect(result.status).toBe(200)
    expect(result.contentType).toContain('text/event-stream')
    expect(result.frame).toEqual(payload)
    expect(
      await waitUntil(
        () => sseService.sendToClient(provider.channel(api.deviceId), payload) === false,
      ),
    ).toBe(true)
  })
})
