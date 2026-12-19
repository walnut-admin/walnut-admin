import type { NestExpressApplication } from '@nestjs/platform-express'
import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import { ConfigService } from '@nestjs/config'
import { AppSettingRepositoryService } from '@walnut-server/app-domain'
import {
  AuthClientPolicyService,
  AuthSessionService,
  PolicyCenterRuntimeCache,
  PolicyCenterService,
} from '@walnut-server/auth'
import {
  AppTechCacheAppSettingsService,
  AppTechCacheAuthzService,
  AppTechCacheOpaqueService,
  AppTechCacheService,
  AppTechRedisService,
} from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import { WALNUT_ADMIN_POLICY_RUNTIME } from '@walnut-server/const/app/policy-runtime'
import { AuthEventBusService, createAuthBusEnvelope } from '@walnut-server/observability'
import { CapRedisStorage, SecurityCapService } from '@walnut-server/security'
import { AppTechSseService, hashSseClientId } from '@walnut-server/sse'
import { getRealmByClientType } from '@walnut/contract'
import { WalnutAdminConstAppSettingForceQuitStrategy } from '@walnut/contract/setting'
import { createClient } from 'redis'
import supertest from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OAuthSseBridgeService } from '@/modules/auth/modules/oauth/shared/oauth-sse-bridge.service'
import { SocketReconcileService } from '@/socket/socket-reconcile.service'
import { WalnutAdminSocketEvents } from '@/socket/socket.const'
import { SocketService } from '@/socket/socket.service'
import { createApiApp, getWalnutPgAdminDataSource } from '../../api/helpers/create-api-app'
import { solveCapChallenge } from '../../api/helpers/sign-handshake'

/**
 * R3-B1 双实例集成（真实 PG + Redis pub/sub）。
 *
 * 两个完整 Nest app（各自 Redis 连接 + 独立 instanceId）共用测试 Redis 逻辑库，覆盖：
 * 跨实例踢人 / av 变更、策略跨实例失效、OAuth SSE 投递、重复与乱序 / 未知版本 / 非法 JSON、
 * 断线重连、reconcile 收敛、单实例本地撤销不受影响。
 * 不执行 FLUSHDB / FLUSHALL；所有键带本轮 APP_CACHE_PREFIX。
 */

const METRICS_TOKEN = 'it-r3-b1-metrics-token-0123456789abcdef'

interface FakeSocket {
  id: string
  data: {
    userId: string
    deviceId: string
    fingerprint: string
    sid: string
    av: number
    realm: string
    ct: string
  }
  emit: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
}

function fakeSocket(userId: string, overrides: Partial<FakeSocket['data']> = {}): FakeSocket {
  return {
    id: `fake-${randomUUID()}`,
    data: {
      userId,
      deviceId: `device-${userId}`,
      fingerprint: 'it-fingerprint',
      sid: 'a'.repeat(32),
      av: 0,
      realm: 'admin',
      ct: 'admin-web',
      ...overrides,
    },
    emit: vi.fn(),
    disconnect: vi.fn(),
  }
}

/** 把 fake socket 装进 app 的 namespace（gateway 已装配真实 namespace，这里只替换扫描/踢人面） */
function installFakeSockets(app: NestExpressApplication, sockets: FakeSocket[]): void {
  const service = app.get(SocketService)
  service.socket = {
    sockets: new Map(sockets.map((socket) => [socket.id, socket])),
  } as never
}

async function scrapeMetrics(app: NestExpressApplication): Promise<string> {
  const response = await supertest(app.getHttpServer())
    .get('/internal/metrics')
    .set('Authorization', `Bearer ${METRICS_TOKEN}`)

  expect(response.status).toBe(200)
  return response.text
}

/** 读取 `walnut_auth_event_bus_receive_total{type,result}` 的累计值（缺失按 0） */
function busReceiveCount(text: string, type: string, result: string): number {
  const escapedType = type.replaceAll('.', '\\.')
  const match = new RegExp(
    `walnut_auth_event_bus_receive_total\\{type="${escapedType}",result="${result}"\\} (\\d+)`,
  ).exec(text)

  return match === null ? 0 : Number(match[1])
}

/**
 * 集成测试 Redis 逻辑库守卫：必须由 globalSetup 租到 1~15，绝不允许缺省回退 DB0（dev 缓存）。
 * 返回租用库号供隔离检查（CAP 客户端 / pubsub kill 过滤）复用。
 */
