import type { ElectronApplication, Page } from '@playwright/test'
import type { AddressInfo } from 'node:net'
import { Buffer } from 'node:buffer'
import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { createServer as createNetServer } from 'node:net'
import { join, resolve } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

/**
 * AU-17 / D4b · 无后端 Electron 冒烟。
 *
 * 覆盖：固定端口命中 / 备选端口回退 / 整组不可用随机端口降级 / `DESKTOP_LOCAL_API=0` /
 * 诊断页读取 shell 状态 + 浏览器只读探测 / loopback 启动失败时的兜底页状态。
 * 真实 Chromium LNA 权限弹窗是 OS/浏览器人工证据（AU-22），这里只验证查询不可用时不会崩。
 */
const require = createRequire(__filename)
const electronExecutable = require('electron') as string
const appRoot = resolve(__dirname, '..', '..')
const adminDist = resolve(appRoot, '..', 'admin', 'dist')

interface Blocker {
  port: number
  close: () => Promise<void>
}

async function holdPort(): Promise<Blocker> {
  const server = createNetServer()
  const port = await new Promise<number>((resolvePort, rejectPort) => {
    server.once('error', rejectPort)
    server.listen(0, '127.0.0.1', () => resolvePort((server.address() as AddressInfo).port))
  })
  return {
    port,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
      }),
  }
}

async function findFreePort(): Promise<number> {
  const blocker = await holdPort()
  await blocker.close()
  return blocker.port
}

/**
 * 极小公开端点 stub：只让 admin dist 的 bootstrap `sign`（唯一 blocking 网络步骤）通过，
 * 使诊断页在无 DB / Redis / 语言包的环境也能真实挂载。不模拟任何认证或业务数据。
 */
interface StubBackend {
  origin: string
  close: () => Promise<void>
}

function encryptResponseValue(publicKeyPem: string, plaintext: string): string | null {
  if (publicKeyPem === '') return null
  try {
    const aesKey = randomBytes(32)
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', aesKey, iv)
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    const keyBlob = Buffer.concat([aesKey, iv, tag])
    const wrappedKey = publicEncrypt(
      {
        key: publicKeyPem,
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: 'sha256',
      },
      keyBlob,
    )
    const envelope = {
      cipher: ciphertext.toString('base64'),
      key: wrappedKey.toString('base64'),
    }
    return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64')
  } catch {
    return null
  }
}

async function startStubBackend(): Promise<StubBackend> {
  let clientRsaPublicKey = ''

  const server = createHttpServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      let body: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as unknown
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>
        }
      } catch {
        // 非 JSON 请求保持空对象
      }

      const send = (data: unknown): void => {
        const payload = JSON.stringify({ code: 20000, data })
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(payload)
      }

      if (pathname.endsWith('/security/sign/initial')) {
        if (typeof body.rsaPubKey === 'string') clientRsaPublicKey = body.rsaPubKey
        send(null)
        return
      }

      if (pathname.endsWith('/security/sign/aes-key')) {
        const encryptedAesKey = encryptResponseValue(clientRsaPublicKey, 'stub-sign-aes-key')
        send(encryptedAesKey === null ? null : { aesKey: encryptedAesKey, hkdfInfo: 'stub-hkdf' })
        return
      }

      if (pathname.endsWith('/system/device/initial')) {
        send({ deviceId: 'stub-device-id', countryCode: '', longitude: 0, latitude: 0 })
        return
      }

      if (pathname.includes('/system/locale/message/')) {
        send({})
        return
      }

      if (pathname.endsWith('/system/lang/list/public')) {
        send([])
        return
      }

      if (pathname.endsWith('/auth/capabilities')) {
        send({
          carrier: {
            clientType: 'admin-web',
            refreshToken: 'cookie',
            capSolver: 'cap-js',
            sign: 'browser',
            mfaFactorUi: true,
            qrConfirmUi: true,
            opaqueClient: true,
          },
          channels: {
            otp: {
              sms: { enabled: false, sendEnabled: false, configured: false },
              email: { enabled: false, sendEnabled: false, configured: false },
            },
            opaque: { enabled: true },
            qr: { enabled: false },
            oauth: {
              enabled: false,
              providers: { google: false, github: false, gitee: false },
            },
            wechat: { enabled: false, legacy: true },
          },
          registration: { allowed: false, targetRealm: null, allowedRealms: ['app'] },
        })
        return
      }

      if (pathname.endsWith('/app/setting/public')) {
        send({ auth: {}, frontend: {} })
        return
      }

      send(null)
    })
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => resolveListen())
  })
  const port = (server.address() as AddressInfo).port

  return {
    origin: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
      }),
  }
}

