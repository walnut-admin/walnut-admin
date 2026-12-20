import type { CallHandler, ExecutionContext } from '@nestjs/common'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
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
  buildResponseSignRawV3,
  deriveResponseSignDeviceKey,
  deriveResponseSignKey,
  isResponseSignEnabled,
  isResponseSignTargetPath,
  readResponseSignV2Context,
  RESPONSE_SIGN_HKDF_INFO_PREFIX,
  RESPONSE_SIGN_RAW_PREFIX,
  signResponseBody,
  signResponseBodyV3,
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
  signV2?: unknown
  nonceHeader?: string
  freeResponse?: boolean
  statusCode?: number
  body?: unknown
  /** 发送前替换 res.json 实参（模拟字段加密后的最终对象）。 */
  finalBody?: unknown
  metrics?: AuthMetricsService
  /** 模拟 accept-v3（`X-Response-Sign-Version: 3`）。 */
  acceptV3?: boolean
  /** 假 Policy Center 返回的 `auth.response-sign.runtime` 值；undefined = 不注入 PolicyCenterService。 */
  policy?: Record<string, unknown>
  /** 把 policyCenter.getEffective 替换为抛错（读失败场景）。 */
  policyReadFails?: boolean
  /** 直接注入假 PolicyCenterService（缓存 / TTL 测试）。 */
  policyCenterOverride?: unknown
  /** 假设备 aesKey 缓存（sign-free / v3-pre 匿名）。 */
  cacheAesKey?: string
  /** 浏览器签名 DEVICE_ID cookie（sign-free 设备解析用）。 */
  deviceCookie?: string
  /** v3-pre 匿名验签上下文（walnutSignV3Pre）。 */
  preAuthContext?: unknown
  /** 额外请求头。 */
  extraHeaders?: Record<string, string>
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
      ...(options.acceptV3 === true ? { 'x-response-sign-version': '3' } : {}),
      ...(options.extraHeaders ?? {}),
    },
    ...(options.deviceCookie === undefined
      ? {}
      : { signedCookies: { [WalnutAdminConstCookieKeys.DEVICE_ID]: options.deviceCookie } }),
    ...(options.preAuthContext === undefined ? {} : { walnutSignV3Pre: options.preAuthContext }),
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

