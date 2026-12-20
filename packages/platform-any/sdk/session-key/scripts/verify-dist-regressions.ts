/**
 * 构建产物对抗回归（`pnpm --filter @walnut/session-key-sdk test:dist`，需先 build）：
 * 直接 import `dist/index.js` + `@walnut/crypto-sdk` 的构建产物，复现 v3-core-review 的
 * V3R-03（服务端已提交但客户端 timeout → 不得丢新私钥）与 V3R-04（本地 pending + 服务端 active 同 kid
 * → 重载后 ensure 自动对齐，不撞真实 server 的 40127 challenge）。
 *
 * 运行期 mock transport 不验 PoP（单测已用真实验签覆盖）；这里验证的是 **dist 打包后的状态机 / 错误码**
 * 与真实 WebCrypto 签名（最终用 `verifyP256Sha256` 校验 promote 后的 v3 签名）。
 */
import { createHash } from 'node:crypto'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..')
const SDK_DIST = pathToFileURL(path.join(root, 'dist/index.js')).href
const CRYPTO_DIST = pathToFileURL(path.join(root, '../crypto/dist/p256/index.js')).href
const SIGN_DIST = pathToFileURL(path.join(root, '../sign/dist/protocol.js')).href

interface ProviderLike {
  generateKeyPair: (options?: { extractablePrivate?: boolean }) => Promise<{
    privateKey?: unknown
    spki: string
    fp: string
    kid: string
  }>
  sign: (input: { privateKey: unknown; message: string | Uint8Array }) => Promise<string>
}

interface StoredLike {
  kid: string
  state?: 'pending' | 'active'
  spki: string
  rotation?: { kid: string }
}

interface StoreLike {
  load: (sid: string) => Promise<StoredLike | null>
  saveIfAbsent: (record: unknown) => Promise<{ record: StoredLike; created: boolean }>
  replace: (expectedKid: string, next: unknown) => Promise<boolean>
  delete: (sid: string) => Promise<void>
  listSids: () => Promise<string[]>
}

interface EnsureResultLike {
  sid: string
  kid: string
  reused: boolean
  registered: boolean
}

interface ManagerLike {
  ensureRegistered: (sid: string) => Promise<EnsureResultLike>
  rotate: (sid: string) => Promise<{ kid: string; previousKid: string }>
  signRequest: (
    sid: string,
    input: Record<string, unknown>,
  ) => Promise<Record<string, string | undefined>>
}

interface ChallengeLike {
  challengeId: string
  challenge: string
  purpose: 'register' | 'rotate'
  sid: string
  userId: string
  deviceId: string
  issuedAt: number
  expiresAt: number
}

interface SdkModule {
  createSessionKeyManager: (options: Record<string, unknown>) => ManagerLike
  createMemorySessionKeyStore: () => StoreLike
  isSessionKeyError: (value: unknown) => boolean
}

interface CryptoModule {
  createP256Provider: () => ProviderLike
  verifyP256Sha256: (publicKey: string, message: string, signature: string) => Promise<boolean>
}

interface SignModule {
  buildSignV3Raw: (parts: Record<string, unknown>) => string
}

const sdk = (await import(SDK_DIST)) as SdkModule
const cryptoModule = (await import(CRYPTO_DIST)) as CryptoModule
const signProtocol = (await import(SIGN_DIST)) as SignModule

const SID = '0123456789abcdef0123456789abcdef'
const UA = 'WalnutDistRegression/1.0'
const NOW = 1_766_000_000_000
const NONCE = '0123456789abcdef0123456789abcdef'

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function httpError(
  code: number,
  reason: string,
): Error & { code: number; meta: { reason: string } } {
  const error = new Error(`dist-mock ${code}`) as Error & { code: number; meta: { reason: string } }
  error.code = code
  error.meta = { reason }
  return error
}

