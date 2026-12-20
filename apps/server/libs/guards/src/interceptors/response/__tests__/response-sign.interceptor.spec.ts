import type { CallHandler, ExecutionContext } from '@nestjs/common'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { deriveSignV2ResponseKey } from '@walnut-server/security'
import {
  RESPONSE_SIGN_HKDF_INFO_PREFIX as CONTRACT_RESPONSE_SIGN_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_RAW_PREFIX as CONTRACT_RESPONSE_SIGN_RAW_PREFIX,
} from '@walnut/contract/response-sign'
import { firstValueFrom, of } from 'rxjs'
import { describe, expect, it, vi } from 'vitest'
import {
  buildResponseSignRaw,
  deriveResponseSignKey,
  isResponseSignEnabled,
  isResponseSignTargetPath,
  readResponseSignV2Context,
  RESPONSE_SIGN_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_RAW_PREFIX,
  signResponseBody,
} from '../response-sign'
import { WalnutAdminInterceptorResponseSign } from '../response-sign.interceptor'

/**
 * 高价值响应签名拦截器（Round7 task-54）。
 *
 * 断言核心：`X-Response-Sign` 的 HMAC 输入 = 本次请求 nonce + 发送点 HTTP status + **最终写出的
 * body 文本**（`res.json` 实参 `JSON.stringify`，字段加密之后）的 SHA-256；只签白名单 +
 * v2 dual-factor + 成功业务壳(20000) + 2xx；错误壳 / 非 2xx / @FreeResponse / 非白名单 /
 * v1 / 匿名单因子 / 缺 nonce 一律不加头。向量与客户端 `@walnut/request/response-sign` 测试同源。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const SESSION_KEY_HASH = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const KID = `e${EPOCH}`
const NONCE = '0123456789abcdef0123456789abcdef'
const VECTOR_BODY = '{"code":20000,"data":{"v":1}}'
const VECTOR_HEADER = 'v2.e20452.a2c110be4f6acdb15310b6dfc7925d9a815cf8813f5fdd2d1d3ba02128ad2ab9'
const VECTOR_KEY_HEX = 'fe086b85df5f8c32eb4eeba2681ccd2ffd30665b5525042e3db9ac657e5207f6'

const OK_BODY = {
  data: { B: 'encrypted-response-field-value' },
  code: 20000,
  msg: 'response.20000',
  requestId: 'req-1',
}
const OK_BODY_TEXT = JSON.stringify(OK_BODY)

function makeSignV2(overrides: Record<string, unknown> = {}) {
  return {
    version: 2,
    kid: KID,
    epoch: EPOCH,
    factor: 'dual-factor',
    ticketId: '',
    aesKey: AES_KEY,
    sessionKeyHash: SESSION_KEY_HASH,
    nonce: NONCE,
    ...overrides,
  }
}

interface SpecRequest {
  method: string
  path: string
  url: string
  headers: Record<string, string | string[] | undefined>
  walnutSignV2?: unknown
}

interface SpecResponse {
  statusCode: number
  headers: Record<string, string>
  body?: unknown
  sentText?: string
  setHeader: (name: string, value: string) => void
  json: (body: unknown) => void
}

interface HarnessOptions {
  path?: string
  method?: string
  signV2?: unknown
  nonceHeader?: string
  freeResponse?: boolean
  statusCode?: number
  body?: unknown
  /** 发送前替换 res.json 实参（模拟字段加密后的最终对象）。 */
  finalBody?: unknown
  metrics?: AuthMetricsService
}

