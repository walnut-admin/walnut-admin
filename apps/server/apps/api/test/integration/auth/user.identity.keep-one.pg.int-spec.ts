import type { INestApplication } from '@nestjs/common'
import type { DataSource } from 'typeorm'
import { randomUUID } from 'node:crypto'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { SysUserIdentityService, SysUserIdentitySharedService } from '@walnut-server/identity'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createIntegrationApp, getWalnutPgAdminDataSource } from '../helpers/create-integration-app'

/**
 * identity keep-one 并发 / 凭据口径回归（on real PG）：
 * - 同一用户级 advisory xact lock 串行化 unbind / unbindOAuth / update / updateStatus；
 * - 并发双解绑（两个不同登录方式 / 身份 × OAuth）只能成功一个，另一个 40000，账号仍剩
 *   一种可用登录方式；
 * - 未验证 phone / 非 OPAQUE 未验证 password / 停用 OAuth 不计入可用登录凭据。
 */

function makePhone(): string {
  const n = Math.floor(Math.random() * 1e8)
  return `139${String(n).padStart(8, '0')}`
}

function makeEmail(): string {
  return `keep-one-${randomUUID()}@example.com`
}

describe('identity keep-one（真实 PG + advisory lock）', () => {
  let app: INestApplication
  let pg: DataSource
  let identityService: SysUserIdentityService
  let identityShared: SysUserIdentitySharedService
  const createdUserIds: string[] = []

  beforeAll(async () => {
    app = await createIntegrationApp()
    pg = getWalnutPgAdminDataSource(app)
    identityService = app.get(SysUserIdentityService)
    identityShared = app.get(SysUserIdentitySharedService)
  })

  afterAll(async () => {
    if (pg !== undefined && createdUserIds.length > 0) {
      await pg.query('DELETE FROM sys_user_oauth WHERE user_id = ANY($1::uuid[])', [createdUserIds])
      await pg.query('DELETE FROM sys_user_identity WHERE user_id = ANY($1::uuid[])', [
        createdUserIds,
      ])
      await pg.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [createdUserIds])
    }
    if (app !== undefined) {
      await app.close()
    }
  })

  async function createUser(): Promise<string> {
    const userName = `keep-one-${randomUUID().slice(0, 12)}`
    const rows: Array<{ id: string }> = await pg.query(
      `INSERT INTO sys_user (user_name, realm) VALUES ($1, 'app') RETURNING id`,
      [userName],
    )
    const id = rows[0]!.id
    createdUserIds.push(id)
    return id
  }

  async function addVerifiedIdentity(
    userId: string,
    type: 'emailAddress' | 'phoneNumber',
    value?: string,
  ): Promise<void> {
    const raw = value ?? (type === 'emailAddress' ? makeEmail() : makePhone())
    const row = await identityShared.createIdentity(userId, type, 'login', raw)
    await pg.query(
      `UPDATE sys_user_identity SET verified = true, verified_at = now(), status = true WHERE id = $1`,
      [row.id],
    )
  }

  async function addUnverifiedPassword(userId: string): Promise<void> {
    const row = await identityShared.createIdentity(userId, 'password', 'login', 'legacy-hash')
    await pg.query(
      `UPDATE sys_user_identity SET verified = false, verified_at = NULL, status = true WHERE id = $1`,
      [row.id],
    )
  }

  async function addOAuth(userId: string, status: boolean): Promise<void> {
    await pg.query(
      `INSERT INTO sys_user_oauth (user_id, provider, provider_id, status)
       VALUES ($1, 'github', $2, $3)`,
      [userId, `ghp_keep_one_${randomUUID().replaceAll('-', '')}`, status],
    )
  }

  it('并发解绑两种可用登录方式：同一用户锁串行化 → 恰一成功 / 另一 40000，仍剩一种', async () => {
    const userId = await createUser()
    await addVerifiedIdentity(userId, 'emailAddress')
    await addVerifiedIdentity(userId, 'phoneNumber')

    const results = await Promise.allSettled([
      identityService.unbind(userId, 'emailAddress', 'login'),
      identityService.unbind(userId, 'phoneNumber', 'login'),
    ])

    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0]?.reason).toBeInstanceOf(WalnutAdminExceptionBadRequest)
    expect((rejected[0]?.reason as WalnutAdminExceptionBadRequest).getResponse()).toMatchObject({
      errCode: 40000,
      errMsg: 'business.auth.unbindAtLeastOneLoginMethodRequired',
    })

    const rows: Array<{ type: string }> = await pg.query(
      `SELECT type FROM sys_user_identity
        WHERE user_id = $1 AND purpose = 'login' AND verified = true AND status = true`,
      [userId],
    )
    expect(rows).toHaveLength(1)
    expect(['emailAddress', 'phoneNumber']).toContain(rows[0]?.type)
  })

  it('并发解绑登录身份与 OAuth：串行化后恰一成功 / 另一 40000，仍剩一种可用方式', async () => {
    const userId = await createUser()
    await addVerifiedIdentity(userId, 'emailAddress')
    await addOAuth(userId, true)

    const results = await Promise.allSettled([
      identityService.unbind(userId, 'emailAddress', 'login'),
      identityService.unbindOAuth(userId, 'github'),
    ])

    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0]?.reason).toBeInstanceOf(WalnutAdminExceptionBadRequest)

    const identities: Array<{ c: number }> = await pg.query(
      `SELECT count(*)::int AS c FROM sys_user_identity
        WHERE user_id = $1 AND purpose = 'login' AND verified = true AND status = true`,
      [userId],
    )
    const oauth: Array<{ c: number }> = await pg.query(
      `SELECT count(*)::int AS c FROM sys_user_oauth WHERE user_id = $1 AND status = true`,
      [userId],
    )
    expect(identities[0]!.c + oauth[0]!.c).toBe(1)
  })

  it('keep-one 计数口径：未验证身份 / 未验证非 OPAQUE 口令 / 停用 OAuth 不计入', async () => {
    const userId = await createUser()
    await addVerifiedIdentity(userId, 'emailAddress')
    const phone = makePhone()
    const phoneRow = await identityShared.createIdentity(userId, 'phoneNumber', 'login', phone)
    await pg.query(
      `UPDATE sys_user_identity SET verified = false, verified_at = NULL, status = true WHERE id = $1`,
      [phoneRow.id],
    )
    await addUnverifiedPassword(userId)
    await addOAuth(userId, false)

    // 只剩 email 一种真正可用凭据 → 解绑被拒
    await expect(identityService.unbind(userId, 'emailAddress', 'login')).rejects.toBeInstanceOf(
      WalnutAdminExceptionBadRequest,
    )

    // 停用最后一种可用凭据同样被拒
    await expect(
      identityService.updateStatus(userId, 'emailAddress', 'login', { status: false }),
    ).rejects.toBeInstanceOf(WalnutAdminExceptionBadRequest)

    // 未验证 phone 自身不是可用凭据：移除不违反 keep-one
    await expect(identityService.unbind(userId, 'phoneNumber', 'login')).resolves.toBeTruthy()
  })
})
