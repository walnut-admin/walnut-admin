import type { MiniProgramTestProject } from 'weapp-vite/test'
import type { RuntimeSessionSeed, SeedableRuntimeSession } from './runtime-session-seed'
import { Buffer } from 'node:buffer'
import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto'
import path from 'node:path'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildTestArtifact, createTestProject } from 'weapp-vite/test'
import { createRuntimeSessionSeed, seedRuntimeSession } from './runtime-session-seed'
import { installRuntimeWxRandomValues } from './sign-handshake-host-mocks'

/**
 * R2-B 旧签名密钥丢失恢复 · miniapp **真实编译 + headless 模拟器**（weapp-vite/test）：
 * 1) 资料页真实握手：previousChallenge 解不开 → 自动 reset 40119 → navigateTo 恢复页（同会话不再 reset）；
 * 2) 恢复页：尝试 reset 40119 → 内联 MFA → 对码 → 首次登记 → 取 aesKey → 已安全重置。
 *
 * 边界：headless 模拟器（真实 weapp-vite 产物 + wx 模拟，非微信开发者工具 / 真机）；host mock 的
 * server 语义按真实 sign reset 契约手写（40119 meta / reset 清旧公钥）。
 */

const APP_ROOT = path.resolve(import.meta.dirname, '..', '..')

interface SessionLike extends SeedableRuntimeSession {
  reLaunch: (route: string) => unknown
  getCurrentPages?: () => Array<{ route?: string }>
  callWxMethod: (name: string, ...args: unknown[]) => unknown
}

let project: MiniProgramTestProject | undefined
let runtimeSeed: RuntimeSessionSeed | undefined

const ZH_MESSAGES = {
  'miniapp.tab.profile': '我的',
  'sys.menu.account': '个人中心',
  'miniapp.profile.subtitle': '偏好设置与构建信息',
  'app.user.center.account': '账号',
  'app.user.center.preference': '偏好设置',
  'miniapp.profile.edit.title': '个人资料',
}
const EN_MESSAGES = { ...ZH_MESSAGES }

const AUTH_CAPABILITIES_RESPONSE = {
  carrier: {
    clientType: 'miniapp',
    refreshToken: 'body',
    capSolver: 'cap-wx',
    sign: 'session',
    mfaFactorUi: false,
    qrConfirmUi: true,
    opaqueClient: true,
  },
  channels: {
    otp: {
      sms: { enabled: true, sendEnabled: true, configured: true },
      email: { enabled: true, sendEnabled: true, configured: true },
    },
    opaque: { enabled: true },
    qr: { enabled: true },
    oauth: { enabled: false, providers: {} },
    wechat: { enabled: false, legacy: true },
  },
  registration: { allowed: false, targetRealm: null, allowedRealms: [] },
}

const APP_CAPABILITIES_RESPONSE = {
  password: { enabled: false },
  otp: {
    sms: { enabled: false, sendEnabled: false, configured: false },
    email: { enabled: false, sendEnabled: false, configured: false },
  },
  wechat: { enabled: false, legacy: true },
}

const PROFILE = {
  id: 'user-1',
  userName: 'tester',
  nickName: 'Tester',
  description: '',
  age: null,
}

function success(data: unknown): string {
  return JSON.stringify({ code: WalnutAdminConstAppResponseCode.SUCCESS, msg: 'ok', data })
}

function bodyOf(options: { data?: unknown }): Record<string, unknown> {
  const raw = options.data
  if (raw === undefined || raw === null || raw === '') return {}
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as Record<string, unknown>
    } catch {
      return {}
    }
  }
  if (typeof raw === 'object') return raw as Record<string, unknown>
  return {}
}

function rsaOaepEncrypt(publicKeyPem: string, plaintext: Buffer): string {
  return publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    plaintext,
  ).toString('base64')
}

function encryptAesKeyEnvelope(publicKeyPem: string, plaintext: string): string {
  const key = randomBytes(32)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.from(
    JSON.stringify({
      cipher: ct.toString('base64'),
      key: rsaOaepEncrypt(publicKeyPem, Buffer.concat([key, iv, tag])),
    }),
  ).toString('base64')
}