function createHarness(options: HarnessOptions = {}) {
  const path = options.path ?? '/w/v1/auth/keys'
  const request: SpecRequest = {
    method: options.method ?? 'GET',
    path,
    url: path,
    headers: {
      ...(options.nonceHeader === undefined
        ? { 'x-nonce': NONCE }
        : { 'x-nonce': options.nonceHeader }),
    },
    ...(options.signV2 === null
      ? {}
      : { walnutSignV2: options.signV2 === undefined ? makeSignV2() : options.signV2 }),
  }

  const response: SpecResponse = {
    statusCode: options.statusCode ?? 200,
    headers: {},
    setHeader(name: string, value: string) {
      this.headers[name.toLowerCase()] = value
    },
    json(body: unknown) {
      this.body = body
      this.sentText = JSON.stringify(body)
    },
  }

  const context = {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
    getHandler: () => function specHandler() {},
    getClass: () => class SpecController {},
  } as unknown as ExecutionContext

  const reflector = {
    getAllAndOverride: () => options.freeResponse === true,
  }
  const configService = {
    get: (key: string) =>
      key === 'app.api.prefix' ? 'w' : key === 'app.api.version' ? '1' : undefined,
  }

  const interceptor = new WalnutAdminInterceptorResponseSign(
    reflector as never,
    configService as never,
    options.metrics,
  )
  const next: CallHandler = { handle: () => of(options.body ?? OK_BODY) }

  /** 走完拦截器 + 发送点（模拟 Nest 的 res.status → res.json）。 */
  async function run(finalBody?: unknown): Promise<SpecResponse> {
    const stream = interceptor.intercept(context, next)
    await firstValueFrom(stream)
    response.json(
      finalBody === undefined ? (options.finalBody ?? options.body ?? OK_BODY) : finalBody,
    )
    return response
  }

  return { request, response, run }
}

/** 测试侧独立验签（Node crypto）：证明服务端签的正是客户端会验的原文。 */
function verifyHeader(input: {
  header: string | undefined
  bodyText: string
  nonce: string
  status: number
}): boolean {
  const matched = /^v2\.(e\d+)\.([0-9a-f]{64})$/.exec(input.header ?? '')
  if (!matched) return false
  const kid = matched[1]!
  const epoch = Number(kid.slice(1))
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      SESSION_KEY_HASH,
      Buffer.from(AES_KEY, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
      32,
    ),
  )
  const bodyHash = createHash('sha256').update(input.bodyText, 'utf8').digest('hex')
  const raw =
    `resp-v2\n${Buffer.byteLength(input.nonce, 'utf8')}:${input.nonce}\n` +
    `${Buffer.byteLength(String(input.status), 'utf8')}:${input.status}\n64:${bodyHash}\n`
  const expected = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
  return expected === matched[2]
}

