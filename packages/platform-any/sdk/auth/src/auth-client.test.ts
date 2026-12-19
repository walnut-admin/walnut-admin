import type { AuthEvent, AuthResponsePayload, RefreshLockPort, RefreshTransportPort } from './index'
import { describe, expect, it } from 'vitest'
import {
  collectEvents,
  createFakePersistence,
  createFakeSignProvider,
  createFakeStepUp,
  deferred,
  makeJwt,
} from './__tests__/fakes'
import { AuthSessionError, createAuthClient, SignMaterialInvalidatedError } from './index'

const NOW = 1_700_000_000_000
const CLIENT = 'mobile-app'

function freshAt(offsetMs = 600_000): string {
  return makeJwt({
    ct: CLIENT,
    userName: 'tester',
    realm: 'admin',
    userId: 'u1',
    sid: 'sid-1',
    exp: Math.floor((NOW + offsetMs) / 1000),
  })
}

function createTransport(
  handler: (input: { refreshToken: string }) => Promise<AuthResponsePayload>,
) {
  const calls: { refreshToken: string }[] = []
  const port: RefreshTransportPort = {
    async issueRefresh(input) {
      calls.push(input)
      return handler(input)
    },
  }
  return { port, calls }
}

function createGatedLock() {
  const gate = deferred<void>()
  const entered = deferred<void>()
  let calls = 0
  const port: RefreshLockPort = {
    async runExclusive(task) {
      calls += 1
      entered.resolve()
      await gate.promise
      return task()
    },
  }
  return {
    port,
    gate,
    entered,
    get calls() {
      return calls
    },
  }
}

function setup(
  options: {
    initial?: Parameters<typeof createFakePersistence>[0]
    transport?: (input: { refreshToken: string }) => Promise<AuthResponsePayload>
    signProvider?: Parameters<typeof createFakeSignProvider>[0]
    policy?: Parameters<typeof createAuthClient>[0]['policy']
    lock?: RefreshLockPort
    withStepUp?: boolean
    /** 40102-rotate 匹配器：由端 / 业务层注入（SDK 不内置码表）。 */
    isRotateRaceError?: (error: unknown) => boolean
  } = {},
) {
  const persistence = createFakePersistence(options.initial ?? null)
  const transport = createTransport(
    options.transport ??
      (async () => ({
        accessToken: freshAt(),
        refreshToken: 'rt-rotated',
      })),
  )
  const sign = createFakeSignProvider(options.signProvider ?? { initial: null })
  const stepUp = options.withStepUp ? createFakeStepUp(NOW) : null
  const collected = collectEvents()
  const client = createAuthClient({
    clientType: CLIENT,
    persistence: persistence.port,
    refreshTransport: transport.port,
    signMaterial: sign.provider,
    ...(options.lock ? { lock: options.lock } : {}),
    ...(stepUp ? { stepUp: stepUp.tracker } : {}),
    ...(options.policy ? { policy: options.policy } : {}),
    ...(options.isRotateRaceError ? { isRotateRaceError: options.isRotateRaceError } : {}),
    clock: { now: () => NOW },
    onEvent: collected.onEvent,
  })
  return { client, persistence, transport, sign, stepUp, events: collected.events }
}

function errorCode(error: unknown): number | undefined {
  return (error as { code?: number } | null)?.code
}

/** 测试用的 rotate 匹配器；生产注入 `@walnut/request/code-policy#isRotateRaceError`。 */
function isRotateRace(error: unknown): boolean {
  const meta = (error as { meta?: { revokeReason?: unknown } } | null)?.meta
  return errorCode(error) === 40102 && meta?.revokeReason === 'rotate'
}

