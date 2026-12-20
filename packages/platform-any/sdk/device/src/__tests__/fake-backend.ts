import type {
  DeviceChallengeRequest,
  DeviceHandshakeTransport,
  DeviceIdPort,
  DeviceInitialRequest,
  DeviceResetInput,
} from '../ports'
/**
 * 测试替身：**真实 RSA / AES-GCM / v1 信封**的假设备服务端 + 假 `DeviceIdPort`。
 *
 * 行为对齐 `apps/server/libs/security/src/sign/sign.service.ts`（R2-A PoP + R2-B 旧钥 proof /
 * reset 语义）：challenge 用提交公钥 RSA-OAEP 加密 nonce；force 覆盖不同旧公钥时附 `previousChallenge`；
 * `!force` 已登记时 `initial` 回吐已登记 PEM；`reset` 清当前 deviceId 的公钥 / aesKey。
 *
 * 不 mock 密码学：challenge 加密、nonce 解密、v1 响应信封（AES-256-GCM + RSA-OAEP 包裹）全部用
 * `@walnut/crypto-sdk` 真原语走通；仅把 HTTP / 服务端状态机替身化。
 */
import { randomBytes as nodeRandomBytes } from 'node:crypto'
import {
  aesGcmEncrypt,
  bytesToBase64,
  encodeV1ResponseEnvelope,
  generateRsaOaepKeyPairPem,
  rsaOaepEncrypt,
  wrapV1KeyMaterial,
} from '@walnut/crypto-sdk'
import { DeviceIdentityError } from '../errors'

interface ChallengeRecord {
  deviceId: string
  rsaPubKey: string
  force: boolean
  nonce: string
  previousNonce?: string
}

export type FakeResetRequirement = 'none' | 'credential-required' | 'always-step-up'

export interface FakeDeviceBehavior {
  /** 缺省 `'walnut-admin-api-sign-v1'`；`null` → 响应不带 hkdfInfo（测宿主 fallback）。 */
  hkdfInfo: string | null
  resetRequirement: FakeResetRequirement
  /** >0 时 reset 返回成功但不清公钥（模拟异常 / 并发 reset 仍要求旧 proof）。 */
  resetNoopTimes: number
  /** >0 时下一次 /aes-key 用另一把无关公钥封装（模拟 server 缓存与本机不一致）。 */
  tamperAesKeyTimes: number
  /** >0 时下一次 challenge 抛 `challengeError`（缺省普通 Error，测原始错误归一）。 */
  failChallengeTimes: number
  challengeError: unknown
  /** >0 时下一次 device initial 抛 `deviceRegisterError`。 */
  failDeviceRegisterTimes: number
  deviceRegisterError: unknown
}

export interface FakeDeviceCalls {
  deviceRegister: number
  challenge: number
  initial: number
  aesKey: number
  reset: number
}

export interface FakeDeviceBackendState {
  localDeviceId: string | null
  requestDeviceId: string | null
}

export interface FakeDeviceBackend {
  readonly deviceIdPort: DeviceIdPort
  readonly transport: DeviceHandshakeTransport
  readonly state: FakeDeviceBackendState
  readonly behavior: FakeDeviceBehavior
  readonly calls: FakeDeviceCalls
  readonly events: string[]
  readonly resetBodies: DeviceResetInput[]
  readonly initialExtras: Array<Record<string, unknown>>
  readonly challengeExtras: Array<Record<string, unknown>>
  /** 直接给当前 requestDeviceId 预置 / 覆写已登记公钥（模拟旧设备状态）。 */
  seedRegistration: (publicKeyPem: string, deviceId?: string | null) => void
  getRegisteredPublicKey: (deviceId?: string | null) => string | null
  getAesKey: (deviceId?: string | null) => string | null
  /** 模拟“另一标签页 / 外部”换了 deviceId（本地标记 + 请求侧 cookie 同步）。 */
  switchDeviceIdExternally: (deviceId: string) => void
  clearDeviceIdExternally: () => void
}

function newDeviceId(): string {
  return `d1_${nodeRandomBytes(16).toString('hex')}`
}

let wrongPublicKeyPem: string | null = null

async function getWrongPublicKeyPem(): Promise<string> {
  if (wrongPublicKeyPem === null) {
    wrongPublicKeyPem = (await generateRsaOaepKeyPairPem()).publicKey
  }
  return wrongPublicKeyPem
}