/* ---------------- host mocks 可观测状态 ---------------- */
let clientPublicKey = ''
let challengeCount = 0
let initialCount = 0
let aesKeyCount = 0
let profileGetCount = 0
let challengeCarriesPrevious = false
/** 暖会话用例：下一次资料 GET 返回 40113（已握手成功后的旧 aesKey 失效），只生效一次。 */
let profileRejectExpiredSignature = false
/** 接下来多少次 /security/sign/reset 返回 40119（用尽后成功）。 */
let resetDenyRemaining = 0
const resetBodies: unknown[] = []
const requestLog: string[] = []

function resetHostMocks() {
  clientPublicKey = ''
  challengeCount = 0
  initialCount = 0
  aesKeyCount = 0
  profileGetCount = 0
  challengeCarriesPrevious = false
  profileRejectExpiredSignature = false
  resetDenyRemaining = 0
  resetBodies.length = 0
  requestLog.length = 0
}

function buildHostMocks() {
  return [
    {
      url: /\/system\/locale\/message\/zh_CN$/,
      method: 'GET',
      statusCode: 200,
      response: () => success(ZH_MESSAGES),
    },
    {
      url: /\/system\/locale\/message\/en_US$/,
      method: 'GET',
      statusCode: 200,
      response: () => success(EN_MESSAGES),
    },
    {
      url: /\/auth\/capabilities$/,
      method: 'GET',
      statusCode: 200,
      response: () => success(AUTH_CAPABILITIES_RESPONSE),
    },
    {
      url: /\/auth\/app\/capabilities$/,
      method: 'GET',
      statusCode: 200,
      response: () => success(APP_CAPABILITIES_RESPONSE),
    },
    {
      url: /\/auth\/permissions$/,
      method: 'GET',
      statusCode: 200,
      response: () =>
        success({ permissionMenuTree: [], permissionStrings: [], indexMenuName: null }),
    },
    {
      url: /\/system\/device\/initial$/,
      method: 'POST',
      statusCode: 200,
      response: () => success({ deviceId: `d1_${'a'.repeat(32)}` }),
    },
    {
      url: /\/security\/sign\/challenge$/,
      method: 'POST',
      statusCode: 200,
      response: (options: { data?: unknown }) => {
        const body = bodyOf(options)
        requestLog.push('challenge')
        if (typeof body.rsaPubKey === 'string' && body.rsaPubKey !== '') {
          clientPublicKey = body.rsaPubKey
        }
        if (clientPublicKey === '') {
          throw new Error('[runtime-mock] challenge 缺少 rsaPubKey')
        }
        challengeCount += 1
        return success({
          challengeId: `runtime-challenge-${challengeCount}`,
          challenge: rsaOaepEncrypt(clientPublicKey, Buffer.from('runtime-recovery-nonce', 'utf8')),
          expiresAt: Date.now() + 60_000,
          // 旧私钥已丢失：用任意无法被当前私钥解开的密文模拟服务端仍登记旧公钥。
          ...(challengeCarriesPrevious
            ? { previousChallenge: Buffer.from('lost-old-key-ciphertext').toString('base64') }
            : {}),
        })
      },
    },
    {
      url: /\/security\/sign\/reset$/,
      method: 'POST',
      statusCode: 200,
      response: (options: { data?: unknown }) => {
        requestLog.push('reset')
        resetBodies.push(bodyOf(options))
        if (resetDenyRemaining > 0) {
          resetDenyRemaining -= 1
          return JSON.stringify({
            code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
            msg: '敏感操作需要确认',
            data: null,
            meta: {
              needsVerification: true,
              level: 'account_critical',
              operationType: 'identity_manage',
              availableMethods: ['mfa'],
              preferredMethod: 'mfa',
            },
          })
        }
        return success(true)
      },
    },
    {
      url: /\/security\/sign\/initial$/,
      method: 'POST',
      statusCode: 200,
      response: () => {
        requestLog.push('initial')
        initialCount += 1
        return success(true)
      },
    },
    {
      url: /\/security\/sign\/aes-key$/,
      method: 'POST',
      statusCode: 200,
      response: () => {
        requestLog.push('aes-key')
        aesKeyCount += 1
        if (clientPublicKey === '') throw new Error('[runtime-mock] aes-key 前没有 challenge')
        return success({
          aesKey: encryptAesKeyEnvelope(clientPublicKey, 'runtime-recovery-aes-key-0123456789'),
          hkdfInfo: 'walnut-admin-api-sign-v1',
        })
      },
    },
    {
      url: /\/system\/user\/me\/profile$/,
      method: 'GET',
      statusCode: 200,
      response: () => {
        profileGetCount += 1
        if (profileRejectExpiredSignature) {
          profileRejectExpiredSignature = false
          return JSON.stringify({
            code: WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE,
            msg: 'signature expired',
            data: null,
          })
        }
        return success(PROFILE)
      },
    },
  ]
}

