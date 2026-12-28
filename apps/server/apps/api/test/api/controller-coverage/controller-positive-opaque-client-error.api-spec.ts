import type { NestExpressApplication } from '@nestjs/platform-express'
import { randomUUID } from 'node:crypto'
import { digestLogIdentifier } from '@walnut-server/utils'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bodyOf, WalnutApiClient } from '../helpers/api-client'
import { createApiApp } from '../helpers/create-api-app'

/**
 * Round12.2 controller positive：两条 OPAQUE 客户端失败上报端点
 * （`/auth/opaque/login/client-error` 统一入口 + `/auth/opaque/user/login/client-error` legacy 别名）。
 * 契约是「恒返回 40103」——成功语义 = 受控错误信封（HTTP 200 / code=40103 / data=null）
 * + 按 `business.auth.opaque.<clientError>` 真实落库 `sys_log_auth`（type=opaque、success=false、真实原因 msg）。
 * 既有 spec 只覆盖枚举外 40099（unified）与合法值 40103（legacy，无落库断言）；本 spec 两条都补
 * 「合法上报 → 40103 + 审计行」与「非法 DTO → 40099 且不落库」。真实 Nest App + 隔离 PG/Redis，不 mock。
 */
const SEED8 = randomUUID().slice(0, 8)
const UNIFIED_USER = `ce-unified-${SEED8}`
const LEGACY_USER = `ce-legacy-${SEED8}`

interface AuditRow {
  type: string
  success: boolean
  identifier: string | null
  device_id: string | null
  msg: string | null
  client_type: string
  user_id: string | null
  user_name: string | null
}

describe('Round12.2 controller positive：OPAQUE client-error 上报（40103 契约 + sys_log_auth 审计落库）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient

  /** 审计 identifier 一律摘要（登录标识不落原文）；按输入 userName 查其摘要 */
  async function auditRows(userName: string): Promise<AuditRow[]> {
    return api.pgDataSource.query(
      `SELECT type, success, identifier, device_id, msg, client_type, user_id, user_name
         FROM sys_log_auth
        WHERE device_id = $1 AND identifier = $2
        ORDER BY authenticated_at ASC, id ASC`,
      [api.deviceId, digestLogIdentifier(userName)],
    )
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
  })

  afterAll(async () => {
    if (api !== undefined) {
      await api.pgDataSource.query('DELETE FROM sys_log_auth WHERE device_id = $1', [api.deviceId])
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = $1', [api.deviceId])
      await api.cleanupWalnutCacheKeys(SEED8, api.deviceId)
    }
    await app.close()
  })

  it('统一入口：合法上报 passwordError → 40103 信封 + sys_log_auth 落库（type=opaque / success=false / 原因为 passwordError）', async () => {
    const res = await api.anon('POST', api.apiPath('/auth/opaque/login/client-error'), {
      userName: UNIFIED_USER,
      clientError: 'passwordError',
    })

    expect(res.status).toBe(200)
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)
    expect(bodyOf(res).data).toBeNull()

    const rows = await auditRows(UNIFIED_USER)
    expect(rows.length, 'exactly one audit row for the report').toBe(1)
    expect(rows[0]).toMatchObject({
      type: 'opaque',
      success: false,
      identifier: digestLogIdentifier(UNIFIED_USER),
      device_id: api.deviceId,
      client_type: 'admin-web',
      user_id: null,
      user_name: null,
    })
    expect(rows[0]!.msg).toBeTypeOf('string')
    expect(rows[0]!.msg!.length).toBeGreaterThan(0)
  })

  it('统一入口：serverStaticKeyMismatch 同样 40103，且落库 msg 与 passwordError 不同（真实原因不被吞）', async () => {
    const res = await api.anon('POST', api.apiPath('/auth/opaque/login/client-error'), {
      userName: UNIFIED_USER,
      clientError: 'serverStaticKeyMismatch',
    })
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)
    expect(bodyOf(res).data).toBeNull()

    const rows = await auditRows(UNIFIED_USER)
    expect(rows.length, 'second report appends a second audit row').toBe(2)
    expect(rows.every((row) => row.type === 'opaque' && row.success === false)).toBe(true)
    const messages = new Set(rows.map((row) => row.msg))
    expect(messages.size, 'each clientError reason maps to its own audit message').toBe(2)
    for (const message of messages) {
      expect(message).toBeTypeOf('string')
      expect(message!.length).toBeGreaterThan(0)
    }
  })

  it('legacy 别名：合法上报 passwordError → 40103 信封 + sys_log_auth 落库（同一审计语义）', async () => {
    const res = await api.anon('POST', api.apiPath('/auth/opaque/user/login/client-error'), {
      userName: LEGACY_USER,
      clientError: 'passwordError',
    })

    expect(res.status).toBe(200)
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS)
    expect(bodyOf(res).data).toBeNull()

    const rows = await auditRows(LEGACY_USER)
    expect(rows.length).toBe(1)
    expect(rows[0]).toMatchObject({
      type: 'opaque',
      success: false,
      identifier: digestLogIdentifier(LEGACY_USER),
      device_id: api.deviceId,
      client_type: 'admin-web',
      user_id: null,
      user_name: null,
    })
    expect(rows[0]!.msg).toBeTypeOf('string')
    expect(rows[0]!.msg!.length).toBeGreaterThan(0)
  })

  it('DTO 校验失败（枚举外 / 缺 userName）：两条端点均 40099，且不产生 sys_log_auth 审计行', async () => {
    const badEnum = await api.anon('POST', api.apiPath('/auth/opaque/login/client-error'), {
      userName: UNIFIED_USER,
      clientError: 'not-a-real-error',
    })
    expect(bodyOf(badEnum).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)

    const missingUser = await api.anon(
      'POST',
      api.apiPath('/auth/opaque/user/login/client-error'),
      { clientError: 'passwordError' },
    )
    expect(bodyOf(missingUser).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)

    // 校验发生在 handler 之前：UNIFIED_USER 仍只有前两条合法上报的 2 行，legacy 仍为 1 行。
    expect((await auditRows(UNIFIED_USER)).length).toBe(2)
    expect((await auditRows(LEGACY_USER)).length).toBe(1)
  })
})
