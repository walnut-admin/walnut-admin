import { describe, expect, it } from 'vitest'
import { scanAuthMetadataHandlers } from './auth-metadata.scan'
import { AUTHENTICATED_ONLY_LEDGER } from './permission-coverage.registry'

/**
 * 本人自助入口防回归（四端一致）：
 *
 * 任意账号在四端登录后都必须能拿 `/auth/permissions` 与 `/system/user/me/*` 等本人自助入口；
 * 这些入口一旦回退成需要静态权限点或仅某些载体可用，非管理账号会在准入 / 授权层被拒绝。
 * 判据：扫描结果必须是 authenticated-only（非 Public、非 RequireAccess），且逐 handler 有账本登记；
 * `/auth/keys` 不是自助入口：它由独立权限点 `app:shared:vendor:keys` 默认拒绝。
 */

const handlers = scanAuthMetadataHandlers()
const byHandler = new Map(handlers.map((handler) => [handler.handler, handler]))
const ledgerByHandler = new Map(AUTHENTICATED_ONLY_LEDGER.map((item) => [item.handler, item]))

const SELF_SERVICE_HANDLERS: readonly string[] = [
  'AuthController.getPermission',
  'SysUserMeController.updateProfile',
  'SysUserMeController.getMfaStatus',
  'SysUserMeController.getProfile',
  'SysUserMeController.switchRole',
  'SysUserMeController.switchRoleMode',
  'SysUserPreferenceController.basic',
  'SysUserPreferenceController.accessibility',
  'SysUserPreferenceController.theme',
  'SysUserPreferenceController.layout',
]

describe('本人自助入口：AuthenticatedOnly + 账本登记（四端一致）', () => {
  for (const key of SELF_SERVICE_HANDLERS) {
    it(`${key} 是 authenticated-only，不要求静态权限点`, () => {
      const handler = byHandler.get(key)

      expect(handler, `${key} 未进入准入元数据扫描`).toBeDefined()
      expect(handler, `${key} 不能是 Public（匿名可达）`).toMatchObject({
        isPublic: false,
        authenticatedOnly: true,
        access: false,
      })
    })

    it(`${key} 在 authenticated-only 账本登记 owner/reason/expiresAt`, () => {
      const entry = ledgerByHandler.get(key)

      expect(entry, `${key} 缺少 authenticated-only 账本登记`).toBeDefined()
      expect(entry?.owner.trim()).not.toBe('')
      expect(entry?.reason.trim()).not.toBe('')
      expect(entry?.expiresAt).toBe('2027-06-30')
      expect(entry === undefined ? Number.NaN : Date.parse(entry.expiresAt)).toBeGreaterThan(
        Date.now(),
      )
    })
  }

  it('/auth/keys 不是自助入口：RequireAccess + 独立权限点，默认拒绝', () => {
    expect(byHandler.get('AuthController.getSecretKeys')).toMatchObject({
      isPublic: false,
      authenticatedOnly: false,
      access: true,
      clientTypes: [],
    })
  })
})