function createDistServer(sid: string) {
  const state: {
    state: 'none' | 'active' | 'revoked'
    activeKid: string | null
    retiringUntil: number
    postRegisterError: unknown
    postRotateError: unknown
    counts: { challenge: number; register: number; rotate: number }
  } = {
    state: 'none',
    activeKid: null,
    retiringUntil: 0,
    postRegisterError: undefined,
    postRotateError: undefined,
    counts: { challenge: 0, register: 0, rotate: 0 },
  }
  let challengeSeq = 0

  const transport = {
    async challenge(input: {
      purpose: 'register' | 'rotate'
      previousKid?: string
    }): Promise<ChallengeLike> {
      state.counts.challenge += 1
      if (input.purpose === 'register') {
        if (state.state === 'active') throw httpError(40127, 'already_registered')
        if (state.state === 'revoked') throw httpError(40127, 'key_state_revoked')
      } else {
        if (state.state === 'revoked') throw httpError(40127, 'key_state_revoked')
        if (state.state !== 'active' || state.activeKid === null) {
          throw httpError(40127, 'rotation_old_key_mismatch')
        }
        if (state.retiringUntil > Date.now()) throw httpError(40127, 'rotation_in_progress')
      }
      challengeSeq += 1
      const issuedAt = Date.now()
      return {
        challengeId: `sc_${challengeSeq.toString(16).padStart(32, '0')}`,
        challenge: `dist-challenge-${challengeSeq}`,
        purpose: input.purpose,
        sid,
        userId: 'dist-user',
        deviceId: 'dist-device',
        issuedAt,
        expiresAt: issuedAt + 120_000,
      }
    },
    async register(input: { kid: string }): Promise<Record<string, unknown>> {
      state.counts.register += 1
      state.state = 'active'
      state.activeKid = input.kid
      if (state.postRegisterError !== undefined) throw state.postRegisterError
      return { sid, kid: input.kid, alg: 'ES256', state: 'active', registeredAt: Date.now() }
    },
    async rotate(input: { kid: string; previousKid: string }): Promise<Record<string, unknown>> {
      state.counts.rotate += 1
      state.retiringUntil = Date.now() + 120_000
      state.activeKid = input.kid
      state.state = 'active'
      if (state.postRotateError !== undefined) throw state.postRotateError
      return {
        activeKid: input.kid,
        previousKid: input.previousKid,
        previousRetireAt: state.retiringUntil,
      }
    },
    async revoke(): Promise<boolean> {
      state.state = 'revoked'
      state.activeKid = null
      return true
    },
    async status(): Promise<Record<string, unknown>> {
      return {
        key: {
          state: state.state,
          activeKid: state.state === 'active' ? state.activeKid : null,
          alg: state.state === 'active' ? 'ES256' : null,
          registeredAt: state.state === 'active' ? Date.now() : null,
          previousKid: null,
          previousRetireAt: null,
        },
        registration: {
          allowed: state.state === 'none',
          reason: state.state === 'active' ? 'already_registered' : 'fresh_login_ok',
        },
        signVersions: { mode: 'prefer', accepted: [2, 3], recommended: 3, required: false },
      }
    },
  }

  return { state, transport }
}

function makeManager(store: StoreLike, transport: unknown): ManagerLike {
  return sdk.createSessionKeyManager({
    provider: cryptoModule.createP256Provider(),
    store,
    transport,
  })
}

async function expectError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  return undefined
}

function errorCode(error: unknown): string {
  if (!sdk.isSessionKeyError(error)) return 'not-a-session-key-error'
  return (error as { code: string }).code
}

const failures: string[] = []
function check(condition: unknown, message: string): void {
  if (condition) {
    console.log(`  ✓ ${message}`)
  } else {
    failures.push(message)
    console.error(`  ✗ ${message}`)
  }
}