describe('response-sign 服务端 helper（canonical / kResp / 跨端向量）', () => {
  it('kResp 派生与客户端测试同一向量', () => {
    const key = deriveResponseSignKey({
      authSessionKeyHash: SESSION_KEY_HASH,
      aesKey: AES_KEY,
      epoch: EPOCH,
    })
    expect(key.toString('hex')).toBe(VECTOR_KEY_HEX)
  })

  it('重复副本一致性：kResp / 原文前缀与 @walnut-server/security 与共享契约单一真源不得漂移', () => {
    // 服务端当前有两份 kResp 实现：guards 的 deriveResponseSignKey 与 security 的
    // deriveSignV2ResponseKey（合并后可能收敛成一份）；常量也分别抄在 guards 与 contract。
    // 这里把它们钉在一起：只改一边的公式 / info 前缀 / raw 前缀会立即红。
    expect(RESPONSE_SIGN_RAW_PREFIX).toBe(CONTRACT_RESPONSE_SIGN_RAW_PREFIX)
    expect(RESPONSE_SIGN_HKDF_INFO_PREFIX).toBe(CONTRACT_RESPONSE_SIGN_HKDF_INFO_PREFIX)

    const input = { authSessionKeyHash: SESSION_KEY_HASH, aesKey: AES_KEY, epoch: EPOCH }
    const fromGuards = deriveResponseSignKey(input)
    const fromSecurity = deriveSignV2ResponseKey(input)
    expect(fromSecurity.toString('hex')).toBe(VECTOR_KEY_HEX)
    expect(fromGuards.equals(fromSecurity)).toBe(true)

    // 不同 epoch 的 info 段必须真的带 epoch（两份实现同样如此）。
    expect(
      deriveResponseSignKey({ ...input, epoch: EPOCH + 1 }).equals(
        deriveSignV2ResponseKey({ ...input, epoch: EPOCH + 1 }),
      ),
    ).toBe(true)
    expect(deriveResponseSignKey({ ...input, epoch: EPOCH + 1 }).equals(fromGuards)).toBe(false)
  })

  it('raw 格式：resp-v2 + 长度前缀 + 尾随换行', () => {
    const hash = createHash('sha256').update(VECTOR_BODY, 'utf8').digest('hex')
    expect(buildResponseSignRaw({ requestNonce: NONCE, status: 200, bodySha256Hex: hash })).toBe(
      `resp-v2\n32:${NONCE}\n3:200\n64:${hash}\n`,
    )
  })

  it('签最终字节：与客户端固定向量逐字节一致', () => {
    const key = deriveResponseSignKey({
      authSessionKeyHash: SESSION_KEY_HASH,
      aesKey: AES_KEY,
      epoch: EPOCH,
    })
    const header = signResponseBody({
      key,
      kid: KID,
      requestNonce: NONCE,
      status: 200,
      bodyText: VECTOR_BODY,
    })
    expect(header).toBe(VECTOR_HEADER)
  })

  it('开关 / 白名单 helper', () => {
    expect(isResponseSignEnabled({})).toBe(true)
    expect(isResponseSignEnabled({ RESPONSE_SIGN_ENABLED: '0' })).toBe(false)
    expect(isResponseSignEnabled({ RESPONSE_SIGN_ENABLED: 'FALSE' })).toBe(false)
    expect(isResponseSignEnabled({ RESPONSE_SIGN_ENABLED: '1' })).toBe(true)
    expect(isResponseSignTargetPath('GET', '/auth/keys', {})).toBe(true)
    expect(isResponseSignTargetPath('GET', '/system/user/list', {})).toBe(false)
    expect(
      isResponseSignTargetPath('GET', '/system/user/list', {
        RESPONSE_SIGN_EXTRA_PATHS: '/system/user/list,/foo',
      }),
    ).toBe(true)
  })

  it('readResponseSignV2Context：只接受完整 dual-factor 上下文（不完整 → null，不猜）', () => {
    expect(readResponseSignV2Context({ walnutSignV2: makeSignV2() })).toMatchObject({
      kid: KID,
      epoch: EPOCH,
      factor: 'dual-factor',
    })
    expect(readResponseSignV2Context({})).toBeNull()
    expect(
      readResponseSignV2Context({ walnutSignV2: makeSignV2({ factor: 'single-factor' }) }),
    ).toBeNull()
    expect(
      readResponseSignV2Context({ walnutSignV2: makeSignV2({ sessionKeyHash: null }) }),
    ).toBeNull()
    expect(readResponseSignV2Context({ walnutSignV2: makeSignV2({ aesKey: '' }) })).toBeNull()
    expect(readResponseSignV2Context({ walnutSignV2: makeSignV2({ kid: '' }) })).toBeNull()
    expect(readResponseSignV2Context({ walnutSignV2: makeSignV2({ epoch: 1.5 }) })).toBeNull()
  })

  it('会话 hash 经 Redis JSON 往返后的 {type:"Buffer",data:[…]} 也接受并归一为 Buffer', () => {
    // 真实 API 发现的形状：getAuthSessionKeyHash 从 JSON 缓存读出后不是 Uint8Array。
    const jsonHash = JSON.parse(JSON.stringify(SESSION_KEY_HASH)) as {
      type: string
      data: number[]
    }
    expect(jsonHash).toMatchObject({ type: 'Buffer' })
    const context = readResponseSignV2Context({
      walnutSignV2: makeSignV2({ sessionKeyHash: jsonHash }),
    })
    expect(context).not.toBeNull()
    expect(context!.sessionKeyHash?.toString('hex')).toBe(SESSION_KEY_HASH.toString('hex'))
    // 归一后的 hash 派生出的 kResp 与 Buffer 形状一致
    expect(
      deriveResponseSignKey({
        authSessionKeyHash: context!.sessionKeyHash!,
        aesKey: AES_KEY,
        epoch: EPOCH,
      }).toString('hex'),
    ).toBe(VECTOR_KEY_HEX)
  })
})

