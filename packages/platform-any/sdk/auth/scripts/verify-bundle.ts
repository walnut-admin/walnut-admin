/**
 * 产物验证：Node VM 实测无外部依赖 + 单行 + 同行为 + 混淆。
 * 1. 基线（四包共用）：ESM/CJS/d.ts/IIFE/min 存在、`.min.js` 单行、只允许相对 chunk、无外部
 *    require/import、混淆特征与公开 API 保留；另核验 ports / singleflight / step-up / session-port 产物齐全。
 * 2. VM：无 Node 全局加载 min 并挂载 globalThis.WalnutAuthSDK；注入标准 Web API（atob/btoa/TextDecoder/
 *    TextEncoder/crypto）后跑最小会话场景。
 * 3. 同行为：createAuthClient（login / 并发 refresh 单飞 / clearSession 清理与 version / 事件 / step-up）
 *    与 createSingleFlight（复用 / invalidate / generation / flush）在 ESM dist 与 VM IIFE 上观测一致；
 *    另测 createNoopLock / isRotateRaceError / decodeJwtPayload。读数写 dist/auth-sdk-artifacts.json。
 */
import { Buffer } from 'node:buffer'
import { webcrypto } from 'node:crypto'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  loadIifeInVm,
  sdkBundleSpec,
  startBundleVerification,
  verifyCommonBundle,
  verifyObfuscatedConstants,
  verifyRuntimeApis,
  verifyVmGlobalKeys,
} from '@walnut/scripts/lib/sdk-bundle'

const root = path.resolve(import.meta.dirname, '..')
const spec = sdkBundleSpec('auth')
const v = startBundleVerification(root, spec)

const NOW = 1_700_000_000_000
const CLIENT = 'mobile-app'

interface SnapshotLike {
  status: string
  version: number
  session: {
    userName?: string
    realm?: string | null
    clientType?: string
    sid?: string | null
  } | null
}

interface SingleFlightLike<T> {
  run: (task: () => Promise<T>) => Promise<T>
  invalidate: () => void
  flush: () => Promise<void>
  readonly pending: boolean
  readonly generation: number
}

interface StepUpTrackerLike {
  markVerified: (session: { accessToken: string } | null | undefined) => boolean
  isVerified: (session: { accessToken: string } | null | undefined, now?: number) => boolean
  clear: () => void
  read: () => unknown
}

interface AuthClientLike {
  getSnapshot: () => SnapshotLike
  getCredentials: () => {
    accessToken: string
    refreshToken: string
    sessionKey: string
    version: number
  }
  commitAuthResponse: (
    payload: Record<string, unknown>,
    options?: Record<string, unknown>,
  ) => Promise<SnapshotLike>
  refresh: (options?: Record<string, unknown>) => Promise<SnapshotLike>
  clearSession: (reason?: string) => Promise<void>
  dispose: () => void
}

interface AuthModule {
  createAuthClient: (options: Record<string, unknown>) => AuthClientLike
  createSingleFlight: <T>() => SingleFlightLike<T>
  createStepUpTracker: (options: Record<string, unknown>) => StepUpTrackerLike
  createNoopLock: () => { runExclusive: <T>(task: () => Promise<T>) => Promise<T> }
  isRotateRaceError: (error: unknown) => boolean
  decodeJwtPayload: (token: string) => Record<string, unknown> | null
  AuthSessionError: new (...args: never[]) => Error
}

const PUBLIC_APIS = [
  'createAuthClient',
  'createNoopLock',
  'isRotateRaceError',
  'toSessionPort',
  'buildAuthSessionView',
  'decodeJwtPayload',
  'isAccessTokenUsable',
  'isSafeCredentialString',
  'isSessionRecordForClientType',
  'mergeAuthSessionRecord',
  'createSignMaterialCoordinator',
  'isSignMaterialUsable',
  'SignMaterialInvalidatedError',
  'createSingleFlight',
  'createStepUpTracker',
  'AuthSessionError',
] as const