function requireIsolatedRedisDb(config: ConfigService): number {
  const db = config.get<number>('app.redis.db')
  if (typeof db !== 'number' || !Number.isInteger(db) || db < 1 || db > 15) {
    throw new Error(
      `[multi-instance] app.redis.db=${String(db)} 非法：集成测试必须使用租用的 1~15 逻辑库，拒绝回退 DB0`,
    )
  }
  const envRaw = process.env.APP_REDIS_DB
  if (envRaw === undefined || Number.parseInt(envRaw, 10) !== db) {
    throw new Error(
      `[multi-instance] APP_REDIS_DB=${String(envRaw)} 与 app.redis.db=${db} 不一致：拒绝在非隔离库运行`,
    )
  }
  return db
}

/**
 * 只断开本测试租用逻辑库里的 pub/sub 客户端（本 test 的两个 bus subscriber）。
 * Redis `CLIENT KILL TYPE pubsub` 是 server-wide 的，会误杀 dev / 并行 run / 同机其他应用；
 * 先用 `CLIENT LIST TYPE pubsub` 按 db 过滤出目标 client id，再逐个 `CLIENT KILL ID`。
 * 不执行 FLUSHDB / FLUSHALL，也不触碰 DB0。
 */
async function killIsolatedPubsubClients(
  redis: ReturnType<AppTechRedisService['getClient']>,
  db: number,
): Promise<string[]> {
  const raw = await redis.sendCommand(['CLIENT', 'LIST', 'TYPE', 'pubsub'])
  const lines = String(raw)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
  const targetIds: string[] = []
  for (const line of lines) {
    const id = /(?:^|\s)id=(\d+)(?=\s|$)/.exec(line)?.[1]
    const clientDb = /(?:^|\s)db=(\d+)(?=\s|$)/.exec(line)?.[1]
    if (id !== undefined && Number(clientDb) === db) targetIds.push(id)
  }
  if (targetIds.length < 2) {
    throw new Error(
      `[multi-instance] 逻辑库 DB ${db} 的 pubsub 客户端少于 2 个（实际 ${targetIds.length}）——` +
        '拒绝回退 server-wide CLIENT KILL；请检查 bus 订阅是否建立 / 逻辑库是否隔离',
    )
  }

  const killed: string[] = []
  for (const id of targetIds) {
    // CLIENT KILL ID 返回 1 = 已断开，0 = 客户端已消失
    const result = await redis.sendCommand(['CLIENT', 'KILL', 'ID', id])
    if (Number(result) === 1) killed.push(id)
  }
  if (killed.length < 2) {
    throw new Error(`[multi-instance] 预期断开至少 2 个 bus subscriber，实际 ${killed.length}`)
  }
  return killed
}

