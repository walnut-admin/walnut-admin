import type { IncomingHttpHeaders, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { LocalApiOptions } from './local-api'
import { Buffer } from 'node:buffer'
import { createServer, request as httpRequest } from 'node:http'
import {
  DESKTOP_LOCAL_PROTOCOL,
  WalnutAdminDesktopLocalClient,
  WalnutAdminDesktopLocalPaths,
} from '@walnut/contract/desktop'
import { describe, expect, it } from 'vitest'
import {
  createLocalApiHandler,
  DEFAULT_LOCAL_API_ALLOWED_ORIGINS,
  isLocalApiPathname,
  LOCAL_API_MAX_PENDING_INTENTS,
  LocalIntentQueue,
  localIntentQueue,
  resolveLocalApiAllowedOrigins,
} from './local-api'

/**
 * 本地发现面单测：起一个真实的 `node:http` 服务（不是 mock req/res），
 * 覆盖 ADR 0042 Decision 2 / 3 的 Host / Origin / OPTIONS / JSON / body 上限 / 限流矩阵。
 *
 * 断言到「响应头 + 状态码 + 响应体」三件：CORS 头是浏览器唯一能看到的东西，
 * 每次改动都要能在这里看出「未知 Origin 不回 ACAO」没有被顺手放开。
 */

const ALLOWED_ORIGIN = 'https://www.walnut-admin.com'
const OTHER_ORIGIN = 'https://evil.example'

interface CapturedResponse {
  status: number
  headers: IncomingHttpHeaders
  body: string
}

interface RequestOptions {
  method?: string
  path?: string
  headers?: Record<string, string>
  body?: string
}

async function requestJson(port: number, options: RequestOptions = {}): Promise<CapturedResponse> {
  const method = options.method ?? 'GET'
  const path = options.path ?? WalnutAdminDesktopLocalPaths.HELLO

  return new Promise<CapturedResponse>((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: { ...options.headers },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', rejectPromise)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

async function withApi(
  options: Partial<Omit<LocalApiOptions, 'getPort'>>,
  run: (context: { port: number; instanceId: string }) => Promise<void>,
): Promise<void> {
  let port = 0
  const handler = createLocalApiHandler({ getPort: () => port, ...options })
  const server = createServer((req, res) => {
    if (!handler.handle(req, res)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
    }
  })

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectPromise)
      resolvePromise()
    })
  })
  port = (server.address() as AddressInfo).port

  try {
    await run({ port, instanceId: handler.instanceId })
  } finally {
    await closeServer(server)
  }
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolvePromise) => {
    server.close(() => resolvePromise())
    server.closeAllConnections()
  })
}

function helloHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { origin: ALLOWED_ORIGIN, ...extra }
}

function intentHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    origin: ALLOWED_ORIGIN,
    'content-type': 'application/json',
    [WalnutAdminDesktopLocalClient.HEADER]: WalnutAdminDesktopLocalClient.VALUE,
    ...extra,
  }
}

const VALID_INTENT = {
  intentId: 'intent_Abc-123',
  challenge: 'challenge_xyz-789',
}

describe('本地发现面：hello / health 形状', () => {
  it('hello 只返回 protocol / instanceId / ts，且 instanceId 稳定', async () => {
    await withApi({ now: () => 1_234 }, async ({ port, instanceId }) => {
      const first = await requestJson(port, { headers: helloHeaders() })
      const second = await requestJson(port, { headers: helloHeaders() })

      expect(first.status).toBe(200)
      expect(first.headers['content-type']).toBe('application/json; charset=utf-8')
      expect(first.headers['cache-control']).toBe('no-store')
      expect(first.headers['x-content-type-options']).toBe('nosniff')
      expect(JSON.parse(first.body)).toEqual({
        protocol: DESKTOP_LOCAL_PROTOCOL,
        instanceId,
        ts: 1_234,
      })
      expect(JSON.parse(second.body)).toEqual(JSON.parse(first.body))
    })
  })

  it('health 只回 { ok: true }', async () => {
    await withApi({}, async ({ port }) => {
      const response = await requestJson(port, {
        path: WalnutAdminDesktopLocalPaths.HEALTH,
        headers: helloHeaders(),
      })
      expect(response.status).toBe(200)
      expect(JSON.parse(response.body)).toEqual({ ok: true })
    })
  })

  it('hello / health 只允许 GET（其他方法 405 + allow）', async () => {
    await withApi({}, async ({ port }) => {
      for (const path of [
        WalnutAdminDesktopLocalPaths.HELLO,
        WalnutAdminDesktopLocalPaths.HEALTH,
      ]) {
        const response = await requestJson(port, { method: 'POST', path, headers: helloHeaders() })
        expect(response.status, path).toBe(405)
        expect(response.headers.allow, path).toBe('GET, OPTIONS')
      }
    })
  })
})