async function waitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

/**
 * 渲染一个已登录页面：复用 runtime 种子（storage v2 + test keyring）与 reLaunch 钩子（在首次
 * 导航前种会话 + 安装 wx.getRandomValues）。
 */
async function renderWithSession(route: string) {
  const probe = await project!.renderPage('/pages/about/index')
  const session = (probe.page as unknown as { session: SessionLike }).session
  const proto = Object.getPrototypeOf(session) as {
    reLaunch: (this: SessionLike, route: string) => unknown
  }
  const original = proto.reLaunch
  proto.reLaunch = function (this: SessionLike, target: string) {
    seedRuntimeSession(this, runtimeSeed!)
    installRuntimeWxRandomValues(this)
    return original.call(this, target)
  }
  await probe.close()
  try {
    const result = await project!.renderPage(route)
    return {
      result,
      session: (result.page as unknown as { session: SessionLike }).session,
    }
  } finally {
    proto.reLaunch = original
  }
}

beforeAll(async () => {
  const artifact = await buildTestArtifact({
    cwd: APP_ROOT,
    configFile: 'weapp-vite.config.ts',
  })
  project = createTestProject({ artifact, host: { request: buildHostMocks() } })
  runtimeSeed = await createRuntimeSessionSeed(
    JSON.stringify({
      accessToken: 'test-access-token',
      sessionKey: 'test-session-key',
      userName: 'tester',
    }),
  )
}, 180_000)

beforeEach(() => {
  resetHostMocks()
})

afterAll(async () => {
  await project?.close()
})

