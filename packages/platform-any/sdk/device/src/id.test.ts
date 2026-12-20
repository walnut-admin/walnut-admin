import type { DeviceIdPort } from './ports'
import { describe, expect, it } from 'vitest'
import { DeviceIdentityError, isDeviceIdentityError } from './errors'
import {
  createDeviceIdManager,
  DEVICE_ID_PATTERN,
  isValidDeviceId,
  WALNUT_DEVICE_ID_PREFIX,
} from './id'

const VALID_A = 'd1_0123456789abcdef0123456789abcdef'
const VALID_B = 'd1_fedcba9876543210fedcba9876543210'

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface PortState {
  stored: string | null
  registers: number
  writes: string[]
  clears: number
}

function makePort(
  options: {
    stored?: string | null
    register?: (state: PortState, call: number) => Promise<{ deviceId: string }>
    readError?: unknown
    writeError?: unknown
    clearError?: unknown
  } = {},
): { port: DeviceIdPort; state: PortState } {
  const state: PortState = {
    stored: options.stored ?? null,
    registers: 0,
    writes: [],
    clears: 0,
  }
  const port: DeviceIdPort = {
    read: () => {
      if (options.readError !== undefined) throw options.readError
      return state.stored
    },
    write: async (deviceId) => {
      if (options.writeError !== undefined) throw options.writeError
      state.stored = deviceId
      state.writes.push(deviceId)
    },
    clear: async () => {
      if (options.clearError !== undefined) throw options.clearError
      state.stored = null
      state.clears += 1
    },
    register: async () => {
      state.registers += 1
      if (options.register !== undefined) return await options.register(state, state.registers)
      return { deviceId: VALID_A }
    },
  }
  return { port, state }
}

describe('isValidDeviceId（contract 上提前的本地同口径判据）', () => {
  it('接受 d1_ + 32 位小写 hex；拒绝旧 64 hex / 大写 / 无前缀 / 空值', () => {
    expect(WALNUT_DEVICE_ID_PREFIX).toBe('d1_')
    expect(isValidDeviceId(VALID_A)).toBe(true)
    expect(isValidDeviceId('a'.repeat(64))).toBe(false)
    expect(isValidDeviceId(VALID_A.toUpperCase())).toBe(false)
    expect(isValidDeviceId(VALID_A.slice(3))).toBe(false)
    expect(isValidDeviceId('d1_0123456789abcdef0123456789abcde')).toBe(false)
    expect(isValidDeviceId('')).toBe(false)
    expect(isValidDeviceId(null)).toBe(false)
    expect(isValidDeviceId({ deviceId: VALID_A })).toBe(false)
  })
})