describe('本地发现面：Host / Origin / CORS 矩阵', () => {
  it('host 不是 127.0.0.1:<port> / localhost:<port> 时 403', async () => {
    await withApi({}, async ({ port }) => {
      for (const host of [`evil.example:${port}`, `0.0.0.0:${port}`, `127.0.0.1:${port + 1}`]) {
        const response = await requestJson(port, { headers: { host } })
        expect(response.status, host).toBe(403)
        expect(JSON.parse(response.body)).toEqual({ error: 'forbidden_host' })
        expect(response.headers['access-control-allow-origin']).toBeUndefined()
        expect(response.headers['cache-control']).toBe('no-store')
        expect(response.headers['x-content-type-options']).toBe('nosniff')
      }
    })
  })

  it('get 只对白名单回 ACAO；未知 / 缺失 Origin 照常响应但不回 ACAO', async () => {
    await withApi({}, async ({ port }) => {
      const allowed = await requestJson(port, { headers: { origin: ALLOWED_ORIGIN } })
      expect(allowed.status).toBe(200)
      expect(allowed.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN)
      expect(allowed.headers['access-control-allow-credentials']).toBeUndefined()
      expect(allowed.headers['access-control-allow-origin']).not.toBe('*')
      expect(String(allowed.headers.vary).toLowerCase()).toContain('origin')

      const cases: Record<string, string>[] = [{ origin: OTHER_ORIGIN }, { origin: 'null' }, {}]
      for (const headers of cases) {
        const response = await requestJson(port, { headers })
        expect(response.status).toBe(200)
        expect(response.headers['access-control-allow-origin']).toBeUndefined()
      }
    })
  })

  it('post 缺失 Origin / 未知 Origin 一律 403，且不回 ACAO', async () => {
    await withApi({}, async ({ port }) => {
      const body = JSON.stringify(VALID_INTENT)
      const cases: Record<string, string>[] = [
        {
          'content-type': 'application/json',
          [WalnutAdminDesktopLocalClient.HEADER]: WalnutAdminDesktopLocalClient.VALUE,
        },
        {
          origin: OTHER_ORIGIN,
          'content-type': 'application/json',
          [WalnutAdminDesktopLocalClient.HEADER]: WalnutAdminDesktopLocalClient.VALUE,
        },
      ]
      for (const headers of cases) {
        const response = await requestJson(port, {
          method: 'POST',
          path: WalnutAdminDesktopLocalPaths.INTENT,
          headers,
          body,
        })
        expect(response.status).toBe(403)
        expect(JSON.parse(response.body)).toEqual({ error: 'origin_not_allowed' })
        expect(response.headers['access-control-allow-origin']).toBeUndefined()
      }
    })
  })

  it('不设 cookie：带 Cookie 的请求不回 Set-Cookie，也不回 credentials', async () => {
    await withApi({}, async ({ port }) => {
      const hello = await requestJson(port, {
        headers: helloHeaders({ cookie: 'SESSION=should-not-be-read' }),
      })
      expect(hello.status).toBe(200)
      expect(hello.headers['set-cookie']).toBeUndefined()
      expect(hello.headers['access-control-allow-credentials']).toBeUndefined()
      expect(hello.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN)

      const intent = await requestJson(port, {
        method: 'POST',
        path: WalnutAdminDesktopLocalPaths.INTENT,
        headers: intentHeaders({ cookie: 'SESSION=should-not-be-read' }),
        body: JSON.stringify(VALID_INTENT),
      })
      expect(intent.status).toBe(202)
      expect(intent.headers['set-cookie']).toBeUndefined()
    })
  })
})

