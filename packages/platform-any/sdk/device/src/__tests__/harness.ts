/**
 * 测试 harness：真 WebCrypto RSA provider + 真 crypto-sdk 原语 + 假 server/device 端口 + 可控时钟。
 */
import type { RsaProvider } from '@walnut/crypto-sdk'
import type { DeviceIdentity, DeviceIdentityOptions } from '../device-identity'
import type { MemoryDeviceKeyStore } from '../key'
import type {
  DeviceHandshakeTransport,
  DeviceKeyStorePort,
  DeviceRsaPrivateKeyHandle,
} from '../ports'
import { createRsaProvider } from '@walnut/crypto-sdk'
import { createDeviceIdentity } from '../device-identity'
import { createDeviceKeyCryptoPort, createMemoryDeviceKeyStore } from '../key'
import { createFakeDeviceBackend } from './fake-backend'

export interface TestClock {
  now: () => number
  advance: (ms: number) => void
  set: (ms: number) => void
}

export function createTestClock(initial = 1_800_000_000_000): TestClock {
  let current = initial
  return {
    now: () => current,
    advance: (ms) => {
      current += ms
    },
    set: (ms) => {
      current = ms
    },
  }
}

type ExtraOptions = Omit<
  DeviceIdentityOptions<DeviceRsaPrivateKeyHandle>,
  'deviceId' | 'keyStore' | 'keyCrypto' | 'transport' | 'clock'
>

export interface HarnessOptions extends ExtraOptions {
  initialTime?: number
  keyStore?: DeviceKeyStorePort<DeviceRsaPrivateKeyHandle>
  transport?: DeviceHandshakeTransport
  /** 由测试提供 provider（确定性 / 自定义）；缺省真 WebCrypto provider。 */
  provider?: RsaProvider
}

export interface DeviceHarness {
  identity: DeviceIdentity<DeviceRsaPrivateKeyHandle>
  backend: ReturnType<typeof createFakeDeviceBackend>
  keyStore: DeviceKeyStorePort<DeviceRsaPrivateKeyHandle>
  memoryStore: MemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>
  clock: TestClock
  events: string[]
  provider: RsaProvider
}

export function createHarness(options: HarnessOptions = {}): DeviceHarness {
  const backend = createFakeDeviceBackend()
  const provider = options.provider ?? createRsaProvider({ prefer: 'webcrypto' })
  const keyCrypto = createDeviceKeyCryptoPort(provider)
  const memoryStore = createMemoryDeviceKeyStore<DeviceRsaPrivateKeyHandle>()
  const observedRemove: DeviceKeyStorePort<DeviceRsaPrivateKeyHandle> = {
    load: () => memoryStore.load(),
    createIfAbsent: (candidate) => memoryStore.createIfAbsent(candidate),
    remove: async (kid) => {
      backend.events.push('key-remove')
      return memoryStore.remove(kid)
    },
  }
  const keyStore = options.keyStore ?? observedRemove
  const clock = createTestClock(options.initialTime)
  const identity = createDeviceIdentity({
    deviceId: backend.deviceIdPort,
    keyStore,
    keyCrypto,
    transport: options.transport ?? backend.transport,
    clock,
    ...(options.random === undefined ? {} : { random: options.random }),
    ...(options.keyTtlMs === undefined ? {} : { keyTtlMs: options.keyTtlMs }),
    ...(options.hkdfInfoFallback === undefined
      ? {}
      : { hkdfInfoFallback: options.hkdfInfoFallback }),
    ...(options.popExtensions === undefined ? {} : { popExtensions: options.popExtensions }),
    ...(options.isValidDeviceId === undefined ? {} : { isValidDeviceId: options.isValidDeviceId }),
    ...(options.normalizeError === undefined ? {} : { normalizeError: options.normalizeError }),
  })
  return {
    identity,
    backend,
    keyStore,
    memoryStore,
    clock,
    events: backend.events,
    provider,
  }
}