/* ------------------------------ V3R-03 ------------------------------ */
{
  console.log('[V3R-03] rotate 已提交但响应丢失 → dist 不丢新私钥，重载 + ensure 提升')
  const { state, transport } = createDistServer(SID)
  const store = sdk.createMemorySessionKeyStore()
  const manager = makeManager(store, transport)
  const first = await manager.ensureRegistered(SID)
  state.postRotateError = Object.assign(new Error('socket hang up after server commit'), {
    code: 'ECONNRESET',
  })

  const error = await expectError(manager.rotate(SID))
  check(
    errorCode(error) === 'rotate-ambiguous',
    `rotate 歧义 → code=rotate-ambiguous（实际 ${errorCode(error)}）`,
  )
  check(
    (error as { retryable?: boolean } | undefined)?.retryable === true,
    'rotate-ambiguous 标记 retryable=true',
  )
  const staged = await store.load(SID)
  const newKid = staged?.rotation?.kid
  check(
    staged?.kid === first.kid && typeof newKid === 'string' && newKid !== first.kid,
    'dist：本地保留旧 active + rotation 候选（新私钥未丢）',
  )
  check(newKid === state.activeKid, 'dist：服务端 activeKid 已是新 key（已提交）')

  // 重载：新 provider / 新 manager，共享持久 store（模拟刷新后恢复）。
  const reloaded = makeManager(store, transport)
  const recovered = await reloaded.ensureRegistered(SID)
  check(
    recovered.kid === newKid && recovered.reused === true,
    `dist：重载 + ensure 通过 status 提升新 key（got ${recovered.kid}）`,
  )
  const promoted = await store.load(SID)
  check(
    promoted !== null &&
      promoted.kid === newKid &&
      promoted.rotation === undefined &&
      promoted.state === 'active',
    'dist：本地记录已切到新 active，rotation 清空',
  )
  check(
    state.counts.challenge === 2 && state.counts.register === 1 && state.counts.rotate === 1,
    `dist：恢复不再 challenge/register/rotate（challenge=${state.counts.challenge}, register=${state.counts.register}, rotate=${state.counts.rotate}）`,
  )

  const headers = await reloaded.signRequest(SID, {
    method: 'GET',
    path: '/dist-smoke',
    ua: UA,
    now: NOW,
    nonce: NONCE,
  })
  const envelope = /^v3\.(sk1-[\w-]{16})\.([\w-]{86})$/.exec(headers['X-Sign'] ?? '')
  check(envelope?.[1] === newKid, 'dist：signRequest 使用提升后的新 kid')
  const raw = signProtocol.buildSignV3Raw({
    method: 'GET',
    path: '/dist-smoke',
    bodySha256Hex: sha256Hex(''),
    timestamp: NOW,
    nonce: NONCE,
    kid: newKid,
    sid: SID,
    ua: UA,
  })
  const verified = envelope
    ? await cryptoModule.verifyP256Sha256((promoted as StoredLike).spki, raw, envelope[2]!)
    : false
  check(verified === true, 'dist：新 key 的真实 ES256 签名通过 verifyP256Sha256')
}

/* ------------------------------ V3R-04 ------------------------------ */
{
  console.log(
    '[V3R-04] register 已提交但响应丢失 → 本地 pending；重载 + ensure 自动对齐，不撞 40127',
  )
  const { state, transport } = createDistServer(SID)
  const store = sdk.createMemorySessionKeyStore()
  const manager = makeManager(store, transport)
  state.postRegisterError = Object.assign(new Error('timeout after register commit'), {
    code: 'ETIMEDOUT',
  })

  const error = await expectError(manager.ensureRegistered(SID))
  check(
    errorCode(error) === 'server-error',
    `register 歧义 → server-error（实际 ${errorCode(error)}）`,
  )
  const pending = await store.load(SID)
  check(
    pending?.state === 'pending' && pending.kid === state.activeKid,
    'dist：本地 pending 与服务端 active 同 kid（已提交但未落 active）',
  )

  // 重载（新 manager / 新 provider）→ strict challenge 会在 active 时抛 40127；
  // 修复后的 ensure 先 reconcile，不会走到那个 challenge。
  const reloaded = makeManager(store, transport)
  const recovered = await reloaded.ensureRegistered(SID)
  check(
    recovered.kid === pending?.kid && recovered.reused === true,
    `dist：重载 + ensure 自动对齐为 active（got ${recovered.kid} / reused=${recovered.reused}）`,
  )
  const aligned = await store.load(SID)
  check(aligned?.state === 'active' && aligned.kid === pending?.kid, 'dist：本地记录标 active')
  check(
    state.counts.challenge === 1 && state.counts.register === 1,
    `dist：没有第二次 challenge / register（challenge=${state.counts.challenge}, register=${state.counts.register}）`,
  )
}

console.log('')
if (failures.length > 0) {
  console.error(`[session-key-sdk] dist 对抗回归失败 ${failures.length} 项`)
  process.exit(1)
}
console.log('[session-key-sdk] dist 对抗回归通过。')
process.exit(0)
