import { describe, expect, it } from 'vitest'
import { scanAuthMetadataHandlers } from './auth-metadata.scan'
import { AUTHENTICATED_ONLY_LEDGER } from './permission-coverage.registry'

/**
 * B2 / K3.5 修正 · app realm 自助入口防回归。
 *
 * miniapp / mobile-app 登录后必须能拿 `/auth/permissions` 与 `/system/user/me/*`；
 * 这些入口一旦回退成 `@RequireRealm(Realm.ADMIN)`，app realm 会在准入层被 40122 拒绝。
 * 判据：扫描结果必须是 authenticated-only（非 Public、无 realm），且逐 handler 有账本登记；
 * `/auth/keys` 仍不是自助入口：Round6 起它跨 admin / app 两域、由独立权限点
 * `app:shared:vendor:keys` 默认拒绝（不再用 admin-only realm + root/developer 角色门）。
 */

const handlers = scanAuthMetadataHandlers()
const byHandler = new Map(handlers.map((handler) => [handler.handler, handler]))
const ledgerByHandler = new Map(AUTHENTICATED_ONLY_LEDGER.map((item) => [item.handler, item]))

const APP_REALM_SELF_SERVICE_HANDLERS: readonly string[] = [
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

describe('b2 · app realm 自助入口（K3.5 修正防回归）', () => {
  for (const key of APP_REALM_SELF_SERVICE_HANDLERS) {
    it(`${key} 是 authenticated-only，不挂 admin realm`, () => {
      const handler = byHandler.get(key)

      expect(handler, `${key} 未进入准入元数据扫描`).toBeDefined()
      expect(handler, `${key} 不能是 Public（匿名可达）`).toMatchObject({
        isPublic: false,
        authenticatedOnly: true,
        realms: [],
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

  it('/auth/keys 不是自助入口，但跨 admin / app 两域且不再 admin-only', () => {
    expect(byHandler.get('AuthController.getSecretKeys')).toMatchObject({
      isPublic: false,
      authenticatedOnly: false,
      realms: ['admin', 'app'],
    })
  })
})
