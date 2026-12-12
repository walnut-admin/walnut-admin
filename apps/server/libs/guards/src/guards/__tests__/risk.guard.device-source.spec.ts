import type { ExecutionContext } from '@nestjs/common'
import type { SecurityRiskRateService } from '@walnut-server/security/risk/modules/rate.service'
import type { SecurityRiskService } from '@walnut-server/security/risk/risk.service'
import { AuthPolicyService } from '@walnut-server/auth/modules/admission/auth-policy.service'
import {
  createAuthContext,
  setAuthContextDevice,
} from '@walnut-server/auth/modules/context/auth-context.writer'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutAdminExceptionRiskUnavailable } from '@walnut-server/exceptions/base/406'
import { describe, expect, it, vi } from 'vitest'
import { WalnutAdminGuardRisk } from '../risk.guard'

/**
 * K3 · RiskGuard 设备来源：
 * - `policy` 模式优先 `context.device`（DeviceGuard 验证事实），没有时回落 header；
 * - `legacy` 模式只读 DEVICE_ID cookie（零行为变化）；
 * - header 设备只作为评分输入；fail-close 且无设备仍 40667。
 */

const CTX_DEVICE = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const HEADER_DEVICE = 'd1_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

function policyWith(mode: 'legacy' | 'policy'): AuthPolicyService {
  return new AuthPolicyService(
    {
      get: (key: string) =>
        key === 'auth.admission.obligations'
          ? mode
          : key === 'auth.admission.mode'
            ? 'observe'
            : undefined,
    } as never,
    undefined,
  )
}

function createGuard(options: {
  mode: 'legacy' | 'policy'
  evaluate: ReturnType<typeof vi.fn>
}): WalnutAdminGuardRisk {
  const riskService = {
    evaluateComprehensivePreAuth: options.evaluate,
    evaluateComprehensivePostAuth: options.evaluate,
  } as unknown as SecurityRiskService

  const rateService = {
    collectPreAuth: async () => {},
    collectPostAuth: async () => {},
  } as unknown as SecurityRiskRateService

  return new WalnutAdminGuardRisk(riskService, rateService, policyWith(options.mode))
}

function createContext(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext
}

const RISK_RESULT = {
  overallScore: 1,
  overallLevel: 'LOW',
  preAuth: {
    score: 1,
    level: 'LOW',
    ip: { score: 1, level: 'LOW', factors: [] },
    device: { score: 1, level: 'LOW', factors: [] },
    failedLogin: { score: 0, level: 'LOW', factors: [] },
    location: { score: 0, level: 'LOW', factors: [] },
    rate: { score: 0, level: 'LOW', factors: [] },
  },
  allFactors: [],
  recommendation: { shouldChallenge: false, shouldLog: false, reason: 'ok' },
  evaluatedAt: Date.now(),
}

describe('risk guard · K3 设备来源（policy / legacy）', () => {
  it('policy：context.device（已验证）优先于 header / cookie', async () => {
    const auth = createAuthContext({
      requestId: 'risk-k3',
      method: 'GET',
      path: '/auth/permissions',
    })
    setAuthContextDevice(auth, {
      deviceId: CTX_DEVICE,
      source: 'cookie',
      verified: true,
      state: 'active',
    })

    const evaluate = vi.fn(async () => RISK_RESULT)
    const guard = createGuard({ mode: 'policy', evaluate })
    const request = {
      method: 'GET',
      path: '/v1/auth/permissions',
      realIp: '203.0.113.9',
      body: {},
      headers: { 'x-device-id': HEADER_DEVICE },
      signedCookies: {},
      auth,
    }

    await expect(guard.canActivate(createContext(request))).resolves.toBe(true)
    expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({ deviceId: CTX_DEVICE }))
  })

  it('policy：无 context.device 时 header 设备仅作评分输入', async () => {
    const evaluate = vi.fn(async () => RISK_RESULT)
    const guard = createGuard({ mode: 'policy', evaluate })
    const request = {
      method: 'GET',
      path: '/v1/auth/permissions',
      realIp: '203.0.113.9',
      body: {},
      headers: { 'x-device-id': HEADER_DEVICE },
      signedCookies: {},
      auth: createAuthContext({ requestId: 'risk-k3', method: 'GET', path: '/auth/permissions' }),
    }

    await expect(guard.canActivate(createContext(request))).resolves.toBe(true)
    expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({ deviceId: HEADER_DEVICE }))
  })

  it('legacy：只读 DEVICE_ID cookie（header 不参与）—— 无 cookie 即「无设备」', async () => {
    const evaluate = vi.fn(async () => RISK_RESULT)
    const guard = createGuard({ mode: 'legacy', evaluate })
    const request = {
      method: 'GET',
      path: '/v1/auth/permissions',
      realIp: '203.0.113.9',
      body: {},
      headers: { 'x-device-id': HEADER_DEVICE },
      signedCookies: {},
      auth: createAuthContext({ requestId: 'risk-k3', method: 'GET', path: '/auth/permissions' }),
    }

    await expect(guard.canActivate(createContext(request))).resolves.toBe(true)
    expect(evaluate).not.toHaveBeenCalled()
    expect(request).toMatchObject({ riskDegraded: 'no-device-id' })
  })

  it('legacy + cookie 设备 → 旧路径照常评估', async () => {
    const evaluate = vi.fn(async () => RISK_RESULT)
    const guard = createGuard({ mode: 'legacy', evaluate })
    const request = {
      method: 'GET',
      path: '/v1/auth/permissions',
      realIp: '203.0.113.9',
      body: {},
      headers: {},
      signedCookies: { [WalnutAdminConstCookieKeys.DEVICE_ID]: 'legacy-device' },
    }

    await expect(guard.canActivate(createContext(request))).resolves.toBe(true)
    expect(evaluate).toHaveBeenCalledWith(expect.objectContaining({ deviceId: 'legacy-device' }))
  })

  it('policy + fail-close 端点无任何设备 → 仍 40667', async () => {
    const evaluate = vi.fn(async () => RISK_RESULT)
    const guard = createGuard({ mode: 'policy', evaluate })
    const request = {
      method: 'POST',
      path: '/v1/auth/refresh',
      realIp: '203.0.113.9',
      body: {},
      headers: {},
      signedCookies: {},
      auth: createAuthContext({ requestId: 'risk-k3', method: 'POST', path: '/auth/refresh' }),
    }

    await expect(guard.canActivate(createContext(request))).rejects.toBeInstanceOf(
      WalnutAdminExceptionRiskUnavailable,
    )
    expect(evaluate).not.toHaveBeenCalled()
  })
})