describe('authClient commitAuthResponse', () => {
  it('login: clears old session / signMaterial / step-up, writes the new record and bumps version; snapshot and events stay secret-free', async () => {
    const { client, persistence, sign, stepUp, events } = setup({
      initial: {
        accessToken: freshAt(),
        refreshToken: 'rt-old',
        sessionKey: 'sk-old',
        userName: 'old',
      },
      signProvider: {
        initial: { signKey: 'old-sign', signKeyId: 'old-kid', expiresAt: NOW + 100_000 },
      },
      withStepUp: true,
    })
    stepUp!.tracker.markVerified({ accessToken: freshAt(1_200_000) })

    const token = freshAt()
    const snapshot = await client.commitAuthResponse(
      { accessToken: token, refreshToken: 'RT-LOGIN-SECRET', sessionKey: 'SK-LOGIN-SECRET' },
      { mode: 'login' },
    )

    expect(persistence.record).toEqual({
      accessToken: token,
      refreshToken: 'RT-LOGIN-SECRET',
      sessionKey: 'SK-LOGIN-SECRET',
      userName: 'tester',
    })
    expect(sign.material).toBeNull()
    expect(stepUp!.data.size).toBe(0)
    expect(snapshot.version).toBe(1)
    expect(snapshot.status).toBe('authenticated')
    expect(snapshot.session?.userName).toBe('tester')
    expect(snapshot.session?.realm).toBe('admin')
    expect(events.map((event) => event.type)).toContain('session:login')

    const observable = JSON.stringify({ snapshot, events })
    expect(observable).not.toContain(token)
    expect(observable).not.toContain('RT-LOGIN-SECRET')
    expect(observable).not.toContain('SK-LOGIN-SECRET')
    expect(JSON.stringify(client.getSnapshot())).not.toContain('RT-LOGIN-SECRET')

    const credentials = client.getCredentials()
    expect(credentials.accessToken).toBe(token)
    expect(credentials.refreshToken).toBe('RT-LOGIN-SECRET')
    expect(credentials.sessionKey).toBe('SK-LOGIN-SECRET')
    expect(credentials.version).toBe(1)
  })

  it('failed login validation must not clear the existing session or material', async () => {
    const { client, persistence, sign, events } = setup({
      initial: {
        accessToken: 'old-at',
        refreshToken: 'rt-old',
        sessionKey: 'sk-old',
        userName: 'old',
      },
      signProvider: {
        initial: { signKey: 'old-sign', signKeyId: 'old-kid', expiresAt: NOW + 100_000 },
      },
    })
    await expect(
      client.commitAuthResponse({ refreshToken: 'rt-x' }, { mode: 'login' }),
    ).rejects.toBeInstanceOf(AuthSessionError)
    expect(persistence.record?.accessToken).toBe('old-at')
    expect(sign.material?.signKey).toBe('old-sign')
    expect(client.getSnapshot().version).toBe(0)
    expect(events).toEqual([])
  })

  it('refresh mode: rotates RT, keeps old sessionKey, bumps version; missing RT is handled by policy', async () => {
    const { client, persistence, transport, events } = setup({
      initial: {
        accessToken: freshAt(),
        refreshToken: 'rt-old',
        sessionKey: 'sk-old',
        userName: 'old',
      },
      transport: async () => ({ accessToken: freshAt(900_000), refreshToken: 'rt-2' }),
    })
    const snapshot = await client.refresh()
    expect(transport.calls).toEqual([{ refreshToken: 'rt-old' }])
    expect(persistence.record?.refreshToken).toBe('rt-2')
    expect(persistence.record?.sessionKey).toBe('sk-old')
    expect(snapshot.version).toBe(1)
    expect(events).toContainEqual({ type: 'session:refreshed', version: 1, reason: 'expired' })
  })

  it('refresh response without RT: requireRefreshTokenOnRefresh defaults to true -> MISSING_REFRESH_TOKEN; no clear by default', async () => {
    const { client, persistence, events } = setup({
      initial: {
        accessToken: freshAt(),
        refreshToken: 'rt-old',
        sessionKey: 'sk-old',
        userName: 'old',
      },
      transport: async () => ({ accessToken: freshAt(900_000) }),
    })
    await expect(client.refresh()).rejects.toMatchObject({ code: 'MISSING_REFRESH_TOKEN' })
    expect(persistence.record?.refreshToken).toBe('rt-old')
    expect(events.some((event) => event.type === 'session:cleared')).toBe(false)
  })
})

