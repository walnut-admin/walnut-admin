import { Buffer } from 'node:buffer'
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { ADMIN_RESPONSE_SIGN_MODE, createAdminResponseSign } from '../response-sign'

/**
 * admin / desktop 响应签名凭据接线（Round7 task-54）：
 * `createAdminResponseSign` 用 store 的 aesKey + sessionKey 走共享 verifier；这里注入凭据做纯单测，
 * 覆盖白名单缺头 / 篡改 / 合法通过（store 自身读写由别的用例 / 真实 E2E 覆盖）。
 */

const SESSION_KEY = Buffer.from('response-sign-session-root-32bytes!!', 'utf8').toString('base64')
const AES_KEY = 'aes-key-for-response-sign-test'
const EPOCH = 20452
const KID = `e${EPOCH}`
const NOW = EPOCH * 12 * 60 * 60 * 1000 + 60_000
const NONCE = '0123456789abcdef0123456789abcdef'
const BODY = '{"code":20000,"data":{"ok":true},"msg":"response.20000","requestId":"r1"}'
const CREDS = { sessionKey: SESSION_KEY, aesKey: AES_KEY }

function sign(bodyText: string, nonce = NONCE, kid = KID, epoch = EPOCH): string {
  const ikm = createHash('sha256').update(Buffer.from(SESSION_KEY, 'base64')).digest()
  const key = Buffer.from(
    hkdfSync(
      'sha256',
      ikm,
      Buffer.from(AES_KEY, 'utf8'),
      Buffer.from(`walnut-reqsign-v2:resp:${epoch}`, 'utf8'),
      32,
    ),
  )
  const bodyHash = createHash('sha256').update(bodyText, 'utf8').digest('hex')
  const raw = `resp-v2\n32:${nonce}\n3:200\n64:${bodyHash}\n`
  return `v2.${kid}.${createHmac('sha256', key).update(raw, 'utf8').digest('hex')}`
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

describe('admin 响应签名端口（createAdminResponseSign）', () => {
  it('默认强制模式（enforce）；回滚需显式改常量并同步关服务端', () => {
    expect(ADMIN_RESPONSE_SIGN_MODE).toBe('enforce')
  })

  it('合法签名 → verified', async () => {
    const verifier = createAdminResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    await expect(verifier.check(checkInput())).resolves.toEqual({ verified: true, failure: null })
  })

  it('篡改 body → bad-signature', async () => {
    const verifier = createAdminResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    await expect(
      verifier.check(checkInput({ rawBody: BODY.replace('"ok":true', '"ok":false') })),
    ).resolves.toMatchObject({ verified: false, failure: 'bad-signature' })
  })

  it('白名单 v2 缺头 → missing（fail-closed）', async () => {
    const verifier = createAdminResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    await expect(
      verifier.check(checkInput({ responseSignHeader: undefined })),
    ).resolves.toMatchObject({ verified: false, failure: 'missing' })
  })

  it('store 无凭据（未握手 / 已清态）→ credentials-unavailable', async () => {
    const verifier = createAdminResponseSign({ getCredentials: () => null, now: () => NOW })
    await expect(verifier.check(checkInput())).resolves.toMatchObject({
      verified: false,
      failure: 'credentials-unavailable',
    })
  })

  it('非白名单端点缺头 → 不要求；带头仍验签', async () => {
    const verifier = createAdminResponseSign({ getCredentials: () => CREDS, now: () => NOW })
    await expect(
      verifier.check(checkInput({ path: '/system/user/list', responseSignHeader: undefined })),
    ).resolves.toEqual({ verified: false, failure: null })
    await expect(
      verifier.check(
        checkInput({
          path: '/system/user/list',
          responseSignHeader: sign(BODY),
        }),
      ),
    ).resolves.toEqual({ verified: true, failure: null })
  })
})