let stubBackend: StubBackend

interface LaunchResult {
  app: ElectronApplication
  page: Page
}

async function launchApp(env: Record<string, string>): Promise<LaunchResult> {
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [appRoot],
    env: {
      ...process.env,
      DESKTOP_ADMIN_DIST: adminDist,
      DESKTOP_BACKEND_ORIGIN: stubBackend.origin,
      DESKTOP_SOCKET_ORIGIN: stubBackend.origin,
      ...env,
    },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page }
}

async function readLoopbackStatus(page: Page) {
  return page.evaluate(async () => {
    const api = (
      globalThis as unknown as {
        desktop?: {
          getLoopbackStatus?: () => Promise<Record<string, unknown>>
        }
      }
    ).desktop
    return api?.getLoopbackStatus?.()
  })
}

test.beforeAll(async () => {
  if (!existsSync(join(adminDist, 'index.html'))) {
    throw new Error(
      `找不到 ${join(adminDist, 'index.html')} —— 先跑 \`pnpm --filter @walnut/admin build\``,
    )
  }
  stubBackend = await startStubBackend()
})

test.afterAll(async () => {
  await stubBackend?.close()
})

test('备选固定端口：跳过被占用端口，状态与诊断页一致', async () => {
  const blocker = await holdPort()
  const free = await findFreePort()

  const { app, page } = await launchApp({
    DESKTOP_LOCAL_PORTS: `${blocker.port},${free}`,
  })

  try {
    expect(new URL(page.url()).origin).toBe(`http://127.0.0.1:${free}`)
    const status = await readLoopbackStatus(page)
    expect(status).toMatchObject({
      schemaVersion: 1,
      mode: 'discovery',
      host: '127.0.0.1',
      port: free,
      localApiEnabled: true,
      degraded: false,
      degradedReason: 'none',
      discovery: {
        available: true,
        port: free,
        helloUrl: `http://127.0.0.1:${free}/v1/desktop/hello`,
      },
      ports: {
        configured: [blocker.port, free],
        attempted: [
          { port: blocker.port, outcome: 'in-use' },
          { port: free, outcome: 'bound' },
        ],
        bound: free,
      },
      hints: {
        loopbackOnly: true,
        lnaRequired: false,
        browserProbeMayRequireLna: true,
      },
    })
    expect(Object.keys(status ?? {}).sort()).toEqual([
      'degraded',
      'degradedReason',
      'discovery',
      'hints',
      'host',
      'localApiEnabled',
      'mode',
      'origin',
      'port',
      'ports',
      'schemaVersion',
    ])

    await page.goto(`http://127.0.0.1:${free}/desktop/diagnostics`)
    await expect(page.getByTestId('desktop-diagnostics')).toBeVisible()
    await expect(page.getByTestId('desktop-loopback-status')).toBeVisible()
    await expect(
      page.locator('[data-testid="desktop-loopback-status"] [data-status-id="mode"]'),
    ).toHaveText('discovery')
    await expect(
      page.locator('[data-testid="desktop-loopback-status"] [data-status-id="ports"]'),
    ).toContainText(`${blocker.port}:in-use`)

    // 固定端口上的发现面实际可用（本用例用自定义端口，所以直接访问 hello 验证）
    const hello = await page.request.get(`http://127.0.0.1:${free}/v1/desktop/hello`)
    expect(hello.status()).toBe(200)
    expect(await hello.json()).toMatchObject({ protocol: 'walnut-desktop-local-v1' })

    // 诊断页「只读探测」按 contract 默认固定端口 47821–47823 探测；本用例的桌面监听在
    // 覆盖端口上，因此它应正常给出可分类结果（找到或未发现）并列出尝试端口，不崩不卡。
    await page.getByTestId('desktop-diagnostics-probe').click()
    await expect(page.getByTestId('desktop-probe-result')).toContainText(/发现/)
    await expect(page.getByTestId('desktop-probe-attempts')).toContainText('47821')
    await expect(page.getByTestId('desktop-probe-attempts')).toContainText('47823')

    // LNA 查询在 Electron / 不支持该权限名的环境必须优雅显示，不抛错
    await page.getByTestId('desktop-diagnostics-lna-query').click()
    await expect(page.getByTestId('desktop-lna-state')).toBeVisible()
    await expect(page.getByTestId('desktop-lna-state')).not.toHaveText('')
  } finally {
    await app.close()
    await blocker.close()
  }
})

