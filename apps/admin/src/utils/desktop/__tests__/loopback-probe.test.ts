import type { LoopbackFetch, LoopbackFetchInit, LoopbackFetchResponse } from '../loopback-probe'
import {
  DESKTOP_LOCAL_PORTS,
  DESKTOP_LOCAL_PROTOCOL,
  WalnutAdminDesktopLocalClient,
  WalnutAdminDesktopLocalPaths,
} from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canAttemptLoopbackProbe,
  discoverDesktopLoopback,
  LOOPBACK_INTENT_TIMEOUT_MS,
  LOOPBACK_PROBE_PER_PORT_TIMEOUT_MS,
  LOOPBACK_PROBE_TOTAL_BUDGET_MS,
  probeAndDeliverDesktopIntent,
  queryLoopbackLnaState,
  sendDesktopIntent,
} from '../loopback-probe'

const INTENT_ID = 'intent-abc123'
const CHALLENGE = 'challenge_xyz789'

function jsonResponse(status: number, body: unknown): LoopbackFetchResponse {
  return { status, json: async () => body }
}

function hello(instanceId = 'instance-1'): LoopbackFetchResponse {
  return jsonResponse(200, {
    protocol: DESKTOP_LOCAL_PROTOCOL,
    instanceId,
    ts: 1_234,
  })
}

interface RecordedRequest {
  url: string
  init: LoopbackFetchInit
}

function recordFetch(
  handler: (
    url: string,
    init: LoopbackFetchInit,
  ) => Promise<LoopbackFetchResponse> | LoopbackFetchResponse,
): { fetchImpl: LoopbackFetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = []
  const fetchImpl: LoopbackFetch = (url, init) => {
    requests.push({ url, init })
    return Promise.resolve(handler(url, init))
  }
  return { fetchImpl, requests }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('queryLoopbackLnaState', () => {
  it('优先查询 loopback-network，返回 granted / prompt / denied', async () => {
    for (const state of ['granted', 'prompt', 'denied'] as const) {
      const query = vi.fn(async () => ({ state }))
      await expect(queryLoopbackLnaState({ query })).resolves.toBe(state)
      expect(query).toHaveBeenCalledWith({ name: 'loopback-network' })
    }
  })

  it('细粒度权限名抛 TypeError 时回退旧名 local-network-access', async () => {
    const query = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('unknown permission'))
      .mockResolvedValueOnce({ state: 'prompt' })
    await expect(queryLoopbackLnaState({ query })).resolves.toBe('prompt')
    expect(query).toHaveBeenNthCalledWith(1, { name: 'loopback-network' })
    expect(query).toHaveBeenNthCalledWith(2, { name: 'local-network-access' })
  })

  it('所有权限名都不支持 / 无 permissions API 时归为 unsupported（不是 denied）', async () => {
    const query = vi.fn().mockRejectedValue(new TypeError('unknown permission'))
    await expect(queryLoopbackLnaState({ query })).resolves.toBe('unsupported')
    await expect(queryLoopbackLnaState(null)).resolves.toBe('unsupported')
    expect(canAttemptLoopbackProbe('unsupported')).toBe(true)
  })

  it('非 TypeError 的异常归为 unknown，且不误判为 denied', async () => {
    const query = vi.fn().mockRejectedValue(new Error('permission service unavailable'))
    await expect(queryLoopbackLnaState({ query })).resolves.toBe('unknown')
    expect(canAttemptLoopbackProbe('unknown')).toBe(true)
    expect(canAttemptLoopbackProbe('denied')).toBe(false)
  })
})

