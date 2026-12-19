import type {
  AuthClient,
  AuthClientAsSessionPort,
  AuthResponsePayload,
  AuthSessionPort,
  RefreshTransportPort,
  SessionEndReason,
} from './index'
import { describe, expect, it } from 'vitest'
import {
  collectEvents,
  createFakePersistence,
  createFakeSignProvider,
  deferred,
  makeJwt,
} from './__tests__/fakes'
import { AuthSessionError, createAuthClient, toSessionPort } from './index'

const NOW = 1_700_000_000_000
/** admin：admin-web 端、cookie RT、设备级 aesKey。 */
const ADMIN = 'admin-web'

function freshAt(offsetMs = 600_000): string {
  return makeJwt({
    ct: ADMIN,
    userName: 'admin',
    realm: 'admin',
    userId: 'u1',
    sid: 'sid-admin',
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

function setupAdmin(
  options: {
    initial?: Parameters<typeof createFakePersistence>[0]
    transport?: (input: { refreshToken: string }) => Promise<AuthResponsePayload>
    policy?: NonNullable<Parameters<typeof createAuthClient>[0]['policy']>
    signProvider?: Parameters<typeof createFakeSignProvider>[0]
  } = {},
) {
  const persistence = createFakePersistence(
    options.initial ?? {
      accessToken: 'at-old',
      refreshToken: '',
      sessionKey: 'sk-1',
      userName: 'admin',
    },
  )
  const transport = createTransport(options.transport ?? (async () => ({ accessToken: freshAt() })))
  const sign = createFakeSignProvider(
    options.signProvider ?? {
      initial: { signKey: 'aes-device', signKeyId: 'admin-aes', expiresAt: NOW + 1_000_000 },
      // fake 默认 expiresAt=10_000 只适用于 now=0 的用例；admin 场景时钟是真实 epoch ms。
      issue: async () => ({ signKey: 'key-1', signKeyId: 'kid-1', expiresAt: NOW + 1_000_000 }),
    },
  )
  const collected = collectEvents()
  const client = createAuthClient({
    clientType: ADMIN,
    persistence: persistence.port,
    refreshTransport: transport.port,
    signMaterial: sign.provider,
    clock: { now: () => NOW },
    onEvent: collected.onEvent,
    // cookie RT：记录里 refreshToken 恒空；restore 允许尝试刷新（admin adapter 注入）。
    canRestore: () => true,
    policy: {
      clearSignMaterialOnLogin: false,
      clearSignMaterialOnSessionEnd: false,
      ...(options.policy ?? {}),
    },
  })
  return { client, persistence, transport, sign, events: collected.events }
}

describe('admin cookie refresh mode', () => {
  it('allows refresh with an empty record refreshToken and keeps sessionKey / userName (no RT required)', async () => {
    const { client, persistence, transport } = setupAdmin()
    const token = freshAt()
    transport.port = {
      async issueRefresh(input) {
        transport.calls.push(input)
        return { accessToken: token }
      },
    }
    const snapshot = await client.refresh({ requireRefreshToken: false })
    expect(transport.calls).toEqual([{ refreshToken: '' }])
    expect(snapshot.status).toBe('authenticated')
    expect(persistence.record).toEqual({
      accessToken: token,
      refreshToken: '',
      sessionKey: 'sk-1',
      userName: 'admin',
    })
  })

  it('空 RT 前置检查已迁到 adapter transport：SDK 把空 RT 交给 transport，由 transport 抛 MISSING_REFRESH_TOKEN', async () => {
    const persistence = createFakePersistence({
      accessToken: 'at-old',
      refreshToken: '',
      sessionKey: 'sk-1',
    })
    const transport = createTransport(async ({ refreshToken }) => {
      if (refreshToken === '') {
        throw new AuthSessionError(
          'MISSING_REFRESH_TOKEN',
          'no refresh token available for this session',
        )
      }
      return { accessToken: freshAt(), refreshToken: 'rt-new' }
    })
    const client = createAuthClient({
      clientType: 'mobile-app',
      persistence: persistence.port,
      refreshTransport: transport.port,
      clock: { now: () => NOW },
    })
    await expect(client.refresh()).rejects.toMatchObject({ code: 'MISSING_REFRESH_TOKEN' })
    expect(transport.calls).toEqual([{ refreshToken: '' }])
  })

  it('recoverable admin record (empty AT + sessionKey after reload) can refresh the AT back via cookie', async () => {
    const persistence = createFakePersistence({
      accessToken: '',
      refreshToken: '',
      sessionKey: 'sk-recovered',
      userName: '',
    })
    const transport = createTransport(async () => ({ accessToken: freshAt() }))
    const sign = createFakeSignProvider()
    const client = createAuthClient({
      clientType: ADMIN,
      persistence: persistence.port,
      refreshTransport: transport.port,
      signMaterial: sign.provider,
      clock: { now: () => NOW },
      canRestore: () => true,
    })

    // 刷新页后：AT 未恢复、sessionKey 还在 → 记录非空（adapter 语义），可走 cookie 刷新。
    expect(client.getSnapshot().status).toBe('authenticated')
    expect(client.getCredentials().accessToken).toBe('')
    await client.refresh({ requireRefreshToken: false })
    expect(client.getCredentials().accessToken).toBe(freshAt())
    expect(client.getCredentials().sessionKey).toBe('sk-recovered')
  })
})

describe('admin afterCommit post-refresh effect', () => {
  it('runs the afterCommit hook once for concurrent refresh callers (inside the single flight)', async () => {
    const persistence = createFakePersistence({
      accessToken: 'at-old',
      refreshToken: '',
      sessionKey: 'sk-1',
    })
    const gate = deferred<AuthResponsePayload>()
    const transport = createTransport(async () => gate.promise)
    const client = createAuthClient({
      clientType: ADMIN,
      persistence: persistence.port,
      refreshTransport: transport.port,
      clock: { now: () => NOW },
      canRestore: () => true,
    })

    let afterCommitCalls = 0
    let afterCommitVersion = -1
    const first = client.refresh({
      requireRefreshToken: false,
      afterCommit: (snapshot) => {
        afterCommitCalls += 1
        afterCommitVersion = snapshot.version
      },
    })
    const second = client.refresh({
      requireRefreshToken: false,
      afterCommit: () => {
        afterCommitCalls += 1
      },
    })

    gate.resolve({ accessToken: freshAt() })
    await Promise.all([first, second])
    expect(transport.calls).toHaveLength(1)
    expect(afterCommitCalls).toBe(1)
    expect(afterCommitVersion).toBe(client.getSnapshot().version)
  })

  it('does not run afterCommit when the response is stale (re-login during refresh)', async () => {
    const persistence = createFakePersistence({
      accessToken: 'at-old',
      refreshToken: '',
      sessionKey: 'sk-1',
    })
    const gate = deferred<AuthResponsePayload>()
    const transport = createTransport(async () => gate.promise)
    const client = createAuthClient({
      clientType: ADMIN,
      persistence: persistence.port,
      refreshTransport: transport.port,
      clock: { now: () => NOW },
      canRestore: () => true,
    })

    let afterCommitCalls = 0
    const refreshing = client.refresh({
      requireRefreshToken: false,
      afterCommit: () => {
        afterCommitCalls += 1
      },
    })
    await client.commitAuthResponse(
      { accessToken: freshAt(1_200_000), sessionKey: 'sk-new' },
      { mode: 'login' },
    )
    gate.resolve({ accessToken: freshAt(50_000) })
    await refreshing
    expect(afterCommitCalls).toBe(0)
    expect(client.getCredentials().sessionKey).toBe('sk-new')
  })
})

describe('admin device-scoped sign material lifecycle', () => {
  it('login / clearSession keep the material when clearSignMaterialOn* is false', async () => {
    const { client, sign } = setupAdmin()
    await client.commitAuthResponse(
      { accessToken: freshAt(1_200_000), sessionKey: 'sk-new' },
      { mode: 'login' },
    )
    expect(sign.cleared).toBe(0)
    expect(sign.material?.signKey).toBe('aes-device')

    await client.clearSession('logout')
    expect(sign.cleared).toBe(0)
    expect(sign.material?.signKey).toBe('aes-device')
  })

  it('invalidateSignMaterial clears the device material; force re-issues; boolean force is accepted', async () => {
    const { client, sign } = setupAdmin()
    expect(await client.ensureSignMaterial()).toMatchObject({ signKey: 'aes-device' })
    expect(sign.issues).toBe(0)

    await client.invalidateSignMaterial()
    expect(sign.cleared).toBe(1)
    expect(sign.material).toBeNull()

    const forced = await client.ensureSignMaterial(true)
    expect(forced.signKey).toBe('key-1')
    expect(sign.issues).toBe(1)
    expect(await client.ensureSignMaterial(false)).toMatchObject({ signKey: 'key-1' })
    expect(sign.issues).toBe(1)
  })
})

describe('sessionPort structural compatibility', () => {
  it('authClient itself is assignable to AuthSessionPort (type-level) and toSessionPort maps credentials without sessionKey', async () => {
    const { client } = setupAdmin()
    // 类型级：AuthClient 结构满足 SessionPort 镜像。
    const asPort: AuthSessionPort = client
    const asTypeLevel: AuthClientAsSessionPort = true
    expect(asTypeLevel).toBe(true)
    expect(typeof asPort.clearSession).toBe('function')

    const port = toSessionPort(client as AuthClient)
    const credentials = port.getCredentials()
    expect(credentials).toEqual({
      accessToken: 'at-old',
      refreshToken: '',
      deviceId: 'device-1',
      version: 0,
    })
    expect('sessionKey' in credentials).toBe(false)

    await port.invalidateSignMaterial()
    expect((await port.ensureSignMaterial(true)) as { signKey: string }).toMatchObject({
      signKey: 'key-1',
    })

    const events: unknown[] = []
    const unsubscribe = port.subscribe?.((event) => events.push(event))
    await client.clearSession('logout' satisfies SessionEndReason)
    unsubscribe?.()
    expect(events.some((event) => (event as { type: string }).type === 'session:cleared')).toBe(
      true,
    )

    await port.refresh().catch(() => undefined)
  })

  it('toSessionPort overrides let an adapter keep its own ensure / clear semantics', async () => {
    const { client } = setupAdmin()
    let ensureCalls = 0
    let clearReason: SessionEndReason | undefined
    const port = toSessionPort(client, {
      ensureSignMaterial: async (force?: boolean) => {
        ensureCalls += 1
        return force === true ? 'forced' : null
      },
      clearSession: async (reason?: SessionEndReason) => {
        clearReason = reason
      },
    })

    expect(await port.ensureSignMaterial(false)).toBeNull()
    expect(await port.ensureSignMaterial(true)).toBe('forced')
    expect(ensureCalls).toBe(2)
    await port.clearSession('logout')
    expect(clearReason).toBe('logout')
    // 覆盖的 clearSession 没有动 SDK 状态。
    expect(client.getSnapshot().status).toBe('authenticated')
  })
})

describe('allowedClientTypes（admin web / desktop 同一份产物）', () => {
  it('只额外放行允许的端；desktop AT 的 ct 保留在视图里，其它端仍 CLIENT_MISMATCH 且不动会话', async () => {
    const desktopAt = makeJwt({
      ct: 'admin-desktop',
      userName: 'admin',
      realm: 'admin',
      userId: 'u1',
      sid: 'sid-desktop',
      exp: Math.floor((NOW + 600_000) / 1000),
    })
    const { client: strict } = setupAdmin()
    // setupAdmin 未配置 allowedClientTypes → 默认仍严格要求 admin-web。
    await expect(
      strict.commitAuthResponse({ accessToken: desktopAt, sessionKey: 'sk-1' }, { mode: 'login' }),
    ).rejects.toMatchObject({ code: 'CLIENT_MISMATCH' })

    const persistence = createFakePersistence(null)
    const transport = createTransport(async () => ({ accessToken: freshAt() }))
    const client = createAuthClient({
      clientType: ADMIN,
      persistence: persistence.port,
      refreshTransport: transport.port,
      clock: { now: () => NOW },
      policy: {
        allowedClientTypes: ['admin-desktop'],
      },
    })

    const snapshot = await client.commitAuthResponse(
      { accessToken: desktopAt, sessionKey: 'sk-desktop' },
      { mode: 'login' },
    )
    expect(snapshot.session?.clientType).toBe('admin-desktop')
    expect(client.getCredentials().sessionKey).toBe('sk-desktop')

    // 其它端（mobile-app）仍被拒绝，防串端没有整体放宽。
    const mobileAt = makeJwt({ ct: 'mobile-app', exp: Math.floor((NOW + 600_000) / 1000) })
    await expect(
      client.commitAuthResponse({ accessToken: mobileAt }, { mode: 'refresh' }),
    ).rejects.toMatchObject({ code: 'CLIENT_MISMATCH' })
    // 校验失败不动当前会话。
    expect(client.getCredentials().sessionKey).toBe('sk-desktop')
  })
})
