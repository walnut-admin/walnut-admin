import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  createMiniAppResponseSign,
  MINIAPP_RESPONSE_SIGN_MODE,
  MINIAPP_RESPONSE_SIGN_V3_MODE,
} from '../response-sign'

/**
 * 小程序响应签名凭据接线（Round7 task-54）：`createMiniAppResponseSign` 默认读
 * `getCachedSigningCredentials().aesKey` + `getAuthSession().sessionKey`；这里注入凭据做纯单测
 * （白名单缺头 / 篡改 / 合法通过 / 非白名单）。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const KID = `e${EPOCH}`
const NOW = EPOCH * 12 * 60 * 60 * 1000 + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const BODY = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'
const CREDS = { sessionKey: SESSION_KEY, aesKey: AES_KEY }

function sign(bodyText: string, nonce = NONCE): string {
  const ikm = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      ikm,
      Buffer.from(AES_KEY, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:resp:${EPOCH}`, 'utf8'),
      32,
    ),
  )
  const bodyHash = createHash('sha256').update(bodyText, 'utf8').digest('hex')
  const raw = `resp-v2\n32:${nonce}\n3:200\n64:${bodyHash}\n`
  return `v2.${KID}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
}

function checkInput(overrides: Record<string, unknown> = {}) {
  return {
    method: 'GET',
    path: '/auth/keys',
    status: 200,
    rawBody: BODY,
    responseSignHeader: sign(BODY),
    requestNonce: NONCE,
    requestKid: KID,
    requestSignV2: true,
    ...overrides,
  }
}

function signV3(bodyText: string, keyKind: 'session' | 'device' = 'session'): string {
  const aesKeyBytes = Buffer.from(AES_KEY, 'utf8')
  const key =
    keyKind === 'device'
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
  const bodyHash = createHash('sha256').update(bodyText, 'utf8').digest('hex')
  const raw = `resp-v3\n3:GET\n10:/auth/keys\n32:${NONCE}\n3:200\n64:${bodyHash}\n`
  return `v3.${KID}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
}

describe('miniapp 响应签名端口（createMiniAppResponseSign）', () => {
  it('默认 enforce；回滚需显式改常量并同步关服务端', () => {
    expect(MINIAPP_RESPONSE_SIGN_MODE).toBe('enforce')
  })

  it('合法签名 → verified', async () => {
    const verifier = createMiniAppResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    await expect(verifier.check(checkInput())).resolves.toEqual({ verified: true, failure: null })
  })

  it('篡改 body / 错 nonce → bad-signature', async () => {
    const verifier = createMiniAppResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    await expect(
      verifier.check(checkInput({ rawBody: BODY.replace('"ok":true', '"ok":false') })),
    ).resolves.toMatchObject({ verified: false, failure: 'bad-signature' })
    await expect(
      verifier.check(checkInput({ requestNonce: 'ffffffffffffffffffffffffffffffff' })),
    ).resolves.toMatchObject({ verified: false, failure: 'bad-signature' })
  })

  it('白名单 v2 缺头 → missing（fail-closed）', async () => {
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

  it('非白名单端点缺头 → 不要求', async () => {
    const verifier = createMiniAppResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    await expect(
      verifier.check(checkInput({ path: '/system/user/list', responseSignHeader: undefined })),
    ).resolves.toEqual({ verified: false, failure: null })
  })

  it('响应签 v3 默认 off（灰度安全）；accept=prefer 时验 resp-v3 + 匿名设备签（getDeviceKey）', async () => {
    expect(MINIAPP_RESPONSE_SIGN_V3_MODE).toBe('off')
    const verifier = createMiniAppResponseSign({
      getCredentials: () => CREDS,
      accept: 'prefer',
      now: () => NOW,
    })
    await expect(
      verifier.check(
        checkInput({
          requestSignV2: false,
          requestSignV3: true,
          requestSignFactor: 'session-key',
          responseSignHeader: signV3(BODY),
        }),
      ),
    ).resolves.toEqual({ verified: true, failure: null })

    const deviceVerifier = createMiniAppResponseSign({
      getCredentials: () => null,
      getDeviceKey: () => AES_KEY,
      accept: 'prefer',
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
        requestSignV2: true,
        requestSignFactor: 'single-factor',
        responseSignHeader: (() => {
          const aesKeyBytes = Buffer.from(AES_KEY, 'utf8')
          const key = Buffer.from(
            hkdfSync(
              'sha256',
              createHash('sha256').update(aesKeyBytes).digest(),
              aesKeyBytes,
              Buffer.from(`walnut-reqsign-v2:anon:resp:${EPOCH}`, 'utf8'),
              32,
            ),
          )
          const bodyHash = createHash('sha256').update(BODY, 'utf8').digest('hex')
          const raw = `resp-v3\n4:POST\n16:/auth/otp/verify\n32:${NONCE}\n3:200\n64:${bodyHash}\n`
          return `v3.${KID}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
        })(),
      }),
    ).resolves.toEqual({ verified: true, failure: null })
  })
})
