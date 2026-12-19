import type { ExecutionContext } from '@nestjs/common'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminExceptionUserLocked } from '@walnut-server/exceptions/business/auth'
import { ClientType } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardLock } from '../lock.guard'

/**
 * Lock guard 的 deviceId 判空。
 * 修复前：`lock.guard.ts:57` 写的是 `if (deviceId === null)`。
 * `getWalnutAdminCookie` 在 cookie 缺失时返回 **undefined**（不是 null），
 * 签名错的畸形值返回 **false**（cookie-parser@1.4.7 index.js:150）——
 * ⇒ 该分支**永不命中**，undefined/false 会被继续拼进
 * `APP:MURLOCK:LOCK_GUARD:<userId>:<undefined>` 和锁缓存键，所有无设备凭据的请求共用一个退化键空间去查锁。
 * 「旧写法会红」的判据：用例 1/2 断言 `checkIsLocked` 与 `runWithLock` **一次都没有被调用**。
 * 旧代码必调（带 undefined / false），这两条会立刻红。
 */

const COOKIE_DEVICE = `d1_${'c'.repeat(32)}`
const HEADER_DEVICE = `d1_${'b'.repeat(32)}`
const NATIVE_DEVICE = `d1_${'a'.repeat(32)}`

interface ILockMocks {
  checkIsLocked: ReturnType<typeof vi.fn>
  setDeviceLockCache: ReturnType<typeof vi.fn>
  getLockForGuard: ReturnType<typeof vi.fn>
  runWithLock: ReturnType<typeof vi.fn>
}

function createGuard(lockFree = false): { guard: WalnutAdminGuardLock; mocks: ILockMocks } {
  const mocks: ILockMocks = {
    checkIsLocked: vi.fn(async () => null),
    setDeviceLockCache: vi.fn(async () => undefined),
    getLockForGuard: vi.fn(async () => ({ isLocked: false, isCrossDevice: false })),
    runWithLock: vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
  }

  const guard = new WalnutAdminGuardLock(
    { getAllAndOverride: () => lockFree } as never,
    { getLockForGuard: mocks.getLockForGuard } as never,
    { checkIsLocked: mocks.checkIsLocked, setDeviceLockCache: mocks.setDeviceLockCache } as never,
    { runWithLock: mocks.runWithLock } as never,
  )

  return { guard, mocks }
}

function createContext(
  options: {
    deviceId?: unknown
    headers?: Record<string, unknown>
    user?: unknown
    auth?: unknown
  } = {},
): ExecutionContext {
  const signedCookies: Record<string, unknown> = {}

  if ('deviceId' in options) {
    signedCookies[WalnutAdminConstCookieKeys.DEVICE_ID] = options.deviceId
  }

  const request = {
    signedCookies,
    headers: options.headers ?? {},
    user: 'user' in options ? options.user : { userId: 'user-1' },
    ...(options.auth === undefined ? {} : { auth: options.auth }),
  }

  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
    getHandler: () => function lockGuardSpecHandler() {},
    getClass: () => class LockGuardSpecController {},
  } as unknown as ExecutionContext
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  )
}