describe('r2-B 旧签名密钥丢失恢复（miniapp 真实产物 headless）', () => {
  it('资料页触发真实握手：old-key → 自动 reset 40119 → 导航恢复页；同会话只 reset 一次', async () => {
    challengeCarriesPrevious = true
    // 服务端持续拒绝：本用例只验证「一次自动 reset + 导航 + 不重复 reset」。
    resetDenyRemaining = 99

    const { session } = await renderWithSession('/pages/profile/index')

    await waitFor(
      () => session.getCurrentPages?.().at(-1)?.route === 'pages/sign-recovery/index',
      20_000,
    )

    // 自动 reset 只发了一次（空 body）；资料 GET 从未出网（握手失败 fail-closed）。
    expect(resetBodies).toEqual([{}])
    expect(profileGetCount).toBe(0)
    expect(challengeCount).toBeGreaterThanOrEqual(1)
    expect(requestLog.filter((url) => url === 'reset')).toHaveLength(1)

    // 恢复页已挂载：再等一会确认不会反复自动 reset（不烧 8 次/60s 限流）。
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(resetBodies).toHaveLength(1)
    expect(requestLog.filter((url) => url === 'reset')).toHaveLength(1)
    expect(session.getCurrentPages?.().at(-1)?.route).toBe('pages/sign-recovery/index')
  }, 60_000)

  it('恢复页：安全检查并重置 → 40119 → 内联 MFA → 对码 → 首次登记 → 已安全重置', async () => {
    resetDenyRemaining = 1

    const { result } = await renderWithSession('/pages/sign-recovery/index')

    try {
      // 直接进入（无会话级闸门）→ attempt 态：点击「安全检查并重置」发 reset {}。
      const attempt = await result.screen.findByRole('button', { name: '安全检查并重置' }, 30_000)
      await result.user.tap(attempt)
      await result.screen.refresh()

      // 40119 → 内联 MFA 表单出现（不是成功态）。
      await result.screen.findByRole('button', { name: '验证并重置' }, 30_000)
      expect(result.screen.queryByTestId('sign-recovery-done')).toBeNull()
      expect(resetBodies).toEqual([{}])
      expect(
        await result.screen.findByText('需要完成 MFA 验证后才能重置本机签名密钥'),
      ).toBeDefined()

      // 输入动态码 → 提交 → reset 带内联凭据 → 首次登记 → 取 aesKey → 成功态。
      await result.page.callMethod('onCodeInput', { value: '123456' })
      await result.screen.refresh()
      const verify = await result.screen.findByRole('button', { name: '验证并重置' }, 30_000)
      await result.user.tap(verify)

      const done = await result.screen.findByTestId('sign-recovery-done', 30_000)
      expect(done).toBeDefined()
      expect(await result.screen.findByText(/已安全重置并重新登记/)).toBeDefined()
      expect(resetBodies).toEqual([{}, { method: 'mfa', credential: '123456' }])
      // 对码 reset 成功后：紧接着一轮首次登记（challenge → initial → aes-key）并拿到新 aesKey。
      // （进入页面 / 40119 后后台可能有正常的导航握手，故只断言「最后一次 reset 之后」的顺序。）
      const lastResetAt = requestLog.lastIndexOf('reset')
      expect(lastResetAt).toBeGreaterThanOrEqual(1)
      expect(requestLog.slice(lastResetAt + 1)).toEqual(['challenge', 'initial', 'aes-key'])
      expect(challengeCount).toBeGreaterThanOrEqual(1)
      expect(initialCount).toBeGreaterThanOrEqual(1)
      expect(aesKeyCount).toBeGreaterThanOrEqual(1)
    } finally {
      await result.close()
    }
  }, 60_000)

  it('暖会话 40113：已握手成功后旧钥丢失 → 响应路径重握手 old-key → reset 40119 → 自动导航恢复页（同会话不重复）', async () => {
    challengeCarriesPrevious = false
    resetDenyRemaining = 99

    const { result, session } = await renderWithSession('/pages/profile/index')
    try {
      // 1) 暖会话起点：首请求正常握手（challenge 1 次）→ 资料 GET 成功 → 无恢复导航 / reset。
      await result.page.waitForData('profileLoaded', true, { timeout: 20_000 })
      expect(profileGetCount).toBe(1)
      expect(challengeCount).toBe(1)
      expect(resetBodies).toHaveLength(0)
      expect(session.getCurrentPages?.().at(-1)?.route).toBe('pages/profile/index')

      // 2) 旧钥丢失（已过 fresh-login 窗口）：下一次已签 GET 返回 40113 → sign 自愈 force 重握手 →
      //    challenge 带 previousChallenge 解不开 → 自动 reset {} → 40119 → 统一触发点导航恢复页。
      challengeCarriesPrevious = true
      profileRejectExpiredSignature = true
      await result.page.callMethod('loadProfile')

      await waitFor(
        () => session.getCurrentPages?.().at(-1)?.route === 'pages/sign-recovery/index',
        20_000,
      )
      expect(resetBodies).toEqual([{}])
      expect(challengeCount).toBe(2) // 初始握手 1 次 + 40113 后 force 重握手 1 次
      expect(profileGetCount).toBe(2) // 40113 的那次 GET（失败）；没有重放成功
      expect(requestLog.filter((url) => url === 'reset')).toHaveLength(1)

      // 恢复页挂载后等一会：同会话不重复自动 reset（不烧 8 次/60s 限流）也不重复 push。
      await new Promise((resolve) => setTimeout(resolve, 600))
      expect(resetBodies).toHaveLength(1)
      expect(session.getCurrentPages?.().at(-1)?.route).toBe('pages/sign-recovery/index')
    } finally {
      await result.close()
    }
  }, 90_000)
})
