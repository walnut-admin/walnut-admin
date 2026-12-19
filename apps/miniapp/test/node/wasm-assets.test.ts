import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { solveCapChallenge } from '@/utils/cap-protocol'
import { createSyncRandomSource } from '@/utils/random-pool'
import { createOpaqueWasmAdapter } from '@/utils/wx-opaque'
import { initCapWasm, solveCapPow } from '@/wasm/cap_wasm_glue'
import { WASM_ASSETS_MANIFEST } from '@/wasm/wasm-assets.manifest'

const APP_ROOT = resolve(import.meta.dirname, '..', '..')
const REPO_ROOT = resolve(APP_ROOT, '..', '..')

interface NodeWebAssemblyRuntime {
  instantiate: (
    bytes: Uint8Array,
    imports: Record<string, unknown>,
  ) => Promise<{ instance: { exports: Record<string, unknown> } }>
}

function nodeInstantiate(bytes: Uint8Array) {
  const runtime = (globalThis as unknown as { WebAssembly: NodeWebAssemblyRuntime }).WebAssembly
  return (imports: Record<string, unknown>) => runtime.instantiate(bytes, imports)
}

interface OpaqueServerModule {
  ready: Promise<void>
  server: {
    createSetup: () => string
    getPublicKey: (setup: string) => string
    createRegistrationResponse: (input: {
      serverSetup: string
      userIdentifier: string
      registrationRequest: string
    }) => { registrationResponse: string }
    startLogin: (input: {
      serverSetup: string
      registrationRecord: string
      startLoginRequest: string
      userIdentifier: string
      identifiers: { client: string; server: string }
    }) => { loginResponse: string; serverLoginState: string }
    finishLogin: (input: {
      finishLoginRequest: string
      serverLoginState: string
      identifiers: { client: string; server: string }
    }) => { sessionKey: string }
  }
}

