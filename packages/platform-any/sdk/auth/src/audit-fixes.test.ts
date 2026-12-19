import type { AuthSessionRecord, SessionPersistencePort } from './index'
import { describe, expect, it, vi } from 'vitest'
import { createFakePersistence, deferred, makeJwt } from './__tests__/fakes'
import {
  AuthSessionError,
  createAuthClient,
  createSignMaterialCoordinator,
  isSafeCredentialString,
} from './index'

/**
 * auth-sdk 审计修复回归（A1/A2/A3/A4/A6/A8/A9/A10）。
 * 每个用例覆盖审计脚本中“预期失败”的对抗场景，现固定为通过回归；
 * A7（跨实例 Web Lock 去重）是已知未修限制，见报告，不在本文件断言。
 */
const NOW = 1_700_000_000_000
const CLIENT = 'miniapp'

function freshAt(overrides: Record<string, unknown> = {}): string {
  return makeJwt({
    ct: CLIENT,
    userName: 'tester',
    realm: 'app',
    userId: 'u1',
    sid: 'sid-1',
    exp: Math.floor((NOW + 600_000) / 1000),
    ...overrides,
  })
}

const OLD: AuthSessionRecord = {
  accessToken: freshAt({ userName: 'old-user', sid: 'sid-old' }),
  refreshToken: 'rt-old',
  sessionKey: 'sk-old',
  userName: 'old-user',
}

function makeClient(
  persistence: SessionPersistencePort,
  transport: {
    issueRefresh: (input: { refreshToken: string }) => Promise<Record<string, unknown>>
  },
  policy: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) {
  return createAuthClient({
    clientType: CLIENT,
    persistence,
    refreshTransport: transport as never,
    clock: { now: () => NOW },
    policy: policy as never,
    ...extra,
  })
}

function rotateError() {
  return Object.assign(new Error('rotate race'), {
    code: 40102,
    meta: { revokeReason: 'rotate' },
  })
}

describe('a1 · 旧刷新在异步 writeSession 窗口内遇到新登录', () => {
  it('不发布旧刷新的 version / 事件，新登录最终生效', async () => {
    const writeEntered = deferred<void>()
    const releaseWrite = deferred<void>()
    let writes = 0
    const persistence = createFakePersistence(OLD)
    const originalWrite = persistence.port.writeSession
    persistence.port.writeSession = async (record) => {
      writes += 1
      if (writes === 1) {
        writeEntered.resolve()
        await releaseWrite.promise
      }
      await originalWrite(record)
    }
    const client = makeClient(persistence.port, {
      issueRefresh: async () => ({
        accessToken: freshAt({ userName: 'old-refreshed', sid: 'sid-old' }),
        refreshToken: 'rt-refreshed-old-session',
      }),
    })
    const events: string[] = []
    client.subscribe((event) => events.push(event.type))

    const refreshing = client.refresh()
    await writeEntered.promise

    const loginToken = freshAt({ userName: 'new-login', sid: 'sid-new' })
    const login = client.commitAuthResponse(
      { accessToken: loginToken, refreshToken: 'rt-new-login', sessionKey: 'sk-new' },
      { mode: 'login' },
    )

    releaseWrite.resolve()
    const [, loginSnapshot] = await Promise.all([refreshing, login])

    expect(persistence.record?.accessToken).toBe(loginToken)
    expect(persistence.record?.refreshToken).toBe('rt-new-login')
    expect(client.getSnapshot().session?.userName).toBe('new-login')
    expect(loginSnapshot.version).toBe(1)
    expect(events.filter((type) => type === 'session:refreshed')).toHaveLength(0)
    expect(events.filter((type) => type === 'session:login')).toHaveLength(1)
  })
})

describe('a2 · clearSession 异步窗口内新登录入队', () => {
  it('clear 先完成、login 后完成并最终生效，不 emit 在新登录之后的 cleared', async () => {
    let record: AuthSessionRecord | null = { ...OLD }
    let clearCalls = 0
    const firstClearEntered = deferred<void>()
    const releaseFirstClear = deferred<void>()
    const persistence: SessionPersistencePort = {
      readSession: () => record,
      async writeSession(next) {
        record = { ...next }
      },
      async clearSession() {
        clearCalls += 1
        if (clearCalls === 1) {
          firstClearEntered.resolve()
          await releaseFirstClear.promise
          record = null
          return
        }
        record = null
      },
      async flush() {},
      getDeviceId: () => 'device-1',
      isDegraded: () => false,
    }
    const client = makeClient(persistence, {
      issueRefresh: async () => ({ accessToken: freshAt(), refreshToken: 'rt-next' }),
    })
    const events: string[] = []
    client.subscribe((event) => events.push(event.type))

    const clearing = client.clearSession('logout')
    await firstClearEntered.promise

    const loginToken = freshAt({ userName: 'new-login', sid: 'sid-new' })
    const login = client.commitAuthResponse(
      { accessToken: loginToken, refreshToken: 'rt-new-login', sessionKey: 'sk-new' },
      { mode: 'login' },
    )

    releaseFirstClear.resolve()
    await Promise.all([clearing, login])

    expect(record?.accessToken).toBe(loginToken)
    expect(record?.refreshToken).toBe('rt-new-login')
    expect(events.filter((type) => type === 'session:cleared')).toHaveLength(1)
    expect(events.filter((type) => type === 'session:login')).toHaveLength(1)
    expect(events.indexOf('session:cleared')).toBeLessThan(events.indexOf('session:login'))
  })
})

