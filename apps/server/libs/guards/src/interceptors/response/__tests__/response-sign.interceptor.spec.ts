import type { CallHandler, ExecutionContext } from '@nestjs/common'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdf } from 'node:crypto'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminConstDecoratorFreeResponseMetadataKey,
  WalnutAdminConstDecoratorResponseSignBootstrapMetadataKey,
} from '@walnut-server/const/decorator/response'
import { AUTH_METRIC_NAMES, AuthMetricsService, MetricsService } from '@walnut-server/observability'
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
 * 响应签名拦截器（**v3-only**，无路径策略）。
 *
 * 核心断言：已验签会话（`sk1-`）成功壳全路径签 kResp，安全 4xxxx 错误壳默认签；
 * 无会话上下文但可定位设备 aesKey + nonce 时，成功壳全路径签 kRespDevice（错误壳不强制）；
 * `@FreeResponse` 最先短路；无材料/缺 nonce/不安全壳不签；发送点不阻断业务。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const SESSION_KEY_HASH = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const KID = `e${EPOCH}`
const NONCE = '0123456789abcdef0123456789abcdef'
const VECTOR_BODY = '{"code":20000,"data":{"v":1}}'
const VECTOR_KEY_HEX = 'fe086b85df5f8c32eb4eeba2681ccd2ffd30665b5525042e3db9ac657e5207f6'
const DEVICE_ID = 'd1_abcdef0123456789abcdef0123456789'

const OK_BODY = {
  data: { B: 'encrypted-response-field-value' },
  code: 20000,
  msg: 'response.20000',
  requestId: 'req-1',
}
const OK_BODY_TEXT = JSON.stringify(OK_BODY)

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
  metrics?: AuthMetricsService
  nonceHeader?: string
  freeResponse?: boolean
  responseSignBootstrap?: boolean
  statusCode?: number
  body?: unknown
  finalBody?: unknown
  cacheAesKey?: string | null
  deviceCookie?: string
  preAuthContext?: unknown
}

function createHarness(options: HarnessOptions = {}) {
  const path = options.path ?? '/w/v1/system/user/list'
  const request: SpecRequest = {
    method: options.method ?? 'GET',
    path,
    url: path,
    headers: {
      ...(options.nonceHeader === undefined
        ? { 'x-nonce': NONCE }
        : { 'x-nonce': options.nonceHeader }),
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
    getAllAndOverride: (key: string) => {
      if (key === WalnutAdminConstDecoratorFreeResponseMetadataKey.FREE_RESPONSE) {
        return options.freeResponse === true
      }
      if (
        key === WalnutAdminConstDecoratorResponseSignBootstrapMetadataKey.RESPONSE_SIGN_BOOTSTRAP
      ) {
        return options.responseSignBootstrap === true
      }
      return undefined
    },
  }
  const configService = {
    get: (key: string) =>
      key === 'app.api.prefix' ? 'w' : key === 'app.api.version' ? '1' : undefined,
  }
  const cacheSignService =
    'cacheAesKey' in options
      ? { getAesKeyCache: async () => options.cacheAesKey ?? null }
      : undefined

  const interceptor = new WalnutAdminInterceptorResponseSign(
    reflector as never,
    configService as never,
    options.metrics,
    cacheSignService as never,
  )
  const next: CallHandler = { handle: () => of(options.body ?? OK_BODY) }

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

function preAuthHarness(options: HarnessOptions = {}) {
  const h = createHarness(options)
  h.request.walnutSignV2 = undefined
  h.request.walnutSignV3Pre = options.preAuthContext ?? { deviceId: DEVICE_ID, nonce: NONCE }
  return h
}

/** 测试侧独立 v3 验签（Node crypto；不复用被测 buildResponseSignRawV3 内部逻辑）。 */
/**
 * 异步 HKDF：同步 `hkdfSync` 的 DERIVEBITSREQUEST async 资源永不 destroy，会被泄漏检测误记为泄漏；
 * 仅替代测试自身的公式验算，生产侧同步 HKDF（response-sign.ts）仍会作为已知 Node 假阳性出现。
 */
async function hkdfAsync(ikm: Buffer, salt: Buffer, info: Buffer, length: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    hkdf('sha256', ikm, salt, info, length, (error, derivedKey) => {
      if (error) reject(error)
      else resolve(Buffer.from(derivedKey))
    })
  })
}

