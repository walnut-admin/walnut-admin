import type { DeviceIdentityErrorNormalizer, DeviceIdentityOperation } from './errors'
import type { DeviceSigningMaterial } from './handshake'
import type { DeviceIdManager } from './id'
import type { DeviceKeyManager, DeviceRsaKeyInfo } from './key'
/**
 * `@walnut/device-identity-sdk` 根门面：Device ID / 设备 RSA / PoP / R2-B / `aesKey` 的实例级状态机。
 * 不变量：单飞与串行队列；`aesKey` 仅内存；设备 ID 变化清材料（`resetDeviceIdentity` 才删旧钥）；
 * 过期先旧钥 proof 换钥（不先删钥）；失败不落半成品（换钥本地提交失败保留 `pendingCommit`）；
 * `force` / `autoRecover` 显式，不偷偷 reset、不做 HTTP 重试、不认业务码。细节见 README 与 ADR 0056。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md
 */
import type {
  DeviceClockPort,
  DeviceHandshakeTransport,
  DeviceIdPort,
  DeviceKeyCryptoPort,
  DeviceKeyStorePort,
  DevicePopExtensions,
  DeviceRandomPort,
  DeviceResetInput,
  DeviceRsaKeyRecord,
  DeviceRsaPrivateKeyHandle,
} from './ports'
import {
  DeviceIdentityError,
  deviceIdentityError,
  isOldKeyProofRequiredError,
  toDeviceIdentityError,
} from './errors'
import { fetchDeviceSigningMaterial } from './handshake'
import { createDeviceIdManager } from './id'
import { createDeviceKeyManager, toDeviceRsaKeyInfo } from './key'
import { runSignInitialPop } from './pop'
import { isPlainRecord, resolveDeviceNow } from './util'

export type DeviceAutoRecover = 'none' | 'reset-once'

export interface DeviceIdentityOptions<K = DeviceRsaPrivateKeyHandle> {
  deviceId: DeviceIdPort
  keyStore: DeviceKeyStorePort<K>
  keyCrypto: DeviceKeyCryptoPort<K>
  transport: DeviceHandshakeTransport
  clock?: DeviceClockPort | (() => number)
  random?: DeviceRandomPort
  keyTtlMs?: number
  /** 覆盖 Device ID 形态判据（contract 上提后传入共享 predicate）；缺省本地同口径 `isValidDeviceId`。 */
  isValidDeviceId?: (value: unknown) => value is string
  /** `/aes-key` 响应缺 `hkdfInfo` 时的宿主兜底（如 sign-sdk 常量由 adapter 注入）；SDK 不复制。 */
  hkdfInfoFallback?: string
  /** 可选 PoP 扩展（admin pre-auth B2 的 `preAuthKey` 绑定）；核心协议不依赖。 */
  popExtensions?: DevicePopExtensions
  /** adapter 错误归一钩子（业务码 → `DeviceIdentityError`）；SDK 自身不认识数字码。 */
  normalizeError?: DeviceIdentityErrorNormalizer
}

export interface RegisterKeyOptions {
  /** PoP `force` 标志（缺省 false）。true = 覆盖已登记公钥 / 换钥（同钥 force 幂等）。 */
  force?: boolean
  /** 旧钥 proof 不可用时的恢复策略；缺省 `'none'`（不自动 reset）。`'reset-once'` 为显式宿主选择。 */
  autoRecover?: DeviceAutoRecover
  /**
   * 兼容 native 旧语义：challenge 带 `previousChallenge` 且没有独立旧钥句柄时，也尝试用**当前**
   * 私钥解旧 proof（解不开 → `previous-challenge-decrypt-failed` → 按 `autoRecover` 走 reset）。
   * admin 缺省关闭（旧 proof 缺失统一 `old-key-proof-required` / `old-key-unavailable`）；native
   * 迁入前即「当前钥尝试解 previousChallenge」，显式开启以保留行为。
   */
  useCurrentKeyAsPreviousProof?: boolean
  /**
   * 只做 PoP 重登记（如 40012「server 丢失客户端公钥」，同一把 key）时保留已缓存签名材料：
   * 不因「显式重登记」作废旧 `aesKey`（旧行为：登记成功后重放当前请求仍可用缓存材料；server
   * 若同时丢了 aesKey 会 40113 → 再走重取）。缺省 false（显式重登记即作废旧材料）。
   */
  keepSigningMaterial?: boolean
}