describe('createDeviceIdManager', () => {
  it('absent → register → write → present；再次 ensure 不再请求', async () => {
    const { port, state } = makePort()
    const manager = createDeviceIdManager({ deviceId: port })
    await expect(manager.ensureDeviceId()).resolves.toBe(VALID_A)
    expect(state.registers).toBe(1)
    expect(state.writes).toEqual([VALID_A])
    await expect(manager.ensureDeviceId()).resolves.toBe(VALID_A)
    expect(state.registers).toBe(1)
    expect(manager.peekDeviceId()).toBe(VALID_A)
  })

  it('已存合法值 → 直接返回，不 register / 不重写', async () => {
    const { port, state } = makePort({ stored: VALID_A })
    const manager = createDeviceIdManager({ deviceId: port })
    await expect(manager.ensureDeviceId()).resolves.toBe(VALID_A)
    expect(state.registers).toBe(0)
    expect(state.writes).toEqual([])
  })

  it('本地非法旧值（64 hex）→ 清掉并向服务端注册新值，不沿用', async () => {
    const { port, state } = makePort({ stored: 'a'.repeat(64) })
    const manager = createDeviceIdManager({ deviceId: port })
    await expect(manager.ensureDeviceId()).resolves.toBe(VALID_A)
    expect(state.clears).toBe(1)
    expect(state.registers).toBe(1)
    expect(state.writes).toEqual([VALID_A])
    expect(manager.peekDeviceId()).toBe(VALID_A)
  })

  it('register 返回非法值 → invalid-device-id，不写盘、不空转重试', async () => {
    const { port, state } = makePort({
      register: async () => ({ deviceId: 'd1_nothex' }),
    })
    const manager = createDeviceIdManager({ deviceId: port })
    await expect(manager.ensureDeviceId()).rejects.toMatchObject({
      name: 'DeviceIdentityError',
      code: 'invalid-device-id',
      reason: 'register-returned-invalid',
    })
    expect(state.writes).toEqual([])
    expect(state.registers).toBe(1)
    expect(state.stored).toBeNull()
  })

  it('并发 ensure 单飞：只注册一次，所有调用拿到同一值', async () => {
    const gate = deferred<{ deviceId: string }>()
    const { port, state } = makePort({ register: () => gate.promise })
    const manager = createDeviceIdManager({ deviceId: port })
    const calls = [manager.ensureDeviceId(), manager.ensureDeviceId(), manager.ensureDeviceId()]
    await Promise.resolve()
    expect(state.registers).toBe(1)
    gate.resolve({ deviceId: VALID_A })
    await expect(Promise.all(calls)).resolves.toEqual([VALID_A, VALID_A, VALID_A])
    expect(state.registers).toBe(1)
    expect(state.writes).toEqual([VALID_A])
  })

  it('reset：clear → register → write 新值；并发 ensure 等 reset 完成后再读，拿不到 reset 前旧值', async () => {
    const gate = deferred<{ deviceId: string }>()
    let calls = 0
    const { port, state } = makePort({
      stored: VALID_A,
      register: async () => {
        calls += 1
        return calls === 1 ? await gate.promise : { deviceId: VALID_B }
      },
    })
    const manager = createDeviceIdManager({ deviceId: port })
    const resetPromise = manager.resetDeviceId()
    // reset 已发起、尚未完成时并发 ensure：必须等 reset 后读新值。
    const ensurePromise = manager.ensureDeviceId()
    expect(state.stored).toBe(VALID_A) // clear 尚未执行（在串行队列微任务里）
    gate.resolve({ deviceId: VALID_B })
    await expect(resetPromise).resolves.toBe(VALID_B)
    await expect(ensurePromise).resolves.toBe(VALID_B)
    expect(state.registers).toBe(1)
    expect(state.stored).toBe(VALID_B)
    expect(state.clears).toBe(1)
  })

  it('reset 失败：本地保持已清空状态，错误为 device-registration-failed（cause 保留、message 不含敏感值）', async () => {
    const secret = 'd1_secret-should-not-leak'
    const { port, state } = makePort({
      stored: VALID_A,
      register: async () => {
        throw new Error(`register failed for ${secret}`)
      },
    })
    const manager = createDeviceIdManager({ deviceId: port })
    let caught: unknown
    try {
      await manager.resetDeviceId()
    } catch (error) {
      caught = error
    }
    expect(isDeviceIdentityError(caught)).toBe(true)
    const error = caught as DeviceIdentityError
    expect(error.code).toBe('device-registration-failed')
    expect(error.operation).toBe('reset-device-id')
    expect(error.message).not.toContain(secret)
    expect(JSON.stringify(error.toJSON())).not.toContain(secret)
    expect(state.stored).toBeNull()
    expect(manager.peekDeviceId()).toBeNull()
    // 下一次 ensure 会重新注册
    await expect(manager.ensureDeviceId()).rejects.toMatchObject({
      code: 'device-registration-failed',
    })
    expect(state.registers).toBe(2)
  })

  it('read / write 失败 → store-unavailable（不当成“没有 ID”去注册）', async () => {
    const readBroken = makePort({ readError: new Error('idb read failed (secret)') })
    const manager = createDeviceIdManager({ deviceId: readBroken.port })
    await expect(manager.ensureDeviceId()).rejects.toMatchObject({
      code: 'store-unavailable',
      operation: 'ensure-device-id',
    })
    expect(readBroken.state.registers).toBe(0)
    expect(manager.peekDeviceId()).toBeNull()

    const writeBroken = makePort({ writeError: new Error('idb write failed') })
    const manager2 = createDeviceIdManager({ deviceId: writeBroken.port })
    await expect(manager2.ensureDeviceId()).rejects.toMatchObject({
      code: 'store-unavailable',
      reason: 'device-id-write-failed',
    })
  })

  it('isValidDeviceId 可注入覆盖；normalizeError 钩子可把业务错误映射成 SDK 分类', async () => {
    const { port } = makePort({ register: async () => ({ deviceId: 'custom-id' }) })
    const manager = createDeviceIdManager({
      deviceId: port,
      isValidDeviceId: (value): value is string => value === 'custom-id',
    })
    await expect(manager.ensureDeviceId()).resolves.toBe('custom-id')

    const { port: port2 } = makePort({
      register: async () => {
        throw Object.assign(new Error('raw upstream error'), { code: 42900, reason: 'too_many' })
      },
    })
    const manager2 = createDeviceIdManager({
      deviceId: port2,
      normalizeError: (error, operation) => {
        if (
          typeof error === 'object' &&
          error !== null &&
          (error as { code?: unknown }).code === 42900
        ) {
          return new DeviceIdentityError('rate-limited', undefined, {
            operation,
            reason: 'too_many',
            serverCode: 42900,
            retryable: true,
          })
        }
        return undefined
      },
    })
    await expect(manager2.ensureDeviceId()).rejects.toMatchObject({
      code: 'rate-limited',
      serverCode: 42900,
      retryable: true,
    })
  })

  it('判据委托 @walnut/contract/device（同一真源；SDK 不再维护第二份正则）', async () => {
    const contract = await import('@walnut/contract/device')
    expect(WALNUT_DEVICE_ID_PREFIX).toBe(contract.WALNUT_DEVICE_ID_PREFIX)
    expect(DEVICE_ID_PATTERN.source).toBe(contract.DEVICE_ID_PATTERN.source)
    expect(DEVICE_ID_PATTERN.flags).toBe(contract.DEVICE_ID_PATTERN.flags)
    for (const value of [
      'd1_0123456789abcdef0123456789abcdef',
      'a'.repeat(64),
      `d1_${'A'.repeat(32)}`,
      '',
      null,
      42,
    ]) {
      expect(isValidDeviceId(value)).toBe(contract.isValidDeviceId(value))
    }
  })
})
