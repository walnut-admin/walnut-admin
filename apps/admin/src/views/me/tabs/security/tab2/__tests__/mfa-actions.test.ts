import type { MeMfaStatus } from '@walnut/api-types'
import { describe, expect, it, vi } from 'vitest'
import {
  canBindWebauthn,
  canSubmitBackupCodesProof,
  canUnbindWebauthnCredential,
  formatMfaCredentialTime,
  getTotpActions,
  isReadOnlyMfaUser,
  loadMfaTabData,
  normalizeBackupCodesProof,
  runConfirmedMfaAction,
  runRegenerateBackupCodesSubmit,
  runUnbindWebauthnAction,
} from '../mfa-actions'

function status(overrides: Partial<MeMfaStatus> = {}): MeMfaStatus {
  return {
    totp: { status: false, verified: false },
    webauthn: { status: false, verified: false },
    ...overrides,
  }
}

function ctx(overrides: Partial<Parameters<typeof getTotpActions>[0]> = {}) {
  return {
    status: status(),
    visitorOnly: false,
    canUpdateTotpStatus: true,
    ...overrides,
  }
}

describe('mfa 安全页独立加载（状态 / 凭证列表互不拖累）', () => {
  const credential = {
    id: 'cred-1',
    name: 'Passkey',
    deviceId: 'd1_dev',
    credentialIdPrefix: 'abcdefgh',
    status: true,
    createdAt: '2026-12-01 00:00:00',
    lastUsedAt: null,
  }

  it('webAuthn 列表失败 → 状态照常加载，凭据降级为空且标记 credentialsFailed', async () => {
    const result = await loadMfaTabData({
      getStatus: vi.fn(async () => status({ totp: { status: true, verified: true } })),
      listCredentials: vi.fn(async () => {
        throw new Error('40115')
      }),
    })

    expect(result.statusFailed).toBe(false)
    expect(result.status?.totp).toEqual({ status: true, verified: true })
    expect(result.credentialsFailed).toBe(true)
    expect(result.credentials).toEqual([])
  })

  it('状态失败但列表成功 → 仍返回凭据列表（部分成功）', async () => {
    const result = await loadMfaTabData({
      getStatus: vi.fn(async () => {
        throw new Error('status failed')
      }),
      listCredentials: vi.fn(async () => ({ items: [credential] })),
    })

    expect(result.statusFailed).toBe(true)
    expect(result.status).toBeNull()
    expect(result.credentialsFailed).toBe(false)
    expect(result.credentials).toEqual([credential])
  })

  it('两者都成功 → 返回状态与凭据', async () => {
    const result = await loadMfaTabData({
      getStatus: vi.fn(async () => status()),
      listCredentials: vi.fn(async () => ({ items: [credential] })),
    })

    expect(result).toMatchObject({
      statusFailed: false,
      credentialsFailed: false,
      credentials: [credential],
    })
    expect(result.status).toEqual(status())
  })
})