describe('本地发现面：OPTIONS / PNA', () => {
  it('白名单 Origin 的预检 204 + 方法 / 头 / Max-Age / PNA', async () => {
    await withApi({}, async ({ port }) => {
      const response = await requestJson(port, {
        method: 'OPTIONS',
        path: WalnutAdminDesktopLocalPaths.INTENT,
        headers: {
          origin: ALLOWED_ORIGIN,
          'access-control-request-method': 'POST',
          'access-control-request-headers': `content-type, ${WalnutAdminDesktopLocalClient.HEADER}`,
          'access-control-request-private-network': 'true',
        },
      })

      expect(response.status).toBe(204)
      expect(response.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN)
      expect(response.headers['access-control-allow-methods']).toBe('POST, OPTIONS')
      expect(response.headers['access-control-allow-headers']).toContain('content-type')
      expect(response.headers['access-control-allow-headers']).toContain(
        WalnutAdminDesktopLocalClient.HEADER,
      )
      expect(response.headers['access-control-max-age']).toBe('600')
      expect(response.headers['access-control-allow-private-network']).toBe('true')
      expect(String(response.headers.vary).toLowerCase()).toContain('origin')
      expect(response.body).toBe('')
    })
  })

  it('hello 的预检只声明 GET, OPTIONS', async () => {
    await withApi({}, async ({ port }) => {
      const response = await requestJson(port, {
        method: 'OPTIONS',
        path: WalnutAdminDesktopLocalPaths.HELLO,
        headers: { origin: ALLOWED_ORIGIN, 'access-control-request-method': 'GET' },
      })
      expect(response.status).toBe(204)
      expect(response.headers['access-control-allow-methods']).toBe('GET, OPTIONS')
    })
  })

  it('未知 / 缺失 Origin 的预检 403，不回 ACAO', async () => {
    await withApi({}, async ({ port }) => {
      const cases: Record<string, string>[] = [{ origin: OTHER_ORIGIN }, {}]
      for (const headers of cases) {
        const response = await requestJson(port, {
          method: 'OPTIONS',
          path: WalnutAdminDesktopLocalPaths.INTENT,
          headers,
        })
        expect(response.status).toBe(403)
        expect(response.headers['access-control-allow-origin']).toBeUndefined()
        expect(response.headers['access-control-allow-methods']).toBeUndefined()
      }
    })
  })
})

