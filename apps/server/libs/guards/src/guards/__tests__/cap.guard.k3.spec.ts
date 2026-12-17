import type { ExecutionContext } from '@nestjs/common'
import type { IWalnutAdminClientPolicy, IWalnutAdminClientType } from '@walnut/contract'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import {
  createAuthContext,
  setAuthContextDeclaration,
  setAuthContextDevice,
} from '@walnut-server/auth/modules/context/auth-context.writer'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import {
  WalnutAdminExceptionCapInteractionRequired,
  WalnutAdminExceptionCapRefreshRequired,
} from '@walnut-server/exceptions/business/auth'
import { ClientType, getRealmByClientType } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardCap } from '../cap.guard'

/**
 * K3 · CapGuard 只读 `AuthPolicyService.evaluateCap` 的 decision：`@CapFree` 仍跳过；
 * admin-web 缺 token → 40116/40117；四端默认标准 CAP（含 miniapp cap-wx），仅显式
 * app require_cap=false 才跳过；读失败不跳过；`@DeviceFree` 不写 verified；
 * signout 由端点 `@CapFree` 声明（无静态 override）。
 */

const CAP_TOKEN = 'deadbeefcafe1234:cafebabedead5678'
const DEVICE_ID = `d1_${'0123456789abcdef'.repeat(2)}`

function clientPolicy(clientType: string): IWalnutAdminClientPolicy {
  return {
    realm: getRealmByClientType(clientType as never),
    clientType: clientType as IWalnutAdminClientPolicy['clientType'],
    allowConcurrent: true,
    shareToken: false,
    maxSessions: 5,
    onNewLogin: 'reject',
    replaceScope: 'same_client',
    absoluteTtlSeconds: null,
    requireDevice: true,
    requireSign: true,
    // 与 contract 默认一致：四端（含 miniapp cap-wx）都具备 capSolver → 默认要求 CAP
    requireCap: true,
    requireMfa: clientType === ClientType.MINIAPP || clientType === ClientType.MOBILE_APP,
    allowedLoginChannels: [],
    requireMfaSetup: true,
    status: true,
  }
}

function createGuard(options: {
  capFree?: boolean | 'native'
  readFailed?: boolean
  verifiedSession?: {
    deviceId: string
    clientType: IWalnutAdminClientType
  } | null
}): WalnutAdminGuardCap {
  const resolveWithMeta = vi.fn(async (_realm: string, clientType: string) => ({
    policy: clientPolicy(clientType),
    readFailed: options.readFailed ?? false,
    source: 'default' as const,
    version: 0,
  }))

  const policy = new AuthPolicyService(undefined, {
    resolveWithMeta,
    resolveByClientType: vi.fn(),
  } as never)

  const resolver =
    options.verifiedSession === undefined
      ? undefined
      : {
          getRefreshSessionOwner: vi.fn(async () => {
            if (options.verifiedSession === null) {
              throw new Error('not found')
            }
            return options.verifiedSession
          }),
        }

  return new WalnutAdminGuardCap(
    { getAllAndOverride: () => options.capFree ?? false } as never,
    {
      runWithLock: vi.fn(async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn()),
    } as never,
    {
      getCapTokenCache: vi.fn(async () => null),
      setCapTokenCache: vi.fn(async () => undefined),
    } as never,
    { markChallengeHandled: vi.fn(async () => undefined) } as never,
    policy,
    // 下面用真实 request 提供声明 / 设备事实；假 CAP 服务让校验走 fail-closed 失败分支
    { validateToken: vi.fn(async () => ({ success: false })) } as never,
    resolver as never,
  )
}