describe('discoverDesktopLoopback', () => {
  it('并行探测契约固定端口：跳过不可达 / HTTP 错误，返回唯一实例与尝试明细', async () => {
    const { fetchImpl, requests } = recordFetch((url) => {
      if (url.includes(':47821/')) return Promise.reject(new TypeError('connection refused'))
      if (url.includes(':47822/')) return hello('instance-abc')
      return jsonResponse(404, { error: 'not_found' })
    })

    const result = await discoverDesktopLoopback({ fetchImpl })

    expect(result.status).toBe('found')
    if (result.status === 'found') {
      expect(result.port).toBe(47822)
      expect(result.instanceId).toBe('instance-abc')
    }
    expect(result.attempted).toEqual([
      { port: 47821, outcome: 'unreachable' },
      { port: 47822, outcome: 'found', instanceId: 'instance-abc' },
      { port: 47823, outcome: 'http-error', httpStatus: 404 },
    ])
    expect(requests.map((item) => item.url)).toEqual(
      DESKTOP_LOCAL_PORTS.map(
        (port) => `http://127.0.0.1:${port}${WalnutAdminDesktopLocalPaths.HELLO}`,
      ),
    )
    for (const request of requests) {
      expect(request.init).toMatchObject({
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        targetAddressSpace: 'loopback',
      })
      expect(request.init.signal).toBeInstanceOf(AbortSignal)
    }
  })

  it('协议不匹配 / 响应无效 / 缺少字段都不算发现', async () => {
    const { fetchImpl } = recordFetch((url) => {
      if (url.includes(':47821/'))
        return jsonResponse(200, { protocol: 'other-protocol', instanceId: 'x', ts: 1 })
      if (url.includes(':47822/'))
        return {
          status: 200,
          json: async () => {
            throw new Error('bad')
          },
        }
      return jsonResponse(200, { protocol: DESKTOP_LOCAL_PROTOCOL })
    })

    const result = await discoverDesktopLoopback({ ports: [47821, 47822, 47823], fetchImpl })

    expect(result.status).toBe('not-found')
    expect(result.attempted).toEqual([
      { port: 47821, outcome: 'wrong-protocol' },
      { port: 47822, outcome: 'invalid-response' },
      { port: 47823, outcome: 'invalid-response' },
    ])
  })

  it('多端口响应但 instanceId 不一致：返回 conflict 且不给可发送端口', async () => {
    const { fetchImpl } = recordFetch((url) =>
      url.includes(':47821/')
        ? hello('instance-a')
        : url.includes(':47822/')
          ? hello('instance-b')
          : jsonResponse(404, {}),
    )

    const result = await discoverDesktopLoopback({ ports: [47821, 47822, 47823], fetchImpl })

    expect(result.status).toBe('conflict')
    if (result.status === 'conflict') expect(result.ports).toEqual([47821, 47822])
    expect(result).not.toHaveProperty('port')
  })

  it('多个端口返回同一 instanceId 时选取首个（配置顺序优先）', async () => {
    const { fetchImpl } = recordFetch((url) =>
      url.includes(':47823/')
        ? hello('same')
        : url.includes(':47822/')
          ? hello('same')
          : jsonResponse(404, {}),
    )

    const result = await discoverDesktopLoopback({ ports: [47821, 47822, 47823], fetchImpl })

    expect(result.status).toBe('found')
    if (result.status === 'found') expect(result.port).toBe(47822)
  })

  it('单端口超时按 perPortTimeoutMs 收敛；总预算超时即使端口未响应也按时返回', async () => {
    vi.useFakeTimers()

    const hangingFetch: LoopbackFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        )
      })

    const single = discoverDesktopLoopback({
      ports: [47821],
      fetchImpl: hangingFetch,
      perPortTimeoutMs: LOOPBACK_PROBE_PER_PORT_TIMEOUT_MS,
      totalBudgetMs: LOOPBACK_PROBE_TOTAL_BUDGET_MS,
    })
    await vi.advanceTimersByTimeAsync(LOOPBACK_PROBE_PER_PORT_TIMEOUT_MS)
    await expect(single).resolves.toMatchObject({
      status: 'not-found',
      attempted: [{ port: 47821, outcome: 'timeout' }],
    })

    const budget = discoverDesktopLoopback({
      ports: [47821, 47822],
      fetchImpl: hangingFetch,
      perPortTimeoutMs: 5_000,
      totalBudgetMs: 1_500,
    })
    await vi.advanceTimersByTimeAsync(1_500)
    await expect(budget).resolves.toMatchObject({
      status: 'not-found',
      attempted: [
        { port: 47821, outcome: 'timeout' },
        { port: 47822, outcome: 'timeout' },
      ],
    })
  })
})