export interface EnsureSigningMaterialOptions {
  /** 丢弃内存材料后重新签发（失败 / 40112 等由调用方决定）；同时作为 registerForce 缺省。 */
  force?: boolean
  /** PoP 登记的 `force` 标志；缺省 = `force`。native 可固定 `true` 以保持既有 force 语义。 */
  registerForce?: boolean
  /**
   * 取材料前是否先执行「确保已登记」PoP（缺省 `true`：首次登记 / 同钥幂等 / 过期续期）。
   * 宿主已自行登记、只想复用既有登记直接 `/aes-key` 时可显式 `false`（admin 的 40112 路径：
   * 本地 key 已就绪，只有解包失败时才走内置的强制重登记一次）。为 `false` 时 key 必须已加载
   * （`ensureKeyPair` / `inspectStoredKey` 之后），否则 `key-unavailable`。
   */
  ensureRegistered?: boolean
  /** 见 `RegisterKeyOptions.useCurrentKeyAsPreviousProof`（native 旧行为兼容，admin 关闭）。 */
  useCurrentKeyAsPreviousProof?: boolean
  /** 旧钥 proof 不可用时的恢复策略；缺省 `'none'`。 */
  autoRecover?: DeviceAutoRecover
}

export interface ResetKeyOptions {
  /** reset 成功后首次登记的 force 标志（服务端已清公钥；缺省 false）。 */
  registerForce?: boolean
}

export interface DeviceIdentity<K = DeviceRsaPrivateKeyHandle> {
  // /id
  ensureDeviceId: () => Promise<string>
  resetDeviceId: () => Promise<string>
  peekDeviceId: () => string | null

  // /key
  ensureKeyPair: () => Promise<DeviceRsaKeyInfo>
  peekKeyInfo: () => DeviceRsaKeyInfo | null
  getActivePrivateKey: () => K | null
  rotateKey: () => Promise<DeviceRsaKeyInfo>
  removeLocalKey: () => Promise<void>

  // /pop
  registerKey: (options?: RegisterKeyOptions) => Promise<DeviceRsaKeyInfo>
  resetKey: (input?: DeviceResetInput, options?: ResetKeyOptions) => Promise<DeviceSigningMaterial>

  // /handshake
  ensureSigningMaterial: (options?: EnsureSigningMaterialOptions) => Promise<DeviceSigningMaterial>
  readSigningMaterial: () => DeviceSigningMaterial | null
  clearSigningMaterial: () => void
  /**
   * 只丢内存：清 `aesKey` 材料与在途签发、丢设备 RSA 私钥缓存（onHide / 内存-only 关闭）；
   * 不动本地 keypair 记录、deviceId、server 状态。下次 `ensureSigningMaterial` 重新读盘并
   * 重新登记 / 取材料。
   */
  forgetCachedKey: () => void

  // 跨子域：新 deviceId + 删本地 keypair + 清材料（先新身份、后删旧钥）
  resetDeviceIdentity: () => Promise<string>
}

function normalizeAutoRecover(
  value: unknown,
  operation: DeviceIdentityOperation,
): DeviceAutoRecover {
  if (value === undefined) return 'none'
  if (value === 'none' || value === 'reset-once') return value
  throw deviceIdentityError('invalid-input', operation, { reason: 'invalid-auto-recover' })
}

function normalizeResetInput(input: unknown): DeviceResetInput {
  if (input === undefined || input === null) return {}
  if (!isPlainRecord(input)) {
    throw deviceIdentityError('invalid-input', 'reset-key', { reason: 'invalid-reset-input' })
  }
  const method = input.method
  if (method !== undefined && method !== 'mfa' && method !== 'sms' && method !== 'email') {
    throw deviceIdentityError('invalid-input', 'reset-key', { reason: 'invalid-reset-method' })
  }
  const credential = input.credential
  if (credential !== undefined && (typeof credential !== 'string' || credential.length > 256)) {
    throw deviceIdentityError('invalid-input', 'reset-key', { reason: 'invalid-reset-credential' })
  }
  return {
    ...(method === undefined ? {} : { method }),
    ...(credential === undefined ? {} : { credential }),
  }
}

function invalidOptions(reason: string): DeviceIdentityError {
  return deviceIdentityError('invalid-input', 'ensure-key', { reason })
}

/**
 * 创建一台设备身份实例（组合根只创建一次并持有；不注册全局单例）。
 * 端口：`deviceId` / `keyStore` / `keyCrypto` / `transport` 必填；`clock` / `random` 可选。
 */