describe('本地发现面：intent 参数与投递', () => {
  it('合法请求 202 { accepted: true } 并投递公开值（额外字段被忽略）', async () => {
    const received: unknown[] = []
    await withApi(
      {
        onIntent: (intent) => {
          received.push(intent)
        },
      },
      async ({ port }) => {
        const response = await requestJson(port, {
          method: 'POST',
          path: WalnutAdminDesktopLocalPaths.INTENT,
          headers: intentHeaders(),
          body: JSON.stringify({ ...VALID_INTENT, userId: 'should-not-be-used' }),
        })

        expect(response.status).toBe(202)
        expect(JSON.parse(response.body)).toEqual({ accepted: true })
        expect(received).toHaveLength(1)
        expect(received[0]).toMatchObject({
          intentId: VALID_INTENT.intentId,
          challenge: VALID_INTENT.challenge,
          origin: ALLOWED_ORIGIN,
        })
        // 额外字段绝不透传
        expect(received[0]).not.toHaveProperty('userId')
      },
    )
  })

  it('intentId / challenge 缺失、类型不对、字符非法、超长都 400', async () => {
    await withApi({}, async ({ port }) => {
      const invalidBodies = [
        {},
        { intentId: VALID_INTENT.intentId },
        { challenge: VALID_INTENT.challenge },
        { intentId: 1, challenge: VALID_INTENT.challenge },
        { intentId: VALID_INTENT.intentId, challenge: '' },
        { intentId: VALID_INTENT.intentId, challenge: 'has space' },
        { intentId: 'a'.repeat(129), challenge: VALID_INTENT.challenge },
        [VALID_INTENT.intentId, VALID_INTENT.challenge],
        'not-an-object',
      ]

      for (const body of invalidBodies) {
        const response = await requestJson(port, {
          method: 'POST',
          path: WalnutAdminDesktopLocalPaths.INTENT,
          headers: intentHeaders(),
          body: JSON.stringify(body),
        })
        expect(response.status, JSON.stringify(body)).toBe(400)
        expect(JSON.parse(response.body)).toEqual({ error: 'invalid_intent' })
      }
    })
  })

  it('非 JSON Content-Type 415、缺自定义头 403、非法 JSON 400', async () => {
    await withApi({}, async ({ port }) => {
      const nonJson = await requestJson(port, {
        method: 'POST',
        path: WalnutAdminDesktopLocalPaths.INTENT,
        headers: { origin: ALLOWED_ORIGIN, 'content-type': 'text/plain' },
        body: JSON.stringify(VALID_INTENT),
      })
      expect(nonJson.status).toBe(415)
      expect(JSON.parse(nonJson.body)).toEqual({ error: 'unsupported_media_type' })

      const noClientHeader = await requestJson(port, {
        method: 'POST',
        path: WalnutAdminDesktopLocalPaths.INTENT,
        headers: { origin: ALLOWED_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(VALID_INTENT),
      })
      expect(noClientHeader.status).toBe(403)
      expect(JSON.parse(noClientHeader.body)).toEqual({ error: 'forbidden_client' })

      const badJson = await requestJson(port, {
        method: 'POST',
        path: WalnutAdminDesktopLocalPaths.INTENT,
        headers: intentHeaders(),
        body: '{',
      })
      expect(badJson.status).toBe(400)
      expect(JSON.parse(badJson.body)).toEqual({ error: 'invalid_intent' })
    })
  })

  it('get intent 405 + allow POST, OPTIONS', async () => {
    await withApi({}, async ({ port }) => {
      const response = await requestJson(port, {
        path: WalnutAdminDesktopLocalPaths.INTENT,
        headers: { origin: ALLOWED_ORIGIN },
      })
      expect(response.status).toBe(405)
      expect(response.headers.allow).toBe('POST, OPTIONS')
    })
  })

  it('sec-fetch-site: cross-site 记录安全日志但仍放行（Origin / 自定义头才是硬门槛）', async () => {
    const logs: string[] = []
    await withApi(
      { log: (message) => logs.push(message), onIntent: () => {} },
      async ({ port }) => {
        const response = await requestJson(port, {
          method: 'POST',
          path: WalnutAdminDesktopLocalPaths.INTENT,
          headers: intentHeaders({ 'sec-fetch-site': 'cross-site' }),
          body: JSON.stringify(VALID_INTENT),
        })
        expect(response.status).toBe(202)
        expect(logs.some((line) => line.includes('security sec-fetch-site=cross-site'))).toBe(true)
      },
    )
  })

  it('post 缺失 Sec-Fetch-Site 记安全日志（浏览器请求一定带该头）', async () => {
    const logs: string[] = []
    await withApi(
      { log: (message) => logs.push(message), onIntent: () => {} },
      async ({ port }) => {
        const response = await requestJson(port, {
          method: 'POST',
          path: WalnutAdminDesktopLocalPaths.INTENT,
          headers: intentHeaders(),
          body: JSON.stringify(VALID_INTENT),
        })
        expect(response.status).toBe(202)
        expect(logs.some((line) => line.includes('security sec-fetch-site=missing'))).toBe(true)
      },
    )
  })
})

describe('本地发现面：body 上限 / 限流 / 未知路径', () => {
  it('content-length 超 4KB 直接 413', async () => {
    await withApi({}, async ({ port }) => {
      const body = 'x'.repeat(4 * 1024 + 1)
      const response = await requestJson(port, {
        method: 'POST',
        path: WalnutAdminDesktopLocalPaths.INTENT,
        headers: intentHeaders({ 'content-length': String(body.length) }),
        body,
      })
      expect(response.status).toBe(413)
      expect(JSON.parse(response.body)).toEqual({ error: 'payload_too_large' })
    })
  })

  it('没有 Content-Length（分块）也按流式累计上限 413', async () => {
    await withApi({}, async ({ port }) => {
      const response = await requestJson(port, {
        method: 'POST',
        path: WalnutAdminDesktopLocalPaths.INTENT,
        headers: intentHeaders(),
        body: 'y'.repeat(4 * 1024 + 1),
      })
      expect(response.status).toBe(413)
    })
  })

  it('按 Origin + 本地源限流，超限 429 + retry-after', async () => {
    await withApi(
      { rateLimit: { windowMs: 60_000, max: 2 }, now: () => 1_000 },
      async ({ port }) => {
        expect((await requestJson(port, { headers: helloHeaders() })).status).toBe(200)
        expect((await requestJson(port, { headers: helloHeaders() })).status).toBe(200)

        const limited = await requestJson(port, { headers: helloHeaders() })
        expect(limited.status).toBe(429)
        expect(JSON.parse(limited.body)).toEqual({ error: 'rate_limited' })
        expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0)
        // 限流响应仍只对白名单回 ACAO
        expect(limited.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN)
      },
    )
  })

  it('未知 Origin 的只读探测不占限流配额', async () => {
    await withApi(
      { rateLimit: { windowMs: 60_000, max: 1 }, now: () => 1_000 },
      async ({ port }) => {
        expect((await requestJson(port, { headers: { origin: OTHER_ORIGIN } })).status).toBe(200)
        expect((await requestJson(port, { headers: { origin: OTHER_ORIGIN } })).status).toBe(200)
      },
    )
  })

  it('/v1/desktop 前缀内未知路径 404（不落进 SPA fallback）', async () => {
    await withApi({}, async ({ port }) => {
      for (const path of ['/v1/desktop', '/v1/desktop/nope', '/v1/desktop/hello/extra']) {
        const response = await requestJson(port, { path, headers: helloHeaders() })
        expect(response.status, path).toBe(404)
        expect(JSON.parse(response.body)).toEqual({ error: 'not_found' })
        expect(response.headers['cache-control']).toBe('no-store')
      }
    })
  })
})