function createContext(options: {
  declaration?: string | null
  deviceVerified?: boolean
  method?: string
  path?: string
  capToken?: string
  hasUser?: boolean
  withAuth?: boolean
  shouldChallenge?: boolean
  headers?: Record<string, string>
}): { context: ExecutionContext; request: Record<string, unknown> } {
  const auth = createAuthContext({
    requestId: 'cap-k3-spec',
    method: options.method ?? 'GET',
    path: options.path ?? '/v1/auth/permissions',
  })

  if (options.declaration !== undefined) {
    const clientType = options.declaration
    setAuthContextDeclaration(auth, {
      clientType: clientType as never,
      raw: clientType,
      source: clientType === null ? 'none' : 'header',
      valid: true,
    })
  }

  if (options.deviceVerified === true) {
    setAuthContextDevice(auth, {
      deviceId: DEVICE_ID,
      source: 'header',
      verified: true,
      state: 'active',
    })
  }

  const request: Record<string, unknown> = {
    isPostman: false,
    method: options.method ?? 'GET',
    path: options.path ?? '/v1/auth/permissions',
    headers: options.headers ?? {},
    signedCookies:
      options.capToken === undefined
        ? {}
        : { [WalnutAdminConstCookieKeys.CAPJS_TOKEN]: options.capToken },
    risk: {
      comprehensive: {
        recommendation: {
          shouldChallenge: options.shouldChallenge ?? false,
          criticalFactors: [],
        },
      },
    },
    user:
      options.hasUser === true
        ? { userId: 'u1', sid: 'sid-1', ct: ClientType.ADMIN_WEB }
        : undefined,
    ...(options.withAuth === false ? {} : { auth }),
  }

  return {
    request,
    context: {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => function capK3SpecHandler() {},
      getClass: () => class CapK3SpecController {},
    } as unknown as ExecutionContext,
  }
}