/** 用真实 AES-256-GCM + RSA-OAEP 包裹，产 v1 响应字段信封（`aesKey` 字段的形状）。 */
export async function sealResponseEnvelope(
  publicKeyPem: string,
  plaintext: string,
): Promise<string> {
  const key = nodeRandomBytes(32)
  const iv = nodeRandomBytes(12)
  const parts = await aesGcmEncrypt({ key, plaintext, iv })
  const wrapped = await wrapV1KeyMaterial({ key, iv: parts.iv, tag: parts.tag }, publicKeyPem)
  return encodeV1ResponseEnvelope({ cipher: bytesToBase64(parts.ct), key: wrapped })
}

export function createFakeDeviceBackend(): FakeDeviceBackend {
  const state: FakeDeviceBackendState = { localDeviceId: null, requestDeviceId: null }
  const registrations = new Map<string, string>()
  const aesKeys = new Map<string, string>()
  const challenges = new Map<string, ChallengeRecord>()
  const calls: FakeDeviceCalls = {
    deviceRegister: 0,
    challenge: 0,
    initial: 0,
    aesKey: 0,
    reset: 0,
  }
  const events: string[] = []
  const resetBodies: DeviceResetInput[] = []
  const initialExtras: Array<Record<string, unknown>> = []
  const challengeExtras: Array<Record<string, unknown>> = []
  const behavior: FakeDeviceBehavior = {
    hkdfInfo: 'walnut-admin-api-sign-v1',
    resetRequirement: 'none',
    resetNoopTimes: 0,
    tamperAesKeyTimes: 0,
    failChallengeTimes: 0,
    challengeError: undefined,
    failDeviceRegisterTimes: 0,
    deviceRegisterError: undefined,
  }

  function requireDeviceId(operation: 'challenge' | 'initial' | 'aesKey' | 'reset'): string {
    if (state.requestDeviceId === null) {
      throw new DeviceIdentityError('device-binding-lost', undefined, {
        operation: operation === 'aesKey' ? 'ensure-signing-material' : 'register-key',
        reason: 'fake-no-device-id',
      })
    }
    return state.requestDeviceId
  }

  function stepUpError(): DeviceIdentityError {
    return new DeviceIdentityError('reset-step-up-required', undefined, {
      operation: 'reset-key',
      serverCode: 40119,
    })
  }

  const deviceIdPort: DeviceIdPort = {
    read: () => state.localDeviceId,
    write: (deviceId) => {
      state.localDeviceId = deviceId
      events.push('device-id-write')
    },
    clear: () => {
      state.localDeviceId = null
      events.push('device-id-clear')
    },
    register: async () => {
      calls.deviceRegister += 1
      events.push('device-initial')
      if (behavior.failDeviceRegisterTimes > 0) {
        behavior.failDeviceRegisterTimes -= 1
        throw behavior.deviceRegisterError ?? new Error('fake device initial failure')
      }
      const deviceId = newDeviceId()
      state.requestDeviceId = deviceId
      return { deviceId }
    },
  }

  const transport: DeviceHandshakeTransport = {
    async challenge(input: DeviceChallengeRequest) {
      calls.challenge += 1
      const deviceId = requireDeviceId('challenge')
      if (behavior.failChallengeTimes > 0) {
        behavior.failChallengeTimes -= 1
        throw behavior.challengeError ?? new Error('fake challenge failure')
      }
      if (input.extra !== undefined) challengeExtras.push(input.extra)
      const rsaPubKey = input.rsaPubKey.trim()
      if (!rsaPubKey.startsWith('-----BEGIN PUBLIC KEY-----')) {
        throw new DeviceIdentityError('challenge-rejected', undefined, { serverCode: 40099 })
      }
      const force = input.force === true
      const registered = registrations.get(deviceId) ?? null
      const nonce = nodeRandomBytes(32).toString('base64url')
      const challengeId = nodeRandomBytes(16).toString('base64url')
      const challenge = bytesToBase64(await rsaOaepEncrypt(rsaPubKey, nonce))
      let previousNonce: string | undefined
      let previousChallenge: string | undefined
      if (force && registered !== null && registered.trim() !== rsaPubKey) {
        previousNonce = nodeRandomBytes(32).toString('base64url')
        previousChallenge = bytesToBase64(await rsaOaepEncrypt(registered, previousNonce))
      }
      challenges.set(challengeId, {
        deviceId,
        rsaPubKey,
        force,
        nonce,
        ...(previousNonce === undefined ? {} : { previousNonce }),
      })
      const issuedAt = Date.now()
      return {
        challengeId,
        challenge,
        issuedAt,
        expiresAt: issuedAt + 120_000,
        ...(previousChallenge === undefined ? {} : { previousChallenge }),
      }
    },

    async initial(input: DeviceInitialRequest) {
      calls.initial += 1
      if (input.extra !== undefined) initialExtras.push(input.extra)
      const deviceId = requireDeviceId('initial')
      const rsaPubKey = input.rsaPubKey.trim()
      const force = input.force === true
      const registered = registrations.get(deviceId) ?? null
      // server：已登记 + !force → 直接回吐已登记公钥（不消费 challenge）。
      if (registered !== null && !force) return registered
      const record = challenges.get(input.challengeId)
      const reject = (reason: string): never => {
        throw new DeviceIdentityError('challenge-rejected', undefined, {
          operation: 'register-key',
          serverCode: 40099,
          reason,
        })
      }
      if (record === undefined || record.deviceId !== deviceId) reject('challenge-not-found')
      const found = record as ChallengeRecord
      challenges.delete(input.challengeId)
      if (found.force !== force) reject('force-mismatch')
      if (found.rsaPubKey !== rsaPubKey) reject('pubkey-mismatch')
      if (input.nonce !== found.nonce) reject('nonce-mismatch')
      if (registered !== null && registered.trim() !== rsaPubKey) {
        if (found.previousNonce === undefined || input.previousNonce !== found.previousNonce) {
          reject('previous-proof-mismatch')
        }
        registrations.set(deviceId, rsaPubKey)
        aesKeys.delete(deviceId)
        events.push('registered:rotated')
        return true
      }
      if (registered === null) {
        registrations.set(deviceId, rsaPubKey)
        aesKeys.delete(deviceId)
        events.push('registered:new')
        return true
      }
      events.push('registered:same-key')
      return true
    },

    async aesKey() {
      calls.aesKey += 1
      const deviceId = requireDeviceId('aesKey')
      const registered = registrations.get(deviceId)
      if (registered === undefined) {
        throw new DeviceIdentityError('key-unavailable', undefined, {
          operation: 'ensure-signing-material',
          serverCode: 40012,
          retryable: true,
        })
      }
      const plaintext = nodeRandomBytes(32).toString('base64url')
      aesKeys.set(deviceId, plaintext)
      let recipient = registered
      if (behavior.tamperAesKeyTimes > 0) {
        behavior.tamperAesKeyTimes -= 1
        recipient = await getWrongPublicKeyPem()
      }
      const envelope = await sealResponseEnvelope(recipient, plaintext)
      return {
        aesKey: envelope,
        ...(behavior.hkdfInfo === null ? {} : { hkdfInfo: behavior.hkdfInfo }),
      }
    },

    async reset(input: DeviceResetInput) {
      calls.reset += 1
      resetBodies.push(input)
      events.push('transport-reset')
      const deviceId = requireDeviceId('reset')
      if (behavior.resetRequirement === 'always-step-up') throw stepUpError()
      if (
        behavior.resetRequirement === 'credential-required' &&
        (input.credential === undefined || input.credential === '')
      ) {
        throw stepUpError()
      }
      if (behavior.resetNoopTimes > 0) {
        behavior.resetNoopTimes -= 1
        return true
      }
      registrations.delete(deviceId)
      aesKeys.delete(deviceId)
      events.push('reset-cleared')
      return true
    },
  }

  return {
    deviceIdPort,
    transport,
    state,
    behavior,
    calls,
    events,
    resetBodies,
    initialExtras,
    challengeExtras,
    seedRegistration(publicKeyPem, deviceId = state.requestDeviceId) {
      if (deviceId === null) throw new Error('fake backend has no deviceId to seed')
      registrations.set(deviceId, publicKeyPem.trim())
    },
    getRegisteredPublicKey(deviceId = state.requestDeviceId) {
      if (deviceId === null) return null
      return registrations.get(deviceId) ?? null
    },
    getAesKey(deviceId = state.requestDeviceId) {
      if (deviceId === null) return null
      return aesKeys.get(deviceId) ?? null
    },
    switchDeviceIdExternally(deviceId) {
      state.localDeviceId = deviceId
      state.requestDeviceId = deviceId
    },
    clearDeviceIdExternally() {
      state.localDeviceId = null
    },
  }
}

export function makeDeviceId(): string {
  return newDeviceId()
}
