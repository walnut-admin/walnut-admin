import type { MiniProgramTestProject, WeappViteTestArtifact, WxHostMock } from 'weapp-vite/test'
import type { RuntimeSessionSeed, SeedableRuntimeSession } from './runtime-session-seed'
import { Buffer } from 'node:buffer'
import { constants, createCipheriv, publicEncrypt, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { buildTestArtifact, createTestProject } from 'weapp-vite/test'
import { createRuntimeSessionSeed, seedRuntimeSession } from './runtime-session-seed'

/**
 * 小程序 headless runtime（weapp-vite/test）共享 harness。
 *
 * 9 个 spec 原先各自 `buildTestArtifact()`（9 次真实编译）并各自手写响应/轮询/RSA/会话种入
 * helper；这里收成一处：globalSetup 只编译一次（稳定 outDir），spec 经 `createRuntimeProject()`
 * 复用；每个 spec 仍用独立 `createTestProject()` 会话。裸跑单文件没有 globalSetup 会明确报错。
 * 约定细节 / 新增测试见 `content/testing/`。
 */

export const APP_ROOT = path.resolve(import.meta.dirname, '..', '..')
/** 单次 run 共用的稳定产物目录（globalSetup 先清空再编译；teardown 删除）。 */
export const RUNTIME_ARTIFACT_OUT_DIR = '.weapp-vite/test-artifacts/runtime'
export const RUNTIME_ARTIFACT_FILE = path.join(APP_ROOT, RUNTIME_ARTIFACT_OUT_DIR, 'artifact.json')

let cachedArtifact: WeappViteTestArtifact | undefined

/**
 * 编译一次 weapp-vite 真实产物并写出描述文件。只应由 globalSetup 调用；
 * 其它地方用 `getRuntimeArtifact()` / `createRuntimeProject()` 复用。
 */
export async function buildRuntimeArtifact(): Promise<WeappViteTestArtifact> {
  const artifact = await buildTestArtifact({
    cwd: APP_ROOT,
    configFile: 'weapp-vite.config.ts',
    outDir: RUNTIME_ARTIFACT_OUT_DIR,
  })
  await mkdir(path.dirname(RUNTIME_ARTIFACT_FILE), { recursive: true })
  await writeFile(RUNTIME_ARTIFACT_FILE, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8')
  cachedArtifact = artifact
  return artifact
}

export function getRuntimeArtifact(): WeappViteTestArtifact {
  if (cachedArtifact !== undefined) return cachedArtifact
  if (!existsSync(RUNTIME_ARTIFACT_FILE)) {
    throw new Error(
      `[miniapp runtime] 找不到共享构建产物（${RUNTIME_ARTIFACT_FILE}）。` +
        '请用 `pnpm --filter @walnut/miniapp test:runtime` 运行（globalSetup 会先编译一次）；' +
        '不要直接用裸 vitest 命令跑单文件。',
    )
  }
  cachedArtifact = JSON.parse(readFileSync(RUNTIME_ARTIFACT_FILE, 'utf8')) as WeappViteTestArtifact
  return cachedArtifact
}

/** 用本轮共享产物建一个独立测试会话（host mocks 由各 spec 提供）。 */
export function createRuntimeProject(host: WxHostMock = { request: [] }): MiniProgramTestProject {
  return createTestProject({ artifact: getRuntimeArtifact(), host })
}

/** 真实 server 同 wire 的成功信封（JSON 文本：模拟器会对对象做深拷贝，ArrayBuffer 会退化）。 */
export function success(data: unknown): string {
  return JSON.stringify({
    code: WalnutAdminConstAppResponseCode.SUCCESS,
    msg: 'ok',
    data,
  })
}

/** 失败信封；`meta` 只在提供时出现（与 server wire 一致）。 */
export function failure(code: number, msg: string, meta?: Record<string, unknown>): string {
  return JSON.stringify({ code, msg, data: null, ...(meta === undefined ? {} : { meta }) })
}

/** 把 `host.request` mock 收到的 `options.data` 归一成对象（axios 已序列化的 JSON 文本或对象）。 */
export function bodyOf(options: { data?: unknown }): Record<string, unknown> {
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

/**
 * 测试用 AT（无签名 JWT；业务接口由 host mock 模拟，不校验签名）。
 * `header.payload.signature` 三段，payload 原样 base64url 编码。
 */
export function makeAccessToken(payload: Record<string, unknown>): string {
  const encode = (value: unknown): string =>
    Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.signature`
}

/** RSA-OAEP(SHA-256) 加密 → base64（server challenge / aesKey 信封同算法）。 */
export function rsaOaepEncrypt(publicKeyPem: string, plaintext: Buffer): string {
  return publicEncrypt(
    { key: publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    plaintext,
  ).toString('base64')
}

/** `/security/sign/aes-key` 的 `{cipher,key}` 信封：AES-256-GCM 密文 + RSA-OAEP 包 key/iv/tag。 */
export function encryptAesKeyEnvelope(publicKeyPem: string, plaintext: string): string {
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

export interface WaitForOptions {
  intervalMs?: number
  label?: string
}

/** 轮询直到谓词为真；超时抛出带 label 的错误（不吞异常）。 */
export async function waitFor(
  predicate: () => boolean,
  timeoutMs = 5000,
  options: WaitForOptions = {},
): Promise<void> {
  const { intervalMs = 10, label = 'condition' } = options
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`waitFor(${label}) timed out after ${timeoutMs}ms`)
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

interface WxRandomValuesHost {
  getRandomValues?: (options: {
    length: number
    success: (result: { randomValues: ArrayBuffer }) => void
    fail?: () => void
  }) => void
}

/**
 * 模拟器没有 `wx.getRandomValues`（RSA keygen / P-256 / nonce 的 CSPRNG 来源）。
 * 在会话首次 reLaunch（页面加载前）给 wx 对象挂一个 Node CSPRNG 实现；已有实现时不覆盖。
 */
export function installRuntimeWxRandomValues(session: { getWx?: () => unknown }): void {
  const wx = session.getWx?.() as WxRandomValuesHost | undefined
  if (wx === undefined || typeof wx.getRandomValues === 'function') return
  wx.getRandomValues = ({ length, success }) => {
    const bytes = randomBytes(length)
    success({
      randomValues: bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer,
    })
  }
}

/** `runtime-session-seed` 的标准测试会话（默认 tester）；个别用例可覆写字段。 */
export async function createRuntimeTestSession(
  overrides: { accessToken?: string; sessionKey?: string; userName?: string } = {},
): Promise<RuntimeSessionSeed> {
  return createRuntimeSessionSeed(
    JSON.stringify({
      accessToken: 'test-access-token',
      sessionKey: 'test-session-key',
      userName: 'tester',
      ...overrides,
    }),
  )
}

export interface RuntimePageSession extends SeedableRuntimeSession {
  reLaunch?: (route: string) => unknown
  callWxMethod: (name: string, ...args: unknown[]) => unknown
}

export interface WithRuntimeSessionOptions {
  /** probe 渲染方式：renderPage（默认）或 renderComponent（home.spec 用）。 */
  probeKind?: 'page' | 'component'
  probeRoute?: string
  /** 页面需要真 RSA/P-256（握手 / sign）时注入 Node CSPRNG。 */
  installRandomValues?: boolean
}

/**
 * 在会话首次导航前种下已登录会话（storage-sdk v2 密文 + 固定 test-only keyring），
 * `run()` 结束后恢复 session 原型，避免泄漏到同进程其它套件。
 */
export async function withRuntimeSession<T>(
  project: MiniProgramTestProject,
  seed: RuntimeSessionSeed,
  run: () => Promise<T>,
  options: WithRuntimeSessionOptions = {},
): Promise<T> {
  const probeRoute = options.probeRoute ?? '/pages/about/index'
  const probe =
    options.probeKind === 'component'
      ? await project.renderComponent(probeRoute)
      : await project.renderPage(probeRoute)
  const session = (probe.page as unknown as { session: RuntimePageSession }).session
  const proto = Object.getPrototypeOf(session) as {
    reLaunch: (this: RuntimePageSession, route: string) => unknown
  }
  const original = proto.reLaunch
  proto.reLaunch = function (this: RuntimePageSession, route: string) {
    seedRuntimeSession(this, seed)
    if (options.installRandomValues === true) installRuntimeWxRandomValues(this)
    return original.call(this, route)
  }
  await probe.close()
  try {
    return await run()
  } finally {
    proto.reLaunch = original
  }
}
