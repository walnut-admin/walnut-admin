import type { CallHandler, ExecutionContext } from '@nestjs/common'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
import { deriveSignV2ResponseKey } from '@walnut-server/security'
import {
  RESPONSE_SIGN_HKDF_INFO_PREFIX as CONTRACT_RESPONSE_SIGN_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_V3_RAW_PREFIX as CONTRACT_RESPONSE_SIGN_V3_RAW_PREFIX,
  buildResponseSignRawV3 as contractBuildResponseSignRawV3,
} from '@walnut/contract/response-sign'
import { firstValueFrom, of } from 'rxjs'
import { describe, expect, it, vi } from 'vitest'
import {
  buildResponseSignRawV3,
  deriveResponseSignDeviceKey,
  deriveResponseSignKey,
  isSignableErrorShell,
  readResponseSignPreAuthDeviceContext,
  readResponseSignSessionContext,
  RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_HKDF_INFO_PREFIX,
  signResponseBodyV3,
} from '../response-sign'
import { WalnutAdminInterceptorResponseSign } from '../response-sign.interceptor'

/**
 * 高价值响应签名拦截器（**v3-only**）。
 *
 * 断言核心：`X-Response-Sign: v3.<e-kid>.<hmac>` 的 HMAC 输入 =  METHOD + 归一化业务 path + 本次
 * 请求 nonce + 发送点 HTTP status + **最终写出的 body 文本**（`res.json` 实参 `JSON.stringify`，
 * 字段加密之后）的 SHA-256；只签白名单 / policy.extraPaths 的 v3 会话（`sk1-`）成功业务壳(20000) + 2xx；
 * 错误壳只在 policy.errorShell + 安全 4xxxx 壳时签；匿名 / sign-free 仅在 policy 开关 + 显式白名单时
 * 用 kRespDevice 签成功响应。v2 上下文 / v2 信封 / 环境变量开关已删除（不再有「不签/downgrade」用例）。
 * 向量与客户端 `@walnut/request/response-sign` 测试同源。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const SESSION_KEY_HASH = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const KID = `e${EPOCH}`
const NONCE = '0123456789abcdef0123456789abcdef'
const VECTOR_BODY = '{"code":20000,"data":{"v":1}}'
const VECTOR_KEY_HEX = 'fe086b85df5f8c32eb4eeba2681ccd2ffd30665b5525042e3db9ac657e5207f6'

const OK_BODY = {
  data: { B: 'encrypted-response-field-value' },
  code: 20000,
  msg: 'response.20000',
  requestId: 'req-1',
}
const OK_BODY_TEXT = JSON.stringify(OK_BODY)

/** SignGuard v3 写入 `walnutSignV2` 的会话上下文（v3-only：factor 只有 session-key）。 */
function makeSessionContext(overrides: Record<string, unknown> = {}) {
  return {
    version: 3,
    kid: KID,
    epoch: EPOCH,
    factor: 'session-key',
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
  walnutSignV3Pre?: unknown
  signedCookies?: Record<string, string>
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
  policy?: Record<string, unknown>
  policyReadFails?: boolean
  policyCenterOverride?: unknown
  metrics?: AuthMetricsService
  nonceHeader?: string
  freeResponse?: boolean
  statusCode?: number
  body?: unknown
  /** 发送前替换 res.json 实参（模拟字段加密后的最终对象）。 */
  finalBody?: unknown
  /** 假设备 aesKey 缓存（sign-free / v3-pre 匿名）。 */
  cacheAesKey?: string
  /** 浏览器签名 DEVICE_ID cookie（sign-free 设备解析用）。 */
  deviceCookie?: string
  /** v3-pre 匿名验签上下文（walnutSignV3Pre）。 */
  preAuthContext?: unknown
  /** 额外请求头。 */
  extraHeaders?: Record<string, string>
}

const DEVICE_ID = 'd1_abcdef0123456789abcdef0123456789'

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
      ...(options.extraHeaders ?? {}),
    },
    ...(options.deviceCookie === undefined
      ? {}
      : { signedCookies: { [WalnutAdminConstCookieKeys.DEVICE_ID]: options.deviceCookie } }),
    ...(options.preAuthContext === undefined ? {} : { walnutSignV3Pre: options.preAuthContext }),
    walnutSignV2: makeSessionContext(),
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

  const policyCenter =
    options.policyCenterOverride !== undefined
      ? options.policyCenterOverride
      : options.policy === undefined && options.policyReadFails !== true
        ? undefined
        : {
            getEffective: async () => {
              if (options.policyReadFails === true) throw new Error('policy center down')
              return {
                readFailed: false,
                items: [
                  {
                    key: 'auth.response-sign.runtime',
                    value: options.policy,
                    readFailed: false,
                    source: 'policy-center',
                  },
                ],
              }
            },
          }
  const cacheSignService =
    options.cacheAesKey === undefined
      ? undefined
      : { getAesKeyCache: async () => options.cacheAesKey ?? null }

  const interceptor = new WalnutAdminInterceptorResponseSign(
    reflector as never,
    configService as never,
    options.metrics,
    policyCenter as never,
    cacheSignService as never,
  )
  const next: CallHandler = { handle: () => of(options.body ?? OK_BODY) }

  /** 走完拦截器 + 发送点（模拟 Nest 的 res.status → res.json）。 */
  async function run(finalBody?: unknown): Promise<SpecResponse> {
    const stream = await interceptor.intercept(context, next)
    await firstValueFrom(stream)
    response.json(
      finalBody === undefined ? (options.finalBody ?? options.body ?? OK_BODY) : finalBody,
    )
    return response
  }

  return { request, response, run }
}

