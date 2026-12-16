import type { EntityManager } from 'typeorm'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import { WalnutAdminExceptionMfaVerifyFailed } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { SysUserMfaWebauthnService, webauthnCredentialIdPrefix } from '../webauthn/webauthn.service'

/**
 * WebAuthn 自助凭证管理（AU-08）：
 * - listCredentials：只回管理元数据（行 id / name / deviceId / 凭据 id 前缀 / status / 时间），
 *   不暴露公钥密文；凭据 id 前缀固定截断。
 * - unbindCredential：先走既有因子证明（40115），再按「行 id + 本人 userId」删除；
 *   不存在 / 不属于本人统一 40401；删除后无启用因子时同事务回落 `mfa_setup=false`。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222'
const DEVICE_ID = 'device-1'
const SESSION_ID = 'sid-1'
const CREDENTIAL_ROW_ID = '33333333-3333-4333-8333-333333333333'
const EM = { marker: 'entity-manager' } as unknown as EntityManager

function codeOf(error: unknown): number | undefined {
  return (error as { getResponse?: () => { errCode?: number } })?.getResponse?.()?.errCode
}

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CREDENTIAL_ROW_ID,
    userId: USER_ID,
    type: 'webauthn',
    deviceId: 'device-1',
    name: 'MacBook Touch ID',
    webauthnCredentialId: 'credential-id-abcdefghijklmnop',
    webauthnPublicKey: 'encrypted-public-key-must-not-leak',
    webauthnCounter: 3,
    status: true,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    lastUsedAt: null as Date | null,
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  }
}

function createService(
  options: {
    rows?: ReturnType<typeof makeRow>[]
    target?: ReturnType<typeof makeRow> | null
    deleteCount?: number
    enabledTypeCount?: number
    assertCanManageFactors?: () => Promise<{ firstSetup: boolean }>
  } = {},
) {
  const findAllWebauthnByUserId = vi.fn(async () => options.rows ?? [])
  const findWebauthnByIdAndUserId = vi.fn(async () => options.target ?? null)
  const deleteWebauthnByIdAndUserId = vi.fn(async () => options.deleteCount ?? 1)
  const countEnabledMfaTypesByUserId = vi.fn(async () => options.enabledTypeCount ?? 0)
  const findUserByIdAndUpdate = vi.fn(async () => ({ id: USER_ID }))
  const assertCanManageFactors = vi.fn(
    options.assertCanManageFactors ?? (async () => ({ firstSetup: false })),
  )

  const service = new SysUserMfaWebauthnService(
    {
      findAllWebauthnByUserId,
      findWebauthnByIdAndUserId,
      deleteWebauthnByIdAndUserId,
      countEnabledMfaTypesByUserId,
    } as never,
    {} as never,
    { get: () => 'spec-app' } as never,
    {} as never,
    {} as never,
    { assertCanManageFactors } as never,
    { findUserByIdAndUpdate } as never,
  )

  return {
    service,
    findAllWebauthnByUserId,
    findWebauthnByIdAndUserId,
    deleteWebauthnByIdAndUserId,
    countEnabledMfaTypesByUserId,
    findUserByIdAndUpdate,
    assertCanManageFactors,
  }
}

describe('webauthnCredentialIdPrefix', () => {
  it('取前 8 位；空值回 null', () => {
    expect(webauthnCredentialIdPrefix('abcdefghijklmnop')).toBe('abcdefgh')
    expect(webauthnCredentialIdPrefix('  short  ')).toBe('short')
    expect(webauthnCredentialIdPrefix(null)).toBeNull()
    expect(webauthnCredentialIdPrefix(undefined)).toBeNull()
    expect(webauthnCredentialIdPrefix('   ')).toBeNull()
  })
})

describe('listCredentials：只回元数据、不泄露公钥', () => {
  it('映射 row → 管理元数据，按 repo 顺序返回且不包含公钥/密文键', async () => {
    const lastUsedAt = new Date('2026-12-10T12:00:00.000Z')
    const rows = [
      makeRow({ lastUsedAt }),
      makeRow({
        id: '44444444-4444-4444-8444-444444444444',
        name: 'Security Key',
        webauthnCredentialId: null,
        status: false,
        lastUsedAt: null,
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      }),
    ]
    const { service, findAllWebauthnByUserId, assertCanManageFactors } = createService({ rows })

    const items = await service.listCredentials(USER_ID, DEVICE_ID, SESSION_ID, EM)

    expect(assertCanManageFactors).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      EM,
    )
    expect(findAllWebauthnByUserId).toHaveBeenCalledExactlyOnceWith(USER_ID, EM)
    expect(items).toEqual([
      {
        id: CREDENTIAL_ROW_ID,
        name: 'MacBook Touch ID',
        deviceId: 'device-1',
        credentialIdPrefix: 'credenti',
        status: true,
        createdAt: rows[0]!.createdAt,
        lastUsedAt,
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        name: 'Security Key',
        deviceId: 'device-1',
        credentialIdPrefix: null,
        status: false,
        createdAt: rows[1]!.createdAt,
        lastUsedAt: null,
      },
    ])
    for (const item of items) {
      expect(item).not.toHaveProperty('webauthnPublicKey')
      expect(item).not.toHaveProperty('webauthnCounter')
      expect(JSON.stringify(item)).not.toContain('encrypted-public-key')
    }
  })

  it('列表同样要求会话级既有因子证明（缺失 ⇒ 40115，且不读取凭证行）', async () => {
    const h = createService({
      assertCanManageFactors: async () => {
        throw new WalnutAdminExceptionMfaVerifyFailed()
      },
    })

    const error = await h.service
      .listCredentials(USER_ID, DEVICE_ID, SESSION_ID, EM)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(codeOf(error)).toBe(40115)
    expect(h.assertCanManageFactors).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      EM,
    )
    expect(h.findAllWebauthnByUserId).not.toHaveBeenCalled()
  })
})

describe('unbindCredential：证明 → 归属校验 → 删除 → 收敛 mfa_setup', () => {
  it('成功删除本人凭证且已无启用因子 ⇒ 同事务把 mfa_setup 置 false', async () => {
    const h = createService({
      target: makeRow(),
      deleteCount: 1,
      enabledTypeCount: 0,
    })

    await expect(
      h.service.unbindCredential(USER_ID, DEVICE_ID, SESSION_ID, CREDENTIAL_ROW_ID, EM),
    ).resolves.toBe(true)

    expect(h.assertCanManageFactors).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      DEVICE_ID,
      SESSION_ID,
      EM,
    )
    expect(h.findWebauthnByIdAndUserId).toHaveBeenCalledExactlyOnceWith(
      CREDENTIAL_ROW_ID,
      USER_ID,
      EM,
    )
    expect(h.deleteWebauthnByIdAndUserId).toHaveBeenCalledExactlyOnceWith(
      CREDENTIAL_ROW_ID,
      USER_ID,
      EM,
    )
    expect(h.countEnabledMfaTypesByUserId).toHaveBeenCalledExactlyOnceWith(USER_ID, EM)
    expect(h.findUserByIdAndUpdate).toHaveBeenCalledExactlyOnceWith(
      USER_ID,
      { mfaSetup: false },
      EM,
    )
  })

  it('仍有其他启用因子（如 TOTP / 另一把 passkey）⇒ 不清 mfa_setup', async () => {
    const h = createService({
      target: makeRow(),
      deleteCount: 1,
      enabledTypeCount: 1,
    })

    await expect(
      h.service.unbindCredential(USER_ID, DEVICE_ID, SESSION_ID, CREDENTIAL_ROW_ID, EM),
    ).resolves.toBe(true)

    expect(h.countEnabledMfaTypesByUserId).toHaveBeenCalledExactlyOnceWith(USER_ID, EM)
    expect(h.findUserByIdAndUpdate).not.toHaveBeenCalled()
  })

  it('已有因子证明缺失（未 verified / 未 trusted）⇒ 40115，且不读/删目标行', async () => {
    const h = createService({
      assertCanManageFactors: async () => {
        throw new WalnutAdminExceptionMfaVerifyFailed()
      },
    })

    const error = await h.service
      .unbindCredential(USER_ID, DEVICE_ID, SESSION_ID, CREDENTIAL_ROW_ID, EM)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionMfaVerifyFailed)
    expect(codeOf(error)).toBe(40115)
    expect(h.findWebauthnByIdAndUserId).not.toHaveBeenCalled()
    expect(h.deleteWebauthnByIdAndUserId).not.toHaveBeenCalled()
    expect(h.findUserByIdAndUpdate).not.toHaveBeenCalled()
  })

  it('不存在 / 属于其他用户的凭证 id ⇒ 40401，且不执行删除', async () => {
    const h = createService({ target: null })

    const error = await h.service
      .unbindCredential(USER_ID, DEVICE_ID, SESSION_ID, CREDENTIAL_ROW_ID, EM)
      .catch((e: unknown) => e)

    expect(error).toBeInstanceOf(WalnutAdminExceptionDataNotFound)
    expect(codeOf(error)).toBe(40401)
    expect(h.findWebauthnByIdAndUserId).toHaveBeenCalledWith(CREDENTIAL_ROW_ID, USER_ID, EM)
    expect(h.findWebauthnByIdAndUserId).not.toHaveBeenCalledWith(
      CREDENTIAL_ROW_ID,
      OTHER_USER_ID,
      EM,
    )
    expect(h.deleteWebauthnByIdAndUserId).not.toHaveBeenCalled()
  })

  it('删除竞态（读到行但删除影响 0 行）⇒ 40401，且不改 mfa_setup', async () => {
    const h = createService({ target: makeRow(), deleteCount: 0 })

    await expect(
      h.service.unbindCredential(USER_ID, DEVICE_ID, SESSION_ID, CREDENTIAL_ROW_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDataNotFound)
    expect(h.findUserByIdAndUpdate).not.toHaveBeenCalled()
  })
})