describe('authClient refresh single-flight / lock / races', () => {
  it('coalesces concurrent refresh calls into one request; every caller receives the new snapshot', async () => {
    const gate = deferred<void>()
    const { client, transport, persistence, events } = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt-old', sessionKey: 'sk', userName: 'u' },
      transport: async () => {
        await gate.promise
        return { accessToken: freshAt(900_000), refreshToken: 'rt-2' }
      },
    })
    const calls = Array.from({ length: 6 }, () => client.refresh({ reason: 'manual' }))
    gate.resolve()
    const snapshots = await Promise.all(calls)
    expect(transport.calls).toHaveLength(1)
    expect(new Set(snapshots.map((item) => item.version))).toEqual(new Set([1]))
    expect(persistence.record?.refreshToken).toBe('rt-2')
    expect(events.filter((event) => event.type === 'session:refreshed')).toHaveLength(1)
  })

  it('releases the flight after a failed refresh so the next refresh retries', async () => {
    let fail = true
    const { client, transport, persistence } = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt-old', sessionKey: 'sk', userName: 'u' },
      transport: async () => {
        if (fail) throw new Error('network down')
        return { accessToken: freshAt(900_000), refreshToken: 'rt-2' }
      },
    })
    const first = client.refresh()
    const second = client.refresh()
    await expect(first).rejects.toThrow('network down')
    await expect(second).rejects.toThrow('network down')
    expect(transport.calls).toHaveLength(1)
    expect(persistence.record?.refreshToken).toBe('rt-old')

    fail = false
    await expect(client.refresh()).resolves.toMatchObject({ version: 1 })
    expect(transport.calls).toHaveLength(2)
    expect(persistence.record?.refreshToken).toBe('rt-2')
  })

  it('40102 + meta.revokeReason=rotate retries once and emits refresh:rotate-race', async () => {
    let call = 0
    const { client, transport, events, persistence } = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt-old', sessionKey: 'sk', userName: 'u' },
      isRotateRaceError: isRotateRace,
      transport: async () => {
        call += 1
        if (call === 1) {
          throw Object.assign(new Error('rotate race'), {
            code: 40102,
            meta: { revokeReason: 'rotate' },
          })
        }
        return { accessToken: freshAt(900_000), refreshToken: 'rt-2' }
      },
    })
    const snapshot = await client.refresh()
    expect(transport.calls).toHaveLength(2)
    expect(snapshot.version).toBe(1)
    expect(persistence.record?.refreshToken).toBe('rt-2')
    expect(events).toContainEqual({ type: 'refresh:rotate-race', attempt: 1 })
    expect(events.filter((event) => event.type === 'session:cleared')).toHaveLength(0)
  })

  it('40102-rotate twice: retries only once, rethrows the original error, does not clear', async () => {
    const rotateError = Object.assign(new Error('rotate race'), {
      code: 40102,
      meta: { revokeReason: 'rotate' },
    })
    const { client, transport, events, persistence } = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt-old', sessionKey: 'sk', userName: 'u' },
      isRotateRaceError: isRotateRace,
      transport: async () => {
        throw rotateError
      },
    })
    await expect(client.refresh()).rejects.toBe(rotateError)
    expect(transport.calls).toHaveLength(2)
    expect(events.filter((event) => event.type === 'refresh:rotate-race')).toHaveLength(1)
    expect(events.some((event) => event.type === 'session:cleared')).toBe(false)
    expect(persistence.record).not.toBeNull()
  })

  it('auth-sdk 不内置 40102-rotate 码表：未注入匹配器时不重试（策略由 request/business 注入）', async () => {
    const rotateError = Object.assign(new Error('rotate race'), {
      code: 40102,
      meta: { revokeReason: 'rotate' },
    })
    const { client, transport, events } = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt-old', sessionKey: 'sk', userName: 'u' },
      transport: async () => {
        throw rotateError
      },
    })
    await expect(client.refresh()).rejects.toBe(rotateError)
    expect(transport.calls).toHaveLength(1)
    expect(events.some((event) => event.type === 'refresh:rotate-race')).toBe(false)
  })

  it('plain 40102 / 40124 is not retried and not cleared by default; only an adapter classifier clears it', async () => {
    const terminal = Object.assign(new Error('rt reused'), { code: 40124 })
    const plain = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt-old', sessionKey: 'sk', userName: 'u' },
      transport: async () => {
        throw terminal
      },
    })
    await expect(plain.client.refresh()).rejects.toBe(terminal)
    expect(plain.transport.calls).toHaveLength(1)
    expect(plain.persistence.record).not.toBeNull()
    expect(plain.events.some((event) => event.type === 'session:cleared')).toBe(false)

    const classified = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt-old', sessionKey: 'sk', userName: 'u' },
      transport: async () => {
        throw terminal
      },
      policy: {
        classifyRefreshFailure: (error) => (errorCode(error) === 40124 ? 'rt-reuse' : null),
      },
    })
    await expect(classified.client.refresh()).rejects.toBe(terminal)
    expect(classified.persistence.record).toBeNull()
    expect(classified.events).toContainEqual({
      type: 'session:cleared',
      reason: 'rt-reuse',
      version: 1,
    })
  })

  it('clearOnRefreshFailure=true clears on network errors; a per-call clearOnFailure=false overrides to keep', async () => {
    const network = new Error('offline')
    const cleared = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt-old', sessionKey: 'sk', userName: 'u' },
      transport: async () => {
        throw network
      },
      policy: { clearOnRefreshFailure: true },
    })
    await expect(cleared.client.refresh()).rejects.toBe(network)
    expect(cleared.persistence.record).toBeNull()
    expect(cleared.events).toContainEqual({
      type: 'session:cleared',
      reason: 'expired',
      version: 1,
    })

    const kept = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt-old', sessionKey: 'sk', userName: 'u' },
      transport: async () => {
        throw network
      },
      policy: { clearOnRefreshFailure: true },
    })
    await expect(kept.client.refresh({ clearOnFailure: false })).rejects.toBe(network)
    expect(kept.persistence.record).not.toBeNull()
  })

  it('re-login during refresh: the stale response is discarded and does not overwrite the new session', async () => {
    const gate = deferred<void>()
    const { client, persistence, transport, events } = setup({
      initial: {
        accessToken: freshAt(),
        refreshToken: 'rt-old',
        sessionKey: 'sk-old',
        userName: 'old',
      },
      transport: async () => {
        await gate.promise
        return { accessToken: freshAt(900_000), refreshToken: 'rt-stale' }
      },
    })
    const refreshing = client.refresh()
    await Promise.resolve()
    const loginToken = makeJwt({
      ct: CLIENT,
      userName: 'new-user',
      exp: Math.floor((NOW + 600_000) / 1000),
    })
    await client.commitAuthResponse(
      { accessToken: loginToken, refreshToken: 'rt-new-login', sessionKey: 'sk-new' },
      { mode: 'login' },
    )
    gate.resolve()
    const snapshot = await refreshing

    expect(persistence.record?.accessToken).toBe(loginToken)
    expect(persistence.record?.refreshToken).toBe('rt-new-login')
    expect(snapshot.session?.userName).toBe('new-user')
    expect(snapshot.version).toBe(1)
    expect(events.filter((event) => event.type === 'session:refreshed')).toHaveLength(0)
    expect(events.filter((event) => event.type === 'session:login')).toHaveLength(1)
    expect(transport.calls).toHaveLength(1)
  })

  it('refresh returning during clearSession does not revive the session; a later refresh does not reuse the old in-flight', async () => {
    const oldGate = deferred<void>()
    let call = 0
    const { client, persistence, transport } = setup({
      initial: {
        accessToken: freshAt(),
        refreshToken: 'rt-old',
        sessionKey: 'sk-old',
        userName: 'old',
      },
      transport: async () => {
        call += 1
        if (call === 1) {
          await oldGate.promise
          return { accessToken: freshAt(900_000), refreshToken: 'rt-stale' }
        }
        return { accessToken: freshAt(1_500_000), refreshToken: 'rt-second' }
      },
    })
    const staleRefresh = client.refresh()
    await Promise.resolve()
    await client.clearSession('logout')
    expect(persistence.record).toBeNull()

    const loginToken = makeJwt({
      ct: CLIENT,
      userName: 'new',
      exp: Math.floor((NOW + 600_000) / 1000),
    })
    await client.commitAuthResponse(
      { accessToken: loginToken, refreshToken: 'rt-login', sessionKey: 'sk-login' },
      { mode: 'login' },
    )
    oldGate.resolve()
    const staleSnapshot = await staleRefresh
    expect(staleSnapshot.session?.userName).toBe('new')
    expect(persistence.record?.refreshToken).toBe('rt-login')

    await client.refresh()
    expect(transport.calls).toHaveLength(2)
    expect(persistence.record?.refreshToken).toBe('rt-second')
  })

  it('cross-instance lock: refresh runs inside the lock; if the version changes while waiting, no refresh happens', async () => {
    const lock = createGatedLock()
    const { client, persistence, transport } = setup({
      initial: {
        accessToken: freshAt(),
        refreshToken: 'rt-old',
        sessionKey: 'sk-old',
        userName: 'old',
      },
      lock: lock.port,
    })
    const refreshing = client.refresh()
    await lock.entered.promise
    expect(lock.calls).toBe(1)
    expect(transport.calls).toHaveLength(0)

    const loginToken = makeJwt({
      ct: CLIENT,
      userName: 'new',
      exp: Math.floor((NOW + 600_000) / 1000),
    })
    await client.commitAuthResponse(
      { accessToken: loginToken, refreshToken: 'rt-login', sessionKey: 'sk-login' },
      { mode: 'login' },
    )
    lock.gate.resolve()
    const snapshot = await refreshing

    expect(transport.calls).toHaveLength(0)
    expect(persistence.record?.accessToken).toBe(loginToken)
    expect(snapshot.session?.userName).toBe('new')
    expect(snapshot.version).toBe(1)
  })
})

