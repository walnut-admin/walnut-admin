import type { EntityManager } from 'typeorm'
import { Buffer } from 'node:buffer'
import { WalnutAdminExceptionDuplicateSignIn } from '@walnut-server/exceptions/business/auth'
import { describe, expect, it, vi } from 'vitest'
import { AuthSharedService } from '../shared.service'

/**
 * P0-4（2026-12-10）：同设备重复登录 40109 不留孤儿 session。
 *
 * `generateAuthTokens` 的顺序是「先建 Redis 会话 → 再抢 RT 行」；RT 冲突时 PG 事务
 * 回滚，但 Redis 会话键不是事务的一部分。旧实现留下一个无人引用、TTL 与 RT 同长的
 * 会话键（AUTHZ-27）。这里钉：40109 路径必须补偿删除**本次新建的** session。
 *
 * 顺带钉 P0-2：登录签发的 AT 带 `av`，并写实时授权快照。
 */

const EM = { marker: 'entity-manager' } as unknown as EntityManager
const USER_ID = '11111111-1111-4111-8111-111111111111'
const DEVICE_ID = 'device-1'
const SESSION_ID = 'session-1'

const PAYLOAD = {
  userId: USER_ID,
  userName: 'alice',
  roleIds: ['role-a'],
  roleNames: ['admin'],
  currentRole: 'role-a',
  roleMode: 'combinable',
  currentRoleName: 'admin',
  mfaSetup: false,
  mfaVerified: false,
}

function makeService(options: { duplicateSignIn?: boolean } = {}) {
  const createAuthSession = vi.fn(async () => ({
    sessionId: SESSION_ID,
    authSessionKey: Buffer.from('session-key'),
  }))
  const revokeSession = vi.fn(async () => undefined)
  const generateJwtAccessToken = vi.fn(async () => 'access-token')
  const generateRefreshToken = vi.fn(async () => {
    if (options.duplicateSignIn === true) {
      throw new WalnutAdminExceptionDuplicateSignIn()
    }
    return 'jti-1'
  })
  const bindDeviceForUser = vi.fn(async () => ({ deviceId: DEVICE_ID }))
  const unlockOnLoginSuccess = vi.fn(async () => undefined)
  const getVersion = vi.fn(async () => 7)
  const setLiveSnapshot = vi.fn(async () => undefined)

  const service = new AuthSharedService(
    { generateJwtAccessToken } as never,
    { generateRefreshToken } as never,
    { bindDeviceForUser } as never,
    { createAuthSession, revokeSession } as never,
    { unlockOnLoginSuccess } as never,
    { getVersion, setLiveSnapshot } as never,
  )

  return {
    service,
    createAuthSession,
    revokeSession,
    generateJwtAccessToken,
    generateRefreshToken,
    setLiveSnapshot,
  }
}

describe('authSharedService.generateAuthTokens：P0-4 40109 补偿', () => {
  it('duplicateSignIn → 删除刚建的 session 并原样抛出（no-orphan-session-on-40109）', async () => {
    const mocks = makeService({ duplicateSignIn: true })

    await expect(
      mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionDuplicateSignIn)

    expect(mocks.createAuthSession).toHaveBeenCalledOnce()
    expect(mocks.revokeSession).toHaveBeenCalledExactlyOnceWith(USER_ID, DEVICE_ID, SESSION_ID)
    // 失败路径不写实时快照（没有成功登录）
    expect(mocks.setLiveSnapshot).not.toHaveBeenCalled()
  })

  it('成功登录 → AT 带 av + sid，并写实时授权快照', async () => {
    const mocks = makeService()

    const result = await mocks.service.generateAuthTokens(PAYLOAD as never, DEVICE_ID, EM)

    expect(result.refreshTokenJti).toBe('jti-1')
    expect(mocks.generateJwtAccessToken).toHaveBeenCalledWith({
      ...PAYLOAD,
      sid: SESSION_ID,
      av: 7,
    })
    expect(mocks.setLiveSnapshot).toHaveBeenCalledWith(
      USER_ID,
      expect.objectContaining({ av: 7, roleIds: ['role-a'], roleMode: 'combinable' }),
    )
  })
})