describe('response-sign 拦截器：白名单 + v2 dual-factor 成功响应才签', () => {
  it('白名单端 GET /w/v1/auth/keys（字段加密后的最终 body）→ 头 = v2.<kid>.<hmac>，HMAC 覆盖最终 wire 文本', async () => {
    const { run } = createHarness()
    const res = await run()
    const header = res.headers['x-response-sign']
    expect(header).toMatch(/^v2\.e20452\.[0-9a-f]{64}$/)
    expect(verifyHeader({ header, bodyText: OK_BODY_TEXT, nonce: NONCE, status: 200 })).toBe(true)
    // 响应体本身不被拦截器改写（hash 覆盖的是它，而不是另一份数据）
    expect(res.sentText).toBe(OK_BODY_TEXT)
    expect(res.body).toEqual(OK_BODY)
    // 带签敏感响应不得被浏览器 / 代理缓存（否则重放旧 nonce / 旧字节）。
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('发送前 body 被替换（字段加密 / 包装后的最终对象）→ 签的是 res.json 实参，不是 handler 返回值', async () => {
    const { run } = createHarness({ body: { data: { B: 'PLAINTEXT' }, code: 20000 } })
    const encryptedFinal = {
      data: { B: 'ENCRYPTED-RSA-ENVELOPE-VALUE' },
      code: 20000,
      msg: 'response.20000',
      requestId: 'req-1',
    }
    const res = await run(encryptedFinal)
    const header = res.headers['x-response-sign']
    const finalText = JSON.stringify(encryptedFinal)
    expect(res.sentText).toBe(finalText)
    expect(verifyHeader({ header, bodyText: finalText, nonce: NONCE, status: 200 })).toBe(true)
    // 用 handler 旧明文算的签名必须不通过（证明不是签摘要前的对象）
    expect(
      verifyHeader({
        header,
        bodyText: JSON.stringify({ data: { B: 'PLAINTEXT' }, code: 20000 }),
        nonce: NONCE,
        status: 200,
      }),
    ).toBe(false)
  })

  it('unicode / 引号 / 换行等特殊字符的最终 JSON 文本按 UTF-8 字节签', async () => {
    const body = {
      data: { text: '中文 “引号” \\ " \\n €', list: [1, null, true] },
      code: 20000,
      msg: 'response.20000',
      requestId: 'req-1',
    }
    const { run } = createHarness({ body })
    const res = await run()
    expect(
      verifyHeader({
        header: res.headers['x-response-sign'],
        bodyText: JSON.stringify(body),
        nonce: NONCE,
        status: 200,
      }),
    ).toBe(true)
  })

  it('管理写 POST /system/user 签；GET /system/user 不签（方法规则）', async () => {
    const post = await createHarness({
      path: '/w/v1/system/user',
      method: 'POST',
      body: { data: true, code: 20000, msg: 'response.20000', requestId: 'req-1' },
    }).run()
    expect(post.headers['x-response-sign']).toBeDefined()

    const get = await createHarness({
      path: '/w/v1/system/user',
      method: 'GET',
      body: { data: [], code: 20000, msg: 'response.20000', requestId: 'req-1' },
    }).run()
    expect(get.headers['x-response-sign']).toBeUndefined()
  })

  it('普通端点（/system/user/list）不签 → 无头', async () => {
    const { run } = createHarness({ path: '/w/v1/system/user/list' })
    const res = await run()
    expect(res.headers['x-response-sign']).toBeUndefined()
    expect(res.headers['cache-control']).toBeUndefined()
  })

  it('v1 请求（无 walnutSignV2 上下文）不签', async () => {
    const { run } = createHarness({ signV2: null })
    const res = await run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('single-factor v2（匿名单因子）不签（没有 kResp / sessionKeyHash）', async () => {
    const { run } = createHarness({
      signV2: makeSignV2({ factor: 'single-factor', sessionKeyHash: null }),
    })
    const res = await run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('错误壳（HTTP 200 + code != 20000）不签（错误响应不签，首版边界）', async () => {
    const errorBody = { data: null, code: 40105, msg: 'response.40105', requestId: 'req-1' }
    const { run } = createHarness({ body: errorBody })
    const res = await run()
    expect(res.headers['x-response-sign']).toBeUndefined()
    expect(res.sentText).toBe(JSON.stringify(errorBody))
  })

  it('非 2xx（即使 body 是成功壳）不签', async () => {
    const { run } = createHarness({ statusCode: 500 })
    const res = await run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('freeResponse 白名单路径不签（CAP / 回调 / 自定义协议响应）', async () => {
    const { run } = createHarness({ freeResponse: true })
    const res = await run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('缺 nonce（header 与上下文都没有）不签', async () => {
    const { run } = createHarness({
      nonceHeader: '',
      signV2: makeSignV2({ nonce: undefined }),
    })
    const res = await run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('上下文 nonce（SignGuard v2 写入）优先于 header；等值', async () => {
    const { run } = createHarness({
      signV2: makeSignV2({ nonce: 'ffffffffffffffffffffffffffffffff' }),
    })
    const res = await run()
    expect(
      verifyHeader({
        header: res.headers['x-response-sign'],
        bodyText: OK_BODY_TEXT,
        nonce: 'ffffffffffffffffffffffffffffffff',
        status: 200,
      }),
    ).toBe(true)
  })

  it('跨请求重放：同 body 换一个请求 nonce 验签失败（绑定本次请求）', async () => {
    const { run } = createHarness()
    const res = await run()
    expect(
      verifyHeader({
        header: res.headers['x-response-sign'],
        bodyText: OK_BODY_TEXT,
        nonce: 'ffffffffffffffffffffffffffffffff',
        status: 200,
      }),
    ).toBe(false)
  })

  it('错 status / 篡改 body 均验签失败', async () => {
    const { run } = createHarness()
    const res = await run()
    const header = res.headers['x-response-sign']
    expect(verifyHeader({ header, bodyText: OK_BODY_TEXT, nonce: NONCE, status: 201 })).toBe(false)
    expect(
      verifyHeader({
        header,
        bodyText: OK_BODY_TEXT.replace('encrypted-response-field-value', 'tampered'),
        nonce: NONCE,
        status: 200,
      }),
    ).toBe(false)
  })

  it('响应头 kid 用请求上下文的 kid（与请求 X-Sign kid 一致）', async () => {
    const otherEpoch = EPOCH + 1
    const { run } = createHarness({
      signV2: makeSignV2({ kid: `e${otherEpoch}`, epoch: otherEpoch }),
    })
    const res = await run()
    expect(res.headers['x-response-sign']?.startsWith(`v2.e${otherEpoch}.`)).toBe(true)
  })
})

describe('response-sign 拦截器开关：扩展白名单 / 失败韧性', () => {
  it('开关 RESPONSE_SIGN_ENABLED=false → 全部不签（回滚开关）', async () => {
    vi.stubEnv('RESPONSE_SIGN_ENABLED', 'false')
    const { run } = createHarness()
    const res = await run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('扩展 RESPONSE_SIGN_EXTRA_PATHS=/system/user/list → 追加端点也签', async () => {
    vi.stubEnv('RESPONSE_SIGN_EXTRA_PATHS', '/system/user/list')
    const { run } = createHarness({ path: '/w/v1/system/user/list' })
    const res = await run()
    expect(res.headers['x-response-sign']).toBeDefined()
    expect(
      verifyHeader({
        header: res.headers['x-response-sign'],
        bodyText: OK_BODY_TEXT,
        nonce: NONCE,
        status: 200,
      }),
    ).toBe(true)
  })

  it('setHeader 抛错 / 签名异常不阻断业务响应：body 仍按原样发出，只是没有头（客户端 fail-closed）', async () => {
    const { response, run } = createHarness()
    response.setHeader = () => {
      throw new Error('headers already sent')
    }
    const res = await run()
    expect(res.sentText).toBe(OK_BODY_TEXT)
    expect(res.body).toEqual(OK_BODY)
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('非 HTTP 上下文直接放行（不 patch / 不签）', async () => {
    const interceptor = new WalnutAdminInterceptorResponseSign(
      { getAllAndOverride: () => false } as never,
      { get: () => undefined } as never,
    )
    const context = { getType: () => 'rpc' } as unknown as ExecutionContext
    const stream = interceptor.intercept(context, { handle: () => of({ ok: true }) })
    await expect(firstValueFrom(stream)).resolves.toEqual({ ok: true })
  })

  it('sign/response 指标：成功签名记 signed；错误壳记 skipped', async () => {
    const metrics = new MetricsService()
    const authMetrics = new AuthMetricsService(metrics)

    const signed = await createHarness({ metrics: authMetrics }).run()
    expect(signed.headers['x-response-sign']).toBeDefined()

    const errorShell = await createHarness({
      metrics: authMetrics,
      body: { data: null, code: 40000, msg: 'bad request', requestId: 'req-err' },
    }).run()
    expect(errorShell.headers['x-response-sign']).toBeUndefined()

    const responseMetric = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.signResponses)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(responseMetric.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { result: 'signed' }, value: 1 }),
        expect.objectContaining({ labels: { result: 'skipped' }, value: 1 }),
      ]),
    )
  })
})