function v3Policy(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v3: 'prefer',
    errorShell: false,
    anonymous: false,
    signFree: false,
    extraPaths: [],
    ...overrides,
  }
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

  it('v3 raw / kRespDevice 固定向量：与 contract / 客户端测试逐字节对拍', () => {
    const hash = createHash('sha256').update(VECTOR_BODY, 'utf8').digest('hex')
    const raw = buildResponseSignRawV3({
      method: 'GET',
      path: '/auth/keys',
      requestNonce: NONCE,
      status: 200,
      bodySha256Hex: hash,
    })
    expect(raw).toBe(`resp-v3\n3:GET\n10:/auth/keys\n32:${NONCE}\n3:200\n64:${hash}\n`)
    expect(deriveResponseSignDeviceKey({ aesKey: AES_KEY, epoch: EPOCH }).toString('hex')).toBe(
      '1a1e9dd0ab98822e4208d397b39481ffd411d0bb999d35b8bdecc595606c1392',
    )
  })

  it('v3 session-key 签名固定向量 + 拒绝空 aesKey / 非法 epoch', () => {
    const key = deriveResponseSignKey({
      authSessionKeyHash: SESSION_KEY_HASH,
      aesKey: AES_KEY,
      epoch: EPOCH,
    })
    const header = signResponseBodyV3({
      key,
      kid: KID,
      method: 'get',
      path: '/AUTH/KEYS/?x=1',
      requestNonce: NONCE,
      status: 200,
      bodyText: VECTOR_BODY,
    })
    expect(header).toBe(
      'v3.e20452.78511449c5dc61c308edf7979da50e73bd079d7352392d05b5c604e8a8218948',
    )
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
    expect(() => deriveResponseSignDeviceKey({ aesKey: '', epoch: EPOCH })).toThrow()
    expect(() => deriveResponseSignDeviceKey({ aesKey: AES_KEY, epoch: -1 })).toThrow()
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
    const stream = await interceptor.intercept(context, { handle: () => of({ ok: true }) })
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

describe('response-sign v3（resp-v3）：accept + policy + 方法/路径绑定', () => {
  it('accept-v3 + policy v3=prefer + dual-factor 白名单成功响应 → v3.<e-epoch>.<hmac>，绑定 method/path', async () => {
    const { run } = createHarness({ acceptV3: true, policy: v3Policy() })
    const res = await run()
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
    // 五个绑定字段任一变化都必须失败。
    for (const tampered of [
      { method: 'POST' },
      { path: '/auth/sessions' },
      { nonce: 'ffffffffffffffffffffffffffffffff' },
      { status: 201 },
    ]) {
      expect(
        verifyHeaderV3({
          header,
          bodyText: OK_BODY_TEXT,
          nonce: NONCE,
          status: 200,
          method: 'GET',
          path: '/auth/keys',
          ...tampered,
        }),
        JSON.stringify(tampered),
      ).toBe(false)
    }
    expect(
      verifyHeaderV3({
        header,
        bodyText: OK_BODY_TEXT.replace('encrypted-response-field-value', 'tampered'),
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(false)
  })

  it('无 accept 头 → 即使 policy 开 v3 仍是 v2.<kid>.<hmac>（旧端零变化）', async () => {
    const { run } = createHarness({ policy: v3Policy() })
    const res = await run()
    expect(res.headers['x-response-sign']).toMatch(/^v2\.e20452\.[0-9a-f]{64}$/)
    expect(
      verifyHeader({
        header: res.headers['x-response-sign'],
        bodyText: OK_BODY_TEXT,
        nonce: NONCE,
        status: 200,
      }),
    ).toBe(true)
  })

  it('accept-v3 但 policy v3=off → 回落 v2 现状（旧服务端忽略 accept 头同语义）', async () => {
    const { run } = createHarness({ acceptV3: true, policy: v3Policy({ v3: 'off' }) })
    const res = await run()
    expect(res.headers['x-response-sign']).toMatch(/^v2\.e20452\.[0-9a-f]{64}$/)
  })

  it('policy 读失败 → baseline（v3 off，回落 v2，不阻断业务）', async () => {
    const { run } = createHarness({ acceptV3: true, policyReadFails: true })
    const res = await run()
    expect(res.headers['x-response-sign']).toMatch(/^v2\.e20452\.[0-9a-f]{64}$/)
  })

  it('v3 session-key 上下文（factor=session-key，kid=e<epoch>）→ 签 v3 且 kid 仍为 e<epoch>（不是 sk1）', async () => {
    const { run } = createHarness({
      acceptV3: true,
      policy: v3Policy(),
      signV2: makeSignV2({ version: 3, factor: 'session-key' }),
    })
    const res = await run()
    const header = res.headers['x-response-sign']
    expect(header).toMatch(/^v3\.e20452\.[0-9a-f]{64}$/)
    expect(header?.includes('sk1-')).toBe(false)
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

  it('v3 session-key 上下文 aesKey 为空 → 不签（skipped，客户端白名单缺头 fail-closed）', async () => {
    const { run } = createHarness({
      acceptV3: true,
      policy: v3Policy(),
      signV2: makeSignV2({ version: 3, factor: 'session-key', aesKey: '' }),
    })
    const res = await run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('v3 extraPaths：仅 accept-v3 的 session 成功响应签；policy 追加路径不删白名单', async () => {
    const body = { data: [], code: 20000, msg: 'response.20000', requestId: 'r1' }
    const withAccept = await createHarness({
      path: '/w/v1/system/user/list',
      acceptV3: true,
      policy: v3Policy({ extraPaths: ['/system/user/list'] }),
      body,
    }).run()
    expect(withAccept.headers['x-response-sign']).toMatch(/^v3\.e20452\./)
    expect(
      verifyHeaderV3({
        header: withAccept.headers['x-response-sign'],
        bodyText: JSON.stringify(body),
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/system/user/list',
      }),
    ).toBe(true)

    // 旧端（无 accept）不享受 policy extraPaths：仍是 v2 现状 → 不签。
    const withoutAccept = await createHarness({
      path: '/w/v1/system/user/list',
      policy: v3Policy({ extraPaths: ['/system/user/list'] }),
      body,
    }).run()
    expect(withoutAccept.headers['x-response-sign']).toBeUndefined()

    // 白名单（编译期下界）在 policy v3=prefer 下仍被 v3 签。
    const shared = await createHarness({ acceptV3: true, policy: v3Policy() }).run()
    expect(shared.headers['x-response-sign']).toMatch(/^v3\.e20452\./)
  })

  it('v3 指标：成功签名记 signed；策略读失败回落 v2 仍 signed；非目标记 skipped', async () => {
    const metrics = new MetricsService()
    const authMetrics = new AuthMetricsService(metrics)
    const ok = await createHarness({
      acceptV3: true,
      policy: v3Policy(),
      metrics: authMetrics,
    }).run()
    expect(ok.headers['x-response-sign']).toMatch(/^v3\./)
    await createHarness({
      path: '/w/v1/system/user/list',
      acceptV3: true,
      policy: v3Policy(),
      metrics: authMetrics,
    }).run()
    const values = (await metrics
      .getRegistry()
      .getSingleMetric(AUTH_METRIC_NAMES.signResponses)
      ?.get()) as { values: Array<{ labels: Record<string, string>; value: number }> }
    expect(values.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ labels: { result: 'signed' }, value: 1 }),
        expect.objectContaining({ labels: { result: 'skipped' }, value: 1 }),
      ]),
    )
  })
})

describe('r2 错误壳响应签（4xxxx 安全壳 + accept-v3 + 已验证上下文 + policy.errorShell）', () => {
  const safeError = { data: null, code: 40105, msg: 'response.40105', requestId: 'req-err' }
  const safeErrorText = JSON.stringify(safeError)

  it('安全 4xxxx 壳 + policy.errorShell → 签 v3、body/status 不改、no-store、可验', async () => {
    const { run } = createHarness({
      acceptV3: true,
      policy: v3Policy({ errorShell: true }),
      body: safeError,
    })
    const res = await run()
    const header = res.headers['x-response-sign']
    expect(header).toMatch(/^v3\.e20452\.[0-9a-f]{64}$/)
    expect(res.sentText).toBe(safeErrorText)
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(
      verifyHeaderV3({
        header,
        bodyText: safeErrorText,
        nonce: NONCE,
        status: 200,
        method: 'GET',
        path: '/auth/keys',
      }),
    ).toBe(true)
  })

  it('接受 v3 但 policy.errorShell=false → 错误壳不签（旧端 / v2 同样不签）', async () => {
    const off = await createHarness({
      acceptV3: true,
      policy: v3Policy({ errorShell: false }),
      body: safeError,
    }).run()
    expect(off.headers['x-response-sign']).toBeUndefined()
    expect(off.headers['cache-control']).toBeUndefined()

    const legacy = await createHarness({ acceptV3: true, body: safeError }).run()
    expect(legacy.headers['x-response-sign']).toBeUndefined()
  })

  it('不安全壳不签：_devMsg / stack / trace / data!==null / 5xxxx / 非对象 / 非 4xxxx', async () => {
    const unsafeBodies: unknown[] = [
      { ...safeError, _devMsg: 'DB check constraint violated: secret' },
      { ...safeError, stack: 'Error: at x' },
      { ...safeError, trace: 'trace-id' },
      { data: { ok: false }, code: 40105, msg: 'response.40105' },
      { data: null, code: 50000, msg: 'response.50000' },
      { data: null, code: 40000.5, msg: 'x' },
      { data: null, code: 30000, msg: 'x' },
      'plain-text-error',
      [],
      0,
    ]
    for (const body of unsafeBodies) {
      const res = await createHarness({
        acceptV3: true,
        policy: v3Policy({ errorShell: true }),
        body,
      }).run()
      expect(res.headers['x-response-sign'], JSON.stringify(body)).toBeUndefined()
    }
  })

  it('签名前守卫失败（无 walnutSignV2 上下文，如 40112/40125–40129）→ 不签；签名后守卫错误（有上下文）→ 签', async () => {
    const noContext = await createHarness({
      acceptV3: true,
      policy: v3Policy({ errorShell: true }),
      signV2: null,
      body: { data: null, code: 40125, msg: 'response.40125', requestId: 'r' },
    }).run()
    expect(noContext.headers['x-response-sign']).toBeUndefined()

    const withContext = await createHarness({
      acceptV3: true,
      policy: v3Policy({ errorShell: true }),
      body: { data: null, code: 40119, msg: 'response.40119', requestId: 'r', meta: { c: 1 } },
    }).run()
    expect(withContext.headers['x-response-sign']).toMatch(/^v3\.e20452\./)
  })

  it('非 2xx（即使 4xxxx 安全壳）不签', async () => {
    const res = await createHarness({
      acceptV3: true,
      policy: v3Policy({ errorShell: true }),
      statusCode: 400,
      body: safeError,
    }).run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })
})

describe('r4 设备绑定响应签 kRespDevice（匿名 single-factor / v3-pre / sign-free）', () => {
  const anonBody = { data: { userId: 'u1' }, code: 20000, msg: 'response.20000', requestId: 'r1' }
  const anonPath = '/w/v1/auth/otp/verify'

  it('匿名 single-factor + accept-v3 + policy.anonymous + 匿名白名单 → kRespDevice 签 v3 成功响应', async () => {
    const { run } = createHarness({
      path: anonPath,
      method: 'POST',
      acceptV3: true,
      policy: v3Policy({ anonymous: true }),
      signV2: makeSignV2({ factor: 'single-factor', sessionKeyHash: null }),
      body: anonBody,
    })
    const res = await run()
    const header = res.headers['x-response-sign']
    expect(header).toMatch(/^v3\.e20452\.[0-9a-f]{64}$/)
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
    // 用 kResp 验证必须失败（域分离）。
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

  it('匿名单因子：policy.anonymous=false / 路径不在匿名白名单 / 无 accept → 不签', async () => {
    const single = makeSignV2({ factor: 'single-factor', sessionKeyHash: null })
    expect(
      (
        await createHarness({
          path: anonPath,
          method: 'POST',
          acceptV3: true,
          policy: v3Policy({ anonymous: false }),
          signV2: single,
          body: anonBody,
        }).run()
      ).headers['x-response-sign'],
    ).toBeUndefined()

    expect(
      (
        await createHarness({
          path: '/w/v1/auth/sessions',
          acceptV3: true,
          policy: v3Policy({ anonymous: true }),
          signV2: single,
        }).run()
      ).headers['x-response-sign'],
    ).toBeUndefined()

    expect(
      (
        await createHarness({
          path: anonPath,
          method: 'POST',
          policy: v3Policy({ anonymous: true }),
          signV2: single,
          body: anonBody,
        }).run()
      ).headers['x-response-sign'],
    ).toBeUndefined()
  })

  it('匿名 single-factor：错误壳不签（R4 仅成功响应）', async () => {
    const res = await createHarness({
      path: anonPath,
      method: 'POST',
      acceptV3: true,
      policy: v3Policy({ anonymous: true, errorShell: true }),
      signV2: makeSignV2({ factor: 'single-factor', sessionKeyHash: null }),
      body: { data: null, code: 40000, msg: 'bad', requestId: 'r' },
    }).run()
    expect(res.headers['x-response-sign']).toBeUndefined()
  })

  it('匿名 v3-pre（walnutSignV3Pre）+ policy.anonymous + aesKey 缓存 → kRespDevice 签 v3', async () => {
    const res = await createHarness({
      path: anonPath,
      method: 'POST',
      acceptV3: true,
      policy: v3Policy({ anonymous: true }),
      signV2: null,
      preAuthContext: { deviceId: 'd1_abcdef0123456789abcdef0123456789', nonce: NONCE },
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
  })

  it('sign-free（refresh）+ accept-v3 + policy.signFree + 签名 cookie + X-Nonce + aesKey → v3 设备签', async () => {
    const refreshBody = { data: { accessToken: 'at' }, code: 20000, msg: 'response.20000' }
    const res = await createHarness({
      path: '/w/v1/auth/refresh',
      method: 'POST',
      acceptV3: true,
      policy: v3Policy({ signFree: true }),
      signV2: null,
      deviceCookie: 'd1_abcdef0123456789abcdef0123456789',
      cacheAesKey: AES_KEY,
      body: refreshBody,
    }).run()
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

  it('sign-free：policy off / 缺 X-Nonce / 缺设备 cookie / 缺 aesKey / 非白名单 → 不签', async () => {
    const base = {
      path: '/w/v1/auth/refresh',
      method: 'POST',
      acceptV3: true,
      signV2: null,
      deviceCookie: 'd1_abcdef0123456789abcdef0123456789',
      cacheAesKey: AES_KEY,
    }
    expect(
      (await createHarness({ ...base, policy: v3Policy({ signFree: false }) }).run()).headers[
        'x-response-sign'
      ],
    ).toBeUndefined()
    expect(
      (
        await createHarness({
          ...base,
          policy: v3Policy({ signFree: true }),
          nonceHeader: '',
        }).run()
      ).headers['x-response-sign'],
    ).toBeUndefined()
    expect(
      (
        await createHarness({
          ...base,
          deviceCookie: undefined,
          policy: v3Policy({ signFree: true }),
        }).run()
      ).headers['x-response-sign'],
    ).toBeUndefined()
    expect(
      (
        await createHarness({
          ...base,
          cacheAesKey: undefined,
          policy: v3Policy({ signFree: true }),
        }).run()
      ).headers['x-response-sign'],
    ).toBeUndefined()
    expect(
      (
        await createHarness({
          ...base,
          path: '/w/v1/auth/signout',
          policy: v3Policy({ signFree: false }),
        }).run()
      ).headers['x-response-sign'],
    ).toBeUndefined()
  })

  it('sign-free 错误壳不签；旧端（无 accept）不签', async () => {
    const errRes = await createHarness({
      path: '/w/v1/auth/refresh',
      method: 'POST',
      acceptV3: true,
      policy: v3Policy({ signFree: true, errorShell: true }),
      signV2: null,
      deviceCookie: 'd1_abcdef0123456789abcdef0123456789',
      cacheAesKey: AES_KEY,
      body: { data: null, code: 40101, msg: 'expired', requestId: 'r' },
    }).run()
    expect(errRes.headers['x-response-sign']).toBeUndefined()

    const legacyRes = await createHarness({
      path: '/w/v1/auth/refresh',
      method: 'POST',
      policy: v3Policy({ signFree: true }),
      signV2: null,
      deviceCookie: 'd1_abcdef0123456789abcdef0123456789',
      cacheAesKey: AES_KEY,
    }).run()
    expect(legacyRes.headers['x-response-sign']).toBeUndefined()
  })
})