export function createDeviceIdentity<K = DeviceRsaPrivateKeyHandle>(
  options: DeviceIdentityOptions<K>,
): DeviceIdentity<K> {
  if (!isPlainRecord(options)) throw invalidOptions('invalid-options')
  const transport = options.transport as unknown
  const deviceIdPort = options.deviceId as unknown
  if (
    !isPlainRecord(transport) ||
    typeof transport.challenge !== 'function' ||
    typeof transport.initial !== 'function' ||
    typeof transport.aesKey !== 'function' ||
    typeof transport.reset !== 'function'
  ) {
    throw invalidOptions('invalid-transport')
  }
  if (
    !isPlainRecord(deviceIdPort) ||
    typeof deviceIdPort.read !== 'function' ||
    typeof deviceIdPort.write !== 'function' ||
    typeof deviceIdPort.clear !== 'function' ||
    typeof deviceIdPort.register !== 'function'
  ) {
    throw invalidOptions('invalid-device-id-port')
  }

  const normalize = options.normalizeError
  const popExtensions = options.popExtensions
  const hkdfInfoFallback = options.hkdfInfoFallback
  const handshakeTransport = options.transport
  const now = resolveDeviceNow(options.clock)

  const idManager: DeviceIdManager = createDeviceIdManager({
    deviceId: options.deviceId,
    ...(options.isValidDeviceId === undefined ? {} : { isValidDeviceId: options.isValidDeviceId }),
    ...(normalize === undefined ? {} : { normalizeError: normalize }),
  })
  const keyManager: DeviceKeyManager<K> = createDeviceKeyManager<K>({
    keyStore: options.keyStore,
    keyCrypto: options.keyCrypto,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.random === undefined ? {} : { random: options.random }),
    ...(options.keyTtlMs === undefined ? {} : { keyTtlMs: options.keyTtlMs }),
    ...(normalize === undefined ? {} : { normalizeError: normalize }),
  })

  let boundDeviceId: string | null | undefined
  let material: DeviceSigningMaterial | null = null
  let materialEpoch = 0
  let pendingCommit: { candidate: DeviceRsaKeyRecord<K>; previous: DeviceRsaKeyRecord<K> } | null =
    null
  let ensureMaterialFlight: { force: boolean; promise: Promise<DeviceSigningMaterial> } | null =
    null
  let ensureIdFlight: Promise<string> | null = null
  let resetIdFlight: Promise<string> | null = null
  let resetIdentityFlight: Promise<string> | null = null
  let rotateFlight: Promise<DeviceRsaKeyInfo> | null = null
  const registerFlights = new Map<string, Promise<DeviceRsaKeyInfo>>()
  const resetKeyFlights = new Map<string, Promise<DeviceSigningMaterial>>()
  let queue: Promise<unknown> = Promise.resolve()

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task)
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  function wrapError(
    error: unknown,
    operation: DeviceIdentityOperation,
    fallback: 'transport-failed' | 'store-unavailable' | 'device-registration-failed',
  ): DeviceIdentityError {
    return toDeviceIdentityError(error, operation, fallback, normalize)
  }

  function clearMaterialCache(): void {
    material = null
  }

  /** 同步作废旧材料与在途材料签发（不触达 key / deviceId / 队列）。 */
  function invalidateMaterial(): void {
    material = null
    materialEpoch += 1
    ensureMaterialFlight = null
  }

  function handleDeviceIdChanged(next: string | null): void {
    const changed = boundDeviceId !== undefined && boundDeviceId !== next
    boundDeviceId = next
    if (!changed) return
    // 设备 ID 变了：旧 deviceId 对应的 aesKey 作废；在途材料 / 待提交换钥也作废；
    // 本地 RSA 密钥保留（它不属于某个 deviceId，可由新 deviceId 重新登记）。
    material = null
    materialEpoch += 1
    ensureMaterialFlight = null
    pendingCommit = null
  }

  /** 从端口读当前 deviceId，与上次观察到的绑定比较；变化则清材料。 */
  function syncIdentity(): void {
    const current = idManager.peekDeviceId()
    if (boundDeviceId === undefined) {
      boundDeviceId = current
      return
    }
    if (boundDeviceId !== current) handleDeviceIdChanged(current)
  }

  function rememberDeviceId(next: string | null): void {
    if (boundDeviceId === undefined) {
      boundDeviceId = next
      return
    }
    if (boundDeviceId !== next) handleDeviceIdChanged(next)
  }

  function keyUnavailable(operation: DeviceIdentityOperation, reason: string): DeviceIdentityError {
    return deviceIdentityError('key-unavailable', operation, { reason })
  }

  /** 已加载 key 记录是否已过本地 TTL（未加载 → 无过期信息，按 false 处理）。 */
  function cachedKeyExpired(): boolean {
    return keyManager.peekKeyInfo()?.expired === true
  }

  async function runPop(input: {
    operation: DeviceIdentityOperation
    publicKeyPem: string
    privateKey: K
    force: boolean
    previousPrivateKey?: K | null
  }): Promise<void> {
    await runSignInitialPop({
      crypto: options.keyCrypto,
      transport: handshakeTransport,
      publicKeyPem: input.publicKeyPem,
      privateKey: input.privateKey,
      force: input.force,
      ...(input.previousPrivateKey === undefined || input.previousPrivateKey === null
        ? {}
        : { previousPrivateKey: input.previousPrivateKey }),
      ...(popExtensions === undefined ? {} : { extensions: popExtensions }),
      operation: input.operation,
      ...(normalize === undefined ? {} : { normalizeError: normalize }),
    })
  }

  async function resetTransport(operation: DeviceIdentityOperation): Promise<void> {
    try {
      await handshakeTransport.reset({})
    } catch (error) {
      throw wrapError(error, operation, 'transport-failed')
    }
  }

  /** 在途换钥已获 server 接受但本地提交失败时保留候选；下次操作先重试提交。 */
  async function flushPendingCommit(): Promise<DeviceRsaKeyInfo | null> {
    if (pendingCommit === null) return null
    const pending = pendingCommit
    try {
      const info = await keyManager.commitCandidate(pending.candidate, pending.previous)
      pendingCommit = null
      material = null
      return info
    } catch (error) {
      const normalized = wrapError(error, 'commit-key', 'store-unavailable')
      if (normalized.code === 'store-unavailable' && normalized.reason === 'key-commit-conflict') {
        pendingCommit = null
      }
      throw normalized
    }
  }

  async function commitAfterAccept(
    candidate: DeviceRsaKeyRecord<K>,
    previous: DeviceRsaKeyRecord<K>,
  ): Promise<DeviceRsaKeyInfo> {
    try {
      const info = await keyManager.commitCandidate(candidate, previous)
      material = null
      return info
    } catch (error) {
      const normalized = wrapError(error, 'commit-key', 'store-unavailable')
      material = null
      if (normalized.code === 'store-unavailable' && normalized.reason === 'key-commit-conflict') {
        pendingCommit = null
      } else {
        pendingCommit = { candidate, previous }
      }
      throw normalized
    }
  }

  interface RegistrationRunArgs {
    force: boolean
    autoRecover: DeviceAutoRecover
    allowReset: boolean
    operation: DeviceIdentityOperation
    /** native 旧语义：当前钥也尝试解 `previousChallenge`（见 `RegisterKeyOptions`）。 */
    useCurrentKeyAsPreviousProof?: boolean
    /** 仅 PoP 重登记时保留缓存材料（见 `RegisterKeyOptions.keepSigningMaterial`）。 */
    keepSigningMaterial?: boolean
  }

  /** autoRecover='reset-once'：reset 一次 → 用当前钥 force 首次登记（不再循环 reset）。 */
  async function resetOnceAndRegister(
    info: DeviceRsaKeyInfo,
    args: RegistrationRunArgs,
  ): Promise<DeviceRsaKeyInfo> {
    clearMaterialCache()
    await resetTransport(args.operation)
    const privateKey = keyManager.getActivePrivateKey()
    if (privateKey === null) throw keyUnavailable(args.operation, 'no-private-key')
    await runPop({
      operation: args.operation,
      publicKeyPem: info.publicKeyPem,
      privateKey,
      force: true,
    })
    clearMaterialCache()
    return info
  }

  async function registerWithResetRecovery(
    info: DeviceRsaKeyInfo,
    args: RegistrationRunArgs,
  ): Promise<DeviceRsaKeyInfo> {
    const privateKey = keyManager.getActivePrivateKey()
    if (privateKey === null) throw keyUnavailable(args.operation, 'no-private-key')
    try {
      await runPop({
        operation: args.operation,
        publicKeyPem: info.publicKeyPem,
        privateKey,
        force: args.force,
        ...(args.useCurrentKeyAsPreviousProof === true ? { previousPrivateKey: privateKey } : {}),
      })
      if (args.keepSigningMaterial !== true) clearMaterialCache()
      return info
    } catch (error) {
      if (
        !isOldKeyProofRequiredError(error) ||
        args.autoRecover !== 'reset-once' ||
        !args.allowReset
      ) {
        throw error
      }
    }
    return await resetOnceAndRegister(info, args)
  }

  /**
   * TTL 到期续期：旧钥在手 → 生成新候选 → `force=true` 双 proof（旧钥解 previousChallenge）→
   * server 接受后提交本地新钥。旧 proof 不可用且 `autoRecover='reset-once'` → reset 一次后继用
   * 候选 force 首次登记。**不先删旧钥**（失败时旧记录与旧材料保持；候选只在内存）。
   */
  async function renewExpiredKey(
    inspected: { info: DeviceRsaKeyInfo; record: DeviceRsaKeyRecord<K> },
    args: RegistrationRunArgs,
  ): Promise<DeviceRsaKeyInfo> {
    const previous = inspected.record
    const previousPrivateKey = keyManager.getActivePrivateKey()
    if (previousPrivateKey === null) throw keyUnavailable(args.operation, 'no-private-key')
    const candidate = await keyManager.generateCandidate()
    try {
      await runPop({
        operation: args.operation,
        publicKeyPem: candidate.publicKeyPem,
        privateKey: candidate.privateKey,
        previousPrivateKey,
        force: true,
      })
    } catch (error) {
      if (
        !isOldKeyProofRequiredError(error) ||
        args.autoRecover !== 'reset-once' ||
        !args.allowReset
      ) {
        throw error
      }
      // server 侧旧钥无法用本机旧钥证明（或旧钥解密失败）→ 显式 reset 一次；随后候选 force 首次登记。
      clearMaterialCache()
      await resetTransport(args.operation)
      await runPop({
        operation: args.operation,
        publicKeyPem: candidate.publicKeyPem,
        privateKey: candidate.privateKey,
        force: true,
      })
      clearMaterialCache()
      return await commitAfterAccept(candidate, previous)
    }
    clearMaterialCache()
    return await commitAfterAccept(candidate, previous)
  }

  async function ensureRegisteredKey(args: RegistrationRunArgs): Promise<DeviceRsaKeyInfo> {
    const flushed = await flushPendingCommit()
    if (flushed !== null) return flushed
    syncIdentity()
    const inspected = await keyManager.inspectStoredKey()
    if (inspected !== null && inspected.info.expired) {
      return await renewExpiredKey(inspected, args)
    }
    const info = inspected !== null ? inspected.info : await keyManager.ensureKeyPair()
    if (info.expired) {
      const again = await keyManager.inspectStoredKey()
      if (again !== null && again.info.expired) return await renewExpiredKey(again, args)
    }
    return await registerWithResetRecovery(info, args)
  }

  async function issueMaterialAndCache(
    epoch: number,
    operation: DeviceIdentityOperation,
  ): Promise<DeviceSigningMaterial> {
    const privateKey = keyManager.getActivePrivateKey()
    if (privateKey === null) throw keyUnavailable(operation, 'no-private-key')
    const next = await fetchDeviceSigningMaterial({
      transport: handshakeTransport,
      crypto: options.keyCrypto,
      privateKey,
      ...(hkdfInfoFallback === undefined ? {} : { hkdfInfoFallback }),
      operation,
      ...(normalize === undefined ? {} : { normalizeError: normalize }),
    })
    if (materialEpoch !== epoch) {
      throw deviceIdentityError('operation-superseded', operation, {
        reason: 'material-invalidated',
      })
    }
    if (idManager.peekDeviceId() !== boundDeviceId) {
      syncIdentity()
      throw deviceIdentityError('operation-superseded', operation, {
        reason: 'device-id-changed',
      })
    }
    material = next
    return next
  }

  /**
   * 取材料，解包失败时**强制重登记一次再重取一次**（所有端共有的“server 缓存公钥与本机不一致”
   * 协议自愈；若重登记遇到旧 proof 不可用，按 `autoRecover` 决定是否 reset-once）。不重试网络。
   */
  async function fetchMaterialWithRecovery(args: {
    epoch: number
    autoRecover: DeviceAutoRecover
    allowReset: boolean
    operation: DeviceIdentityOperation
    useCurrentKeyAsPreviousProof?: boolean
  }): Promise<DeviceSigningMaterial> {
    try {
      return await issueMaterialAndCache(args.epoch, args.operation)
    } catch (error) {
      const retryable =
        error instanceof DeviceIdentityError && error.code === 'material-decrypt-failed'
      if (!retryable) throw error
    }
    await ensureRegisteredKey({
      force: true,
      autoRecover: args.autoRecover,
      allowReset: args.allowReset,
      operation: args.operation,
      ...(args.useCurrentKeyAsPreviousProof === true ? { useCurrentKeyAsPreviousProof: true } : {}),
    })
    return await issueMaterialAndCache(args.epoch, args.operation)
  }

  async function ensureSigningMaterialInternal(
    options: EnsureSigningMaterialOptions,
    force: boolean,
  ): Promise<DeviceSigningMaterial> {
    syncIdentity()
    const epoch = materialEpoch
    if (!force && material !== null && !cachedKeyExpired()) return material
    const autoRecover = normalizeAutoRecover(options.autoRecover, 'ensure-signing-material')
    const allowReset = autoRecover === 'reset-once'
    const registerForce =
      options.registerForce === undefined ? force : options.registerForce === true
    if (options.ensureRegistered !== false) {
      await ensureRegisteredKey({
        force: registerForce,
        autoRecover,
        allowReset,
        operation: 'ensure-signing-material',
        ...(options.useCurrentKeyAsPreviousProof === true
          ? { useCurrentKeyAsPreviousProof: true }
          : {}),
      })
    }
    return await fetchMaterialWithRecovery({
      epoch,
      autoRecover,
      allowReset,
      operation: 'ensure-signing-material',
      ...(options.useCurrentKeyAsPreviousProof === true
        ? { useCurrentKeyAsPreviousProof: true }
        : {}),
    })
  }

  // ── /id ────────────────────────────────────────────────────────────────────

  function ensureDeviceId(): Promise<string> {
    if (resetIdentityFlight !== null) {
      const pending = resetIdentityFlight
      return pending.then(
        () => ensureDeviceId(),
        () => ensureDeviceId(),
      )
    }
    if (resetIdFlight !== null) {
      const pending = resetIdFlight
      return pending.then(
        () => ensureDeviceId(),
        () => ensureDeviceId(),
      )
    }
    if (ensureIdFlight !== null) return ensureIdFlight
    const flight = (async () => {
      syncIdentity()
      const next = await idManager.ensureDeviceId()
      rememberDeviceId(next)
      return next
    })()
    ensureIdFlight = flight
    flight.then(
      () => {
        if (ensureIdFlight === flight) ensureIdFlight = null
      },
      () => {
        if (ensureIdFlight === flight) ensureIdFlight = null
      },
    )
    return flight
  }

  async function resetDeviceIdInternal(): Promise<string> {
    syncIdentity()
    invalidateMaterial()
    pendingCommit = null
    try {
      const next = await idManager.resetDeviceId()
      rememberDeviceId(next)
      return next
    } catch (error) {
      rememberDeviceId(idManager.peekDeviceId())
      throw wrapError(error, 'reset-device-id', 'device-registration-failed')
    }
  }

  function resetDeviceId(): Promise<string> {
    if (resetIdentityFlight !== null) return resetIdentityFlight
    if (resetIdFlight !== null) return resetIdFlight
    // 调用即作废旧材料：保证随后调用的 ensureSigningMaterial 不会拿到 reset 前的 aesKey。
    invalidateMaterial()
    const flight = enqueue(resetDeviceIdInternal)
    resetIdFlight = flight
    flight.then(
      () => {
        if (resetIdFlight === flight) resetIdFlight = null
      },
      () => {
        if (resetIdFlight === flight) resetIdFlight = null
      },
    )
    return flight
  }

  function peekDeviceId(): string | null {
    return idManager.peekDeviceId()
  }

  // ── /key ───────────────────────────────────────────────────────────────────

  async function ensureKeyPair(): Promise<DeviceRsaKeyInfo> {
    syncIdentity()
    if (pendingCommit !== null) {
      // 上次换钥已被 server 接受、本地提交失败：先重试提交（不重新 challenge），再回 info。
      return await enqueue(async () => {
        const flushed = await flushPendingCommit()
        return flushed !== null ? flushed : await keyManager.ensureKeyPair()
      })
    }
    return await keyManager.ensureKeyPair()
  }

  function peekKeyInfo(): DeviceRsaKeyInfo | null {
    syncIdentity()
    if (pendingCommit !== null) return toDeviceRsaKeyInfo(pendingCommit.candidate, now())
    return keyManager.peekKeyInfo()
  }

  function getActivePrivateKey(): K | null {
    syncIdentity()
    // 换钥已被 server 接受、本地提交待重试：当前有效私钥是候选（server 已按它加密）。
    if (pendingCommit !== null) return pendingCommit.candidate.privateKey
    return keyManager.getActivePrivateKey()
  }

  async function rotateKeyInternal(): Promise<DeviceRsaKeyInfo> {
    syncIdentity()
    const flushed = await flushPendingCommit()
    if (flushed !== null) return flushed
    const inspected = await keyManager.inspectStoredKey()
    if (inspected === null) throw keyUnavailable('rotate-key', 'no-key')
    const previousPrivateKey = keyManager.getActivePrivateKey()
    if (previousPrivateKey === null) throw keyUnavailable('rotate-key', 'no-private-key')
    const candidate = await keyManager.generateCandidate()
    await runPop({
      operation: 'rotate-key',
      publicKeyPem: candidate.publicKeyPem,
      privateKey: candidate.privateKey,
      previousPrivateKey,
      force: true,
    })
    clearMaterialCache()
    return await commitAfterAccept(candidate, inspected.record)
  }

  function rotateKey(): Promise<DeviceRsaKeyInfo> {
    if (rotateFlight !== null) return rotateFlight
    invalidateMaterial()
    const flight = enqueue(rotateKeyInternal)
    rotateFlight = flight
    flight.then(
      () => {
        if (rotateFlight === flight) rotateFlight = null
      },
      () => {
        if (rotateFlight === flight) rotateFlight = null
      },
    )
    return flight
  }

  async function removeLocalKeyInternal(): Promise<void> {
    syncIdentity()
    invalidateMaterial()
    pendingCommit = null
    await keyManager.removeLocalKey()
  }

  function removeLocalKey(): Promise<void> {
    invalidateMaterial()
    return enqueue(removeLocalKeyInternal)
  }

  // ── /pop ───────────────────────────────────────────────────────────────────

  async function registerKeyInternal(options: RegisterKeyOptions): Promise<DeviceRsaKeyInfo> {
    syncIdentity()
    const autoRecover = normalizeAutoRecover(options.autoRecover, 'register-key')
    return await ensureRegisteredKey({
      force: options.force === true,
      autoRecover,
      allowReset: autoRecover === 'reset-once',
      operation: 'register-key',
      ...(options.useCurrentKeyAsPreviousProof === true
        ? { useCurrentKeyAsPreviousProof: true }
        : {}),
      ...(options.keepSigningMaterial === true ? { keepSigningMaterial: true } : {}),
    })
  }

  function registerKey(options: RegisterKeyOptions = {}): Promise<DeviceRsaKeyInfo> {
    if (options !== undefined && !isPlainRecord(options)) {
      return Promise.reject(
        deviceIdentityError('invalid-input', 'register-key', { reason: 'invalid-options' }),
      )
    }
    const key = `${options.force === true ? 'force' : 'plain'}|${options.autoRecover ?? 'none'}`
    const existing = registerFlights.get(key)
    if (existing !== undefined) return existing
    // 显式重登记即作废旧材料（避免随后 ensure 拿到登记前的旧 aesKey）；40012 同钥重登记可显式保留。
    if (options.keepSigningMaterial !== true) invalidateMaterial()
    const flight = enqueue(() => registerKeyInternal(options))
    registerFlights.set(key, flight)
    const clear = (): void => {
      if (registerFlights.get(key) === flight) registerFlights.delete(key)
    }
    flight.then(clear, clear)
    return flight
  }

  async function resetKeyInternal(
    input: DeviceResetInput,
    options: ResetKeyOptions,
  ): Promise<DeviceSigningMaterial> {
    syncIdentity()
    invalidateMaterial()
    // reset 未成功前保留 pendingCommit（server 仍可能持有已接受候选）；reset 成功后再丢弃。
    try {
      await handshakeTransport.reset(input)
    } catch (error) {
      throw wrapError(error, 'reset-key', 'transport-failed')
    }
    pendingCommit = null
    const epoch = materialEpoch
    await ensureRegisteredKey({
      force: options.registerForce === true,
      autoRecover: 'none',
      allowReset: false,
      operation: 'reset-key',
    })
    return await fetchMaterialWithRecovery({
      epoch,
      autoRecover: 'none',
      allowReset: false,
      operation: 'reset-key',
    })
  }

  function resetKey(
    input: DeviceResetInput = {},
    options: ResetKeyOptions = {},
  ): Promise<DeviceSigningMaterial> {
    let safeInput: DeviceResetInput
    try {
      safeInput = normalizeResetInput(input)
    } catch (error) {
      return Promise.reject(error)
    }
    if (options !== undefined && !isPlainRecord(options)) {
      return Promise.reject(
        deviceIdentityError('invalid-input', 'reset-key', { reason: 'invalid-options' }),
      )
    }
    const key = `${safeInput.method ?? ''}|${safeInput.credential ?? ''}|${options.registerForce === true ? 'force' : 'plain'}`
    const existing = resetKeyFlights.get(key)
    if (existing !== undefined) return existing
    invalidateMaterial()
    const flight = enqueue(() => resetKeyInternal(safeInput, options))
    resetKeyFlights.set(key, flight)
    const clear = (): void => {
      if (resetKeyFlights.get(key) === flight) resetKeyFlights.delete(key)
    }
    flight.then(clear, clear)
    return flight
  }

  // ── /handshake ─────────────────────────────────────────────────────────────

  function ensureSigningMaterial(
    options: EnsureSigningMaterialOptions = {},
  ): Promise<DeviceSigningMaterial> {
    if (options !== undefined && !isPlainRecord(options)) {
      return Promise.reject(
        deviceIdentityError('invalid-input', 'ensure-signing-material', {
          reason: 'invalid-options',
        }),
      )
    }
    const force = options.force === true
    syncIdentity()
    if (!force) {
      if (material !== null && !cachedKeyExpired()) return Promise.resolve(material)
      if (ensureMaterialFlight !== null) return ensureMaterialFlight.promise
    } else {
      if (ensureMaterialFlight !== null && ensureMaterialFlight.force) {
        return ensureMaterialFlight.promise
      }
      invalidateMaterial()
    }
    const flight = {
      force,
      promise: enqueue(() => ensureSigningMaterialInternal(options, force)),
    }
    ensureMaterialFlight = flight
    const clear = (): void => {
      if (ensureMaterialFlight === flight) ensureMaterialFlight = null
    }
    flight.promise.then(clear, clear)
    return flight.promise
  }

  function readSigningMaterial(): DeviceSigningMaterial | null {
    syncIdentity()
    return material
  }

  function clearSigningMaterial(): void {
    syncIdentity()
    invalidateMaterial()
  }

  function forgetCachedKey(): void {
    invalidateMaterial()
    pendingCommit = null
    keyManager.forgetCachedKey()
  }

  // ── 跨子域 ─────────────────────────────────────────────────────────────────

  async function resetDeviceIdentityInternal(): Promise<string> {
    syncIdentity()
    invalidateMaterial()
    pendingCommit = null
    let next: string
    try {
      next = await idManager.resetDeviceId()
    } catch (error) {
      rememberDeviceId(idManager.peekDeviceId())
      throw wrapError(error, 'reset-device-identity', 'device-registration-failed')
    }
    // 先新身份、后删旧钥：新 deviceId 已成功落盘后才删除旧 keypair。
    rememberDeviceId(next)
    try {
      await keyManager.removeLocalKey()
    } catch (error) {
      throw wrapError(error, 'reset-device-identity', 'store-unavailable')
    }
    material = null
    return next
  }

  function resetDeviceIdentity(): Promise<string> {
    if (resetIdentityFlight !== null) return resetIdentityFlight
    invalidateMaterial()
    const flight = enqueue(resetDeviceIdentityInternal)
    resetIdentityFlight = flight
    flight.then(
      () => {
        if (resetIdentityFlight === flight) resetIdentityFlight = null
      },
      () => {
        if (resetIdentityFlight === flight) resetIdentityFlight = null
      },
    )
    return flight
  }

  return {
    ensureDeviceId,
    resetDeviceId,
    peekDeviceId,
    ensureKeyPair,
    peekKeyInfo,
    getActivePrivateKey,
    rotateKey,
    removeLocalKey,
    registerKey,
    resetKey,
    ensureSigningMaterial,
    readSigningMaterial,
    clearSigningMaterial,
    forgetCachedKey,
    resetDeviceIdentity,
  }
}