describe('mfa 动作可用性', () => {
  it('visitor-only 不暴露任何 MFA 写动作', () => {
    const context = ctx({
      visitorOnly: true,
      status: status({
        totp: { status: true, verified: true },
        webauthn: { status: true, verified: true },
      }),
    })

    expect(isReadOnlyMfaUser(true)).toBe(true)
    expect(getTotpActions(context)).toEqual([])
    expect(canBindWebauthn(context)).toBe(false)
    expect(canUnbindWebauthnCredential(context)).toBe(false)
  })

  it('未绑定 TOTP：只给 bind，不出现 toggle/rebind/regenerate/unbind', () => {
    expect(getTotpActions(ctx())).toEqual(['bind'])
  })

  it('已绑定 TOTP + 有 updateStatus 权限：toggle/regenerateBackupCodes/rebind/unbind；无权限时隐藏 toggle', () => {
    const context = ctx({ status: status({ totp: { status: true, verified: true } }) })

    expect(getTotpActions(context)).toEqual(['toggle', 'regenerateBackupCodes', 'rebind', 'unbind'])
    expect(getTotpActions({ ...context, canUpdateTotpStatus: false })).toEqual([
      'regenerateBackupCodes',
      'rebind',
      'unbind',
    ])
  })

  it('停用的 TOTP 行不能完成因子证明：隐藏 regenerateBackupCodes，保留 rebind/unbind', () => {
    const context = ctx({ status: status({ totp: { status: false, verified: true } }) })

    expect(getTotpActions(context)).toEqual(['toggle', 'rebind', 'unbind'])
  })

  it('webAuthn 支持多凭据：未绑定与已绑定均可继续绑定；解绑仅非 visitor 可用', () => {
    expect(canBindWebauthn(ctx())).toBe(true)
    expect(
      canBindWebauthn(ctx({ status: status({ webauthn: { status: true, verified: true } }) })),
    ).toBe(true)
    expect(canUnbindWebauthnCredential(ctx())).toBe(true)
    expect(
      canUnbindWebauthnCredential(
        ctx({ status: status({ webauthn: { status: true, verified: true } }), visitorOnly: true }),
      ),
    ).toBe(false)
  })
})