describe('lock guard：deviceId 判空（isNil 语义，不再是 === null）', () => {
  it('cookie 缺失（undefined）⇒ 跳过锁定检查，且不拼退化缓存键（旧代码会带着 undefined 调进去）', async () => {
    const { guard, mocks } = createGuard()

    await expect(guard.canActivate(createContext())).resolves.toBe(true)

    // 旧写法 deviceId === null 恒 false ⇒ 这两处都会被调用（带 undefined）
    expect(mocks.checkIsLocked).not.toHaveBeenCalled()
    expect(mocks.runWithLock).not.toHaveBeenCalled()
  })

  it('畸形签名 cookie（cookie-parser 返回 false）⇒ 同样按「没有设备」跳过', async () => {
    const { guard, mocks } = createGuard()

    await expect(guard.canActivate(createContext({ deviceId: false }))).resolves.toBe(true)

    expect(mocks.checkIsLocked).not.toHaveBeenCalled()
    expect(mocks.runWithLock).not.toHaveBeenCalled()
  })

  it('空串 cookie ⇒ 按「没有设备」跳过', async () => {
    const { guard, mocks } = createGuard()

    await expect(guard.canActivate(createContext({ deviceId: '' }))).resolves.toBe(true)
    expect(mocks.checkIsLocked).not.toHaveBeenCalled()
  })

  it('有 deviceId 时正常查锁：缓存命中已锁 ⇒ 40114 UserLocked', async () => {
    const { guard, mocks } = createGuard()
    mocks.checkIsLocked.mockResolvedValue(true)

    const error = await caught(guard.canActivate(createContext({ deviceId: COOKIE_DEVICE })))

    expect(error).toBeInstanceOf(WalnutAdminExceptionUserLocked)
    expect(mocks.checkIsLocked).toHaveBeenCalledWith('user-1', COOKIE_DEVICE)
  })

  it('缓存命中未锁 ⇒ 放行，且不回源 DB', async () => {
    const { guard, mocks } = createGuard()
    mocks.checkIsLocked.mockResolvedValue(false)

    await expect(guard.canActivate(createContext({ deviceId: COOKIE_DEVICE }))).resolves.toBe(true)
    expect(mocks.getLockForGuard).not.toHaveBeenCalled()
  })

  it('缓存 miss ⇒ 锁内回源 DB，键里带真实 deviceId（不是 undefined）', async () => {
    const { guard, mocks } = createGuard()
    mocks.getLockForGuard.mockResolvedValue({ isLocked: true, isCrossDevice: true })

    const error = await caught(guard.canActivate(createContext({ deviceId: COOKIE_DEVICE })))

    expect(error).toBeInstanceOf(WalnutAdminExceptionUserLocked)
    expect(mocks.getLockForGuard).toHaveBeenCalledWith('user-1', COOKIE_DEVICE)
    expect(mocks.setDeviceLockCache).toHaveBeenCalledWith('user-1', COOKIE_DEVICE, true, true)
    expect(mocks.runWithLock.mock.calls[0]?.[0]).toContain(`user-1:${COOKIE_DEVICE}`)
    expect(mocks.runWithLock.mock.calls[0]?.[0]).not.toContain('undefined')
  })

  it('lockFree 端点 / 无 user 仍然直接放行（既有语义不变）', async () => {
    const free = createGuard(true)
    await expect(free.guard.canActivate(createContext({ deviceId: COOKIE_DEVICE }))).resolves.toBe(
      true,
    )
    expect(free.mocks.checkIsLocked).not.toHaveBeenCalled()

    const noUser = createGuard()
    await expect(
      noUser.guard.canActivate(createContext({ user: undefined, deviceId: COOKIE_DEVICE })),
    ).resolves.toBe(true)
    expect(noUser.mocks.checkIsLocked).not.toHaveBeenCalled()
  })
})