test('整组固定端口不可用：随机端口降级 + 发现面关闭', async () => {
  const first = await holdPort()
  const second = await holdPort()

  const { app, page } = await launchApp({
    DESKTOP_LOCAL_PORTS: `${first.port},${second.port}`,
  })

  try {
    const origin = new URL(page.url())
    expect(origin.hostname).toBe('127.0.0.1')
    expect([first.port, second.port]).not.toContain(Number(origin.port))

    const status = await readLoopbackStatus(page)
    expect(status).toMatchObject({
      mode: 'degraded',
      port: Number(origin.port),
      origin: origin.origin,
      localApiEnabled: false,
      degraded: true,
      degradedReason: 'ports-unavailable',
      discovery: { available: false, port: null, helloUrl: null },
      ports: {
        configured: [first.port, second.port],
        attempted: [
          { port: first.port, outcome: 'in-use' },
          { port: second.port, outcome: 'in-use' },
        ],
        bound: null,
      },
    })

    // 发现面关闭：/v1/desktop/hello 返回 404，不落进 SPA fallback
    const response = await page.request.get(`${origin.origin}/v1/desktop/hello`)
    expect(response.status()).toBe(404)
  } finally {
    await app.close()
    await first.close()
    await second.close()
  }
})

test('DESKTOP_LOCAL_API=0：主动关闭发现面，不尝试固定端口', async () => {
  const { app, page } = await launchApp({
    DESKTOP_LOCAL_API: '0',
    DESKTOP_LOCAL_PORTS: '47821,47822,47823',
  })

  try {
    const status = await readLoopbackStatus(page)
    expect(status).toMatchObject({
      mode: 'disabled',
      localApiEnabled: false,
      degraded: true,
      degradedReason: 'local-api-disabled',
      discovery: { available: false, port: null, helloUrl: null },
      ports: {
        configured: [47821, 47822, 47823],
        attempted: [],
        bound: null,
      },
    })
  } finally {
    await app.close()
  }
})

test('loopback 启动失败：回退内置壳页，兜底页展示不可用状态', async () => {
  const { app, page } = await launchApp({
    DESKTOP_BACKEND_ORIGIN: 'ftp://invalid-upstream',
    DESKTOP_LOCAL_PORTS: '47821,47822',
  })

  try {
    expect(page.url()).toMatch(/^walnut:\/\/bundle\//)
    await expect(page.locator('#loopback-section')).toBeVisible()
    await expect(page.locator('[data-status-id="mode"]')).toHaveText('loopback 服务未启动')
    await expect(page.locator('[data-status-id="reason"]')).toHaveText('loopback 服务启动失败')
    await expect(page.locator('[data-status-id="ports"]')).toContainText('47821, 47822')

    const status = await readLoopbackStatus(page)
    expect(status).toMatchObject({
      mode: 'unavailable',
      port: null,
      origin: null,
      localApiEnabled: false,
      degraded: true,
      degradedReason: 'loopback-start-failed',
      ports: { configured: [47821, 47822], attempted: [], bound: null },
    })
  } finally {
    await app.close()
  }
})