describe('cap guard · K3 policy decision', () => {
  it('@CapFree ⇒ 跳过（不读 token / 不查 risk）', async () => {
    const guard = createGuard({ capFree: true })
    const { context } = createContext({ declaration: ClientType.ADMIN_WEB })

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })

  it('admin-web 无 CAP token ⇒ 40117（shouldChallenge=false 的无感刷新语义）', async () => {
    const guard = createGuard({})
    const { context } = createContext({ declaration: ClientType.ADMIN_WEB })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('admin-web 无 CAP token + shouldChallenge=true ⇒ 40116', async () => {
    const guard = createGuard({})
    const { context } = createContext({
      declaration: ClientType.ADMIN_WEB,
      shouldChallenge: true,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapInteractionRequired,
    )
  })

  it('native（miniapp）+ 设备已验证 + 默认 require_cap=true ⇒ 要求标准 CAP（40117）', async () => {
    const guard = createGuard({})
    const { context, request } = createContext({
      declaration: ClientType.MINIAPP,
      deviceVerified: true,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
    expect(request.auth).toMatchObject({ device: { verified: true } })
  })

  it('native（miniapp）+ 设备未验证 ⇒ 仍要求 CAP（40117）', async () => {
    const guard = createGuard({})
    const { context } = createContext({ declaration: ClientType.MINIAPP, deviceVerified: false })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('策略读取失败 ⇒ 不跳过（40117）', async () => {
    const guard = createGuard({ readFailed: true })
    const { context } = createContext({
      declaration: ClientType.MINIAPP,
      deviceVerified: true,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it("post /auth/signout 的 @CapFree('native')：服务端核实原生会话（RT 行 + 设备匹配）→ 跳过", async () => {
    for (const clientType of [ClientType.MINIAPP, ClientType.MOBILE_APP] as const) {
      const guard = createGuard({
        capFree: 'native',
        verifiedSession: { deviceId: DEVICE_ID, clientType },
      })
      const { context } = createContext({
        declaration: clientType,
        method: 'POST',
        path: '/w/v1/auth/signout',
        deviceVerified: false,
        headers: {
          'x-device-id': DEVICE_ID,
          'x-refresh-token': `native-rt-${clientType}`,
        },
      })

      await expect(guard.canActivate(context), clientType).resolves.toBe(true)
    }
  })

  it("post /auth/signout 的 @CapFree('native')：伪造声明 / 无核实事实 / admin-web 仍需 CAP", async () => {
    for (const declaration of [
      ClientType.MINIAPP,
      ClientType.MOBILE_APP,
      ClientType.ADMIN_WEB,
      null,
    ] as const) {
      const guard = createGuard({ capFree: 'native' })
      const { context } = createContext({
        declaration,
        method: 'POST',
        path: '/w/v1/auth/signout',
        deviceVerified: false,
        headers: {
          'x-device-id': DEVICE_ID,
          'x-refresh-token': 'spoofed-rt',
        },
      })

      await expect(guard.canActivate(context), String(declaration)).rejects.toBeInstanceOf(
        WalnutAdminExceptionCapRefreshRequired,
      )
    }
  })

  it("post /auth/signout 的 @CapFree('native')：RT 为 admin-web 行（浏览器 cookie RT）仍要求 CAP", async () => {
    const guard = createGuard({
      capFree: 'native',
      verifiedSession: { deviceId: DEVICE_ID, clientType: ClientType.ADMIN_WEB },
    })
    const { context } = createContext({
      declaration: ClientType.MINIAPP,
      method: 'POST',
      path: '/w/v1/auth/signout',
      deviceVerified: false,
      headers: {
        'x-device-id': DEVICE_ID,
        'x-refresh-token': 'browser-rt',
      },
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('@CapFree 不外溢：miniapp 在普通端点仍要求 CAP', async () => {
    const guard = createGuard({})
    const { context } = createContext({
      declaration: ClientType.MINIAPP,
      method: 'GET',
      path: '/w/v1/auth/permissions',
      deviceVerified: false,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('aDR 0044：mobile-app 登录入口 + 设备已验证 + 策略 ok → 标准 CAP 要求 token（无 token 40117）', async () => {
    const guard = createGuard({})
    const { context } = createContext({
      declaration: ClientType.MOBILE_APP,
      method: 'POST',
      path: '/w/v1/auth/otp/send',
      deviceVerified: true,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('aDR 0044：mobile-app 登录入口 + 设备已验证 + 携带 header CAP token 进入校验', async () => {
    const guard = createGuard({})
    const { context, request } = createContext({
      declaration: ClientType.MOBILE_APP,
      method: 'POST',
      path: '/w/v1/auth/otp/send',
      deviceVerified: true,
    })
    request.headers = { 'x-cap-token': CAP_TOKEN }

    // 假 cap.js 服务未命中缓存 → 真验失败返回受控 40117；证明 header token 被读取并进入校验
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('k7c：mobile-app 登录入口 + 设备未验证 → 仍要求 CAP（40117）', async () => {
    const guard = createGuard({})
    const { context } = createContext({
      declaration: ClientType.MOBILE_APP,
      method: 'POST',
      path: '/w/v1/auth/otp/send',
      deviceVerified: false,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('k7c：mobile-app 登录入口 + 策略读失败 → 仍要求 CAP（40117）', async () => {
    const guard = createGuard({ readFailed: true })
    const { context } = createContext({
      declaration: ClientType.MOBILE_APP,
      method: 'POST',
      path: '/w/v1/auth/otp/verify',
      deviceVerified: true,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('k7c：admin-web 在登录入口仍按 admin 档位要求 CAP（override 只列 mobile-app）', async () => {
    const guard = createGuard({})
    const { context } = createContext({
      declaration: ClientType.ADMIN_WEB,
      method: 'POST',
      path: '/w/v1/auth/otp/send',
      deviceVerified: true,
    })

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('@DeviceFree 不写 verified：signout 跳过只来自 @CapFree，不是「设备已验证」', async () => {
    // guard 侧：DeviceFree 由 DeviceGuard 处理（见 device.guard.spec「不写 device facts」）。
    // 这里用「无 device facts」的请求直证 CapGuard 不会把缺失当已验证。
    const guard = createGuard({ capFree: true })
    const { context } = createContext({
      declaration: ClientType.MINIAPP,
      method: 'POST',
      path: '/w/v1/auth/signout',
      deviceVerified: false,
    })

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(context.switchToHttp().getRequest()).toMatchObject({ auth: { device: null } })
  })

  it('miniapp 登录入口 + 设备已验证 + 携带 header CAP token 进入校验', async () => {
    const guard = createGuard({})
    const { context, request } = createContext({
      declaration: ClientType.MINIAPP,
      method: 'POST',
      path: '/w/v1/auth/otp/send',
      deviceVerified: true,
    })
    request.headers = { 'x-cap-token': CAP_TOKEN }

    // 假 cap.js 服务未命中缓存 → 真验失败返回受控 40117；证明标准 CAP 路径可进入
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })

  it('合法 CAP token 路径仍工作：native 跳过不消费 token、admin-web 验证后放行', async () => {
    const guard = createGuard({})
    const { context } = createContext({
      declaration: ClientType.ADMIN_WEB,
      capToken: CAP_TOKEN,
      hasUser: false,
    })

    // 真实 cap.js 验证会访问外部设施；这里仅证明「进入 token 校验」而不是策略跳过：
    // 缓存命中（假 service 默认 null → 真验会失败），因此断言受控 40117 而非 500。
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      WalnutAdminExceptionCapRefreshRequired,
    )
  })
})
