import type { DeviceIdentityErrorNormalizer, DeviceIdentityOperation } from './errors'
import type { DeviceIdPort } from './ports'
/**
 * `@walnut/device-identity-sdk/id`：Device ID 客户端状态机（ensure / reset / peek）。
 * 只接受服务端签发值（`DeviceIdPort.register` → `d1_` + 32 hex 校验 → `write`）；绝不本地生成 / 派生。
 * 并发 ensure 单飞；reset 与 ensure 串行（reset 在途时新的 ensure 等它完成再读，不拿旧值）。
 * 触发 reset 的是宿主（40605 / 登录前丢钥 / bootstrap 判据），不是 SDK 自动；`resetDeviceId` 只换 ID。
 * 形态判据真源在 `@walnut/contract/device`（`d1_` + 32 位小写 hex）；本文件 re-export 同一判据，
 * 另支持经 option 覆盖（测试 / 未来协议扩展），默认即 contract predicate。
 *
 * LINK: apps/docs/src/zh-CN/content/adr/0056-device-identity-sdk.md
 */
import {
  DEVICE_ID_PATTERN as CONTRACT_DEVICE_ID_PATTERN,
  WALNUT_DEVICE_ID_PREFIX as CONTRACT_DEVICE_ID_PREFIX,
  isValidDeviceId as isContractValidDeviceId,
} from '@walnut/contract/device'
import {
  DeviceIdentityError,
  deviceIdentityError,
  isDeviceIdentityError,
  toDeviceIdentityError,
} from './errors'

/** 服务端签发 Device ID 的固定前缀（`@walnut/contract/device` 唯一真源）。 */
export const WALNUT_DEVICE_ID_PREFIX = CONTRACT_DEVICE_ID_PREFIX

/** 服务端签发形态：`d1_` + 32 位小写 hex（16 字节随机数；`@walnut/contract/device` 唯一真源）。 */
export const DEVICE_ID_PATTERN = CONTRACT_DEVICE_ID_PATTERN

/**
 * Device ID 形态判据（委托 `@walnut/contract/device`；SDK 不再维护第二份正则）。
 * 旧形态 64 位 hex、大写 hex、无前缀、空值均返回 false。
 */
export function isValidDeviceId(value: unknown): value is string {
  return isContractValidDeviceId(value)
}

export interface DeviceIdManagerOptions {
  deviceId: DeviceIdPort
  /** 覆盖形态判据（例如 contract 上提后传入 contract 的 predicate）。缺省 `isValidDeviceId`。 */
  isValidDeviceId?: (value: unknown) => value is string
  /** adapter 错误归一（把业务码映射为 `DeviceIdentityError`）；SDK 自身不认识数字码。 */
  normalizeError?: DeviceIdentityErrorNormalizer
}

export interface DeviceIdManager {
  /** 本地有合法值直接返回；否则经端口注册新值并校验 / 落盘；单飞。 */
  ensureDeviceId: () => Promise<string>
  /** 清本地标记 → 注册新值 → 校验 → 落盘；与 ensure 串行；失败时本地标记保持已清空状态。 */
  resetDeviceId: () => Promise<string>
  /** 只读当前本地合法值（不触发网络；非法 / 读失败 → null）。 */
  peekDeviceId: () => string | null
}

export function createDeviceIdManager(options: DeviceIdManagerOptions): DeviceIdManager {
  const port = options.deviceId
  const isValid = options.isValidDeviceId ?? isValidDeviceId
  const normalize = options.normalizeError

  let queue: Promise<unknown> = Promise.resolve()
  let ensureInFlight: Promise<string> | null = null
  let resetInFlight: Promise<string> | null = null

  function exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task)
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  function wrap(
    error: unknown,
    operation: DeviceIdentityOperation,
    fallback: 'store-unavailable' | 'device-registration-failed',
  ): DeviceIdentityError {
    if (isDeviceIdentityError(error)) return error
    return toDeviceIdentityError(error, operation, fallback, normalize)
  }

  function readStored(operation: DeviceIdentityOperation): string | null {
    try {
      return port.read()
    } catch (error) {
      throw wrap(error, operation, 'store-unavailable')
    }
  }

  async function writeStored(deviceId: string, operation: DeviceIdentityOperation): Promise<void> {
    try {
      await port.write(deviceId)
    } catch (error) {
      const normalized = toDeviceIdentityError(error, operation, 'store-unavailable', normalize)
      if (normalized.code === 'store-unavailable' && normalized.reason === undefined) {
        throw new DeviceIdentityError('store-unavailable', undefined, {
          operation,
          reason: 'device-id-write-failed',
          cause: error,
        })
      }
      throw normalized
    }
  }

  async function clearStored(operation: DeviceIdentityOperation): Promise<void> {
    try {
      await port.clear()
    } catch (error) {
      throw new DeviceIdentityError('store-unavailable', undefined, {
        operation,
        reason: 'device-id-clear-failed',
        cause: error,
      })
    }
  }

  async function registerValidated(operation: DeviceIdentityOperation): Promise<string> {
    let registered: unknown
    try {
      registered = await port.register()
    } catch (error) {
      throw toDeviceIdentityError(error, operation, 'device-registration-failed', normalize)
    }
    const candidate =
      registered !== null && typeof registered === 'object'
        ? (registered as { deviceId?: unknown }).deviceId
        : undefined
    if (!isValid(candidate)) {
      throw deviceIdentityError('invalid-device-id', operation, {
        reason: 'register-returned-invalid',
      })
    }
    return candidate
  }

  async function runEnsure(): Promise<string> {
    const existing = readStored('ensure-device-id')
    if (existing !== null && isValid(existing)) return existing
    if (existing !== null) {
      // 本地旧形态 / 伪造值：不沿用；清掉后向服务端要新值（写失败也拿不到可用身份）。
      await clearStored('ensure-device-id')
    }
    const deviceId = await registerValidated('ensure-device-id')
    await writeStored(deviceId, 'ensure-device-id')
    return deviceId
  }

  async function runReset(): Promise<string> {
    // 与 admin `app-geo-ip.resetDeviceId` 同序：先清本地标记（cookie / 旧值不再作为身份来源），
    // 再走 `/system/device/initial` 取新值。注册失败时本地保持空，下次 ensure 会重试。
    await clearStored('reset-device-id')
    const deviceId = await registerValidated('reset-device-id')
    await writeStored(deviceId, 'reset-device-id')
    return deviceId
  }

  function ensureDeviceId(): Promise<string> {
    if (resetInFlight !== null) {
      // reset 已发起：新的 ensure 必须等它完成后再读，不能拿到 reset 前的旧值。
      return resetInFlight.then(
        () => ensureDeviceId(),
        () => ensureDeviceId(),
      )
    }
    if (ensureInFlight !== null) return ensureInFlight
    const flight = exclusive(runEnsure)
    ensureInFlight = flight
    flight.then(
      () => {
        if (ensureInFlight === flight) ensureInFlight = null
      },
      () => {
        if (ensureInFlight === flight) ensureInFlight = null
      },
    )
    return flight
  }

  function resetDeviceId(): Promise<string> {
    if (resetInFlight !== null) return resetInFlight
    const flight = exclusive(runReset)
    resetInFlight = flight
    flight.then(
      () => {
        if (resetInFlight === flight) resetInFlight = null
      },
      () => {
        if (resetInFlight === flight) resetInFlight = null
      },
    )
    return flight
  }

  function peekDeviceId(): string | null {
    try {
      const stored = port.read()
      return isValid(stored) ? stored : null
    } catch {
      return null
    }
  }

  return { ensureDeviceId, resetDeviceId, peekDeviceId }
}