/** 测试侧独立 v3 验签（Node crypto；不复用被测 buildResponseSignRawV3 内部逻辑）。 */
function verifyHeaderV3(input: {
  header: string | undefined
  bodyText: string
  nonce: string
  status: number
  method: string
  path: string
  keyKind?: 'session' | 'device'
  aesKey?: string
}): boolean {
  const matched = /^v3\.(e\d+)\.([0-9a-f]{64})$/.exec(input.header ?? '')
  if (matched === null) return false
  const epoch = Number(matched[1]!.slice(1))
  const aesKey = input.aesKey ?? AES_KEY
  const key =
    input.keyKind === 'device'
      ? Buffer.from(
          hkdfSync(
            'sha256',
            createHash('sha256').update(Buffer.from(aesKey, 'utf8')).digest(),
            Buffer.from(aesKey, 'utf8'),
            Buffer.from(`walnut-reqsign-v2:anon:resp:${epoch}`, 'utf8'),
            32,
          ),
        )
      : Buffer.from(
          hkdfSync(
            'sha256',
            SESSION_KEY_HASH,
            Buffer.from(aesKey, 'utf8'),
            Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
            32,
          ),
        )
  const bodyHash = createHash('sha256').update(input.bodyText, 'utf8').digest('hex')
  const raw =
    `resp-v3\n${Buffer.byteLength(input.method.toUpperCase(), 'utf8')}:${input.method.toUpperCase()}\n` +
    `${Buffer.byteLength(input.path.toLowerCase(), 'utf8')}:${input.path.toLowerCase()}\n` +
    `${Buffer.byteLength(input.nonce, 'utf8')}:${input.nonce}\n` +
    `${Buffer.byteLength(String(input.status), 'utf8')}:${input.status}\n` +
    `64:${bodyHash}\n`
  const expected = createHmac('sha256', key).update(raw, 'utf8').digest('hex')
  return expected === matched[2]
}

/** 响应签非模式策略（无 v3 模式字段）。 */
function policy(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    errorShell: false,
    anonymous: false,
    signFree: false,
    extraPaths: [],
    ...overrides,
  }
}