describe('sendDesktopIntent', () => {
  it('只 POST intentId + challenge 到固定发现端口，202 accepted 才算成功', async () => {
    const { fetchImpl, requests } = recordFetch(() => jsonResponse(202, { accepted: true }))

    const result = await sendDesktopIntent(47822, INTENT_ID, CHALLENGE, { fetchImpl })

    expect(result).toEqual({ port: 47822, outcome: 'accepted', httpStatus: 202 })
    expect(requests).toHaveLength(1)
    const request = requests[0]!
    expect(request.url).toBe(`http://127.0.0.1:47822${WalnutAdminDesktopLocalPaths.INTENT}`)
    expect(request.init).toMatchObject({
      method: 'POST',
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      targetAddressSpace: 'loopback',
      headers: {
        'content-type': 'application/json',
        [WalnutAdminDesktopLocalClient.HEADER]: WalnutAdminDesktopLocalClient.VALUE,
      },
    })
    expect(request.init.body).toBe(JSON.stringify({ intentId: INTENT_ID, challenge: CHALLENGE }))
    expect(String(request.init.body)).not.toContain('verifier')
  })

  it('非 202 响应 rejected、202 但响应形状不对 invalid-response', async () => {
    const rejectedFetch: LoopbackFetch = async () =>
      jsonResponse(403, { error: 'origin_not_allowed' })
    await expect(
      sendDesktopIntent(47821, INTENT_ID, CHALLENGE, { fetchImpl: rejectedFetch }),
    ).resolves.toEqual({ port: 47821, outcome: 'rejected', httpStatus: 403 })

    const invalidFetch: LoopbackFetch = async () => jsonResponse(202, { accepted: false })
    await expect(
      sendDesktopIntent(47821, INTENT_ID, CHALLENGE, { fetchImpl: invalidFetch }),
    ).resolves.toEqual({ port: 47821, outcome: 'invalid-response', httpStatus: 202 })
  })

  it('网络异常 / 超时分别归类为 unreachable / timeout', async () => {
    const throwingFetch: LoopbackFetch = async () => {
      throw new TypeError('failed to fetch')
    }
    await expect(
      sendDesktopIntent(47821, INTENT_ID, CHALLENGE, { fetchImpl: throwingFetch }),
    ).resolves.toEqual({ port: 47821, outcome: 'unreachable' })

    vi.useFakeTimers()
    let aborted = false
    const hangingFetch: LoopbackFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          aborted = true
          reject(new Error('aborted'))
        })
      })
    const pending = sendDesktopIntent(47821, INTENT_ID, CHALLENGE, { fetchImpl: hangingFetch })
    await vi.advanceTimersByTimeAsync(LOOPBACK_INTENT_TIMEOUT_MS)
    await expect(pending).resolves.toEqual({ port: 47821, outcome: 'timeout' })
    expect(aborted).toBe(true)
  })
})

describe('probeAndDeliverDesktopIntent', () => {
  it('发现后投递 intent；discovery 失败 / conflict 时不发送 POST', async () => {
    const accepted = recordFetch((url) => {
      if (url.includes(WalnutAdminDesktopLocalPaths.HELLO)) return hello('instance-1')
      return jsonResponse(202, { accepted: true })
    })

    const result = await probeAndDeliverDesktopIntent(INTENT_ID, CHALLENGE, {
      ports: [47821],
      fetchImpl: accepted.fetchImpl,
    })
    expect(result.accepted).toBe(true)
    expect(result.discovery.status).toBe('found')
    expect(result.delivery).toEqual({ port: 47821, outcome: 'accepted', httpStatus: 202 })
    expect(accepted.requests.map((item) => item.init.method)).toEqual(['GET', 'POST'])

    const notFound = recordFetch(() => Promise.reject(new TypeError('refused')))
    const failed = await probeAndDeliverDesktopIntent(INTENT_ID, CHALLENGE, {
      ports: [47821, 47822],
      fetchImpl: notFound.fetchImpl,
    })
    expect(failed.accepted).toBe(false)
    expect(failed.delivery).toBeNull()
    expect(notFound.requests.every((item) => item.init.method === 'GET')).toBe(true)

    const conflict = recordFetch((url) =>
      url.includes(':47821/')
        ? hello('a')
        : url.includes(':47822/')
          ? hello('b')
          : jsonResponse(404, {}),
    )
    const conflicted = await probeAndDeliverDesktopIntent(INTENT_ID, CHALLENGE, {
      ports: [47821, 47822, 47823],
      fetchImpl: conflict.fetchImpl,
    })
    expect(conflicted.accepted).toBe(false)
    expect(conflicted.discovery.status).toBe('conflict')
    expect(conflict.requests.every((item) => item.init.method === 'GET')).toBe(true)
  })
})