describe('authClient clearSession', () => {
  it('orders signMaterial -> session -> step-up -> flush -> event; no HTTP', async () => {
    const order: string[] = []
    const { client, persistence, transport, sign, stepUp, events } = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt', sessionKey: 'sk', userName: 'u' },
      signProvider: {
        initial: { signKey: 'sign', signKeyId: 'kid', expiresAt: NOW + 100_000 },
        clear: () => {
          order.push('sign-clear')
        },
      },
      withStepUp: true,
    })
    stepUp!.tracker.markVerified({ accessToken: freshAt(1_200_000) })
    const unsubscribe = client.subscribe((event) => {
      if (event.type === 'session:cleared') order.push('event:cleared')
    })
    const originalFlush = persistence.port.flush!
    persistence.port.flush = async () => {
      order.push('flush')
      await originalFlush()
    }

    await client.clearSession('logout')
    unsubscribe()

    expect(order).toEqual(['sign-clear', 'flush', 'event:cleared'])
    expect(persistence.order).toEqual(['clear', 'flush'])
    expect(persistence.record).toBeNull()
    expect(sign.material).toBeNull()
    expect(stepUp!.data.size).toBe(0)
    expect(transport.calls).toHaveLength(0)
    expect(events).toContainEqual({ type: 'session:cleared', reason: 'logout', version: 1 })
    expect(client.getSnapshot().status).toBe('anonymous')
  })

  it('coalesces concurrent clearSession calls; login works afterwards', async () => {
    const { client, persistence, events } = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt', sessionKey: 'sk', userName: 'u' },
    })
    await Promise.all([client.clearSession('logout'), client.clearSession('logout')])
    expect(events.filter((event) => event.type === 'session:cleared')).toHaveLength(1)
    expect(persistence.record).toBeNull()

    await client.commitAuthResponse(
      { accessToken: freshAt(), refreshToken: 'rt-2', sessionKey: 'sk-2' },
      { mode: 'login' },
    )
    expect(client.getSnapshot().status).toBe('authenticated')
    expect(client.getSnapshot().version).toBe(2)
  })

  it('clearSession voids in-flight signMaterial issuance: nothing persisted, waiter gets invalidated', async () => {
    const gate = deferred<void>()
    const { client, sign, events } = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt', sessionKey: 'sk', userName: 'u' },
      signProvider: {
        initial: null,
        issue: async () => {
          await gate.promise
          return { signKey: 'late-sign', signKeyId: 'late-kid', expiresAt: NOW + 100_000 }
        },
      },
    })
    const ensuring = client.ensureSignMaterial()
    await client.clearSession('logout')
    gate.resolve()
    await expect(ensuring).rejects.toBeInstanceOf(SignMaterialInvalidatedError)
    expect(sign.material).toBeNull()
    expect(sign.persisted).toBe(0)
    expect(events.some((event) => event.type === 'sign-material:issued')).toBe(false)
  })
})