describe('response-sign 服务端 helper（v3-only canonical / kResp / 跨端向量）', () => {
  it('kResp 派生与客户端测试同一向量；与 @walnut-server/security 的 kResp 副本一致', () => {
    expect(
      deriveResponseSignKey({
        authSessionKeyHash: SESSION_KEY_HASH,
        aesKey: AES_KEY,
        epoch: EPOCH,
      }).toString('hex'),
    ).toBe(VECTOR_KEY_HEX)
    expect(
      deriveResponseSignKey({
        authSessionKeyHash: SESSION_KEY_HASH,
        aesKey: AES_KEY,
        epoch: EPOCH,
      }).equals(
        deriveSignV2ResponseKey({
          authSessionKeyHash: SESSION_KEY_HASH,
          aesKey: AES_KEY,
          epoch: EPOCH,
        }),
      ),
    ).toBe(true)
    // 不同 epoch → 域分离
    expect(
      deriveResponseSignKey({
        authSessionKeyHash: SESSION_KEY_HASH,
        aesKey: AES_KEY,
        epoch: EPOCH + 1,
      }).equals(
        deriveResponseSignKey({
          authSessionKeyHash: SESSION_KEY_HASH,
          aesKey: AES_KEY,
          epoch: EPOCH,
        }),
      ),
    ).toBe(false)
  })

  it('重复副本一致性：kResp / info 前缀 / raw 前缀与共享契约单一真源不得漂移', () => {
    expect(RESPONSE_SIGN_HKDF_INFO_PREFIX).toBe(CONTRACT_RESPONSE_SIGN_HKDF_INFO_PREFIX)
    expect(RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX).toBe('walnut-reqsign-v2:anon:resp:')
    expect(CONTRACT_RESPONSE_SIGN_V3_RAW_PREFIX).toBe('resp-v3')
    // contract 真源 re-export：同一函数引用
    expect(buildResponseSignRawV3).toBe(contractBuildResponseSignRawV3)
  })

  it('v3 raw 固定向量：`resp-v3` + METHOD + path + nonce + status + bodyHash（长度前缀）', () => {
    const bodyHash = createHash('sha256').update(VECTOR_BODY, 'utf8').digest('hex')
    expect(
      buildResponseSignRawV3({
        method: 'GET',
        path: '/auth/keys',
        requestNonce: NONCE,
        status: 200,
        bodySha256Hex: bodyHash,
      }),
    ).toBe(`resp-v3\n3:GET\n10:/auth/keys\n32:${NONCE}\n3:200\n64:${bodyHash}\n`)
  })

  it('signResponseBodyV3：签最终字节，与 Node crypto 独立向量逐字节一致；method/path 任一变化即变', () => {
    const header = signResponseBodyV3({
      key: deriveResponseSignKey({
        authSessionKeyHash: SESSION_KEY_HASH,
        aesKey: AES_KEY,
        epoch: EPOCH,
      }),
      kid: KID,
      method: 'get',
      path: '/auth/keys',
      requestNonce: NONCE,
      status: 200,
      bodyText: VECTOR_BODY,
    })
    expect(header).toMatch(/^v3\.e20452\.[0-9a-f]{64}$/)
    expect(
      verifyHeaderV3({
        header,
        bodyText: VECTOR_BODY,
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(true)
    for (const tampered of [
      { method: 'POST' },
      { path: '/auth/sessions' },
      { nonce: 'f'.repeat(32) },
      { status: 201 },
      { bodyText: `${VECTOR_BODY} ` },
    ]) {
      expect(
        verifyHeaderV3({
          header,
          bodyText: VECTOR_BODY,
          nonce: NONCE,
          status: 200,
          method: 'GET',
          path: '/auth/keys',
          ...tampered,
        }),
        JSON.stringify(tampered),
      ).toBe(false)
    }
  })

  it('kRespDevice 固定向量（anon:resp 域）与 kResp 域分离', () => {
    const device = deriveResponseSignDeviceKey({ aesKey: AES_KEY, epoch: EPOCH })
    expect(device.toString('hex')).toBe(
      '1a1e9dd0ab98822e4208d397b39481ffd411d0bb999d35b8bdecc595606c1392',
    )
    expect(
      device.equals(
        deriveResponseSignKey({
          authSessionKeyHash: SESSION_KEY_HASH,
          aesKey: AES_KEY,
          epoch: EPOCH,
        }),
      ),
    ).toBe(false)
    expect(() => deriveResponseSignDeviceKey({ aesKey: '', epoch: EPOCH })).toThrow()
    expect(() => deriveResponseSignDeviceKey({ aesKey: AES_KEY, epoch: -1 })).toThrow()
    expect(() =>
      deriveResponseSignKey({ authSessionKeyHash: Buffer.alloc(0), aesKey: AES_KEY, epoch: EPOCH }),
    ).toThrow()
  })

  it('readResponseSignSessionContext：只接受完整 v3 会话上下文（v2 dual-factor / single-factor 拒绝）', () => {
    expect(readResponseSignSessionContext({ walnutSignV2: makeSessionContext() })).toMatchObject({
      kid: KID,
      epoch: EPOCH,
      factor: 'session-key',
      aesKey: AES_KEY,
    })
    // 缺 factor（历史 v3 写入）也接受
    const { factor: _factor, ...noFactor } = makeSessionContext()
    expect(readResponseSignSessionContext({ walnutSignV2: noFactor })).toMatchObject({
      factor: 'session-key',
    })
    expect(readResponseSignSessionContext({})).toBeNull()
    // v2 dual-factor 上下文 / single-factor 上下文 → 不签（v2 已删除）
    expect(
      readResponseSignSessionContext({
        walnutSignV2: makeSessionContext({ factor: 'dual-factor' }),
      }),
    ).toBeNull()
    expect(
      readResponseSignSessionContext({
        walnutSignV2: makeSessionContext({ factor: 'single-factor' }),
      }),
    ).toBeNull()
    expect(
      readResponseSignSessionContext({
        walnutSignV2: makeSessionContext({ sessionKeyHash: null }),
      }),
    ).toBeNull()
    expect(
      readResponseSignSessionContext({ walnutSignV2: makeSessionContext({ aesKey: '' }) }),
    ).toBeNull()
    expect(
      readResponseSignSessionContext({ walnutSignV2: makeSessionContext({ kid: '' }) }),
    ).toBeNull()
    expect(
      readResponseSignSessionContext({ walnutSignV2: makeSessionContext({ epoch: 1.5 }) }),
    ).toBeNull()
    expect(
      readResponseSignSessionContext({ walnutSignV2: makeSessionContext({ epoch: -1 }) }),
    ).toBeNull()
  })

  it('会话 hash 经 Redis JSON 往返后的 {type:"Buffer",data:[…]} 也接受并归一为 Buffer', () => {
    const jsonHash = { type: 'Buffer', data: [...SESSION_KEY_HASH] }
    const ctx = readResponseSignSessionContext({
      walnutSignV2: makeSessionContext({ sessionKeyHash: jsonHash }),
    })
    expect(ctx?.sessionKeyHash?.equals(SESSION_KEY_HASH)).toBe(true)
  })

  it('readResponseSignPreAuthDeviceContext：deviceId + nonce 完整才返回；不完整 → null', () => {
    expect(
      readResponseSignPreAuthDeviceContext({
        walnutSignV3Pre: { deviceId: DEVICE_ID, nonce: NONCE },
      }),
    ).toEqual({
      deviceId: DEVICE_ID,
      nonce: NONCE,
    })
    expect(readResponseSignPreAuthDeviceContext({})).toBeNull()
    expect(
      readResponseSignPreAuthDeviceContext({ walnutSignV3Pre: { deviceId: '', nonce: NONCE } }),
    ).toBeNull()
    expect(
      readResponseSignPreAuthDeviceContext({ walnutSignV3Pre: { deviceId: DEVICE_ID, nonce: '' } }),
    ).toBeNull()
  })

  it('isSignableErrorShell：只允许 4xxxx + data===null + msg + 无 _devMsg/stack/trace', () => {
    expect(isSignableErrorShell({ code: 40000, data: null, msg: 'bad request' })).toBe(true)
    expect(isSignableErrorShell({ code: 40119, data: null, msg: 'step up', requestId: 'r' })).toBe(
      true,
    )
    for (const bad of [
      null,
      'x',
      [],
      { code: 20000, data: null, msg: 'ok' },
      { code: 50000, data: null, msg: 'server' },
      { code: 40000, data: { x: 1 }, msg: 'bad' },
      { code: 40000, data: null, msg: 'bad', _devMsg: 'debug' },
      { code: 40000, data: null, msg: 'bad', stack: 'stack' },
      { code: 40000, data: null, msg: 'bad', trace: 'trace' },
      { code: 40000.5, data: null, msg: 'bad' },
      { code: 40000, data: null },
    ]) {
      expect(isSignableErrorShell(bad), JSON.stringify(bad)).toBe(false)
    }
  })
})

describe('response-sign 拦截器（v3-only）：白名单 + 会话成功响应才签', () => {
  it('白名单端 GET /w/v1/auth/keys：v3.<e-kid>.<hmac>，HMAC 覆盖 method/path/nonce/status/最终 wire 文本', async () => {
    const res = await createHarness().run()
    const header = res.headers['x-response-sign']
    expect(header).toMatch(/^v3\.e20452\.[0-9a-f]{64}$/)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(
      verifyHeaderV3({
        header,
        bodyText: OK_BODY_TEXT,
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(true)
  })

  it('发送前 body 被替换（字段加密后的最终对象）→ 签的是 res.json 实参，不是 handler 返回值', async () => {
    const encrypted = { ...OK_BODY, data: { B: 'ENCRYPTED-aGVsbG8=' } }
    const res = await createHarness({ finalBody: encrypted }).run()
    expect(res.headers['x-response-sign']).toBeDefined()
    expect(
      verifyHeaderV3({
        header: res.headers['x-response-sign'],
        bodyText: JSON.stringify(encrypted),
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(true)
    // 用 handler 返回值（明文）验不过。
    expect(
      verifyHeaderV3({
        header: res.headers['x-response-sign'],
        bodyText: OK_BODY_TEXT,
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(false)
  })

  it('unicode / 引号 / 换行等特殊字符的最终 JSON 文本按 UTF-8 字节签', async () => {
    const body = { code: 20000, data: { text: '中文 € "quote" \n line' }, msg: 'response.20000' }
    const res = await createHarness({ body }).run()
    expect(
      verifyHeaderV3({
        header: res.headers['x-response-sign'],
        bodyText: JSON.stringify(body),
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(true)
  })

  it('管理写 POST /system/user 签；GET /system/user 不签（方法规则）', async () => {
    const post = await createHarness({ path: '/w/v1/system/user', method: 'POST' }).run()
    expect(post.headers['x-response-sign']).toMatch(/^v3\./)
    const get = await createHarness({ path: '/w/v1/system/user', method: 'GET' }).run()
    expect(get.headers['x-response-sign']).toBeUndefined()
  })

  it('普通端点（/system/user/list）不签 → 无头；policy.extraPaths 追加后签', async () => {
    const plain = await createHarness({ path: '/w/v1/system/user/list', method: 'POST' }).run()
    expect(plain.headers['x-response-sign']).toBeUndefined()
    const added = await createHarness({
      path: '/w/v1/system/user/list',
      method: 'POST',
      policy: policy({ extraPaths: ['/system/user'] }),
    }).run()
    expect(
      verifyHeaderV3({
        header: added.headers['x-response-sign'],
        bodyText: OK_BODY_TEXT,
        nonce: NONCE,
        status: 200,
        method: 'POST',
        path: '/system/user/list',
      }),
    ).toBe(true)
    // extraPaths 只追加、不删共享白名单
    const shared = await createHarness({
      path: '/w/v1/auth/sessions',
      policy: policy({ extraPaths: ['/system/user'] }),
    }).run()
    expect(shared.headers['x-response-sign']).toMatch(/^v3\./)
  })

  it('无会话上下文 + 非设备白名单（v3-pre 普通请求）不签', async () => {
    const h = createHarness()
    h.request.walnutSignV2 = undefined
    h.request.walnutSignV3Pre = { deviceId: DEVICE_ID, nonce: NONCE }
    const res = await h.run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('错误壳（HTTP 200 + code != 20000）默认不签；非 2xx 不签', async () => {
    const err = await createHarness({
      body: { data: null, code: 40000, msg: 'bad request', requestId: 'req-err' },
    }).run()
    expect(err.headers['x-response-sign']).toBeUndefined()
    const non2xx = await createHarness({
      statusCode: 503,
      body: { code: 20000, data: { ok: true }, msg: 'ok' },
    }).run()
    expect(non2xx.headers['x-response-sign']).toBeUndefined()
  })

  it('freeResponse 白名单路径不签（CAP / 回调 / 自定义协议响应）', async () => {
    const res = await createHarness({ freeResponse: true }).run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('缺 nonce（header 与上下文都没有）不签；上下文 nonce 优先于 header', async () => {
    const { nonce: _n, ...contextNoNonce } = makeSessionContext()
    const request = createHarness({ nonceHeader: '' })
    request.request.walnutSignV2 = contextNoNonce
    const res = await request.run()
    expect(res.headers['x-response-sign']).toBeUndefined()

    const fromHeader = createHarness({ nonceHeader: 'header-nonce-1' })
    fromHeader.request.walnutSignV2 = contextNoNonce
    const ok = await fromHeader.run()
    expect(
      verifyHeaderV3({
        header: ok.headers['x-response-sign'],
        bodyText: OK_BODY_TEXT,
        nonce: 'header-nonce-1',
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(true)
  })

  it('v3 会话上下文 aesKey 为空 → 不签（skipped，客户端白名单缺头 fail-closed）', async () => {
    const h = createHarness()
    h.request.walnutSignV2 = makeSessionContext({ aesKey: '' })
    const out = await h.run()
    expect(out.headers['x-response-sign']).toBeUndefined()
  })

  it('setHeader 抛错 / 签名异常不阻断业务响应：body 仍按原样发出，只是没有头（客户端 fail-closed）', async () => {
    const h = createHarness()
    h.response.setHeader = vi.fn(() => {
      throw new Error('headers sent')
    })
    const res = await h.run()
    expect(res.body).toEqual(OK_BODY)
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('非 HTTP 上下文直接放行（不 patch / 不签）', async () => {
    const interceptor = new WalnutAdminInterceptorResponseSign(
      { getAllAndOverride: () => false } as never,
      { get: () => undefined } as never,
    )
    const context = { getType: () => 'rpc' } as unknown as ExecutionContext
    const stream = await interceptor.intercept(context, { handle: () => of({ ok: true }) })
    await expect(firstValueFrom(stream)).resolves.toEqual({ ok: true })
  })
})

describe('response-sign v3 策略（无模式开关）：错误壳 / 追加路径 / 读失败 fail-closed', () => {
  it('策略读失败 → baseline：共享白名单会话签仍签；extraPaths / errorShell 关闭', async () => {
    const ok = await createHarness({ policyReadFails: true }).run()
    expect(ok.headers['x-response-sign']).toMatch(/^v3\./)
    const extra = await createHarness({
      path: '/w/v1/system/user/list',
      method: 'POST',
      policyReadFails: true,
    }).run()
    expect(extra.headers['x-response-sign']).toBeUndefined()
    const err = await createHarness({
      policyReadFails: true,
      body: { data: null, code: 40000, msg: 'bad request', requestId: 'r' },
    }).run()
    expect(err.headers['x-response-sign']).toBeUndefined()
  })

  it('policy.errorShell：安全 4xxxx 壳 → 签 v3、body/status 不改、no-store、可验；5xxxx 不签', async () => {
    const safeBody = { data: null, code: 40119, msg: 'step up required', requestId: 'r' }
    const res = await createHarness({
      policy: policy({ errorShell: true }),
      body: safeBody,
    }).run()
    const header = res.headers['x-response-sign']
    expect(header).toMatch(/^v3\.e20452\.[0-9a-f]{64}$/)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toEqual(safeBody)
    expect(
      verifyHeaderV3({
        header,
        bodyText: JSON.stringify(safeBody),
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(true)

    const unSafe = await createHarness({
      policy: policy({ errorShell: true }),
      body: { data: null, code: 40119, msg: 'step up', _devMsg: 'debug' },
    }).run()
    expect(unSafe.headers['x-response-sign']).toBeUndefined()
    const five = await createHarness({
      policy: policy({ errorShell: true }),
      body: { data: null, code: 50000, msg: 'server' },
    }).run()
    expect(five.headers['x-response-sign']).toBeUndefined()
    const off = await createHarness({
      policy: policy({ errorShell: false }),
      body: safeBody,
    }).run()
    expect(off.headers['x-response-sign']).toBeUndefined()
  })

  it('非 2xx（即使 4xxxx 安全壳）不签', async () => {
    const res = await createHarness({
      policy: policy({ errorShell: true }),
      statusCode: 400,
      body: { data: null, code: 40000, msg: 'bad request' },
    }).run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })
})

describe('r4 设备绑定响应签 kRespDevice（v3-pre 匿名 / sign-free；仅成功响应）', () => {
  const anonPath = '/w/v1/auth/otp/verify'
  const anonBody = { code: 20000, data: { accessToken: 'at' }, msg: 'response.20000' }
  const preAuth = { deviceId: DEVICE_ID, nonce: NONCE }

  function preAuthHarness(options: HarnessOptions = {}) {
    const h = createHarness(options)
    h.request.walnutSignV2 = undefined
    h.request.walnutSignV3Pre = preAuth
    return h
  }

  it('v3-pre 匿名 + policy.anonymous + aesKey 缓存 → kRespDevice 签 v3（与 kResp 域分离）', async () => {
    const res = await preAuthHarness({
      path: anonPath,
      method: 'POST',
      policy: policy({ anonymous: true }),
      cacheAesKey: AES_KEY,
      body: anonBody,
    }).run()
    const header = res.headers['x-response-sign']
    expect(header).toMatch(/^v3\.e\d+\.[0-9a-f]{64}$/)
    expect(
      verifyHeaderV3({
        header,
        bodyText: JSON.stringify(anonBody),
        nonce: NONCE,
        status: 200,
        method: 'POST',
        path: '/auth/otp/verify',
        keyKind: 'device',
      }),
    ).toBe(true)
    // kResp（session 域）验不过
    expect(
      verifyHeaderV3({
        header,
        bodyText: JSON.stringify(anonBody),
        nonce: NONCE,
        status: 200,
        method: 'POST',
        path: '/auth/otp/verify',
      }),
    ).toBe(false)
  })

  it('v3-pre 匿名：policy.anonymous=false / 路径不在匿名白名单 / 缺 aesKey → 不签', async () => {
    const off = await preAuthHarness({
      path: anonPath,
      method: 'POST',
      policy: policy({ anonymous: false }),
      cacheAesKey: AES_KEY,
      body: anonBody,
    }).run()
    expect(off.headers['x-response-sign']).toBeUndefined()
    const notWhitelisted = await preAuthHarness({
      path: '/w/v1/system/user/me/profile',
      method: 'GET',
      policy: policy({ anonymous: true }),
      cacheAesKey: AES_KEY,
    }).run()
    expect(notWhitelisted.headers['x-response-sign']).toBeUndefined()
    const noKey = await preAuthHarness({
      path: anonPath,
      method: 'POST',
      policy: policy({ anonymous: true }),
      cacheAesKey: undefined,
      body: anonBody,
    }).run()
    expect(noKey.headers['x-response-sign']).toBeUndefined()
    // 匿名白名单 + 错误壳 → 不签
    const err = await preAuthHarness({
      path: anonPath,
      method: 'POST',
      policy: policy({ anonymous: true, errorShell: true }),
      cacheAesKey: AES_KEY,
      body: { data: null, code: 40101, msg: 'expired' },
    }).run()
    expect(err.headers['x-response-sign']).toBeUndefined()
  })

  it('mfa-pending v3-pre 命中共享白名单（/system/user/mfa/status）→ 不签（无 sessionKey，无 kResp）', async () => {
    const res = await preAuthHarness({
      path: '/w/v1/system/user/mfa/status',
      method: 'GET',
      policy: policy({ anonymous: true, signFree: true }),
      cacheAesKey: AES_KEY,
    }).run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('sign-free（refresh）+ policy.signFree + 签名 cookie + X-Nonce + aesKey → kRespDevice v3', async () => {
    const refreshBody = { data: { accessToken: 'at' }, code: 20000, msg: 'response.20000' }
    const h = createHarness({
      path: '/w/v1/auth/refresh',
      method: 'POST',
      policy: policy({ signFree: true }),
      deviceCookie: DEVICE_ID,
      cacheAesKey: AES_KEY,
      body: refreshBody,
    })
    h.request.walnutSignV2 = undefined
    const res = await h.run()
    const header = res.headers['x-response-sign']
    expect(header).toMatch(/^v3\.e\d+\.[0-9a-f]{64}$/)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(
      verifyHeaderV3({
        header,
        bodyText: JSON.stringify(refreshBody),
        nonce: NONCE,
        status: 200,
        method: 'POST',
        path: '/auth/refresh',
        keyKind: 'device',
      }),
    ).toBe(true)
  })

  it('sign-free：policy off / 缺 X-Nonce / 缺设备 cookie / 缺 aesKey → 不签；错误壳不签', async () => {
    const base = {
      path: '/w/v1/auth/refresh',
      method: 'POST',
      deviceCookie: DEVICE_ID,
      cacheAesKey: AES_KEY,
    }
    const run = async (options: HarnessOptions) => {
      const h = createHarness({ ...base, ...options })
      h.request.walnutSignV2 = undefined
      return h.run()
    }
    expect(
      (await run({ policy: policy({ signFree: false }) })).headers['x-response-sign'],
    ).toBeUndefined()
    expect(
      (await run({ policy: policy({ signFree: true }), nonceHeader: '' })).headers[
        'x-response-sign'
      ],
    ).toBeUndefined()
    expect(
      (await run({ policy: policy({ signFree: true }), deviceCookie: undefined })).headers[
        'x-response-sign'
      ],
    ).toBeUndefined()
    expect(
      (await run({ policy: policy({ signFree: true }), cacheAesKey: undefined })).headers[
        'x-response-sign'
      ],
    ).toBeUndefined()
    expect(
      (
        await run({
          policy: policy({ signFree: true, errorShell: true }),
          body: { data: null, code: 40101, msg: 'expired', requestId: 'r' },
        })
      ).headers['x-response-sign'],
    ).toBeUndefined()
  })
})

describe('response-sign 指标', () => {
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
