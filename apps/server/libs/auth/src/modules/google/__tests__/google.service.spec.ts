import { WalnutAdminExceptionSignupBanned } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'

import { AuthGoogleService } from '../google.service'

/**
 * P1（安全复审）：Google 同邮箱复用的前提是 identity `verified === true && status === true`。
 *
 * 判定口径（与 google.service Step 2 一一对应）：
 * - 已验证 + 启用 → 复用该用户并补 OAuth 绑定；
 * - 未验证 / 停用 → 拒绝（同邮箱不能建第二行 identity，也不允许 OAuth 复活停用行）；
 * - 只有「无同邮箱 identity」才进入注册开关 / 建号分支。
 */

const USER_ID = '11111111-1111-4111-8111-111111111111'
const GOOGLE_SUB = 'google-sub-1'
const EMAIL = 'a@example.com'
const DEVICE_ID = 'd1_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

interface IIdentityRow {
  userId: string
  verified: boolean
  status: boolean
}

/**
 * 真实 `withWalnutRlsTransaction` 的假 DataSource：走 libs/db 的同一份生命周期，
 * 只把连接/事务换成内存桩。**不用模块级 `vi.mock`** —— 共享测试预设是
 * `isolate: false`，模块 mock 会泄漏给其它文件（全量跑时反而失效）。
 */
function createFakeDataSource() {
  const manager = { marker: 'manager', query: vi.fn(async () => []) }
  const queryRunner = {
    manager,
    isTransactionActive: true,
    connect: vi.fn(async () => undefined),
    startTransaction: vi.fn(async () => undefined),
    commitTransaction: vi.fn(async () => undefined),
    rollbackTransaction: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
    query: vi.fn(async () => []),
  }

  return {
    manager,
    queryRunner,
    dataSource: { createQueryRunner: vi.fn(() => queryRunner) },
  }
}

function createService(options: { identity?: IIdentityRow | null; newUserSignup?: number } = {}) {
  const payload = { userId: USER_ID, userName: 'spec-user' }
  const fake = createFakeDataSource()

  const userRepo = {
    findUserByUserId: vi.fn(async () => ({ id: USER_ID, userName: 'spec-user', status: true })),
  }
  const identityRepo = {
    findByValueHash: vi.fn(async () => options.identity ?? null),
    createIdentity: vi.fn(async () => ({})),
  }
  const identityShared = {
    generateValueHash: vi.fn((value: string) => `hash:${value}`),
    prepareIdentityValue: vi.fn((type: string, value: string) => ({
      value: `enc:${value}`,
      valueHash: `hash:${value}`,
      maskedValue: `mask:${type}`,
    })),
  }
  const oauthRepo = {
    findByProviderAndProviderId: vi.fn(async () => null),
    bindOAuthForUser: vi.fn(async () => ({})),
  }
  const userShared = {
    getAccessTokenPayloadWhenUserExisted: vi.fn(async () => payload),
    getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser: vi.fn(async () => payload),
  }
  const appSettings = {
    getAuthOAuthGoogleConfig: vi.fn(async () => ({
      authEnable: 1,
      newUserSignup: options.newUserSignup ?? 0,
    })),
  }

  const service = new AuthGoogleService(
    fake.dataSource as never,
    userShared as never,
    userRepo as never,
    identityRepo as never,
    identityShared as never,
    oauthRepo as never,
    { sendWelcomeByType: vi.fn(async () => undefined) } as never,
    { generateAuthTokens: vi.fn(async () => ({})) } as never,
    appSettings as never,
  )

  return {
    service,
    userShared,
    userRepo,
    identityRepo,
    oauthRepo,
    appSettings,
    payload,
    manager: fake.manager,
  }
}

describe('google service：同邮箱复用必须 verified + status（P1）', () => {
  it('已验证且启用 → 复用既有用户并补 OAuth 绑定', async () => {
    const mocks = createService({ identity: { userId: USER_ID, verified: true, status: true } })

    await expect(
      mocks.service.validateGoogle(GOOGLE_SUB, EMAIL, 'zh_CN', DEVICE_ID),
    ).resolves.toEqual(mocks.payload)

    expect(mocks.identityRepo.findByValueHash).toHaveBeenCalledWith(
      'emailAddress',
      'login',
      `hash:${EMAIL}`,
      mocks.manager,
    )
    expect(mocks.oauthRepo.bindOAuthForUser).toHaveBeenCalledWith(
      USER_ID,
      'google-one-tap',
      GOOGLE_SUB,
      mocks.manager,
    )
    expect(mocks.userShared.getAccessTokenPayloadWhenUserExisted).toHaveBeenCalledOnce()
  })

  it('未验证 identity → 拒绝，不复用、不绑定、不建号', async () => {
    const mocks = createService({ identity: { userId: USER_ID, verified: false, status: true } })

    await expect(
      mocks.service.validateGoogle(GOOGLE_SUB, EMAIL, 'zh_CN', DEVICE_ID),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSignupBanned)

    expect(mocks.oauthRepo.bindOAuthForUser).not.toHaveBeenCalled()
    expect(mocks.userShared.getAccessTokenPayloadWhenUserExisted).not.toHaveBeenCalled()
    expect(
      mocks.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).not.toHaveBeenCalled()
  })

  it('停用 identity → 拒绝（OAuth 不能复活停用身份）', async () => {
    const mocks = createService({ identity: { userId: USER_ID, verified: true, status: false } })

    await expect(
      mocks.service.validateGoogle(GOOGLE_SUB, EMAIL, 'zh_CN', DEVICE_ID),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSignupBanned)

    expect(mocks.oauthRepo.bindOAuthForUser).not.toHaveBeenCalled()
    expect(mocks.userShared.getAccessTokenPayloadWhenUserExisted).not.toHaveBeenCalled()
  })

  it('无同邮箱 identity + 注册关闭 → 拒绝建号（原语义不变）', async () => {
    const mocks = createService({ identity: null, newUserSignup: 0 })

    await expect(
      mocks.service.validateGoogle(GOOGLE_SUB, EMAIL, 'zh_CN', DEVICE_ID),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionSignupBanned)

    expect(
      mocks.userShared.getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser,
    ).not.toHaveBeenCalled()
  })
})