describe('isLocalApiPathname / Origin 白名单解析', () => {
  it('只拥有 /v1/desktop 与 /v1/desktop/**', () => {
    expect(isLocalApiPathname('/v1/desktop')).toBe(true)
    expect(isLocalApiPathname('/v1/desktop/hello')).toBe(true)
    expect(isLocalApiPathname('/v1/desktopx')).toBe(false)
    expect(isLocalApiPathname('/v1/desktopx/hello')).toBe(false)
    expect(isLocalApiPathname('/api/desktop')).toBe(false)
  })

  it('未配置或全部非法时回退默认白名单', () => {
    expect(resolveLocalApiAllowedOrigins(undefined)).toEqual([...DEFAULT_LOCAL_API_ALLOWED_ORIGINS])
    expect(resolveLocalApiAllowedOrigins('not-a-url, ftp://example.com')).toEqual([
      ...DEFAULT_LOCAL_API_ALLOWED_ORIGINS,
    ])
  })

  it('逗号分隔、归一化 origin、去重、保留顺序', () => {
    expect(
      resolveLocalApiAllowedOrigins(
        ' https://admin.example.com , https://admin.example.com/ , http://localhost:3100',
      ),
    ).toEqual(['https://admin.example.com', 'http://localhost:3100'])
  })
})

describe('localIntentQueue 队列', () => {
  const intent = (intentId: string) => ({
    intentId,
    challenge: `challenge-${intentId}`,
    ref: `ref-${intentId}`,
    receivedAt: 1,
  })

  it('没有 sink 时排队，setSink 后按序投递', () => {
    const queue = new LocalIntentQueue(() => {})
    const delivered: string[] = []

    queue.push(intent('a'))
    queue.push(intent('b'))
    expect(queue.pendingCount).toBe(2)

    queue.setSink((item) => {
      delivered.push(item.intentId)
      return true
    })

    expect(delivered).toEqual(['a', 'b'])
    expect(queue.pendingCount).toBe(0)
  })

  it('投递失败时保留队首，下一次 flush 重试', () => {
    const queue = new LocalIntentQueue(() => {})
    let succeed = false
    const delivered: string[] = []

    queue.setSink((item) => {
      if (!succeed) return false
      delivered.push(item.intentId)
      return true
    })
    queue.push(intent('a'))
    expect(queue.pendingCount).toBe(1)

    succeed = true
    queue.setSink((item) => {
      delivered.push(item.intentId)
      return true
    })
    expect(delivered).toEqual(['a'])
    expect(queue.pendingCount).toBe(0)
  })

  it('同一 intentId 未投递时去重；队列满丢最旧', () => {
    const queue = new LocalIntentQueue(() => {}, 2)

    queue.push(intent('a'))
    queue.push(intent('a'))
    expect(queue.pendingCount).toBe(1)

    queue.push(intent('b'))
    queue.push(intent('c'))
    expect(queue.pendingCount).toBe(2)

    const delivered: string[] = []
    queue.setSink((item) => {
      delivered.push(item.intentId)
      return true
    })
    // 'a' 被挤掉，剩 b / c
    expect(delivered).toEqual(['b', 'c'])
  })

  it('默认单例存在且 pendingCount 可读（后续批次的接缝）', () => {
    expect(localIntentQueue).toBeInstanceOf(LocalIntentQueue)
    expect(LOCAL_API_MAX_PENDING_INTENTS).toBeGreaterThan(0)
  })
})
