import type { MobileSigningPort, MobileSignResetInput } from '@/crypto/mobile-crypto-session'
import type { SignRecoveryRequirement } from '@/crypto/sign-recovery'
import { SecurityRoutes } from '@walnut/contract'
import { describe, expect, it, vi } from 'vitest'
import { SignKeyResetRequiredError } from '@/crypto/sign-recovery'
import { createRecordingFetch, createTestStore, jsonResponse, success } from '@/test-support'
import { FetchHttpError } from '../errors'
import { createFetchHttpClient } from '../fetch-client'
import { createTestSigningPort } from './test-signing'

/**
 * R2-B 恢复出口接线（mobile-app）：真实 fetch-client 组合根 + 注入签名端口。
 * - `onSignRecoveryRequired` 只在「签名密钥需重置」错误上触发（普通错误 / 别处 40119 不触发）；
 * - 错误仍原样抛出（不把失败伪装成成功）；
 * - `http.resetSignKey` 把内联 MFA 凭据转发到签名端口（reset → 重新握手）。
 */

const BASE_URL = 'https://api.example/w/v1'
const FIXED_NONCE = 'f'.repeat(32)

function setup(options: {
  ensureError?: unknown
  onSignRecoveryRequired?: (input: SignRecoveryRequirement) => void
}) {
  const { store } = createTestStore({ realm: 'admin', withSession: true })
  const base = createTestSigningPort({
    store,
    now: () => 1_760_000_000_000,
    nonce: () => FIXED_NONCE,
  })
  const resetInputs: MobileSignResetInput[] = []
  const signing: MobileSigningPort = {
    ...base,
    async ensureSignMaterial() {
      if (options.ensureError !== undefined) throw options.ensureError
      return base.material
    },
    async resetSigningKey(input = {}) {
      resetInputs.push(input)
      return base.material
    },
  }
  const recording = createRecordingFetch(() => jsonResponse(success({ id: 'u1' })))
  const client = createFetchHttpClient({
    baseURL: BASE_URL,
    sessionStore: store,
    fetch: recording.fetch,
    now: () => 1_760_000_000_000,
    nonce: () => FIXED_NONCE,
    signing,
    language: () => 'zh_CN',
    ...(options.onSignRecoveryRequired === undefined
      ? {}
      : { onSignRecoveryRequired: options.onSignRecoveryRequired }),
  })
  return { client, recording, resetInputs }
}

const REQUIREMENT: SignRecoveryRequirement = {
  reason: 'step-up-required',
  availableMethods: ['mfa'],
  code: 40119,
}

describe('r2-B 签名密钥恢复出口（mobile-app fetch-client）', () => {
  it('自动 reset 被拒（SignKeyResetRequiredError）→ 触发 onSignRecoveryRequired，错误原样抛出且不发业务请求', async () => {
    const onSignRecoveryRequired = vi.fn()
    const { client, recording } = setup({
      ensureError: new SignKeyResetRequiredError(REQUIREMENT),
      onSignRecoveryRequired,
    })

    await expect(client.get({ url: '/system/user/me/profile' })).rejects.toBeInstanceOf(
      SignKeyResetRequiredError,
    )
    expect(onSignRecoveryRequired).toHaveBeenCalledTimes(1)
    expect(onSignRecoveryRequired).toHaveBeenCalledWith(REQUIREMENT)
    // 握手失败 → 不发未签名业务请求（fail-closed）。
    expect(recording.calls).toHaveLength(0)
  })

  it('reset 40119（path=/security/sign/reset）同样触发恢复出口；别处 40119 / 普通错误不触发', async () => {
    const onSignRecoveryRequired = vi.fn()
    const resetDenied = new FetchHttpError(40119, '敏感操作需要确认', {
      kind: 'step-up',
      path: SecurityRoutes.SIGN_RESET,
      meta: { availableMethods: ['mfa'] },
    })
    const first = setup({ ensureError: resetDenied, onSignRecoveryRequired })
    await expect(first.client.get({ url: '/system/user/me/profile' })).rejects.toMatchObject({
      code: 40119,
    })
    expect(onSignRecoveryRequired).toHaveBeenCalledTimes(1)
    expect(onSignRecoveryRequired).toHaveBeenLastCalledWith({
      reason: 'step-up-required',
      availableMethods: ['mfa'],
      code: 40119,
    })

    const otherStepUp = new FetchHttpError(40119, '敏感操作需要确认', {
      kind: 'step-up',
      path: '/system/user/me/profile',
      meta: { availableMethods: ['mfa'] },
    })
    const second = setup({ ensureError: otherStepUp, onSignRecoveryRequired })
    await expect(second.client.get({ url: '/system/user/me/profile' })).rejects.toMatchObject({
      code: 40119,
    })
    expect(onSignRecoveryRequired).toHaveBeenCalledTimes(1)

    const network = setup({ ensureError: new Error('network down'), onSignRecoveryRequired })
    await expect(network.client.get({ url: '/system/user/me/profile' })).rejects.toThrow(
      'network down',
    )
    expect(onSignRecoveryRequired).toHaveBeenCalledTimes(1)
  })

  it('onSignRecoveryRequired 回调抛错不吞原错误、不改变失败语义', async () => {
    const { client } = setup({
      ensureError: new SignKeyResetRequiredError(REQUIREMENT),
      onSignRecoveryRequired: () => {
        throw new Error('navigation exploded')
      },
    })
    await expect(client.get({ url: '/system/user/me/profile' })).rejects.toBeInstanceOf(
      SignKeyResetRequiredError,
    )
  })

  it('http.resetSignKey 转发内联 MFA 凭据到签名端口；无 reset 能力时显式失败', async () => {
    const { client, resetInputs } = setup({})
    await expect(
      client.resetSignKey({ method: 'mfa', credential: '123456' }),
    ).resolves.toMatchObject({ aesKey: expect.any(String) })
    expect(resetInputs).toEqual([{ method: 'mfa', credential: '123456' }])
    await client.resetSignKey()
    expect(resetInputs).toEqual([{ method: 'mfa', credential: '123456' }, {}])

    const { store } = createTestStore({ realm: 'admin', withSession: true })
    const portWithoutReset: MobileSigningPort = {
      ensureSignMaterial: async () => null,
      invalidateSignMaterial: async () => undefined,
      sign: async () => ({}),
      recoverCrypto: async () => false,
    }
    const recording = createRecordingFetch(() => jsonResponse(success(null)))
    const clientWithoutReset = createFetchHttpClient({
      baseURL: BASE_URL,
      sessionStore: store,
      fetch: recording.fetch,
      signing: portWithoutReset,
    })
    await expect(clientWithoutReset.resetSignKey()).rejects.toThrow(
      /does not support sign key reset/,
    )
  })
})