describe('authClient signMaterial / step-up', () => {
  it('ensureSignMaterial is single-flight, force re-issues, invalidate clears; events carry expiresAt without keys', async () => {
    const { client, sign, events } = setup({ signProvider: { initial: null } })
    const [first, second] = await Promise.all([
      client.ensureSignMaterial(),
      client.ensureSignMaterial(),
    ])
    expect(first).toEqual(second)
    expect(sign.issues).toBe(1)
    expect(events).toContainEqual({ type: 'sign-material:issued', expiresAt: 10_000 })

    const forced = await client.ensureSignMaterial({ force: true })
    expect(forced.signKeyId).toBe('kid-2')
    expect(sign.issues).toBe(2)
    expect(client.getSnapshot().signMaterialExpiresAt).toBe(10_000)

    await client.invalidateSignMaterial()
    expect(sign.material).toBeNull()
    expect(client.getSnapshot().signMaterialExpiresAt).toBeNull()
    expect(events).toContainEqual({ type: 'sign-material:invalidated' })
    expect(JSON.stringify(events)).not.toContain('key-1')
  })

  it('step-up: markVerified needs sid+exp in the current AT; clearSession clears it', async () => {
    const { client, stepUp } = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt', sessionKey: 'sk', userName: 'u' },
      withStepUp: true,
    })
    expect(client.markStepUpVerified()).toBe(true)
    expect(stepUp!.data.size).toBe(1)
    stepUp!.setNow(NOW + 1)
    expect(client.isStepUpVerified(NOW + 1)).toBe(true)
    expect(stepUp!.data.get('TEST_STEP_UP')).not.toContain('accessToken')
    await client.clearSession('logout')
    expect(stepUp!.data.size).toBe(0)
    expect(client.isStepUpVerified(NOW + 1)).toBe(false)
  })

  it('markStepUpVerified fails closed without a session', () => {
    const { client, stepUp } = setup({ withStepUp: true })
    expect(client.markStepUpVerified()).toBe(false)
    expect(stepUp!.data.size).toBe(0)
    expect(client.isStepUpVerified()).toBe(false)
  })
})