describe('a3 · 40102-rotate 宽限等待期间重新登录', () => {
  it('不再发起第二次 refresh', async () => {
    let calls = 0
    const firstCalled = deferred<void>()
    const persistence = createFakePersistence(OLD)
    const client = makeClient(
      persistence.port,
      {
        issueRefresh: async () => {
          calls += 1
          if (calls === 1) {
            firstCalled.resolve()
            throw rotateError()
          }
          return { accessToken: freshAt({ userName: 'refreshed' }), refreshToken: 'rt-refreshed' }
        },
      },
      { retryRotateRace: true, rotateRetryDelayMs: 30 },
      {
        // 40102-rotate 判定已上移业务层（`@walnut/request/code-policy`）；单测显式注入匹配器。
        isRotateRaceError: (error: unknown) => (error as { code?: number }).code === 40102,
      },
    )

    const refreshing = client.refresh()
    await firstCalled.promise
    const loginToken = freshAt({ userName: 'new-login', sid: 'sid-new' })
    await client.commitAuthResponse(
      { accessToken: loginToken, refreshToken: 'rt-new-login', sessionKey: 'sk-new' },
      { mode: 'login' },
    )
    await refreshing

    expect(calls).toBe(1)
    expect(persistence.record?.accessToken).toBe(loginToken)
  })
})

describe('a4 · afterCommit 失败不进入刷新失败分类 / rotate 重试', () => {
  it('a4a: 抛 rotate 形状错误 → 只 1 次 refresh、错误外抛、classifier 不调用', async () => {
    let calls = 0
    const classifier = vi.fn(() => null)
    const persistence = createFakePersistence(OLD)
    const client = makeClient(
      persistence.port,
      {
        issueRefresh: async () => {
          calls += 1
          return { accessToken: freshAt({ userName: 'refreshed' }), refreshToken: 'rt-refreshed' }
        },
      },
      { retryRotateRace: true, rotateRetryDelayMs: 0, classifyRefreshFailure: classifier },
    )
    const hookError = rotateError()
    await expect(
      client.refresh({
        afterCommit: async () => {
          throw hookError
        },
      }),
    ).rejects.toBe(hookError)

    expect(calls).toBe(1)
    expect(classifier).not.toHaveBeenCalled()
    expect(persistence.record?.refreshToken).toBe('rt-refreshed')
    expect(client.getSnapshot().version).toBe(1)
  })

  it('a4b: 抛普通错误 → classifier 不调用、错误外抛', async () => {
    const classifier = vi.fn(() => null)
    const persistence = createFakePersistence(OLD)
    const client = makeClient(
      persistence.port,
      { issueRefresh: async () => ({ accessToken: freshAt(), refreshToken: 'rt-refreshed' }) },
      { retryRotateRace: true, classifyRefreshFailure: classifier },
    )
    const hookError = new Error('AppCoreFn1 failed')
    await expect(
      client.refresh({
        afterCommit: async () => {
          throw hookError
        },
      }),
    ).rejects.toBe(hookError)

    expect(classifier).not.toHaveBeenCalled()
    expect(persistence.record?.refreshToken).toBe('rt-refreshed')
  })
})

describe('a6 · signMaterial invalidate / ensure 竞态', () => {
  it('invalidate 的异步 clear 未完成时 ensure 等待 clear 后再签发，新成果不被迟到 clear 清掉', async () => {
    interface Material {
      signKey: string
      signKeyId: string
      expiresAt: number
    }
    let material: Material | null = null
    const clearEntered = deferred<void>()
    const releaseClear = deferred<void>()
    const provider = {
      read: () => material,
      issue: async (): Promise<Material> => ({
        signKey: 'new-key',
        signKeyId: 'new-kid',
        expiresAt: NOW + 100_000,
      }),
      persist: async (next: Material) => {
        material = next
      },
      clear: async () => {
        clearEntered.resolve()
        await releaseClear.promise
        material = null
      },
    }
    const coordinator = createSignMaterialCoordinator({
      provider,
      clock: { now: () => NOW },
      skewMs: 60_000,
    })

    const invalidating = coordinator.invalidate()
    await clearEntered.promise

    // invalidate 的 clear 仍在途；ensure 必须等待它完成再签发，而不是并发读到旧材料 / 被迟到 clear 抹掉。
    const ensuring = coordinator.ensure()
    releaseClear.resolve()
    await invalidating
    const ensured = await ensuring

    expect(ensured.signKey).toBe('new-key')
    expect(coordinator.read()?.signKey).toBe('new-key')
  })
})