const AUTH_SUBPATH_ARTIFACTS = [
  'ports.js',
  'ports.cjs',
  'ports.d.ts',
  'singleflight.js',
  'singleflight.cjs',
  'singleflight.d.ts',
  'step-up.js',
  'step-up.cjs',
  'step-up.d.ts',
  'session-port.js',
  'session-port.cjs',
  'session-port.d.ts',
] as const

function base64url(value: string): string {
  return Buffer.from(value, 'utf8')
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

function makeJwt(payload: Record<string, unknown>): string {
  return `${base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${base64url(JSON.stringify(payload))}.sig`
}

const LOGIN_JWT = makeJwt({
  ct: CLIENT,
  userName: 'tester',
  realm: 'admin',
  userId: 'u1',
  sid: 'sid-1',
  exp: Math.floor((NOW + 600_000) / 1000),
})
const REFRESH_JWT = makeJwt({
  ct: CLIENT,
  userName: 'tester',
  realm: 'admin',
  userId: 'u1',
  sid: 'sid-1',
  exp: Math.floor((NOW + 1_200_000) / 1000),
})

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

/**
 * 在给定 SDK 实现上跑同一段最小会话场景，返回可 JSON 比较的观测值。
 * 同时覆盖：createAuthClient（login / 并发 refresh 单飞 / clearSession 清理与 version / events /
 * step-up / signMaterial）与 createSingleFlight（复用 / invalidate / generation / flush）。
 */
async function runScenario(api: AuthModule): Promise<Record<string, unknown>> {
  let record: Record<string, unknown> | null = null
  const persistence = {
    readSession: () => record,
    writeSession: (next: Record<string, unknown>) => {
      record = { ...next }
    },
    clearSession: () => {
      record = null
    },
    flush: async () => {},
  }
  const storageData = new Map<string, string>()
  const storage = {
    getItem: (key: string) => storageData.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storageData.set(key, value)
      return true
    },
    removeItem: (key: string) => {
      storageData.delete(key)
    },
  }
  const events: string[] = []
  let material: Record<string, unknown> | null = {
    signKey: 'old-sign',
    signKeyId: 'old-kid',
    expiresAt: NOW + 100_000,
  }
  let clears = 0
  const signProvider = {
    read: () => material,
    issue: async () => ({ signKey: 'new-sign', signKeyId: 'kid-2', expiresAt: NOW + 300_000 }),
    persist: (next: Record<string, unknown>) => {
      material = { ...next }
    },
    clear: async () => {
      material = null
      clears += 1
    },
  }
  let refreshCalls = 0
  const transport = {
    issueRefresh: async () => {
      refreshCalls += 1
      await Promise.resolve()
      return { accessToken: REFRESH_JWT, refreshToken: 'rt-refreshed' }
    },
  }
  const tracker = api.createStepUpTracker({
    storage,
    key: 'walnut.verify.step-up',
    clock: { now: () => NOW },
  })
  const client = api.createAuthClient({
    clientType: CLIENT,
    persistence,
    refreshTransport: transport,
    signMaterial: signProvider,
    stepUp: tracker,
    clock: { now: () => NOW },
    onEvent: (event: { type?: string }) => {
      events.push(String(event.type))
    },
  })

  // step-up 标记：按 AT 的 sid/exp 落 storage；过期判定 fail-closed。
  const stepUpMarked = tracker.markVerified({ accessToken: LOGIN_JWT })
  const stepUpVerified = tracker.isVerified({ accessToken: LOGIN_JWT })
  const stepUpExpired = tracker.isVerified({ accessToken: LOGIN_JWT }, NOW + 600_000)

  // 登录提交：先清旧会话 / signMaterial / step-up，再写记录并 version++。
  const loginSnapshot = await client.commitAuthResponse(
    { accessToken: LOGIN_JWT, refreshToken: 'rt-login', sessionKey: 'sk-login' },
    { mode: 'login' },
  )
  const loginCredentials = client.getCredentials()
  const loginRecord = record === null ? null : { ...(record as Record<string, unknown>) }
  const stepUpAfterLogin = tracker.read() === null
  const materialAfterLogin = material === null
  const clearsAfterLogin = clears

  // 并发 refresh 必须单飞：两次调用只触发一次 transport，且共享同一提交结果。
  const [refreshA, refreshB] = await Promise.all([client.refresh(), client.refresh()])
  const refreshCredentials = client.getCredentials()
  const refreshCallsAfter = refreshCalls

  // 直接给容器塞一份「登录后签发的材料」，clearSession 必须把会话 / 材料 / step-up 一并清掉。
  material = { signKey: 'issued-after-login', signKeyId: 'kid-3', expiresAt: NOW + 50_000 }
  await client.clearSession('manual')
  const clearedSnapshot = client.getSnapshot()
  const clearedCredentials = client.getCredentials()
  const clearedRecord = record === null
  const clearedMaterial = material === null
  const clearedStepUp = tracker.read() === null
  const clearsAfterClear = clears
  client.dispose()

  // createSingleFlight：并发复用同一 Promise；invalidate 让新调用开新任务；flush 等待 settle。
  const sf = api.createSingleFlight<string>()
  let sfCalls = 0
  const gateA = deferred<void>()
  const gateB = deferred<void>()
  const first = sf.run(async () => {
    sfCalls += 1
    await gateA.promise
    return 'A'
  })
  const deduped = sf.run(async () => {
    sfCalls += 1
    return 'should-not-run'
  })
  const samePromise = first === deduped
  const generationBefore = sf.generation
  sf.invalidate()
  const replaced = sf.run(async () => {
    sfCalls += 1
    await gateB.promise
    return 'B'
  })
  const generationAfter = sf.generation
  const pendingWhileRunning = sf.pending
  gateA.resolve()
  gateB.resolve()
  const [firstResult, dedupedResult, replacedResult] = await Promise.all([first, deduped, replaced])
  await sf.flush()
  const pendingAfter = sf.pending
  const afterSettle = await sf.run(async () => {
    sfCalls += 1
    return 'C'
  })

  // 无锁端口与 40102-rotate 判定小向量。
  const noopLockResult = await api.createNoopLock().runExclusive(async () => 42)
  const rotateRace = api.isRotateRaceError({ code: 40102, meta: { revokeReason: 'rotate' } })
  const otherError = api.isRotateRaceError({ code: 40101 })
  const decoded = api.decodeJwtPayload(LOGIN_JWT)

  return {
    stepUp: {
      marked: stepUpMarked,
      verified: stepUpVerified,
      expired: stepUpExpired,
      cleared: stepUpAfterLogin,
    },
    login: {
      status: loginSnapshot.status,
      version: loginSnapshot.version,
      userName: loginSnapshot.session?.userName ?? null,
      realm: loginSnapshot.session?.realm ?? null,
      clientType: loginSnapshot.session?.clientType ?? null,
      record: loginRecord,
      credentialVersion: loginCredentials.version,
      credentialAccessToken: loginCredentials.accessToken,
      credentialRefreshToken: loginCredentials.refreshToken,
      credentialSessionKey: loginCredentials.sessionKey,
      materialCleared: materialAfterLogin,
      clears: clearsAfterLogin,
    },
    refresh: {
      calls: refreshCallsAfter,
      versionA: refreshA.version,
      versionB: refreshB.version,
      status: refreshA.status,
      accessToken: refreshCredentials.accessToken,
      refreshToken: refreshCredentials.refreshToken,
      version: refreshCredentials.version,
    },
    cleared: {
      status: clearedSnapshot.status,
      version: clearedSnapshot.version,
      session: clearedSnapshot.session,
      recordCleared: clearedRecord,
      materialCleared: clearedMaterial,
      stepUpCleared: clearedStepUp,
      clears: clearsAfterClear,
      accessToken: clearedCredentials.accessToken,
      credentialVersion: clearedCredentials.version,
    },
    singleFlight: {
      samePromise,
      dedupedTaskNotRun: dedupedResult === 'A',
      firstResult,
      replacedResult,
      generationBefore,
      generationAfter,
      pendingWhileRunning,
      pendingAfter,
      afterSettle,
      sfCalls,
    },
    helpers: {
      noopLockResult,
      rotateRace,
      otherError,
      decodedSid: decoded?.sid ?? null,
      decodedUserName: decoded?.userName ?? null,
      decodedClientType: decoded?.ct ?? null,
      events,
    },
  }
}