function sha256(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function readAsset(relative: string): Uint8Array {
  return new Uint8Array(readFileSync(join(APP_ROOT, relative)))
}

function assertCapVectors(): void {
  expect(solveCapPow('cap-probe-salt01', '0000')).toBe(73768n)
  expect(solveCapPow('cap-probe-salt01', '0')).toBe(5n)
  expect(solveCapPow('0123456789abcdef', 'abcd')).toBe(10318n)
}

const requireFromServer = createRequire(join(REPO_ROOT, 'apps', 'server', 'package.json'))
const opaqueServer = requireFromServer('@serenity-kit/opaque') as OpaqueServerModule

describe('wASM 资产可复现 / 防漂移', () => {
  it('cap / opaque wasm 哈希与 manifest 一致；cap 与 admin vendor 逐字节同源', () => {
    const cap = readAsset(WASM_ASSETS_MANIFEST.cap.wasmFile)
    expect(cap.length).toBe(WASM_ASSETS_MANIFEST.cap.wasmBytes)
    expect(sha256(cap)).toBe(WASM_ASSETS_MANIFEST.cap.wasmSha256)
    expect(cap.length).toBe(36_032)
    expect(cap).toEqual(
      new Uint8Array(
        readFileSync(join(REPO_ROOT, 'apps/admin/public/vendor/cap/cap_wasm_bg.wasm')),
      ),
    )

    const opaque = readAsset(WASM_ASSETS_MANIFEST.opaque.wasmFile)
    expect(opaque.length).toBe(WASM_ASSETS_MANIFEST.opaque.wasmBytes)
    expect(sha256(opaque)).toBe(WASM_ASSETS_MANIFEST.opaque.wasmSha256)
    expect(opaque.length).toBe(309_954)
  })

  it('opaque 提取资产与钉版 @serenity-kit/opaque 包内联 wasm 一致；版本匹配 manifest', () => {
    const opaquePkgRoot = resolve(
      requireFromServer.resolve('@serenity-kit/opaque/package.json'),
      '..',
    )
    const pkg = JSON.parse(readFileSync(join(opaquePkgRoot, 'package.json'), 'utf8')) as {
      version: string
    }
    expect(pkg.version).toBe(WASM_ASSETS_MANIFEST.opaque.version)

    const esm = readFileSync(join(opaquePkgRoot, 'esm', 'index.js'), 'utf8')
    const match =
      /wasmData\(imports\)\{return _loadWasmModule\(0, null, '([A-Za-z0-9+/=]+)'\)/.exec(esm)
    expect(match?.[1]).toBeTruthy()
    const sourceBytes = Buffer.from(match![1]!, 'base64')
    expect(sha256(sourceBytes)).toBe(WASM_ASSETS_MANIFEST.opaque.wasmSha256)
    expect(new Uint8Array(sourceBytes)).toEqual(readAsset(WASM_ASSETS_MANIFEST.opaque.wasmFile))
  })

  it('patched glue 无内联 base64 / WebAssembly.compile / fetch / new Function；哈希与 manifest 一致', () => {
    const glue = readFileSync(join(APP_ROOT, WASM_ASSETS_MANIFEST.opaque.glueFile), 'utf8')
    expect(sha256(glue)).toBe(WASM_ASSETS_MANIFEST.opaque.glueSha256)
    expect(glue).not.toContain('_loadWasmModule')
    expect(glue).not.toContain('AGFzbQ')
    expect(glue).not.toMatch(/[0-9a-z+/]{4096,}/i)
    expect(glue).not.toContain('WebAssembly.compile')
    expect(glue).not.toContain('WebAssembly.instantiate')
    expect(glue).not.toContain('fetch(')
    expect(glue).not.toContain('new Function(')
    expect(glue).toContain('__opaqueCrypto')
  })
})

describe('cap_wasm 真实 wasm（Node WebAssembly.instantiate 验证 glue）', () => {
  it('spike 求解向量与 glue 一致；challenge 求解满足服务端校验式', async () => {
    const bytes = readAsset(WASM_ASSETS_MANIFEST.cap.wasmFile)
    const instantiate = async (imports: Record<string, unknown>) => nodeInstantiate(bytes)(imports)
    await initCapWasm(instantiate as never)
    assertCapVectors()

    const challenge = { c: 2, s: 8, d: 2 }
    const token = 'node-wasm-cap-test-token'
    const solutions = solveCapChallenge(challenge, token, solveCapPow)
    expect(solutions).toHaveLength(2)

    // 与服务端 @cap.js/server 校验式一致：salt/target 由 prng 推导，sha256(salt+n) startsWith target
    for (let index = 1; index <= challenge.c; index += 1) {
      const { capPrng } = await import('@/utils/cap-protocol')
      const salt = capPrng(`${token}${index}`, challenge.s)
      const target = capPrng(`${token}${index}d`, challenge.d)
      const digest = createHash('sha256')
        .update(`${salt}${solutions[index - 1]}`)
        .digest('hex')
      expect(digest.startsWith(target), `challenge ${index}`).toBe(true)
    }
  })
})

describe('oPAQUE patched glue + wasm 真实协议闭环（Node 注入加载器）', () => {
  const SERVER_IDENTIFIER = 'walnut-admin'
  const IDENTIFIER = 'wasm-roundtrip-alice'
  const PASSWORD = 'W-as-M-roundtrip-2026!'

  it('注册 → 登录 sessionKey 与服务端一致；错误口令返回 passwordError；公钥不匹配 fail', async () => {
    await opaqueServer.ready
    const serverSetup = opaqueServer.server.createSetup()
    const serverPublicKey = opaqueServer.server.getPublicKey(serverSetup)

    const opaqueBytes = readAsset(WASM_ASSETS_MANIFEST.opaque.wasmFile)
    const loaded: { exports?: { memory?: { buffer: ArrayBuffer } } } = {}
    const instantiate = async (imports: Record<string, unknown>) => {
      const result = await nodeInstantiate(opaqueBytes)(imports)
      loaded.exports = result.instance.exports as { memory?: { buffer: ArrayBuffer } }
      return result
    }
    const randomSource = createSyncRandomSource({
      getRandomValues: async (length) => new Uint8Array(randomBytes(length)),
    })
    const adapter = createOpaqueWasmAdapter({
      instantiate: instantiate as never,
      randomSource,
    })

    // 注册
    const regStart = await adapter.startRegistration(PASSWORD)
    const { registrationResponse } = opaqueServer.server.createRegistrationResponse({
      serverSetup,
      userIdentifier: IDENTIFIER,
      registrationRequest: regStart.registrationRequest,
    })
    const regFinish = await adapter.finishRegistration({
      state: regStart.state,
      response: registrationResponse,
      password: PASSWORD,
      identifier: IDENTIFIER,
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: serverPublicKey,
    })
    expect(regFinish.registrationRecord.length).toBeGreaterThan(0)
    expect(regFinish.serverStaticPublicKey).toBe(serverPublicKey)

    // 登录
    const start = await adapter.startLogin(PASSWORD)
    const { loginResponse, serverLoginState } = opaqueServer.server.startLogin({
      serverSetup,
      registrationRecord: regFinish.registrationRecord,
      startLoginRequest: start.start,
      userIdentifier: IDENTIFIER,
      identifiers: { client: IDENTIFIER, server: SERVER_IDENTIFIER },
    })
    const finish = await adapter.finishLogin({
      state: start.state,
      response: loginResponse,
      password: PASSWORD,
      identifier: IDENTIFIER,
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: serverPublicKey,
    })
    expect(finish.ok).toBe(true)
    if (!finish.ok) throw new Error('unreachable')

    const { sessionKey } = opaqueServer.server.finishLogin({
      finishLoginRequest: finish.finish,
      serverLoginState,
      identifiers: { client: IDENTIFIER, server: SERVER_IDENTIFIER },
    })
    expect(finish.sessionKey).toBe(sessionKey)
    expect(sessionKey.length).toBeGreaterThan(0)
    // Argon2 默认 64 MiB：wasm 内存确实增长（spike §3.2 约 1043 页 / 65 MiB）
    expect(loaded.exports?.memory?.buffer.byteLength ?? 0).toBeGreaterThan(4 * 1024 * 1024)
  }, 60_000)

  it('错误口令返回 passwordError；server 静态公钥不匹配返回 serverStaticKeyMismatch', async () => {
    await opaqueServer.ready
    const serverSetup = opaqueServer.server.createSetup()
    const serverPublicKey = opaqueServer.server.getPublicKey(serverSetup)

    const opaqueBytes = readAsset(WASM_ASSETS_MANIFEST.opaque.wasmFile)
    const instantiate = async (imports: Record<string, unknown>) =>
      nodeInstantiate(opaqueBytes)(imports)
    const randomSource = createSyncRandomSource({
      getRandomValues: async (length) => new Uint8Array(randomBytes(length)),
    })
    const adapter = createOpaqueWasmAdapter({ instantiate: instantiate as never, randomSource })

    const regStart = await adapter.startRegistration(PASSWORD)
    const { registrationResponse } = opaqueServer.server.createRegistrationResponse({
      serverSetup,
      userIdentifier: IDENTIFIER,
      registrationRequest: regStart.registrationRequest,
    })
    const regFinish = await adapter.finishRegistration({
      state: regStart.state,
      response: registrationResponse,
      password: PASSWORD,
      identifier: IDENTIFIER,
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: serverPublicKey,
    })

    const start = await adapter.startLogin(PASSWORD)
    const { loginResponse } = opaqueServer.server.startLogin({
      serverSetup,
      registrationRecord: regFinish.registrationRecord,
      startLoginRequest: start.start,
      userIdentifier: IDENTIFIER,
      identifiers: { client: IDENTIFIER, server: SERVER_IDENTIFIER },
    })

    const wrongPassword = await adapter.finishLogin({
      state: start.state,
      response: loginResponse,
      password: 'wrong-password-2026',
      identifier: IDENTIFIER,
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: serverPublicKey,
    })
    expect(wrongPassword).toEqual({ ok: false, error: 'passwordError' })

    const mismatch = await adapter.finishLogin({
      state: start.state,
      response: loginResponse,
      password: PASSWORD,
      identifier: IDENTIFIER,
      serverIdentifier: SERVER_IDENTIFIER,
      expectedServerStaticPublicKey: 'wrong-public-key',
    })
    expect(mismatch).toEqual({ ok: false, error: 'serverStaticKeyMismatch' })
  }, 60_000)

  it('随机池未预取 / 耗尽时 fail-closed（不退回 Math.random）', async () => {
    const opaqueBytes = readAsset(WASM_ASSETS_MANIFEST.opaque.wasmFile)
    const instantiate = async (imports: Record<string, unknown>) =>
      nodeInstantiate(opaqueBytes)(imports)
    const emptyHost = { getRandomValues: async () => null }
    const randomSource = createSyncRandomSource(emptyHost)
    const adapter = createOpaqueWasmAdapter({ instantiate: instantiate as never, randomSource })

    await expect(adapter.startLogin('whatever-password-1')).rejects.toMatchObject({
      name: 'OpaqueWasmUnavailableError',
    })
  })
})