describe('lock guard：设备来源（浏览器只认签名 cookie / 原生端回落 x-device-id）', () => {
  it('浏览器（AT ct=admin-web）签名 cookie 解析设备，cookie 优先于裸 header', async () => {
    const { guard, mocks } = createGuard()
    mocks.checkIsLocked.mockResolvedValue(true)

    const error = await caught(
      guard.canActivate(
        createContext({
          deviceId: COOKIE_DEVICE,
          headers: { 'x-device-id': HEADER_DEVICE },
          user: { userId: 'user-1', ct: ClientType.ADMIN_WEB },
          auth: {},
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionUserLocked)
    expect(mocks.checkIsLocked).toHaveBeenCalledWith('user-1', COOKIE_DEVICE)
    expect(mocks.checkIsLocked).not.toHaveBeenCalledWith('user-1', HEADER_DEVICE)
  })

  it.each([ClientType.ADMIN_WEB, ClientType.ADMIN_DESKTOP] as const)(
    '浏览器（AT ct=%s）仅带裸 x-device-id header → header 被忽略，跳过锁定检查',
    async (clientType) => {
      const { guard, mocks } = createGuard()

      await expect(
        guard.canActivate(
          createContext({
            headers: { 'x-device-id': HEADER_DEVICE },
            user: { userId: 'user-1', ct: clientType },
            auth: {},
          }),
        ),
      ).resolves.toBe(true)

      expect(mocks.checkIsLocked).not.toHaveBeenCalled()
      expect(mocks.runWithLock).not.toHaveBeenCalled()
    },
  )

  it('浏览器 AT 不能用自报 x-client-type 把裸 header 降档成原生通道', async () => {
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(
        createContext({
          headers: { 'x-device-id': HEADER_DEVICE, 'x-client-type': ClientType.MINIAPP },
          user: { userId: 'user-1', ct: ClientType.ADMIN_WEB },
          auth: {},
        }),
      ),
    ).resolves.toBe(true)

    expect(mocks.checkIsLocked).not.toHaveBeenCalled()
  })

  it.each([ClientType.MINIAPP, ClientType.MOBILE_APP] as const)(
    '原生端（AT ct=%s）仅带 x-device-id header → 用 header 设备查锁（锁定 ⇒ 40118）',
    async (clientType) => {
      const { guard, mocks } = createGuard()
      mocks.checkIsLocked.mockResolvedValue(true)

      const error = await caught(
        guard.canActivate(
          createContext({
            headers: { 'x-device-id': NATIVE_DEVICE },
            user: { userId: 'user-1', ct: clientType },
            auth: {},
          }),
        ),
      )

      expect(error).toBeInstanceOf(WalnutAdminExceptionUserLocked)
      expect(mocks.checkIsLocked).toHaveBeenCalledWith('user-1', NATIVE_DEVICE)
    },
  )

  it('原生端 header 设备缓存 miss ⇒ 锁内回源 DB，键里带 header 设备 id', async () => {
    const { guard, mocks } = createGuard()
    mocks.getLockForGuard.mockResolvedValue({ isLocked: true, isCrossDevice: true })

    const error = await caught(
      guard.canActivate(
        createContext({
          headers: { 'x-device-id': NATIVE_DEVICE },
          user: { userId: 'user-1', ct: ClientType.MINIAPP },
          auth: {},
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionUserLocked)
    expect(mocks.getLockForGuard).toHaveBeenCalledWith('user-1', NATIVE_DEVICE)
    expect(mocks.setDeviceLockCache).toHaveBeenCalledWith('user-1', NATIVE_DEVICE, true, true)
    expect(mocks.runWithLock.mock.calls[0]?.[0]).toContain(`user-1:${NATIVE_DEVICE}`)
    expect(mocks.runWithLock.mock.calls[0]?.[0]).not.toContain('undefined')
  })

  it('原生端签名 cookie 优先于 header；签名错 cookie（false）归一后回落 header', async () => {
    const cookieFirst = createGuard()
    cookieFirst.mocks.checkIsLocked.mockResolvedValue(false)

    await expect(
      cookieFirst.guard.canActivate(
        createContext({
          deviceId: COOKIE_DEVICE,
          headers: { 'x-device-id': HEADER_DEVICE },
          user: { userId: 'user-1', ct: ClientType.MINIAPP },
          auth: {},
        }),
      ),
    ).resolves.toBe(true)
    expect(cookieFirst.mocks.checkIsLocked).toHaveBeenCalledWith('user-1', COOKIE_DEVICE)

    const badCookie = createGuard()
    badCookie.mocks.checkIsLocked.mockResolvedValue(true)

    const error = await caught(
      badCookie.guard.canActivate(
        createContext({
          deviceId: false,
          headers: { 'x-device-id': HEADER_DEVICE },
          user: { userId: 'user-1', ct: ClientType.MOBILE_APP },
          auth: {},
        }),
      ),
    )

    expect(error).toBeInstanceOf(WalnutAdminExceptionUserLocked)
    expect(badCookie.mocks.checkIsLocked).toHaveBeenCalledWith('user-1', HEADER_DEVICE)
  })

  it('原生端 header 但 request.auth 缺失 → fail-closed 跳过锁定检查', async () => {
    const { guard, mocks } = createGuard()

    await expect(
      guard.canActivate(
        createContext({
          headers: { 'x-device-id': NATIVE_DEVICE },
          user: { userId: 'user-1', ct: ClientType.MINIAPP },
        }),
      ),
    ).resolves.toBe(true)

    expect(mocks.checkIsLocked).not.toHaveBeenCalled()
  })

  it('原生端缺失/畸形设备（无 header / 空 header / 坏签名 cookie）→ 仍按既有语义跳过', async () => {
    for (const context of [
      createContext({ user: { userId: 'user-1', ct: ClientType.MINIAPP } }),
      createContext({
        headers: { 'x-device-id': '' },
        user: { userId: 'user-1', ct: ClientType.MINIAPP },
        auth: {},
      }),
      createContext({
        deviceId: false,
        user: { userId: 'user-1', ct: ClientType.MINIAPP },
      }),
    ]) {
      const { guard, mocks } = createGuard()

      await expect(guard.canActivate(context)).resolves.toBe(true)
      expect(mocks.checkIsLocked).not.toHaveBeenCalled()
      expect(mocks.runWithLock).not.toHaveBeenCalled()
    }
  })
})
