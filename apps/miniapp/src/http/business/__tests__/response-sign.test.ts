import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import * as responseSignModule from '../response-sign'
import { createMiniAppResponseSign } from '../response-sign'

/**
 * 小程序响应签名凭据接线（**v3-only**）：`createMiniAppResponseSign` 默认读
 * `getCachedSigningCredentials().aesKey` + `getAuthSession().sessionKey`；这里注入凭据做纯单测
 * （任意路径缺头 / 篡改 / 合法通过 / 设备签）。没有 `MINIAPP_RESPONSE_SIGN_MODE` /
 * `MINIAPP_RESPONSE_SIGN_V3_MODE` / `accept` 参数（模式 flag 已删除）。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const KID = `e${EPOCH}`
const NOW = EPOCH * 12 * 60 * 60 * 1000 + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const BODY = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'
const CREDS = { sessionKey: SESSION_KEY, aesKey: AES_KEY }

function signV3(input: {
  bodyText: string
  method?: string
  path?: string
  keyKind?: 'session' | 'device'
  nonce?: string
  status?: number
}): string {
  const aesKeyBytes = Buffer.from(AES_KEY, 'utf8')
  const key =
    input.keyKind === 'device'
      ? Buffer.from(
          hkdfSync(
            'sha256',
            createHash('sha256').update(aesKeyBytes).digest(),
            aesKeyBytes,
            Buffer.from(`walnut-reqsign-v2:anon:resp:${EPOCH}`, 'utf8'),
            32,
          ),
        )
      : Buffer.from(
          hkdfSync(
            'sha256',
            createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest(),
            aesKeyBytes,
            Buffer.from(`walnut-reqsign-v2:resp:${EPOCH}`, 'utf8'),
            32,
          ),
        )
  const method = (input.method ?? 'GET').toUpperCase()
  const path = (input.path ?? '/auth/keys').toLowerCase()
  const nonce = input.nonce ?? NONCE
  const status = String(input.status ?? 200)
  const bodyHash = createHash('sha256').update(input.bodyText, 'utf8').digest('hex')
  const raw =
    `resp-v3\n${Buffer.byteLength(method)}:${method}\n${Buffer.byteLength(path)}:${path}\n` +
    `${Buffer.byteLength(nonce)}:${nonce}\n${Buffer.byteLength(status)}:${status}\n` +
    `64:${bodyHash}\n`
  return `v3.${KID}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
}

function checkInput(overrides: Record<string, unknown> = {}) {
  return {
    method: 'GET',
    path: '/auth/keys',
    status: 200,
    rawBody: BODY,
    responseSignHeader: signV3({ bodyText: BODY }),
    requestNonce: NONCE,
    requestKid: KID,
    requestSignV3: true,
    requestSignFactor: 'session-key' as const,
    ...overrides,
  }
}

describe('miniapp 响应签名端口（createMiniAppResponseSign，v3-only）', () => {
  it('没有 response-sign 模式 / 开关常量（v2 enforce/off、v3 off/prefer/required 均删除）', () => {
    const exported = responseSignModule as unknown as Record<string, unknown>
    expect('MINIAPP_RESPONSE_SIGN_MODE' in exported).toBe(false)
    expect('MINIAPP_RESPONSE_SIGN_V3_MODE' in exported).toBe(false)
  })

  it('合法 v3 签名 → verified', async () => {
    const verifier = createMiniAppResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    await expect(verifier.check(checkInput())).resolves.toEqual({ verified: true, failure: null })
  })

  it('篡改 body / 错 nonce → bad-signature；v2 头 → malformed', async () => {
    const verifier = createMiniAppResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    await expect(
      verifier.check(checkInput({ rawBody: BODY.replace('"ok":true', '"ok":false') })),
    ).resolves.toMatchObject({ verified: false, failure: 'bad-signature' })
    await expect(
      verifier.check(checkInput({ requestNonce: 'ffffffffffffffffffffffffffffffff' })),
    ).resolves.toMatchObject({ verified: false, failure: 'bad-signature' })
    await expect(
      verifier.check(checkInput({ responseSignHeader: `v2.${KID}.${'a'.repeat(64)}` })),
    ).resolves.toMatchObject({ verified: false, failure: 'malformed' })
  })

  it('v3 会话请求缺头 → missing（fail-closed，无模式开关）', async () => {
    const verifier = createMiniAppResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    await expect(
      verifier.check(checkInput({ responseSignHeader: undefined })),
    ).resolves.toMatchObject({ verified: false, failure: 'missing' })
  })

  it('握手材料 / sessionKey 缺失 → credentials-unavailable', async () => {
    const verifier = createMiniAppResponseSign({ getCredentials: () => null, now: () => NOW })
    await expect(verifier.check(checkInput())).resolves.toMatchObject({
      verified: false,
      failure: 'credentials-unavailable',
    })
  })

  it('普通业务端点缺头同样 fail-closed（不再按路径白名单）', async () => {
    const verifier = createMiniAppResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    await expect(
      verifier.check(checkInput({ path: '/system/user/list', responseSignHeader: undefined })),
    ).resolves.toMatchObject({ verified: false, failure: 'missing' })
  })

  it('v3 绑定 method + path：换路径 / 改 method → bad-signature', async () => {
    const verifier = createMiniAppResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    const input = checkInput()
    await expect(verifier.check(input)).resolves.toEqual({ verified: true, failure: null })
    await expect(verifier.check({ ...input, path: '/auth/sessions' })).resolves.toMatchObject({
      verified: false,
      failure: 'bad-signature',
    })
    await expect(verifier.check({ ...input, method: 'POST' })).resolves.toMatchObject({
      verified: false,
      failure: 'bad-signature',
    })
  })

  it('匿名 v3-pre 设备签：只用 getDeviceKey 验签（kRespDevice，无 sessionKey）', async () => {
    const deviceVerifier = createMiniAppResponseSign({
      getCredentials: () => null,
      getDeviceKey: () => AES_KEY,
      now: () => NOW,
    })
    await expect(
      deviceVerifier.check({
        method: 'POST',
        path: '/auth/otp/verify',
        status: 200,
        rawBody: BODY,
        requestNonce: NONCE,
        requestKid: KID,
        requestSignV3: false,
        requestSignFactor: 'single-factor',
        responseSignHeader: signV3({
          bodyText: BODY,
          method: 'POST',
          path: '/auth/otp/verify',
          keyKind: 'device',
        }),
      }),
    ).resolves.toEqual({ verified: true, failure: null })
  })
})
