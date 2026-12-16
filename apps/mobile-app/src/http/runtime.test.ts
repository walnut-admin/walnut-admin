import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { Buffer } from 'node:buffer'
import { createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import { buildSignRaw, MINIAPP_SIGN_UA } from '@walnut/utils/sign-raw'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDeviceApi } from '@/api/device'
import { createOtpApi } from '@/api/otp'
import { createSessionApi } from '@/api/session'
import { accessTokenFor } from '@/http/__tests__/test-utils'
import { createSessionStore } from '@/session/session'
import { createMemoryStorage } from '@/session/storage'
import { MobileRealmEndpointError } from './clientType'
import { createFetchHttpClient } from './fetch-client'

const DEVICE_ID = `d1_${'d'.repeat(32)}`
const SIGN_KEY = '9'.repeat(64)
const RUNTIME_EXP_SECONDS = Math.floor(Date.now() / 1000) + 3600

type HeaderBag = IncomingMessage['headers']
type RuntimeRealm = 'admin' | 'app'

interface RuntimeRequest {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  body: unknown
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function header(headers: HeaderBag, name: string): string {
  const value = headers[name]
  return typeof value === 'string' ? value : Array.isArray(value) ? (value[0] ?? '') : ''
}

function verifyNativeSignature(req: RuntimeRequest): boolean {
  if (header(req.headers, 'x-sign-mode') !== 'native') return false
  const timestamp = header(req.headers, 'x-timestamp')
  const nonce = header(req.headers, 'x-nonce')
  const signature = header(req.headers, 'x-sign')
  const signKeyId = header(req.headers, 'x-sign-key-id')

  if (signKeyId !== 'runtime-kid' || timestamp === '' || nonce === '' || signature === '') {
    return false
  }

  const path = req.url.replace('/w/v1', '')
  const raw = buildSignRaw({
    method: req.method,
    path,
    body: req.body,
    timestamp: Number(timestamp),
    nonce,
    ua: MINIAPP_SIGN_UA,
  })
  const expected = createHmac('sha256', SIGN_KEY).update(raw, 'utf8').digest('hex')
  return signature === expected
}

function realmFromIdentifier(value: unknown): RuntimeRealm {
  return value === 'admin@example.com' ? 'admin' : 'app'
}

describe('runtime：真实 fetch + 本地 HTTP server（无真实后端）', () => {
  let server: Server
  let baseURL: string
  const requests: RuntimeRequest[] = []
  const realmByRefreshToken = new Map<string, RuntimeRealm>()

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const rawBody = await readBody(req)
      let body: unknown
      if (rawBody !== '') {
        try {
          body = JSON.parse(rawBody)
        } catch {
          body = rawBody
        }
      }

      const record: RuntimeRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body,
      }
      requests.push(record)

      const path = record.url

      if (record.method === 'POST' && path === '/w/v1/system/device/initial') {
        sendJson(res, { code: 20000, msg: 'ok', data: { deviceId: DEVICE_ID } })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/auth/otp/send') {
        sendJson(res, { code: 20000, msg: 'ok', data: true })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/auth/otp/verify') {
        const verifyBody = body as { identifier?: string } | undefined
        const realm = realmFromIdentifier(verifyBody?.identifier)
        const refreshToken = `rt-login-${realm}`
        realmByRefreshToken.set(refreshToken, realm)
        sendJson(res, {
          code: 20000,
          msg: 'ok',
          data: {
            accessToken: accessTokenFor({
              clientType: 'mobile-app',
              realm,
              userName: `${realm}-user`,
              expSeconds: RUNTIME_EXP_SECONDS,
            }),
            refreshToken,
            sessionKey: 'runtime-session-key',
            clientType: 'mobile-app',
          },
        })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/security/sign/miniapp/key') {
        sendJson(res, {
          code: 20000,
          msg: 'ok',
          data: { signKey: SIGN_KEY, signKeyId: 'runtime-kid', expiresAt: Date.now() + 3_600_000 },
        })
        return
      }

      if (record.method === 'GET' && path === '/w/v1/system/user/me') {
        if (!verifyNativeSignature(record)) {
          sendJson(res, { code: 40112, msg: 'invalid signature', data: null }, 401)
          return
        }
        sendJson(res, { code: 20000, msg: 'ok', data: { id: 'u1', userName: 'runtime-user' } })
        return
      }

      if (record.method === 'GET' && path === '/w/v1/auth/mfa/status') {
        sendJson(res, {
          code: 20000,
          msg: 'ok',
          data: { totpBound: false, webauthnBound: false },
        })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/auth/refresh') {
        const refreshToken = (body as { refreshToken?: string } | undefined)?.refreshToken ?? ''
        const realm = realmByRefreshToken.get(refreshToken) ?? 'app'
        const rotated = `rt-rotated-from-${refreshToken || 'none'}`
        realmByRefreshToken.set(rotated, realm)
        sendJson(res, {
          code: 20000,
          msg: 'ok',
          data: {
            accessToken: accessTokenFor({
              clientType: 'mobile-app',
              realm,
              userName: `${realm}-user`,
              expSeconds: RUNTIME_EXP_SECONDS,
            }),
            refreshToken: rotated,
            clientType: 'mobile-app',
          },
        })
        return
      }

      if (record.method === 'POST' && path === '/w/v1/auth/signout') {
        sendJson(res, { code: 20000, msg: 'ok', data: true })
        return
      }

      sendJson(res, { code: 40400, msg: `unhandled ${record.method} ${path}`, data: null }, 404)
    })

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve())
    })

    const address = server.address()
    if (address === null || typeof address === 'string') {
      throw new Error('server did not bind a TCP port')
    }
    baseURL = `http://127.0.0.1:${address.port}/w/v1`
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)))
    })
  })

  it('admin realm：设备登记 → OTP → 签名业务请求 → body RT 刷新 → 登出', async () => {
    requests.length = 0
    realmByRefreshToken.clear()
    const storage = createMemoryStorage()
    const store = createSessionStore(storage)
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      language: () => 'zh_CN',
    })
    const identity = { clientType: 'mobile-app' } as const
    const device = createDeviceApi({ client, store })
    const otp = createOtpApi({ client, store, identity, device })
    const sessionApi = createSessionApi({ client, store, identity })

    await expect(device.ensureRegistered()).resolves.toBe(DEVICE_ID)

    const deviceCall = requests[0]!
    expect(header(deviceCall.headers, 'x-client-type')).toBe('mobile-app')
    expect(header(deviceCall.headers, 'cookie')).toBe('')

    await expect(otp.send({ type: 'email', identifier: 'Admin@Example.com' })).resolves.toBe(true)

    const session = await otp.login({
      type: 'email',
      identifier: 'Admin@Example.com',
      verifyCode: '123456',
    })
    expect(session.userName).toBe('admin-user')
    expect(store.getSession()).toMatchObject({
      refreshToken: 'rt-login-admin',
      sessionKey: 'runtime-session-key',
    })

    // 杀进程恢复：换一个 store 实例读同一份 storage。
    expect(createSessionStore(storage).getSession()?.refreshToken).toBe('rt-login-admin')

    const me = await client.get<{ id: string }>({ url: '/system/user/me' })
    expect(me).toEqual({ id: 'u1', userName: 'runtime-user' })

    const meCall = requests.find((request) => request.url === '/w/v1/system/user/me')!
    expect(header(meCall.headers, 'x-sign-mode')).toBe('native')
    expect(header(meCall.headers, 'x-client-type')).toBe('mobile-app')
    expect(header(meCall.headers, 'cookie')).toBe('')

    // 启动恢复：AT 仍可用 → 不刷新。
    await expect(sessionApi.restore()).resolves.toBe('restored')

    await client.refresh()
    expect(store.getSession()?.refreshToken).toBe('rt-rotated-from-rt-login-admin')
    const refreshCall = requests.find((request) => request.url === '/w/v1/auth/refresh')!
    expect(refreshCall.body).toEqual({ refreshToken: 'rt-login-admin' })
    expect(refreshCall.url).not.toContain('rt-login-admin')

    await client.signout()
    expect(store.getSession()).toBeNull()
    const signoutCall = requests.find((request) => request.url === '/w/v1/auth/signout')!
    expect(signoutCall.body).toEqual({
      refreshToken: 'rt-rotated-from-rt-login-admin',
    })
    expect(signoutCall.url).not.toContain('rt-rotated-from-rt-login-admin')
  })

  it('app realm：OTP 登录固定 mobile-app 端，MFA 自助端点可用，body RT 刷新可用', async () => {
    requests.length = 0
    realmByRefreshToken.clear()
    const store = createSessionStore(createMemoryStorage())
    const client = createFetchHttpClient({
      baseURL,
      sessionStore: store,
      language: () => 'zh_CN',
    })
    const identity = { clientType: 'mobile-app' } as const
    const device = createDeviceApi({ client, store })
    const otp = createOtpApi({ client, store, identity, device })

    await otp.send({ type: 'sms', identifier: '13800138000' })
    await otp.login({ type: 'sms', identifier: '13800138000', verifyCode: '123456' })

    const verifyCall = requests.find((request) => request.url === '/w/v1/auth/otp/verify')!
    expect(header(verifyCall.headers, 'x-client-type')).toBe('mobile-app')

    const verifyBody = verifyCall.body as {
      clientType?: string
      identifier?: string
    }
    expect(verifyBody.clientType).toBe('mobile-app')
    expect(verifyBody.identifier).toBe('13800138000')
    expect(store.getSession()?.userName).toBe('app-user')

    await expect(client.get({ url: '/auth/mfa/status' })).resolves.toEqual({
      totpBound: false,
      webauthnBound: false,
    })
    expect(requests.filter((request) => request.url === '/w/v1/auth/mfa/status')).toHaveLength(1)
    const requestCountAfterMfa = requests.length

    // 管理员口令管理面仍是 admin-only：app realm 在客户端本地拒绝、不发网络请求
    await expect(
      client.post({ url: '/auth/opaque/admin/password/update/start', data: {} }),
    ).rejects.toBeInstanceOf(MobileRealmEndpointError)
    expect(requests).toHaveLength(requestCountAfterMfa)

    await client.refresh()
    expect(store.getSession()?.refreshToken).toBe('rt-rotated-from-rt-login-app')
  })
})