describe('a8 · 并发 login commit', () => {
  it('按调用顺序落盘，后发起者最终生效，不被先发起者覆盖', async () => {
    const firstWriteEntered = deferred<void>()
    const releaseFirstWrite = deferred<void>()
    let writes = 0
    const persistence = createFakePersistence(OLD)
    const originalWrite = persistence.port.writeSession
    persistence.port.writeSession = async (record) => {
      writes += 1
      if (writes === 1) {
        firstWriteEntered.resolve()
        await releaseFirstWrite.promise
      }
      await originalWrite(record)
    }
    const client = makeClient(persistence.port, {
      issueRefresh: async () => ({ accessToken: freshAt(), refreshToken: 'rt' }),
    })
    const events: Array<{ type: string; version?: number }> = []
    client.subscribe((event) =>
      events.push({ type: event.type, ...('version' in event ? { version: event.version } : {}) }),
    )

    const tokenA = freshAt({ userName: 'account-a', sid: 'sid-a' })
    const tokenB = freshAt({ userName: 'account-b', sid: 'sid-b' })
    const loginA = client.commitAuthResponse(
      { accessToken: tokenA, refreshToken: 'rt-a', sessionKey: 'sk-a' },
      { mode: 'login' },
    )
    await firstWriteEntered.promise
    const loginB = client.commitAuthResponse(
      { accessToken: tokenB, refreshToken: 'rt-b', sessionKey: 'sk-b' },
      { mode: 'login' },
    )
    releaseFirstWrite.resolve()
    await Promise.all([loginA, loginB])

    expect(persistence.record?.accessToken).toBe(tokenB)
    expect(client.getSnapshot().session?.userName).toBe('account-b')
    expect(events.map((event) => event.version)).toEqual([1, 2])
  })
})

describe('a9 · clientType expected/allowed 不被 commit 调用方单次覆盖', () => {
  it('mobile-app 客户端传 clientType=admin-web 仍被 CLIENT_MISMATCH 拒绝', async () => {
    const persistence = createFakePersistence(null)
    const client = makeClient(persistence.port, {
      issueRefresh: async () => ({ accessToken: freshAt(), refreshToken: 'rt' }),
    })
    const adminToken = makeJwt({
      ct: 'admin-web',
      userName: 'admin',
      realm: 'admin',
      exp: Math.floor((NOW + 600_000) / 1000),
    })

    await expect(
      client.commitAuthResponse({ accessToken: adminToken }, { mode: 'login' }),
    ).rejects.toMatchObject({ code: 'CLIENT_MISMATCH' })
    await expect(
      client.commitAuthResponse(
        { accessToken: adminToken, refreshToken: 'rt-admin' },
        { mode: 'login', clientType: 'admin-web' },
      ),
    ).rejects.toMatchObject({ code: 'CLIENT_MISMATCH' })
    expect(persistence.record).toBeNull()
  })
})

describe('a10 · 凭据字符串防线进入 merge 校验', () => {
  it('crlf / 超长 accessToken 被 AuthSessionError 拒绝；正常凭据通过', async () => {
    expect(isSafeCredentialString('bad\nvalue', 1024)).toBe(false)
    const persistence = createFakePersistence(null)
    const client = makeClient(persistence.port, {
      issueRefresh: async () => ({ accessToken: freshAt(), refreshToken: 'rt' }),
    })

    await expect(
      client.commitAuthResponse(
        { accessToken: 'bad\r\nX-Injected: 1', refreshToken: 'rt' },
        { mode: 'login' },
      ),
    ).rejects.toBeInstanceOf(AuthSessionError)
    await expect(
      client.commitAuthResponse(
        { accessToken: 'a'.repeat(64 * 1024 + 1), refreshToken: 'rt' },
        { mode: 'login' },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_TOKEN_PAYLOAD' })
    expect(persistence.record).toBeNull()

    const ok = await client.commitAuthResponse(
      { accessToken: freshAt(), refreshToken: 'rt', sessionKey: 'sk' },
      { mode: 'login' },
    )
    expect(ok.status).toBe('authenticated')
  })
})