describe('r3-b1：跨实例事件总线（两个 Nest app + 真实 Redis）', () => {
  let appA: NestExpressApplication
  let appB: NestExpressApplication

  let sessionA: AuthSessionService
  let authzA: AppTechCacheAuthzService
  let busA: AuthEventBusService
  let busB: AuthEventBusService
  let cacheA: AppTechCacheService
  let redisA: AppTechRedisService
  let redisDb = 0

  const savedEnv: Record<string, string | undefined> = {}
  const ENV_KEYS = [
    'HOSTNAME',
    'METRICS_ENABLED',
    'METRICS_TOKEN',
    'AUTH_EVENT_BUS_ENABLED',
    'AUTH_CAP_TOKEN_STORE',
  ] as const

  const policyClientType = 'admin-desktop'
  let originalPolicy: { max_sessions: number; version: number } | null = null

  beforeAll(async () => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key]

    process.env.METRICS_ENABLED = 'true'
    process.env.METRICS_TOKEN = METRICS_TOKEN
    // 多副本 CAP 必须共享 Redis；两个 app 都在此模式下创建（读同一逻辑库 / 同一前缀）。
    process.env.AUTH_CAP_TOKEN_STORE = 'redis'
    // 两个实例必须不同 instanceId（INSTANCE_ID 已退休：由 HOSTNAME 派生 / 自动生成）
    process.env.HOSTNAME = `it-r3-b1-a-${randomUUID()}`
    appA = await createApiApp()

    process.env.HOSTNAME = `it-r3-b1-b-${randomUUID()}`
    appB = await createApiApp()

    // fail-fast：两个实例都必须指向租用的 1~15 逻辑库（缺配置/DB0 直接红）
    redisDb = requireIsolatedRedisDb(appA.get(ConfigService))
    expect(requireIsolatedRedisDb(appB.get(ConfigService))).toBe(redisDb)

    sessionA = appA.get(AuthSessionService)
    authzA = appA.get(AppTechCacheAuthzService)
    busA = appA.get(AuthEventBusService)
    busB = appB.get(AuthEventBusService)
    cacheA = appA.get(AppTechCacheService)
    redisA = appA.get(AppTechRedisService)

    // 双实例都订阅同一通道，且 instanceId 必须不同（否则会把对方消息当 self 跳过）
    expect(busA.instanceId).not.toBe(busB.instanceId)
    await vi.waitFor(() => {
      expect(busA.isUp()).toBe(true)
      expect(busB.isUp()).toBe(true)
    })

    const admin = getWalnutPgAdminDataSource(appA)
    const rows = await admin.query<Array<{ max_sessions: number; version: number }>>(
      'SELECT max_sessions, version FROM auth_client_policy WHERE client_type = $1',
      [policyClientType],
    )
    originalPolicy = rows[0] ?? null
  })

  afterAll(async () => {
    const admin = appA === undefined ? null : getWalnutPgAdminDataSource(appA)

    if (admin !== null && originalPolicy !== null) {
      await admin.query(
        'UPDATE auth_client_policy SET max_sessions = $1, version = $2, updated_at = now() WHERE client_type = $3',
        [originalPolicy.max_sessions, originalPolicy.version, policyClientType],
      )
    }

    if (appA !== undefined) {
      appA.get(AuthClientPolicyService).invalidate()
    }
    if (appB !== undefined) {
      appB.get(AuthClientPolicyService).invalidate()
    }

    // 两个 app 的 Redis 连接由各自 onModuleDestroy 关闭
    await Promise.all([appB?.close(), appA?.close()])

    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) Reflect.deleteProperty(process.env, key)
      else process.env[key] = savedEnv[key]
    }
  })

  it('A 撤销会话 → B 的 socket 立即断开（跨实例踢人）', async () => {
    const userId = `it-revoke-${randomUUID()}`
    const deviceId = `device-${userId}`
    const { sessionId } = await sessionA.createAuthSession(userId, deviceId, undefined, {
      realm: 'admin',
      clientType: 'admin-web',
    })

    const socketA = fakeSocket(userId, { deviceId, sid: sessionId })
    const socketB = fakeSocket(userId, { deviceId, sid: sessionId })
    installFakeSockets(appA, [socketA])
    installFakeSockets(appB, [socketB])

    await sessionA.revokeSession(userId, deviceId, sessionId)

    // A 走本地 emit，B 走 Redis pub/sub；两条腿都应在秒级完成
    await vi.waitFor(
      () => {
        expect(socketA.disconnect).toHaveBeenCalledWith(true)
        expect(socketB.disconnect).toHaveBeenCalledWith(true)
      },
      { timeout: 5_000 },
    )

    expect(socketB.emit).toHaveBeenCalledWith(WalnutAdminSocketEvents.FORCE_QUIT, {
      strategy: WalnutAdminConstAppSettingForceQuitStrategy.FORCE_IMMEDIATE_SIGNOUT,
    })

    // 会话键真的被删了（HTTP 面下一次请求 40101）
    await expect(cacheA.get(`AUTH:SESSIONS:${userId}:${deviceId}:${sessionId}`)).resolves.toBeNull()

    const text = await scrapeMetrics(appB)
    expect(text).toMatch(
      /walnut_auth_event_bus_receive_total\{type="auth\.session\.revoked",result="ok"\} [1-9]\d*/,
    )
    expect(text).toMatch(/walnut_auth_event_bus_up 1/)
  })

  it('A bump authzVersion → B 的该用户 socket 断开', async () => {
    const userId = `it-bump-${randomUUID()}`
    const socketA = fakeSocket(userId)
    const socketB = fakeSocket(userId)
    installFakeSockets(appA, [socketA])
    installFakeSockets(appB, [socketB])

    await authzA.bumpVersion(userId)

    await vi.waitFor(
      () => {
        expect(socketA.disconnect).toHaveBeenCalledWith(true)
        expect(socketB.disconnect).toHaveBeenCalledWith(true)
      },
      { timeout: 5_000 },
    )

    await cacheA.del(`AUTH:USER:VERSION:${userId}`)
  })

  it('A 失效策略 → B 的 60s 缓存被清（下一次 resolve 读到新值）', async () => {
    expect(originalPolicy).not.toBeNull()

    const admin = getWalnutPgAdminDataSource(appA)
    const policyA = appA.get(AuthClientPolicyService)
    const policyB = appB.get(AuthClientPolicyService)
    const realm = getRealmByClientType(policyClientType)

    // 先把 B 的缓存温到 7，再把 DB 改成 9 并由 A 广播失效
    await admin.query(
      'UPDATE auth_client_policy SET max_sessions = 7, updated_at = now() WHERE client_type = $1',
      [policyClientType],
    )
    await expect(policyB.resolve(realm, policyClientType)).resolves.toMatchObject({
      maxSessions: 7,
    })

    await admin.query(
      'UPDATE auth_client_policy SET max_sessions = 9, updated_at = now() WHERE client_type = $1',
      [policyClientType],
    )
    policyA.invalidateAndPublish(undefined, policyClientType)

    await vi.waitFor(
      async () => {
        const resolved = await policyB.resolve(realm, policyClientType)
        expect(resolved.maxSessions).toBe(9)
      },
      { timeout: 5_000 },
    )

    const text = await scrapeMetrics(appB)
    expect(text).toMatch(
      /walnut_auth_event_bus_receive_total\{type="auth\.client_policy\.changed",result="ok"\} [1-9]\d*/,
    )
  })

  it('重复 id 只处理一次；乱序 / 未知版本 / 非法 JSON 不炸且计数可见', async () => {
    const redis = redisA.getClient()
    const channel = busA.channel
    const userId = `it-dup-${randomUUID()}`

    const socketB = fakeSocket(userId)
    installFakeSockets(appB, [socketB])

    const duplicate = JSON.stringify(
      createAuthBusEnvelope(
        'auth.session.revoked',
        { userId },
        { instanceId: 'external-peer', id: `dup-${userId}` },
      ),
    )

    await redis.publish(channel, duplicate)
    await redis.publish(channel, duplicate)

    await vi.waitFor(() => expect(socketB.disconnect).toHaveBeenCalledOnce(), {
      timeout: 5_000,
    })

    // 乱序事件（版本 5 后到 3）不抛错、都按独立 id 处理
    const newer = JSON.stringify(
      createAuthBusEnvelope(
        'auth.authz.version.bumped',
        { userId, version: 5 },
        { instanceId: 'external-peer', id: `v5-${userId}` },
      ),
    )
    const older = JSON.stringify(
      createAuthBusEnvelope(
        'auth.authz.version.bumped',
        { userId, version: 3 },
        { instanceId: 'external-peer', id: `v3-${userId}` },
      ),
    )
    await redis.publish(channel, newer)
    await redis.publish(channel, older)

    await redis.publish(
      channel,
      JSON.stringify({ v: 99, id: 'bad-v', type: 'auth.session.revoked' }),
    )
    await redis.publish(
      channel,
      JSON.stringify({
        v: 1,
        id: 'bad-type',
        type: 'auth.not.real',
        at: '2026-12-13T00:00:00.000Z',
        instanceId: 'external-peer',
        payload: {},
      }),
    )
    await redis.publish(channel, '{bad-json')

    const text = await scrapeMetrics(appB)
    expect(text).toMatch(
      /walnut_auth_event_bus_receive_total\{type="auth\.session\.revoked",result="duplicate"\} [1-9]\d*/,
    )
    expect(text).toMatch(
      /walnut_auth_event_bus_receive_total\{type="unknown",result="unknown"\} [1-9]\d*/,
    )
    expect(text).toMatch(
      /walnut_auth_event_bus_receive_total\{type="unknown",result="invalid"\} [1-9]\d*/,
    )
  })

  it('OAuth SSE 结果跨实例投递：A 写结果键 + 广播，B 的本地频道收到', async () => {
    const clientId = `oauth/github/device/it-${randomUUID()}`
    const payload = {
      success: true,
      message: 'success',
      data: { event: 'token:github', accessToken: 'it-at', sessionKey: 'it-sk' },
    }

    const sseB = appB.get(AppTechSseService)
    const bridgeB = appB.get(OAuthSseBridgeService)
    expect((bridgeB as unknown as { sseService?: AppTechSseService }).sseService).toBe(sseB)
    const connection = sseB.createClient(clientId)
    const received: unknown[] = []
    const subscription = sseB.getClientObservable(clientId).subscribe((data) => {
      received.push(data)
    })

    const bridgeA = appA.get(OAuthSseBridgeService)
    expect((bridgeA as unknown as { eventBus?: AuthEventBusService }).eventBus).toBeInstanceOf(
      AuthEventBusService,
    )

    await expect(bridgeA.publishResult(clientId, payload as never)).resolves.toBe(true)

    await vi.waitFor(
      async () => {
        const text = await scrapeMetrics(appB)
        const busSeen =
          /walnut_auth_event_bus_receive_total\{type="auth\.oauth\.sse\.ready",result="ok"\} [1-9]/.test(
            text,
          )
        const keyLeft = await cacheA.get<Record<string, unknown>>(
          `AUTH:OAUTH:SSE:${hashSseClientId(clientId)}`,
        )
        expect({ busSeen, keyLeft, received }).toEqual({
          busSeen: true,
          keyLeft: null,
          received: [payload],
        })
      },
      { timeout: 5_000 },
    )

    // 非持有者不得消费一次性结果键：B 没有 orphan 频道（模拟 worker / 额外 api 实例
    // 也收到同一广播）。旧实现会先 GETDEL 掉键，真正持有 SSE 的实例永远收不到。
    const orphanClientId = `oauth/github/device/it-orphan-${randomUUID()}`
    const orphanHash = hashSseClientId(orphanClientId)
    const before = busReceiveCount(await scrapeMetrics(appB), 'auth.oauth.sse.ready', 'ok')

    await expect(bridgeA.publishResult(orphanClientId, payload as never)).resolves.toBe(true)

    await vi.waitFor(
      async () => {
        const count = busReceiveCount(await scrapeMetrics(appB), 'auth.oauth.sse.ready', 'ok')
        expect(count).toBeGreaterThan(before)
      },
      { timeout: 5_000 },
    )

    // B 收到了事件但没有该频道 → 不 GETDEL，键仍在（留给持有者或自然过期）
    await expect(
      cacheA.get<Record<string, unknown>>(`AUTH:OAUTH:SSE:${orphanHash}`),
    ).resolves.not.toBeNull()
    await cacheA.del(`AUTH:OAUTH:SSE:${orphanHash}`)

    subscription.unsubscribe()
    connection.close()
  })

  it('隔离守卫：测试 Redis 逻辑库非 DB0 且当前连接 db 与配置一致', async () => {
    const db = requireIsolatedRedisDb(appA.get(ConfigService))
    expect(db).toBeGreaterThanOrEqual(1)
    expect(db).not.toBe(0)

    const info = String(await redisA.getClient().sendCommand(['CLIENT', 'INFO']))
    const lineDb = /(?:^|\s)db=(\d+)(?=\s|$)/.exec(info)?.[1]
    expect(Number(lineDb)).toBe(db)
    expect(process.env.APP_REDIS_DB).toBe(String(db))
  })

  it('订阅连接被杀后自动重连：bus_up 恢复、reconnects 增长、事件继续可达', async () => {
    const redis = redisA.getClient()

    await killIsolatedPubsubClients(redis, redisDb)

    await vi.waitFor(
      () => {
        expect(busA.isUp()).toBe(true)
        expect(busB.isUp()).toBe(true)
      },
      { timeout: 20_000 },
    )

    const text = await scrapeMetrics(appB)
    expect(text).toMatch(/walnut_auth_event_bus_reconnects_total [1-9]\d*/)

    // 重连后新事件仍能跨实例到达
    const userId = `it-reconnect-${randomUUID()}`
    const socketB = fakeSocket(userId)
    installFakeSockets(appB, [socketB])

    await redis.publish(
      busA.channel,
      JSON.stringify(
        createAuthBusEnvelope(
          'auth.session.revoked',
          { userId },
          { instanceId: 'external-peer', id: `after-reconnect-${userId}` },
        ),
      ),
    )

    await vi.waitFor(() => expect(socketB.disconnect).toHaveBeenCalledOnce(), {
      timeout: 5_000,
    })
  })

  it('无总线事件时 reconcile 按 Redis 状态收敛（会话缺失 / av 落后）', async () => {
    const userId = `it-reconcile-${randomUUID()}`
    const deviceId = `device-${userId}`
    const { sessionId } = await sessionA.createAuthSession(userId, deviceId, undefined, {
      realm: 'admin',
      clientType: 'admin-web',
    })

    const reconcile = appB.get(SocketReconcileService)

    // 1) 会话键被外部删除（模拟总线丢消息）：B 扫描后断开
    await cacheA.del(`AUTH:SESSIONS:${userId}:${deviceId}:${sessionId}`)
    const missing = fakeSocket(userId, { deviceId, sid: sessionId })
    installFakeSockets(appB, [missing])

    await reconcile.reconcileOnce()
    expect(missing.disconnect).toHaveBeenCalledWith(true)

    // 2) 会话在场但 av 落后
    const { sessionId: liveSid } = await sessionA.createAuthSession(userId, deviceId, undefined, {
      realm: 'admin',
      clientType: 'admin-web',
    })
    await authzA.bumpVersion(userId)

    const stale = fakeSocket(userId, { deviceId, sid: liveSid, av: 0 })
    installFakeSockets(appB, [stale])

    await reconcile.reconcileOnce()
    expect(stale.disconnect).toHaveBeenCalledWith(true)

    await cacheA.del(`AUTH:USER:VERSION:${userId}`)
    await cacheA.del(`AUTH:SESSIONS:${userId}:${deviceId}:${liveSid}`)
  })

  it('A 写 setting → B 的进程内 memo 秒级失效（跨实例事件）', async () => {
    const settingsA = appA.get(AppTechCacheAppSettingsService)
    const settingsB = appB.get(AppTechCacheAppSettingsService)
    const baseline = await settingsA.getAppSettings()
    const current = await settingsB.getAuthEmailConfig()
    const next = { ...current, authEnable: current.authEnable === 1 ? 0 : 1 }
    const nextTable = {
      ...(baseline ?? {}),
      [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: JSON.stringify(next),
    } as Record<string, string>

    try {
      await settingsA.setAppSettings(nextTable, { t: WalnutAdminConstAppCacheType.BUILT_IN })
      await vi.waitFor(
        async () => {
          expect((await settingsB.getAuthEmailConfig()).authEnable).toBe(next.authEnable)
        },
        { timeout: 3_000 },
      )
    } finally {
      if (baseline === null) {
        await cacheA.del(WalnutAdminConstAppCacheKeys.APP_SETTING)
        settingsA.invalidateMemoForExternalCacheRemoval()
      } else {
        await settingsA.setAppSettings(baseline, { t: WalnutAdminConstAppCacheType.BUILT_IN })
      }
      settingsB.handleAppSettingChanged()
    }
  })

  it('总线重连回调清除本地 memo：断线期间直写 Redis 的 APP:SETTING 重连后可读到', async () => {
    const settingsA = appA.get(AppTechCacheAppSettingsService)
    const settingsB = appB.get(AppTechCacheAppSettingsService)
    const baseline = await settingsA.getAppSettings()
    const current = await settingsB.getAuthEmailConfig()
    const next = { ...current, authEnable: current.authEnable === 1 ? 0 : 1 }
    const nextTable = {
      ...(baseline ?? {}),
      [WalnutAdminConstAppSettingKeys.APP_AUTH_EMAIL]: JSON.stringify(next),
    } as Record<string, string>

    try {
      // 先温 B 的 memo
      await settingsB.getAuthEmailConfig()
      // 绕过 setAppSettings 直写缓存（无事件，模拟断线期间 worker / 其他实例写入）
      await cacheA.set(WalnutAdminConstAppCacheKeys.APP_SETTING, nextTable, {
        t: WalnutAdminConstAppCacheType.BUILT_IN,
      })
      expect((await settingsB.getAuthEmailConfig()).authEnable).toBe(current.authEnable)

      await killIsolatedPubsubClients(redisA.getClient(), redisDb)
      await vi.waitFor(
        async () => {
          expect(busA.isUp()).toBe(true)
          expect(busB.isUp()).toBe(true)
          expect((await settingsB.getAuthEmailConfig()).authEnable).toBe(next.authEnable)
        },
        { timeout: 20_000 },
      )
    } finally {
      if (baseline === null) {
        await cacheA.del(WalnutAdminConstAppCacheKeys.APP_SETTING)
        settingsA.invalidateMemoForExternalCacheRemoval()
      } else {
        await settingsA.setAppSettings(baseline, { t: WalnutAdminConstAppCacheType.BUILT_IN })
      }
      settingsB.handleAppSettingChanged()
    }
  })

  it('A 更新 Policy Center 值与 mode → B 的运行期缓存经事件失效（不等待 2s TTL）', async () => {
    const KEY = 'auth.session.runtime'
    const baseline = { reuseGraceSeconds: 10, deviceTrustDays: 30 }
    const admin = getWalnutPgAdminDataSource(appA)
    const policyA = appA.get(PolicyCenterService)
    const runtimeB = appB.get<IPolicyRuntimeResolver>(WALNUT_ADMIN_POLICY_RUNTIME)
    const runtimeCacheA = appA.get(PolicyCenterRuntimeCache)
    const runtimeCacheB = appB.get(PolicyCenterRuntimeCache)

    const clearRows = async () => {
      await admin.query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [KEY])
      await admin.query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [KEY])
      await admin.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [KEY])
      runtimeCacheA.clear()
      runtimeCacheB.clear()
    }

    await clearRows()
    try {
      const initial = await runtimeB.resolveRuntimePolicy(KEY, { baseline })
      expect(initial.value).toEqual(baseline)

      const updated = await policyA.updateFamilyValueSystem({
        key: KEY,
        value: { ...baseline, reuseGraceSeconds: 0 },
        reason: 'multi-instance readiness value event',
      })
      expect(updated.effective?.version).toBe(1)

      await vi.waitFor(
        async () => {
          const decision = await runtimeB.resolveRuntimePolicy(KEY, { baseline })
          expect(decision.value.reuseGraceSeconds).toBe(0)
          expect(decision.decision).toBe('applied')
        },
        { timeout: 1_800 },
      )

      await policyA.updateMode({
        policyKey: KEY,
        mode: 'observe',
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        expectedVersion: 0,
        reason: 'multi-instance readiness mode event',
        actor: {
          userId: '00000000-0000-4000-8000-000000000099',
          userName: 'multi-instance-it',
          realm: 'admin',
        },
      })

      await vi.waitFor(
        async () => {
          const decision = await runtimeB.resolveRuntimePolicy(KEY, { baseline })
          expect(decision.mode).toBe('observe')
          expect(decision.decision).toBe('would_apply')
          expect(decision.value).toEqual(baseline)
        },
        { timeout: 1_800 },
      )
    } finally {
      await clearRows()
    }
  })

  it('A 更新 app.functional.role → B 的 APP:SETTING memo 与授权快照跨实例失效', async () => {
    const KEY = 'app.functional.role'
    const admin = getWalnutPgAdminDataSource(appA)
    const policyA = appA.get(PolicyCenterService)
    const settingsA = appA.get(AppTechCacheAppSettingsService)
    const settingsB = appB.get(AppTechCacheAppSettingsService)
    const authzA = appA.get(AppTechCacheAuthzService)
    const authzB = appB.get(AppTechCacheAuthzService)
    const runtimeCacheA = appA.get(PolicyCenterRuntimeCache)
    const runtimeCacheB = appB.get(PolicyCenterRuntimeCache)

    const clearRows = async () => {
      await admin.query('DELETE FROM sys_policy_revision WHERE policy_key = $1', [KEY])
      await admin.query('DELETE FROM sys_policy_mode WHERE policy_key = $1', [KEY])
      await admin.query('DELETE FROM sys_policy_value WHERE policy_key = $1', [KEY])
      runtimeCacheA.clear()
      runtimeCacheB.clear()
      await appA.get(AppSettingRepositoryService).extractAppSettingIntoCache()
      settingsA.handleAppSettingChanged()
      settingsB.handleAppSettingChanged()
    }

    await clearRows()
    try {
      const baseline = await settingsB.getFunctionalRole()
      const nextMode = baseline.globalValue === 'combinable' ? 'switchable' : 'combinable'
      // seeded admin role（非 safe / active / admin realm）验证 defaultRole 变更也随事件传播
      const nextDefaultRole = '09240451-323b-5349-9d58-7635f638a24d'
      const userId = `it-role-${randomUUID()}`
      const generationBefore = await authzB.getGeneration()

      await authzA.setLiveSnapshot(userId, {
        av: 0,
        roleIds: [],
        roleNames: [],
        roleMode: 'combinable',
        currentRole: null,
        currentRoleName: '',
        mfaSetup: false,
      })
      await expect(authzB.getLiveSnapshot(userId, 0)).resolves.not.toBeNull()

      await policyA.updateFamilyValueSystem({
        key: KEY,
        value: { ...baseline, globalValue: nextMode, defaultRole: nextDefaultRole },
        reason: 'multi-instance readiness role event',
      })

      await vi.waitFor(
        async () => {
          const functionalRole = await settingsB.getFunctionalRole()
          expect(functionalRole.globalValue).toBe(nextMode)
          expect(functionalRole.defaultRole).toBe(nextDefaultRole)
        },
        { timeout: 3_000 },
      )
      await vi.waitFor(
        async () => {
          expect(await authzB.getLiveSnapshot(userId, 0)).toBeNull()
        },
        { timeout: 3_000 },
      )
      expect((await authzB.getGeneration()) ?? 0).toBeGreaterThan(generationBefore ?? 0)
    } finally {
      await clearRows()
    }
  })

  it('CAP redis 模式：B 签 challenge / A redeem，B 跨实例校验成功且 token 一次性（并发仅一个成功）', async () => {
    const capA = appA.get(SecurityCapService)
    const capB = appB.get(SecurityCapService)
    expect(capA.getTokenStoreMode()).toBe('redis')
    expect(capB.getTokenStoreMode()).toBe('redis')

    const challenge = await capB.challenge()
    expect(challenge.token).toBeTruthy()
    const solutions = solveCapChallenge(challenge.challenge, challenge.token!)
    const redeemed = await capA.redeem({ token: challenge.token!, solutions }, {} as never)
    expect(redeemed.success).toBe(true)
    const token = redeemed.token!
    expect(token).toBeTruthy()

    // 同一 token 并发在两个实例校验：GETDEL 原子消费，恰一个成功
    const firstRound = await Promise.all([capA.validateToken(token), capB.validateToken(token)])
    expect(firstRound.filter((result) => result.success)).toHaveLength(1)
    expect(firstRound.filter((result) => !result.success)).toHaveLength(1)

    // 已消费 token 再次校验全失败（一次性）
    const secondRound = await Promise.all([capA.validateToken(token), capB.validateToken(token)])
    expect(secondRound.every((result) => !result.success)).toBe(true)
  })

  it('CAP redis 模式：连接断开 fail-closed（不回退 file），重连后恢复', async () => {
    const config = appA.get(ConfigService)
    const client = createClient({
      socket: {
        host: config.get<string>('app.redis.host'),
        port: config.get<number>('app.redis.port'),
      },
      password: config.get<string>('app.redis.pass'),
      database: requireIsolatedRedisDb(config),
    })
    await client.connect()
    const storage = new CapRedisStorage(() => client)
    const tokenKey = `it-cap-recover-${randomUUID()}`
    const expires = Date.now() + 60_000

    try {
      await storage.tokens.store(tokenKey, expires)
      await client.disconnect()
      await expect(storage.tokens.get(tokenKey)).rejects.toThrow('client not connected')

      await client.connect()
      await expect(storage.tokens.get(tokenKey)).resolves.toBe(expires)
    } finally {
      if (client.isOpen) {
        await storage.tokens.delete(tokenKey).catch(() => undefined)
        await client.quit().catch(() => undefined)
      }
    }
  })

  it('OPAQUE server state：两个实例并发消费仅一个拿到 state（GETDEL 原子）', async () => {
    const opaqueA = appA.get(AppTechCacheOpaqueService)
    const opaqueB = appB.get(AppTechCacheOpaqueService)
    const userName = `it-opaque-${randomUUID()}`
    const deviceId = `it-opaque-device-${randomUUID()}`

    await opaqueA.setOpaqueServerStateCache(userName, deviceId, 'server-state-payload')
    const results = await Promise.all([
      opaqueA.takeOpaqueServerStateCache(userName, deviceId),
      opaqueB.takeOpaqueServerStateCache(userName, deviceId),
    ])

    expect(results.filter((value) => value === 'server-state-payload')).toHaveLength(1)
    expect(results.filter((value) => value === null)).toHaveLength(1)
    await expect(opaqueB.getOpaqueServerStateCache(userName, deviceId)).resolves.toBeNull()
  })

  it('单实例行为不受影响：A 的本地 socket 在 B 未收到时也立即断开', async () => {
    // 断开 B 的订阅（模拟远端不可见），A 仍必须走本地 emit 立即生效
    await busB.stop()

    const userId = `it-local-${randomUUID()}`
    const deviceId = `device-${userId}`
    const { sessionId } = await sessionA.createAuthSession(userId, deviceId, undefined, {
      realm: 'admin',
      clientType: 'admin-web',
    })

    const socketA = fakeSocket(userId, { deviceId, sid: sessionId })
    installFakeSockets(appA, [socketA])

    await sessionA.revokeSession(userId, deviceId, sessionId)
    expect(socketA.disconnect).toHaveBeenCalledWith(true)

    // B 的总线已停：同事件不会跨实例送达，但 A 的本地撤销不受影响
    expect(busB.isUp()).toBe(false)

    // 恢复 B（后续用例 / teardown 语义一致）
    await busB.start()
    await vi.waitFor(() => expect(busB.isUp()).toBe(true), { timeout: 10_000 })
  })
})
