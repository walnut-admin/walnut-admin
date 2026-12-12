import type { ExecutionContext } from '@nestjs/common'
import type { OAuthStateService } from '@walnut-server/auth'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import { describe, expect, it, vi } from 'vitest'
import { OAuthGitHubGuard } from '../github.guard'

/**
 * OAuth callback 的端声明传递语义：
 * - 显式声明（header/body/query）才把 clientType 交给 `consumeState` 做一致性校验；
 * - 未声明（顶层跳转没有自定义 header）传 `undefined`，由签名 state 的绑定值决定 ——
 *   否则 admin-desktop 发起的授权会因回调默认 admin-web 而被 40099 误杀。
 */

const DEVICE_ID = `d1_${'a'.repeat(32)}`

function createContext(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function oauthGuardSpecHandler() {},
    getClass: () => class OAuthGuardSpecController {},
  } as unknown as ExecutionContext
}

function createGuard(consumeState: ReturnType<typeof vi.fn>) {
  return new OAuthGitHubGuard({ consumeState } as unknown as OAuthStateService)
}

function baseRequest(headers: Record<string, string> = {}) {
  const raw = headers['x-client-type']

  return {
    query: { code: 'code-1', state: 'signed-state' },
    headers,
    auth: {
      declaration: {
        clientType: raw ?? null,
        raw: raw ?? null,
        source: raw === undefined ? 'none' : 'header',
        valid: true,
        derivedRealm: raw === 'miniapp' ? 'app' : 'admin',
      },
    },
    signedCookies: { [WalnutAdminConstCookieKeys.DEVICE_ID]: DEVICE_ID },
  }
}

describe('oAuthGitHubGuard 端声明传递', () => {
  it('显式声明 admin-desktop → 第三方参数是 admin-desktop', async () => {
    const consumeState = vi.fn(async () => {
      throw new WalnutAdminExceptionRequestDataError('probe')
    })

    await expect(
      createGuard(consumeState).canActivate(
        createContext(baseRequest({ 'x-client-type': 'admin-desktop' })),
      ),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)

    expect(consumeState).toHaveBeenCalledWith('signed-state', DEVICE_ID, 'admin-desktop')
  })

  it('未声明端（顶层跳转无 header）→ 传 undefined，交给 state 绑定值', async () => {
    const consumeState = vi.fn(async () => {
      throw new WalnutAdminExceptionRequestDataError('probe')
    })

    await expect(
      createGuard(consumeState).canActivate(createContext(baseRequest())),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionRequestDataError)

    expect(consumeState).toHaveBeenCalledWith('signed-state', DEVICE_ID, undefined)
  })
})