async function singleFlightScenario(api: AuthModule): Promise<Record<string, unknown>> {
  let calls = 0
  const sf = api.createSingleFlight<number>()
  const gate = deferred<void>()
  const one = sf.run(async () => {
    calls += 1
    await gate.promise
    return 1
  })
  const two = sf.run(async () => {
    calls += 1
    return 2
  })
  const same = one === two
  gate.resolve()
  const [a, b] = await Promise.all([one, two])
  await sf.flush()
  const after = await sf.run(async () => {
    calls += 1
    return 3
  })
  return { same, a, b, after, calls, pending: sf.pending, generation: sf.generation }
}

async function main(): Promise<void> {
  console.log(`[${spec.label}] 产物验证`)

  // ---------- 1. 基线 + 多入口子路径产物 ----------
  verifyCommonBundle(v, { publicApis: PUBLIC_APIS })
  for (const name of AUTH_SUBPATH_ARTIFACTS) {
    v.check(v.read(name).length > 0, `子路径产物 dist/${name} 存在`)
  }
  verifyObfuscatedConstants(v, {
    plaintext: ['session:cleared', 'session:refreshed', 'sign-material:invalidated'],
    internalNames: ['commitInternal', 'startFlight', 'isStale'],
  })

  // ---------- 2. VM：无 Node 全局加载，再注入标准 Web API ----------
  const { sandbox: bareSandbox } = loadIifeInVm(v.min, {}, `${spec.basename}.min.js`)
  const bareApi = bareSandbox.WalnutAuthSDK as unknown as AuthModule | undefined
  v.check(
    typeof bareApi === 'object' &&
      bareApi !== null &&
      typeof bareApi.createAuthClient === 'function',
    'VM（无 require/atob/TextDecoder）加载后挂载 globalThis.WalnutAuthSDK 且 API 可调用',
  )
  const bareGlobalKeys = verifyVmGlobalKeys(v, bareSandbox, spec.globalName)
  const apiShapeComplete = PUBLIC_APIS.every(
    (name) => typeof bareApi === 'object' && bareApi !== null && name in bareApi,
  )
  verifyRuntimeApis(v, bareApi, PUBLIC_APIS)

  const injectedGlobals = {
    atob,
    btoa,
    TextDecoder,
    TextEncoder,
    crypto: webcrypto,
    setTimeout,
    clearTimeout,
  }
  const { sandbox } = loadIifeInVm(v.min, injectedGlobals, `${spec.basename}.min.js`)
  const iife = sandbox.WalnutAuthSDK as unknown as AuthModule
  const injectedGlobalKeys = verifyVmGlobalKeys(
    v,
    sandbox,
    spec.globalName,
    Object.keys(injectedGlobals),
  )
  v.check(typeof iife.createAuthClient === 'function', 'VM 注入 Web API 后可取到 IIFE API')

  const esm = (await import(
    pathToFileURL(path.join(v.distDir, 'index.js')).href
  )) as unknown as AuthModule
  v.check(typeof esm.createAuthClient === 'function', 'ESM dist 可 import 并取到 createAuthClient')
  verifyRuntimeApis(v, esm, PUBLIC_APIS)
  // 包 exports 解析：Node ESM（import 条件）与 CJS（require 条件）都应按 exports 映射拿到 dist。
  const require = createRequire(import.meta.url)
  const selfEsm = (await import('@walnut/auth-sdk')) as unknown as AuthModule
  const selfCjs = require('@walnut/auth-sdk') as AuthModule
  v.check(
    typeof selfEsm.createAuthClient === 'function' &&
      typeof selfCjs.createAuthClient === 'function',
    'Node exports 解析可用（import "@walnut/auth-sdk" / require "@walnut/auth-sdk"）',
  )
  const esmPorts = await import('@walnut/auth-sdk/ports')
  const esmSingleflight = await import('@walnut/auth-sdk/singleflight')
  const esmStepUp = await import('@walnut/auth-sdk/step-up')
  const esmSessionPort = await import('@walnut/auth-sdk/session-port')
  const cjsPorts = require('@walnut/auth-sdk/ports') as Record<string, unknown>
  const cjsSingleflight = require('@walnut/auth-sdk/singleflight') as Record<string, unknown>
  const cjsStepUp = require('@walnut/auth-sdk/step-up') as Record<string, unknown>
  const cjsSessionPort = require('@walnut/auth-sdk/session-port') as Record<string, unknown>
  v.check(
    'createNoopLock' in esmPorts &&
      'createNoopLock' in cjsPorts &&
      'createSingleFlight' in esmSingleflight &&
      'createSingleFlight' in cjsSingleflight &&
      'createStepUpTracker' in esmStepUp &&
      'createStepUpTracker' in cjsStepUp &&
      'toSessionPort' in esmSessionPort &&
      'toSessionPort' in cjsSessionPort,
    'Node exports 子路径解析可用（ports / singleflight / step-up / session-port 的 ESM import 与 CJS require）',
  )
  for (const [label, subpath] of [
    ['ports', 'ports.js'],
    ['singleflight', 'singleflight.js'],
    ['step-up', 'step-up.js'],
    ['session-port', 'session-port.js'],
  ] as const) {
    const subpathUrl = pathToFileURL(path.join(v.distDir, subpath)).href
    const module = (await import(subpathUrl)) as Record<string, unknown>
    v.check(Object.keys(module).length > 0, `ESM 子路径 dist/${subpath} 可 import（${label}）`)
  }

  // ---------- 3. 同行为：ESM dist vs VM IIFE 跑同一最小会话场景 ----------
  const esmResult = await runScenario(esm)
  const iifeResult = await runScenario(iife)
  v.check(
    JSON.stringify(esmResult) === JSON.stringify(iifeResult),
    'createAuthClient 场景（login / 并发 refresh 单飞 / clearSession）ESM 与 IIFE 观测一致',
  )
  if (JSON.stringify(esmResult) !== JSON.stringify(iifeResult)) {
    console.error('    ESM: ', JSON.stringify(esmResult))
    console.error('    IIFE:', JSON.stringify(iifeResult))
  }

  const esmSf = await singleFlightScenario(esm)
  const iifeSf = await singleFlightScenario(iife)
  v.check(
    JSON.stringify(esmSf) === JSON.stringify(iifeSf),
    'createSingleFlight 并发复用 / flush 行为 ESM 与 IIFE 一致',
  )

  const login = esmResult.login as Record<string, unknown>
  const refresh = esmResult.refresh as Record<string, unknown>
  const cleared = esmResult.cleared as Record<string, unknown>
  const sf = esmResult.singleFlight as Record<string, unknown>
  const helpers = esmResult.helpers as Record<string, unknown>
  const stepUp = esmResult.stepUp as Record<string, unknown>
  const events = helpers.events as string[]
  const loginRecord = login.record as Record<string, unknown> | null

  v.check(
    login.status === 'authenticated' &&
      login.version === 1 &&
      login.userName === 'tester' &&
      login.realm === 'admin',
    'createAuthClient login：快照 status=authenticated/version=1/userName/realm 正确',
  )
  v.check(
    loginRecord !== null &&
      loginRecord.accessToken === LOGIN_JWT &&
      loginRecord.refreshToken === 'rt-login' &&
      loginRecord.sessionKey === 'sk-login',
    'login：持久化记录含 AT / RT / sessionKey',
  )
  v.check(
    login.credentialVersion === 1 &&
      login.credentialAccessToken === LOGIN_JWT &&
      login.credentialRefreshToken === 'rt-login',
    'getCredentials 返回新凭据与 version=1',
  )
  v.check(
    stepUp.marked === true && stepUp.verified === true && stepUp.expired === false,
    'step-up：decodeJwtPayload 解析 sid/exp，标记有效且到期判 false',
  )
  v.check(
    stepUp.cleared === true && login.materialCleared === true && login.clears === 1,
    'login：清空旧 step-up 与 signMaterial（clear 调用 1 次）',
  )
  v.check(events.includes('session:login'), 'login：发出 session:login 事件')
  v.check(
    refresh.calls === 1 &&
      refresh.versionA === 2 &&
      refresh.versionB === 2 &&
      refresh.status === 'authenticated' &&
      refresh.refreshToken === 'rt-refreshed' &&
      refresh.accessToken === REFRESH_JWT,
    '并发 refresh 单飞：transport 仅 1 次、共享 version=2 提交、轮换 RT/AT',
  )
  v.check(events.includes('session:refreshed'), 'refresh：发出 session:refreshed 事件')
  v.check(
    cleared.status === 'anonymous' &&
      cleared.version === 3 &&
      cleared.session === null &&
      cleared.recordCleared === true &&
      cleared.materialCleared === true &&
      cleared.stepUpCleared === true &&
      cleared.clears === 2 &&
      cleared.accessToken === '',
    'clearSession：清会话/材料/step-up，version=3，snapshot anonymous，凭据清空',
  )
  v.check(events.includes('session:cleared'), 'clearSession：发出 session:cleared 事件')
  v.check(
    sf.samePromise === true &&
      sf.dedupedTaskNotRun === true &&
      sf.firstResult === 'A' &&
      sf.replacedResult === 'B' &&
      sf.generationBefore === 0 &&
      sf.generationAfter === 1 &&
      sf.pendingWhileRunning === true &&
      sf.pendingAfter === false &&
      sf.afterSettle === 'C' &&
      sf.sfCalls === 3,
    'createSingleFlight：并发复用同一 Promise，invalidate→generation+1 重开任务，settle 后可复用',
  )
  v.check(
    esmSf.pending === false && esmSf.calls === 2 && esmSf.a === 1 && esmSf.after === 3,
    'createSingleFlight：flush 后 pending=false，下一次 run 重新执行',
  )
  v.check(
    helpers.noopLockResult === 42 &&
      helpers.rotateRace === true &&
      helpers.otherError === false &&
      helpers.decodedSid === 'sid-1' &&
      helpers.decodedUserName === 'tester' &&
      helpers.decodedClientType === CLIENT,
    'createNoopLock / isRotateRaceError / decodeJwtPayload 最小向量正确',
  )

  // ---------- 4. 读数 ----------
  v.finish({
    singleLine: !/[\r\n]/.test(v.min.replace(/\r?\n$/, '')),
    vmLoadedWithoutNodeGlobals: typeof bareApi?.createAuthClient === 'function',
    authSubpathArtifacts: AUTH_SUBPATH_ARTIFACTS.length,
    esmIifeScenarioEqual: JSON.stringify(esmResult) === JSON.stringify(iifeResult),
    loginClearsStepUpAndSignMaterial: stepUp.cleared === true && login.materialCleared === true,
    refreshSingleFlight: refresh.calls === 1 && refresh.versionA === refresh.versionB,
    clearSessionVersion: cleared.version,
    singleFlight: esmSf,
    obfuscated: /_0x[0-9a-f]+/i.test(v.min),
    walnutGlobalKept: v.min.includes(spec.globalName),
    vmGlobalKeys: bareGlobalKeys,
    vmGlobalKeysInjected: injectedGlobalKeys,
    noEvalOrNewFunction:
      !/\beval\s*\(/.test(v.min) &&
      !/\bnew\s+Function\b/.test(v.min) &&
      !/\beval\s*\(/.test(v.iife) &&
      !/\bnew\s+Function\b/.test(v.iife),
    apiShapeComplete,
    failures: v.failures,
  })
}

await main()
