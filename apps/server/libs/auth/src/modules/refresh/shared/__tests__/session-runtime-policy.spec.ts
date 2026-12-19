import type { IPolicyRuntimeResolver } from '@walnut-server/const/app/policy-runtime'
import { describe, expect, it, vi } from 'vitest'
import { AuthRefreshSharedService } from '../refresh.shared.service'

/**
 * auth.session.runtime 消费语义（reuseGraceSeconds）：
 * observe 候选不生效（回退代码默认 10s）；enforce 应用候选；失败回落默认。
 * 这里直接验证消费接缝解析方法（刷新链的 40124 判定读取它）。
 */

function createService(runtime?: IPolicyRuntimeResolver) {
  const clientPolicyService = { getReuseGraceSeconds: () => 10 }
  const service = new AuthRefreshSharedService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    clientPolicyService as never,
    { emit: () => undefined } as never,
    {} as never,
    undefined,
    runtime,
  )
  return service
}

function fakeRuntime(mode: 'enforce' | 'observe', value: unknown) {
  const resolveRuntimePolicy = vi.fn(async (_key: string, options: { baseline: unknown }) => ({
    key: 'auth.session.runtime',
    value: mode === 'enforce' ? value : options.baseline,
    candidate: value,
    mode,
    configuredMode: mode,
    expired: false,
    source: 'policy-center',
    version: 1,
    readFailed: false,
    decision: mode === 'enforce' ? 'applied' : 'would_apply',
    reason: mode === 'enforce' ? 'enforce_applied' : 'observe_would_apply',
    changed: true,
    note: null,
  }))
  return { resolveRuntimePolicy } as unknown as IPolicyRuntimeResolver & {
    resolveRuntimePolicy: typeof resolveRuntimePolicy
  }
}

// 构造参数中的 authPolicyService 参数省略 stub 会导致方法缺失，但这里只测解析方法
// （resolveReuseGraceSeconds 不触达其它依赖）。
async function callResolve(service: AuthRefreshSharedService) {
  return (
    service as unknown as { resolveReuseGraceSeconds: () => Promise<number> }
  ).resolveReuseGraceSeconds()
}

describe('auth.session.runtime · reuseGraceSeconds 消费', () => {
  it('enforce：应用策略候选值', async () => {
    const runtime = fakeRuntime('enforce', { reuseGraceSeconds: 45, deviceTrustDays: 30 })
    const service = createService(runtime)
    await expect(callResolve(service)).resolves.toBe(45)
    expect(runtime.resolveRuntimePolicy).toHaveBeenCalledWith(
      'auth.session.runtime',
      expect.objectContaining({
        baseline: { reuseGraceSeconds: 10, deviceTrustDays: 30 },
      }),
    )
  })

  it('observe：候选值不生效，仍使用代码默认 10s', async () => {
    const runtime = fakeRuntime('observe', { reuseGraceSeconds: 120, deviceTrustDays: 90 })
    const service = createService(runtime)
    await expect(callResolve(service)).resolves.toBe(10)
  })

  it('未注入运行时：回退 client-policy 默认 10s', async () => {
    const service = createService()
    await expect(callResolve(service)).resolves.toBe(10)
  })

  it('越界 / 非法候选（enforce）：回落代码默认 10s', async () => {
    for (const bad of [
      { reuseGraceSeconds: -1, deviceTrustDays: 30 },
      { reuseGraceSeconds: 301, deviceTrustDays: 30 },
      { reuseGraceSeconds: 1.5, deviceTrustDays: 30 },
    ]) {
      const runtime = fakeRuntime('enforce', bad)
      await expect(callResolve(createService(runtime))).resolves.toBe(10)
    }
  })
})
