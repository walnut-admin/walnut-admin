import type {
  AuthEvent,
  AuthSessionRecord,
  SessionPersistencePort,
  SignMaterial,
  SignMaterialProvider,
  StepUpTracker,
} from '../index'
import type { AuthStoragePort } from '../ports'
import { createStepUpTracker } from '../index'

/** 内存 session 持久化 fake：记录调用顺序、可注入 flush / write 行为。 */
export function createFakePersistence(
  initial: Partial<AuthSessionRecord> | null = null,
  hooks: {
    beforeFlush?: () => Promise<void> | void
    write?: (record: AuthSessionRecord) => Promise<void> | void
    flush?: () => Promise<void>
    deviceId?: string
  } = {},
) {
  let record: AuthSessionRecord | null =
    initial === null
      ? null
      : { accessToken: '', refreshToken: '', sessionKey: '', userName: '', ...initial }
  let flushes = 0
  const order: string[] = []

  const port: SessionPersistencePort = {
    readSession: () => record,
    async writeSession(next) {
      order.push('write')
      if (hooks.write) await hooks.write(next)
      record = { ...next }
    },
    async clearSession() {
      order.push('clear')
      record = null
    },
    async flush() {
      order.push('flush')
      flushes += 1
      if (hooks.beforeFlush) await hooks.beforeFlush()
      if (hooks.flush) await hooks.flush()
    },
    getDeviceId: () => hooks.deviceId ?? 'device-1',
    isDegraded: () => false,
  }

  return {
    port,
    order,
    get record() {
      return record
    },
    setRecord(next: AuthSessionRecord | null) {
      record = next
    },
    get flushes() {
      return flushes
    },
  }
}

/** 简单延迟（不依赖 fake timers）。 */
export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export interface FakeSignMaterial extends SignMaterial {
  signKey: string
  signKeyId: string
  expiresAt: number
}

/** 可控的签名材料 provider：记录 issue / persist / clear 次数与时序。 */
export function createFakeSignProvider(
  options: {
    initial?: FakeSignMaterial | null
    issue?: (input: { force: boolean }) => Promise<FakeSignMaterial>
    persist?: (material: FakeSignMaterial) => Promise<void> | void
    clear?: () => Promise<void> | void
  } = {},
) {
  let material: FakeSignMaterial | null = options.initial ?? null
  const calls: string[] = []
  let issues = 0
  let persisted = 0
  let cleared = 0
  const evidence: FakeSignMaterial[] = []

  const provider: SignMaterialProvider<FakeSignMaterial> = {
    read: () => material,
    issue: async (input) => {
      issues += 1
      calls.push(`issue:${input.force ? 'force' : 'normal'}`)
      const next = options.issue
        ? await options.issue(input)
        : { signKey: `key-${issues}`, signKeyId: `kid-${issues}`, expiresAt: 10_000 }
      evidence.push(next)
      return next
    },
    async persist(next) {
      persisted += 1
      calls.push('persist')
      if (options.persist) await options.persist(next)
      material = next
    },
    async clear() {
      cleared += 1
      calls.push('clear')
      if (options.clear) await options.clear()
      material = null
    },
  }

  return {
    provider,
    calls,
    evidence,
    get material() {
      return material
    },
    setMaterial(next: FakeSignMaterial | null) {
      material = next
    },
    get issues() {
      return issues
    },
    get persisted() {
      return persisted
    },
    get cleared() {
      return cleared
    },
  }
}

export function createMemoryKv(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  const storage: AuthStoragePort = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value)
      return true
    },
    removeItem: (key) => {
      data.delete(key)
    },
  }
  return { storage, data }
}

export function createFakeStepUp(initialNow?: number) {
  const { storage, data } = createMemoryKv()
  let nowValue = initialNow ?? 0
  const tracker: StepUpTracker = createStepUpTracker({
    storage,
    key: 'TEST_STEP_UP',
    clock: { now: () => nowValue },
  })
  return {
    tracker,
    data,
    setNow(value: number) {
      nowValue = value
    },
  }
}

/** 构造合法 JWT（仅 base64url 编码 payload，不签名；SDK 只解码）。 */
export function makeJwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown): string => {
    const btoa = (globalThis as { btoa?: (data: string) => string }).btoa
    if (!btoa) throw new Error('btoa unavailable in test runtime')
    const json = JSON.stringify(value)
    const bytes = new TextEncoder().encode(json)
    let binary = ''
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.sig`
}

/** 收集事件（不含任何凭据断言用）。 */
export function collectEvents() {
  const events: AuthEvent[] = []
  return {
    events,
    onEvent: (event: AuthEvent) => {
      events.push(event)
    },
  }
}
