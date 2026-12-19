import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AppTechCacheMfaService } from '@walnut-server/cache'
import { AppDayjs } from '@walnut-server/utils/dayjs'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, expectOk, WalnutApiClient } from '../../helpers/api-client'
import {
  cleanupRootUserFixture,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../../helpers/auth-login'
import { createApiApp } from '../../helpers/create-api-app'
import { seedSensitiveEmailAnchor } from '../../helpers/sensitive-availability'

/**
 * AU-08：WebAuthn 自助凭证管理（list / unbind）真实 HTTP 全链。
 * 覆盖：
 * - list 只列本人凭证的元数据（行 id / name / deviceId / 凭据 id 前缀 / status / 时间），
 *   公钥密文与内部计数绝不进入响应；
 * - 未通过既有因子证明（本设备无 verified 缓存且未 trust）→ 40115，且不删除；
 * - 匿名 → 40101；不存在 / 属于其他用户的凭证 id → 40401；
 * - 解绑成功：行删除；仍有其他启用因子时 mfa_setup 保持 true，最后一个因子解绑后回落 false。
 */

interface CredentialItem {
  id: string
  name: string
  deviceId: string
  credentialIdPrefix: string | null
  status: boolean
  createdAt: string
  lastUsedAt: string | null
}

describe('system/user/mfa/webauthn 自助凭证列表与解绑（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient

  const seed8 = randomUUID().slice(0, 8)
  let fixture: WalnutRootUserFixture | null = null
  let otherFixture: WalnutRootUserFixture | null = null

  let cred1Id = ''
  let cred2Id = ''
  let otherCredId = ''
  const cred1Name = `Passkey One ${seed8}`
  const cred2Name = `Passkey Two ${seed8}`
  const cred1CredentialId = `cred-one-${seed8}-abcdefghijklmnop`
  const cred2CredentialId = `cred-two-${seed8}-abcdefghijklmnop`
  const otherCredentialId = `cred-other-${seed8}-abcdefghijklmnop`
  const cred1LastUsedAt = new Date('2026-12-10T10:00:00.000Z')

  async function insertWebauthnCredential(options: {
    userId: string
    deviceId: string
    name: string
    credentialId: string
  }): Promise<string> {
    const rows: Array<{ id: string }> = await api.pgDataSource.query(
      `INSERT INTO sys_user_mfa
         (user_id, type, device_id, name, webauthn_credential_id, webauthn_public_key,
          webauthn_counter, status, last_used_at)
       VALUES ($1, 'webauthn', $2, $3, $4, $5, 0, true, $6)
       RETURNING id`,
      [
        options.userId,
        options.deviceId,
        options.name,
        options.credentialId,
        `encrypted-public-key-${seed8}`,
        options.name === cred1Name ? cred1LastUsedAt : null,
      ],
    )
    const [row] = rows
    if (!row) throw new Error('insert sys_user_mfa webauthn row failed')
    return row.id
  }

  async function listCredentials(): Promise<CredentialItem[]> {
    const res = await api.root('GET', api.apiPath('/system/user/mfa/webauthn/list'))
    expectOk(res, 'list own webauthn credentials')
    return bodyOf<{ items: CredentialItem[] }>(res).data.items
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)

    fixture = await registerRootUserFixture(app, api.pgDataSource, `webauthn-${seed8}`)
    otherFixture = await registerRootUserFixture(app, api.pgDataSource, `webauthn-other-${seed8}`)

    api.setAuth(await performHttpOpaqueLogin(api, app, fixture))
    // Round7：webauthn 解绑走敏感 step-up；给 fixture 一个 security email 锚点
    // （不参与 webauthn 因子断言），保证「未完成既有因子证明」用例仍能到达业务 40115。
    await seedSensitiveEmailAnchor(app, fixture.userId, 'webauthn')

    cred1Id = await insertWebauthnCredential({
      userId: fixture.userId,
      deviceId: `mfa-device-1-${seed8}`,
      name: cred1Name,
      credentialId: cred1CredentialId,
    })
    cred2Id = await insertWebauthnCredential({
      userId: fixture.userId,
      deviceId: `mfa-device-2-${seed8}`,
      name: cred2Name,
      credentialId: cred2CredentialId,
    })
    otherCredId = await insertWebauthnCredential({
      userId: otherFixture.userId,
      deviceId: `mfa-device-other-${seed8}`,
      name: `Other Passkey ${seed8}`,
      credentialId: otherCredentialId,
    })
  })

  afterAll(async () => {
    if (api !== undefined) {
      const userIds = [fixture?.userId, otherFixture?.userId].filter(
        (id): id is string => typeof id === 'string' && id !== '',
      )
      if (userIds.length > 0) {
        await api.pgDataSource.query('DELETE FROM sys_user_mfa WHERE user_id = ANY($1::uuid[])', [
          userIds,
        ])
        await api.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [userIds])
      }
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await cleanupRootUserFixture(api.pgDataSource, otherFixture)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(
        seed8,
        api.deviceId,
        fixture?.userId ?? '',
        otherFixture?.userId ?? '',
      )
    }
    await app.close()
  })

  it('list 未完成既有因子证明（无 verified 缓存 / 非 trusted 设备）→ 40115', async () => {
    const res = await api.root('GET', api.apiPath('/system/user/mfa/webauthn/list'))
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED)
  })

  it('同设备兄弟会话已验证但当前 sid 未验证 → list / unbind 均 40115（不借用设备级证明）', async () => {
    const cacheMfa = app.get(AppTechCacheMfaService)
    await cacheMfa.setVerifiedCache(fixture!.userId, api.deviceId, 'sibling-session-sid')

    try {
      const listRes = await api.root('GET', api.apiPath('/system/user/mfa/webauthn/list'))
      expect(bodyOf(listRes).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED,
      )

      const unbindRes = await api.root(
        'DELETE',
        api.apiPath(`/system/user/mfa/webauthn/unbind/${cred1Id}`),
      )
      expect(bodyOf(unbindRes).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED,
      )
    } finally {
      await cacheMfa.delVerifiedCache(fixture!.userId, api.deviceId)
    }
  })

  it('list：只返回本人凭证元数据（不含公钥密文 / counter），凭据 id 只回前缀', async () => {
    await api.seedMfaVerifiedCache(fixture!.userId)

    try {
      const items = await listCredentials()

      expect(items).toHaveLength(2)
      expect(items.map((item) => item.id).sort()).toEqual([cred1Id, cred2Id].sort())
      expect(items.some((item) => item.id === otherCredId)).toBe(false)

      const first = items.find((item) => item.id === cred1Id)
      expect(first).toMatchObject({
        id: cred1Id,
        name: cred1Name,
        deviceId: `mfa-device-1-${seed8}`,
        credentialIdPrefix: cred1CredentialId.slice(0, 8),
        status: true,
        lastUsedAt: AppDayjs(cred1LastUsedAt).format('YYYY-MM-DD HH:mm:ss'),
      })
      expect(typeof first?.createdAt).toBe('string')

      const raw = JSON.stringify(items)
      expect(raw).not.toContain('webauthnPublicKey')
      expect(raw).not.toContain('encrypted-public-key')
      expect(raw).not.toContain(cred1CredentialId)
      expect(raw).not.toContain(cred2CredentialId)
    } finally {
      // 恢复「无证明」初始态，供后续 unbind 40115 用例断言。
      await app.get(AppTechCacheMfaService).delVerifiedCache(fixture!.userId, api.deviceId)
    }
  })

  it('匿名请求（list / unbind）→ 40101', async () => {
    const listRes = await api.anon('GET', api.apiPath('/system/user/mfa/webauthn/list'))
    expect(bodyOf(listRes).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )

    const unbindRes = await api.anon(
      'DELETE',
      api.apiPath(`/system/user/mfa/webauthn/unbind/${cred1Id}`),
    )
    expect(bodyOf(unbindRes).code).toBe(
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED,
    )
  })

  it('未完成既有因子证明（无 verified 缓存 / 非 trusted 设备）→ 40115 且不删除', async () => {
    const res = await api.root('DELETE', api.apiPath(`/system/user/mfa/webauthn/unbind/${cred1Id}`))
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED)

    const rows: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_mfa WHERE user_id = $1',
      [fixture!.userId],
    )
    expect(rows[0]?.c).toBe(2)
  })

  it('不存在的凭证 id、其他用户的凭证 id → 40401（且他人凭证不受影响）', async () => {
    await api.seedMfaVerifiedCache(fixture!.userId)

    const unknown = await api.root(
      'DELETE',
      api.apiPath(`/system/user/mfa/webauthn/unbind/${randomUUID()}`),
    )
    expect(bodyOf(unknown).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)

    const other = await api.root(
      'DELETE',
      api.apiPath(`/system/user/mfa/webauthn/unbind/${otherCredId}`),
    )
    expect(bodyOf(other).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)

    const otherRows: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_mfa WHERE id = $1 AND user_id = $2',
      [otherCredId, otherFixture!.userId],
    )
    expect(otherRows[0]?.c).toBe(1)
  })

  it('解绑第一把凭据：行删除，但仍有第二把 → 账号 mfa_setup 保持 true', async () => {
    const res = await api.root('DELETE', api.apiPath(`/system/user/mfa/webauthn/unbind/${cred1Id}`))
    expectOk(res, 'unbind first webauthn credential')
    expect(bodyOf<boolean>(res).data).toBe(true)

    const rowExists: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_mfa WHERE id = $1',
      [cred1Id],
    )
    expect(rowExists[0]?.c).toBe(0)

    const userRows: Array<{ mfa_setup: boolean }> = await api.pgDataSource.query(
      'SELECT mfa_setup FROM sys_user WHERE id = $1',
      [fixture!.userId],
    )
    expect(userRows[0]?.mfa_setup).toBe(true)

    const items = await listCredentials()
    expect(items.map((item) => item.id)).toEqual([cred2Id])
  })

  it('解绑最后一把凭据：mfa_setup 同事务回落 false；再解绑 → 40401', async () => {
    const res = await api.root('DELETE', api.apiPath(`/system/user/mfa/webauthn/unbind/${cred2Id}`))
    expectOk(res, 'unbind last webauthn credential')
    expect(bodyOf<boolean>(res).data).toBe(true)

    const userRows: Array<{ mfa_setup: boolean }> = await api.pgDataSource.query(
      'SELECT mfa_setup FROM sys_user WHERE id = $1',
      [fixture!.userId],
    )
    expect(userRows[0]?.mfa_setup).toBe(false)

    const replay = await api.root(
      'DELETE',
      api.apiPath(`/system/user/mfa/webauthn/unbind/${cred2Id}`),
    )
    expect(bodyOf(replay).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)
    expect(await listCredentials()).toEqual([])
  })
})