async function verifyHeaderV3(input: {
  header: string | undefined
  bodyText: string
  nonce: string
  status: number
  method: string
  path: string
  keyKind?: 'session' | 'device'
  aesKey?: string
}): Promise<boolean> {
  const matched = /^v3\.(e\d+)\.([0-9a-f]{64})$/.exec(input.header ?? '')
  if (matched === null) return false
  const epoch = Number(matched[1]!.slice(1))
  const aesKey = input.aesKey ?? AES_KEY
  const key =
    input.keyKind === 'device'
      ? await hkdfAsync(
          createHash('sha256').update(Buffer.from(aesKey, 'utf8')).digest(),
          Buffer.from(aesKey, 'utf8'),
          Buffer.from(`walnut-reqsign-v2:anon:resp:${epoch}`, 'utf8'),
          32,
        )
      : await hkdfAsync(
          SESSION_KEY_HASH,
          Buffer.from(aesKey, 'utf8'),
          Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
          32,
        )
  const bodyHash = createHash('sha256').update(input.bodyText, 'utf8').digest('hex')
  const method = input.method.toUpperCase()
  const path = input.path.toLowerCase()
  const raw =
    `resp-v3\n${Buffer.byteLength(method, 'utf8')}:${method}\n` +
    `${Buffer.byteLength(path, 'utf8')}:${path}\n` +
    `${Buffer.byteLength(input.nonce, 'utf8')}:${input.nonce}\n` +
    `${Buffer.byteLength(String(input.status), 'utf8')}:${input.status}\n` +
    `64:${bodyHash}\n`
  return createHmac('sha256', key).update(raw, 'utf8').digest('hex') === matched[2]
}