describe('authClient restore', () => {
  it('no session -> anonymous', async () => {
    const { client, events } = setup()
    await expect(client.restore()).resolves.toBe('anonymous')
    expect(events).toEqual([])
  })

  it('usable AT -> restored without refresh', async () => {
    const { client, transport, events } = setup({
      initial: { accessToken: freshAt(), refreshToken: 'rt', sessionKey: 'sk', userName: 'u' },
    })
    await expect(client.restore()).resolves.toBe('restored')
    expect(transport.calls).toHaveLength(0)
    expect(events).toContainEqual({ type: 'session:restored', version: 1 })
  })

  it('cross-client AT -> expired and cleared; missing RT -> expired and cleared', async () => {
    const mismatch = setup({
      initial: {
        accessToken: makeJwt({ ct: 'miniapp', exp: Math.floor((NOW + 600_000) / 1000) }),
        refreshToken: 'rt',
        sessionKey: 'sk',
        userName: 'u',
      },
    })
    await expect(mismatch.client.restore()).resolves.toBe('expired')
    expect(mismatch.persistence.record).toBeNull()
    expect(mismatch.events).toContainEqual({
      type: 'session:cleared',
      reason: 'client-mismatch',
      version: 1,
    })

    const noRt = setup({
      initial: {
        accessToken: makeJwt({ ct: CLIENT, exp: Math.floor((NOW + 10_000) / 1000) }),
        refreshToken: '',
        sessionKey: 'sk',
        userName: 'u',
      },
    })
    await expect(noRt.client.restore()).resolves.toBe('expired')
    expect(noRt.persistence.record).toBeNull()
    expect(noRt.transport.calls).toHaveLength(0)
  })

  it('expired AT + RT refresh success -> restored; concurrent restore is single-flight', async () => {
    const gate = deferred<void>()
    const { client, transport, persistence, events } = setup({
      initial: {
        accessToken: makeJwt({ ct: CLIENT, exp: Math.floor((NOW + 10_000) / 1000) }),
        refreshToken: 'rt-old',
        sessionKey: 'sk',
        userName: 'u',
      },
      transport: async () => {
        await gate.promise
        return { accessToken: freshAt(), refreshToken: 'rt-2' }
      },
    })
    const first = client.restore()
    const second = client.restore()
    gate.resolve()
    await expect(Promise.all([first, second])).resolves.toEqual(['restored', 'restored'])
    expect(transport.calls).toHaveLength(1)
    expect(persistence.record?.refreshToken).toBe('rt-2')
    expect(events.filter((event) => event.type === 'session:restored')).toHaveLength(1)
  })

  it('offline (network error) -> offline with session kept; terminal classification -> expired and cleared', async () => {
    const offline = setup({
      initial: {
        accessToken: makeJwt({ ct: CLIENT, exp: Math.floor((NOW + 10_000) / 1000) }),
        refreshToken: 'rt-old',
        sessionKey: 'sk',
        userName: 'u',
      },
      transport: async () => {
        throw new Error('offline')
      },
    })
    await expect(offline.client.restore()).resolves.toBe('offline')
    expect(offline.persistence.record).not.toBeNull()

    const terminal = setup({
      initial: {
        accessToken: makeJwt({ ct: CLIENT, exp: Math.floor((NOW + 10_000) / 1000) }),
        refreshToken: 'rt-old',
        sessionKey: 'sk',
        userName: 'u',
      },
      transport: async () => {
        throw Object.assign(new Error('rt reused'), { code: 40124 })
      },
      policy: {
        classifyRefreshFailure: (error) => (errorCode(error) === 40124 ? 'expired' : null),
      },
    })
    await expect(terminal.client.restore()).resolves.toBe('expired')
    expect(terminal.persistence.record).toBeNull()
  })
})

describe('authClient subscription / disposal', () => {
  it('subscribe receives events and can unsubscribe; dispose stops emitting', async () => {
    const { client, events } = setup({ signProvider: { initial: null } })
    const received: AuthEvent[] = []
    const unsubscribe = client.subscribe((event) => received.push(event))
    await client.commitAuthResponse(
      { accessToken: freshAt(), refreshToken: 'rt', sessionKey: 'sk' },
      { mode: 'login' },
    )
    expect(received.map((event) => event.type)).toContain('session:login')
    unsubscribe()
    await client.clearSession('logout')
    const countAfterUnsubscribe = received.length
    expect(countAfterUnsubscribe).toBe(1)
    expect(events.some((event) => event.type === 'session:cleared')).toBe(true)

    const before = events.length
    client.dispose()
    await client.commitAuthResponse(
      { accessToken: freshAt(), refreshToken: 'rt2', sessionKey: 'sk2' },
      { mode: 'login' },
    )
    expect(events.length).toBe(before)
  })
})