describe('webAuthn 凭证展示与解绑动作', () => {
  it('凭证时间：空值 / 非法值回退为 -，合法 ISO 正常格式化', () => {
    expect(formatMfaCredentialTime(null)).toBe('-')
    expect(formatMfaCredentialTime(undefined)).toBe('-')
    expect(formatMfaCredentialTime('')).toBe('-')
    expect(formatMfaCredentialTime('not-a-date')).toBe('-')
    expect(formatMfaCredentialTime('2026-12-16T00:00:00.000Z')).not.toBe('-')
  })

  it('visitor-only / 空 id 直接 skipped', async () => {
    const confirm = vi.fn(async () => true)
    const unbind = vi.fn(async () => true)
    const onSuccess = vi.fn()

    await expect(
      runUnbindWebauthnAction({
        credentialId: 'cred-1',
        visitorOnly: true,
        confirm,
        unbind,
        onSuccess,
      }),
    ).resolves.toBe('skipped')
    await expect(
      runUnbindWebauthnAction({
        credentialId: '   ',
        visitorOnly: false,
        confirm,
        unbind,
        onSuccess,
      }),
    ).resolves.toBe('skipped')

    expect(confirm).not.toHaveBeenCalled()
    expect(unbind).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('取消确认不调用解绑 API', async () => {
    const unbind = vi.fn(async () => true)
    const onSuccess = vi.fn()

    const res = await runUnbindWebauthnAction({
      credentialId: 'cred-1',
      visitorOnly: false,
      confirm: vi.fn(async () => false),
      unbind,
      onSuccess,
    })

    expect(res).toBe('cancelled')
    expect(unbind).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('确认后按凭证 id 解绑并刷新；失败时原样抛出且不刷新', async () => {
    const onSuccess = vi.fn()
    const unbind = vi.fn(async () => true)

    const res = await runUnbindWebauthnAction({
      credentialId: 'cred-1',
      visitorOnly: false,
      confirm: vi.fn(async () => true),
      unbind,
      onSuccess,
    })

    expect(res).toBe('done')
    expect(unbind).toHaveBeenCalledExactlyOnceWith('cred-1')
    expect(onSuccess).toHaveBeenCalledOnce()

    const onErrorSuccess = vi.fn()
    await expect(
      runUnbindWebauthnAction({
        credentialId: 'cred-1',
        visitorOnly: false,
        confirm: vi.fn(async () => true),
        unbind: vi.fn(async () => {
          throw new Error('unbind failed')
        }),
        onSuccess: onErrorSuccess,
      }),
    ).rejects.toThrow('unbind failed')
    expect(onErrorSuccess).not.toHaveBeenCalled()
  })
})

describe('重新生成备用码的因子证明与提交闸', () => {
  it('接受 6 位 TOTP / 12 位备用码（可带分隔符 / 空白裁剪），拒绝过短 / 非法字符', () => {
    expect(normalizeBackupCodesProof('  123456  ')).toBe('123456')
    expect(canSubmitBackupCodesProof('123456')).toBe(true)
    expect(canSubmitBackupCodesProof(' ABCD-EFGH-JKLM ')).toBe(true)
    expect(canSubmitBackupCodesProof('12345')).toBe(false)
    expect(canSubmitBackupCodesProof('abc_def')).toBe(false)
    expect(canSubmitBackupCodesProof('A'.repeat(21))).toBe(false)
  })

  it('visitor-only / 缺票据 / 格式非法时不调用 API', async () => {
    const regenerate = vi.fn(async () => ({ backupCodes: ['NEW'] }))

    await expect(
      runRegenerateBackupCodesSubmit({
        visitorOnly: true,
        reauthToken: 'ticket',
        code: '123456',
        regenerate,
      }),
    ).resolves.toEqual({ status: 'skipped' })
    await expect(
      runRegenerateBackupCodesSubmit({
        visitorOnly: false,
        reauthToken: '  ',
        code: '123456',
        regenerate,
      }),
    ).resolves.toEqual({ status: 'invalid' })
    await expect(
      runRegenerateBackupCodesSubmit({
        visitorOnly: false,
        reauthToken: 'ticket',
        code: '12',
        regenerate,
      }),
    ).resolves.toEqual({ status: 'invalid' })
    expect(regenerate).not.toHaveBeenCalled()
  })

  it('成功：透传票据与裁剪后的因子证明，返回一次性新备用码', async () => {
    const regenerate = vi.fn(async () => ({ backupCodes: ['AAAA-BBBB-CCCC', 'DDDD-EEEE-FFFF'] }))

    await expect(
      runRegenerateBackupCodesSubmit({
        visitorOnly: false,
        reauthToken: ' ticket-1 ',
        code: ' 123456 ',
        regenerate,
      }),
    ).resolves.toEqual({
      status: 'done',
      backupCodes: ['AAAA-BBBB-CCCC', 'DDDD-EEEE-FFFF'],
    })
    expect(regenerate).toHaveBeenCalledExactlyOnceWith({
      reauthToken: 'ticket-1',
      code: '123456',
    })
  })

  it('aPI 返回缺 backupCodes 时收敛为空数组（不抛）', async () => {
    await expect(
      runRegenerateBackupCodesSubmit({
        visitorOnly: false,
        reauthToken: 'ticket',
        code: '123456',
        regenerate: async () => ({}),
      }),
    ).resolves.toEqual({ status: 'done', backupCodes: [] })
  })
})

describe('需确认的 MFA 动作骨架', () => {
  it('取消确认时不执行 action / onSuccess', async () => {
    const action = vi.fn(async () => true)
    const onSuccess = vi.fn()

    const res = await runConfirmedMfaAction({
      confirm: vi.fn(async () => false),
      action,
      onSuccess,
    })

    expect(res).toBe('cancelled')
    expect(action).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
  })

  it('确认后按序执行 action → onSuccess', async () => {
    const calls: string[] = []
    const action = vi.fn(async () => {
      calls.push('action')
      return true
    })
    const onSuccess = vi.fn(async () => {
      calls.push('onSuccess')
    })

    const res = await runConfirmedMfaAction({
      confirm: vi.fn(async () => {
        calls.push('confirm')
        return true
      }),
      action,
      onSuccess,
    })

    expect(res).toBe('done')
    expect(calls).toEqual(['confirm', 'action', 'onSuccess'])
  })

  it('action 失败时原样抛出且不触发 onSuccess', async () => {
    const onSuccess = vi.fn()

    await expect(
      runConfirmedMfaAction({
        confirm: vi.fn(async () => true),
        action: vi.fn(async () => {
          throw new Error('unbind failed')
        }),
        onSuccess,
      }),
    ).rejects.toThrow('unbind failed')
    expect(onSuccess).not.toHaveBeenCalled()
  })
})