describe('response-sign 服务端 helper（v3-only canonical / 密钥派生）', () => {
  it('kResp 固定向量与 kRespDevice 域分离', async () => {
    const sessionKey = deriveResponseSignKey({
      authSessionKeyHash: SESSION_KEY_HASH,
      aesKey: AES_KEY,
      epoch: EPOCH,
    })
    expect(sessionKey.toString('hex')).toBe(VECTOR_KEY_HEX)
    const deviceKey = deriveResponseSignDeviceKey({ aesKey: AES_KEY, epoch: EPOCH })
    expect(deviceKey.toString('hex')).toBe(
      '1a1e9dd0ab98822e4208d397b39481ffd411d0bb999d35b8bdecc595606c1392',
    )
    expect(deviceKey.equals(sessionKey)).toBe(false)
    expect(() => deriveResponseSignDeviceKey({ aesKey: '', epoch: EPOCH })).toThrow()
    expect(() => deriveResponseSignDeviceKey({ aesKey: AES_KEY, epoch: -1 })).toThrow()
    expect(() =>
      deriveResponseSignKey({ authSessionKeyHash: Buffer.alloc(0), aesKey: AES_KEY, epoch: EPOCH }),
    ).toThrow()
  })

  it('共享 raw 与常数单一真源；独立向量逐字节一致', async () => {
    expect(RESPONSE_SIGN_HKDF_INFO_PREFIX).toBe(CONTRACT_RESPONSE_SIGN_HKDF_INFO_PREFIX)
    expect(RESPONSE_SIGN_DEVICE_HKDF_INFO_PREFIX).toBe('walnut-reqsign-v2:anon:resp:')
    expect(CONTRACT_RESPONSE_SIGN_V3_RAW_PREFIX).toBe('resp-v3')
    expect(buildResponseSignRawV3).toBe(contractBuildResponseSignRawV3)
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
    const key = deriveResponseSignKey({
      authSessionKeyHash: SESSION_KEY_HASH,
      aesKey: AES_KEY,
      epoch: EPOCH,
    })
    const header = signResponseBodyV3({
      key,
      kid: KID,
      method: 'GET',
      path: '/auth/keys',
      requestNonce: NONCE,
      status: 200,
      bodyText: VECTOR_BODY,
    })
    expect(
      await verifyHeaderV3({
        header,
        bodyText: VECTOR_BODY,
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(true)
    expect(
      await verifyHeaderV3({
        header,
        bodyText: `${VECTOR_BODY} `,
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(false)
  })

  it('上下文只接受完整的 v3 会话或 v3-pre 设备上下文', () => {
    expect(readResponseSignSessionContext({ walnutSignV2: makeSessionContext() })).toMatchObject({
      kid: KID,
      epoch: EPOCH,
      factor: 'session-key',
      aesKey: AES_KEY,
    })
    const jsonHash = { type: 'Buffer', data: [...SESSION_KEY_HASH] }
    expect(
      readResponseSignSessionContext({
        walnutSignV2: makeSessionContext({ sessionKeyHash: jsonHash }),
      })?.sessionKeyHash?.equals(SESSION_KEY_HASH),
    ).toBe(true)
    for (const override of [
      { factor: 'dual-factor' },
      { factor: 'single-factor' },
      { sessionKeyHash: null },
      { aesKey: '' },
      { kid: '' },
      { epoch: 1.5 },
      { epoch: -1 },
    ]) {
      expect(
        readResponseSignSessionContext({ walnutSignV2: makeSessionContext(override) }),
      ).toBeNull()
    }
    expect(readResponseSignSessionContext({})).toBeNull()
    expect(
      readResponseSignPreAuthDeviceContext({
        walnutSignV3Pre: { deviceId: DEVICE_ID, nonce: NONCE },
      }),
    ).toEqual({ deviceId: DEVICE_ID, nonce: NONCE })
    expect(readResponseSignPreAuthDeviceContext({})).toBeNull()
    expect(
      readResponseSignPreAuthDeviceContext({ walnutSignV3Pre: { deviceId: '', nonce: NONCE } }),
    ).toBeNull()
    expect(
      readResponseSignPreAuthDeviceContext({ walnutSignV3Pre: { deviceId: DEVICE_ID, nonce: '' } }),
    ).toBeNull()
  })

  it('isSignableErrorShell：仅安全 4xxxx 壳；诊断字段/5xxxx/非对象拒绝', () => {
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

describe('已验签 v3 会话：成功壳全路径签 kResp，安全错误壳默认签', () => {
  it.each([
    ['/w/v1/auth/keys', '/auth/keys'],
    ['/w/v1/system/user/list', '/system/user/list'],
    ['/w/v1/auth/permissions', '/auth/permissions'],
    ['/w/v1/app/monitor/server/cpu', '/app/monitor/server/cpu'],
  ])('成功壳 %s 签 kResp，含最终 wire 哈希与 no-store', async (rawPath, businessPath) => {
    const res = await createHarness({ path: rawPath }).run()
    const header = res.headers['x-response-sign']
    expect(header).toMatch(/^v3\.e20452\.[0-9a-f]{64}$/)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(
      await verifyHeaderV3({
        header,
        bodyText: OK_BODY_TEXT,
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: businessPath,
      }),
    ).toBe(true)
  })

  it('字段加密等发送前变换后的最终 res.json 文本被签', async () => {
    const encrypted = { ...OK_BODY, data: { B: 'ENCRYPTED-aGVsbG8=' } }
    const res = await createHarness({ path: '/w/v1/auth/keys', finalBody: encrypted }).run()
    expect(res.headers['x-response-sign']).toBeDefined()
    expect(
      await verifyHeaderV3({
        header: res.headers['x-response-sign'],
        bodyText: JSON.stringify(encrypted),
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(true)
    expect(
      await verifyHeaderV3({
        header: res.headers['x-response-sign'],
        bodyText: OK_BODY_TEXT,
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(false)
  })

  it('安全 4xxxx 错误壳默认签、不改 body/status；无需 policy', async () => {
    const safeBody = { data: null, code: 40119, msg: 'step up required', requestId: 'r' }
    const res = await createHarness({ body: safeBody }).run()
    expect(res.headers['x-response-sign']).toMatch(/^v3\.e20452\.[0-9a-f]{64}$/)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toEqual(safeBody)
    expect(
      await verifyHeaderV3({
        header: res.headers['x-response-sign'],
        bodyText: JSON.stringify(safeBody),
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/system/user/list',
      }),
    ).toBe(true)
  })

  it.each([
    ['带诊断 _devMsg 的错误壳', { data: null, code: 40119, msg: 'step up', _devMsg: 'debug' }],
    ['5xxxx 错误壳', { data: null, code: 50000, msg: 'server' }],
    ['有 data 的 4xxxx 壳', { data: { detail: 1 }, code: 40000, msg: 'bad' }],
  ])('%s 不签', async (_name, body) => {
    const res = await createHarness({ body }).run()
    expect(res.headers['x-response-sign']).toBeUndefined()
    expect(res.headers['cache-control']).toBeUndefined()
  })

  it('非 2xx、非成功信封或非安全错误壳不签', async () => {
    const non2xx = await createHarness({
      statusCode: 503,
      body: { code: 20000, data: { ok: true }, msg: 'ok' },
    }).run()
    expect(non2xx.headers['x-response-sign']).toBeUndefined()
    const nonEnvelope = await createHarness({ statusCode: 200, body: { ok: true } }).run()
    expect(nonEnvelope.headers['x-response-sign']).toBeUndefined()
  })

  it('缺 nonce / 会话材料缺失不签；缺材料不降级到设备签', async () => {
    const { nonce: _nonce, ...noNonceContext } = makeSessionContext()
    const noNonce = createHarness({ nonceHeader: '' })
    noNonce.request.walnutSignV2 = noNonceContext
    expect((await noNonce.run()).headers['x-response-sign']).toBeUndefined()

    const noAes = createHarness()
    noAes.request.walnutSignV2 = makeSessionContext({ aesKey: '' })
    expect((await noAes.run()).headers['x-response-sign']).toBeUndefined()

    const noHash = createHarness()
    noHash.request.walnutSignV2 = makeSessionContext({ sessionKeyHash: null })
    expect((await noHash.run()).headers['x-response-sign']).toBeUndefined()
  })

  it('@FreeResponse 最先短路：即使有完整会话上下文也绝不签', async () => {
    const res = await createHarness({ freeResponse: true }).run()
    expect(res.headers['x-response-sign']).toBeUndefined()
    expect(res.headers['cache-control']).toBeUndefined()
  })

  it('签名材料引导端点短路：已验签会话成功壳也不签（客户端此刻无 aesKey 可验）', async () => {
    const res = await createHarness({
      path: '/w/v1/security/sign/aes-key',
      method: 'POST',
      responseSignBootstrap: true,
    }).run()
    expect(res.headers['x-response-sign']).toBeUndefined()
    expect(res.headers['cache-control']).toBeUndefined()
  })

  it('签名/写头异常不阻断业务响应，只是无头', async () => {
    const h = createHarness()
    h.response.setHeader = vi.fn(() => {
      throw new Error('headers sent')
    })
    const res = await h.run()
    expect(res.body).toEqual(OK_BODY)
    expect(res.headers['x-response-sign']).toBeUndefined()
  })
})

describe('无会话上下文：可定位设备 aesKey + nonce 时成功壳全路径签 kRespDevice', () => {
  it('v3-pre 已验证设备上下文 + aesKey 缓存 → 任意路径成功壳设备签', async () => {
    const res = await preAuthHarness({
      path: '/w/v1/system/user/me/profile',
      cacheAesKey: AES_KEY,
      body: { data: { ok: true }, code: 20000, msg: 'response.20000' },
    }).run()
    const header = res.headers['x-response-sign']
    expect(header).toMatch(/^v3\.e\d+\.[0-9a-f]{64}$/)
    expect(
      await verifyHeaderV3({
        header,
        bodyText: JSON.stringify({ data: { ok: true }, code: 20000, msg: 'response.20000' }),
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/system/user/me/profile',
        keyKind: 'device',
      }),
    ).toBe(true)
    expect(
      await verifyHeaderV3({
        header,
        bodyText: JSON.stringify({ data: { ok: true }, code: 20000, msg: 'response.20000' }),
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/system/user/me/profile',
      }),
    ).toBe(false)
  })

  it('sign-free（refresh）签名设备 cookie + nonce + aesKey → 任意路径成功壳设备签', async () => {
    const h = createHarness({
      path: '/w/v1/auth/refresh',
      method: 'POST',
      deviceCookie: DEVICE_ID,
      cacheAesKey: AES_KEY,
      body: { data: { accessToken: 'at' }, code: 20000, msg: 'response.20000' },
    })
    h.request.walnutSignV2 = undefined
    const res = await h.run()
    expect(res.headers['x-response-sign']).toMatch(/^v3\.e\d+\.[0-9a-f]{64}$/)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(
      await verifyHeaderV3({
        header: res.headers['x-response-sign'],
        bodyText: JSON.stringify({
          data: { accessToken: 'at' },
          code: 20000,
          msg: 'response.20000',
        }),
        nonce: NONCE,
        status: 200,
        method: 'POST',
        path: '/auth/refresh',
        keyKind: 'device',
      }),
    ).toBe(true)
  })

  it('设备计划安全错误壳不签（只签成功壳）', async () => {
    const res = await preAuthHarness({
      cacheAesKey: AES_KEY,
      body: { data: null, code: 40101, msg: 'expired', requestId: 'r' },
    }).run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('缺 nonce / 无可信设备定位 / 缺 aesKey / 无会话无材料 → 均不签', async () => {
    const noNonce = createHarness({
      cacheAesKey: AES_KEY,
      deviceCookie: DEVICE_ID,
      nonceHeader: '',
    })
    noNonce.request.walnutSignV2 = undefined
    expect((await noNonce.run()).headers['x-response-sign']).toBeUndefined()

    const noDevice = preAuthHarness({ cacheAesKey: AES_KEY })
    noDevice.request.walnutSignV3Pre = undefined
    noDevice.request.headers['x-nonce'] = NONCE
    expect((await noDevice.run()).headers['x-response-sign']).toBeUndefined()

    const noKey = await preAuthHarness({ cacheAesKey: null }).run()
    expect(noKey.headers['x-response-sign']).toBeUndefined()

    const neither = createHarness()
    neither.request.walnutSignV2 = undefined
    expect((await neither.run()).headers['x-response-sign']).toBeUndefined()
  })
})

describe('response-sign 指标与非 HTTP 上下文', () => {
  it('成功/错误壳计 signed，FreeResponse 计 skipped', async () => {
    const metrics = new MetricsService()
    const authMetrics = new AuthMetricsService(metrics)
    expect(
      (await createHarness({ metrics: authMetrics }).run()).headers['x-response-sign'],
    ).toBeDefined()
    const safeError = { data: null, code: 40000, msg: 'bad request', requestId: 'r' }
    expect(
      (await createHarness({ metrics: authMetrics, body: safeError }).run()).headers[
        'x-response-sign'
      ],
    ).toBeDefined()
    expect(
      (await createHarness({ metrics: authMetrics, freeResponse: true }).run()).headers[
        'x-response-sign'
      ],
    ).toBeUndefined()
    const metric = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.signResponses)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    const byResult = (result: string) =>
      metric.values.find((entry) => entry.labels.result === result)?.value
    expect(byResult('signed')).toBe(2)
    expect(byResult('skipped')).toBe(1)
  })

  it('非 HTTP 上下文直接放行，不 patch 响应', async () => {
    const interceptor = new WalnutAdminInterceptorResponseSign(
      { getAllAndOverride: () => false } as never,
      { get: () => undefined } as never,
    )
    const context = { getType: () => 'rpc' } as unknown as ExecutionContext
    const stream = await interceptor.intercept(context, { handle: () => of({ ok: true }) })
    await expect(firstValueFrom(stream)).resolves.toEqual({ ok: true })
  })
})
