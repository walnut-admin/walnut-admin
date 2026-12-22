import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { ClientType, Realm, SystemPermissions } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { scanAuthMetadataHandlers } from './auth-metadata.scan'
import { AUTH_COVERAGE_REGISTRY, ROUTE_COVERAGE_EXEMPTIONS } from './permission-coverage.registry'

/**
 * Round17 · `PUT /system/user/mfa/totp/status` 统一为双域本人自助的防回归门禁。
 *
 * 旧实现：admin realm 走 `system:user:mfa:totp:updateStatus` 权限点、app realm 走
 * `SysUserMfaTotpStatusGuard` 直接放行（两套授权模型 + `@DynamicAuthorization` 例外）。
 * 现在：两个 realm 同一套本人自助授权 —— 仍要求已登录（`@RequireRealm(admin, app)` 只
 * 表达两域可登，未知 realm 仍被 RealmGuard / admission 拒）、`VisitorDeny`、account_critical
 * 敏感二次验证与服务层因子变更策略；不再挂管理权限点、不再有 realm 分支 guard。
 * 本 spec 钉住：准入元数据、账本归属、guard / 装饰器 / 权限点的移除，防止回退。
 */

const SERVER_ROOT = process.cwd()
const HANDLER = 'SysUserMfaTotpController.updateStatus'
const LEGACY_PERMISSION = 'system:user:mfa:totp:updateStatus'
const LEGACY_MENU_ID = '4a7dff98-8233-5f4e-863b-3b5d7f51bd4a'
const CONTROLLER_FILE = join(
  SERVER_ROOT,
  'apps/api/src/modules/system/identity/mfa/totp.controller.ts',
)
const LEGACY_GUARD_FILE = join(
  SERVER_ROOT,
  'apps/api/src/modules/system/identity/mfa/totp-status.guard.ts',
)
const IDENTITY_HTTP_MODULE = join(
  SERVER_ROOT,
  'apps/api/src/modules/system/identity/identity-http.module.ts',
)

const handlers = scanAuthMetadataHandlers()
const updateStatus = handlers.find((handler) => handler.handler === HANDLER)
const controllerSource = readFileSync(CONTROLLER_FILE, 'utf8')
/** 去注释后的源码：注释里允许解释「旧 guard 已退役」，但代码里不能残留执行点。 */
const controllerCode = controllerSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
const identityModuleSource = readFileSync(IDENTITY_HTTP_MODULE, 'utf8')

describe('round17 · TOTP status 统一为本人自助（无 realm 分叉 / 无管理权限点）', () => {
  it('准入元数据：两域可登（admin + app）且四端可用，非 Public、非 AuthenticatedOnly', () => {
    expect(updateStatus, `${HANDLER} 未进入准入元数据扫描`).toBeDefined()
    expect(updateStatus).toMatchObject({
      isPublic: false,
      authenticatedOnly: false,
    })
    expect(updateStatus?.realms).toEqual([Realm.ADMIN, Realm.APP])
    expect(updateStatus?.clientTypes).toEqual([
      ClientType.ADMIN_WEB,
      ClientType.ADMIN_DESKTOP,
      ClientType.MINIAPP,
      ClientType.MOBILE_APP,
    ])
    // 未知 realm 不在白名单内：`evaluateAccess` 对 realms=[admin,app] 的未知 realm 返回
    // 40122(realm_not_allowed)；此处固定白名单面，防止被改成空数组（空数组 = 任意 realm）。
    expect(updateStatus?.realms).not.toContain('unknown')
  })

  it('源码不再挂权限点 / @DynamicAuthorization / 自定义 realm 分支 guard', () => {
    expect(controllerCode).not.toContain('WalnutAdminDecoratorHasPermission')
    expect(controllerCode).not.toContain('DynamicAuthorization')
    expect(controllerCode).not.toContain('SysUserMfaTotpStatusGuard')
    expect(controllerCode).not.toContain('MFA_TOTP.UPDATE_STATUS')
    expect(controllerCode).not.toContain('USER.MFA_TOTP')
    // 旧 guard 文件与 provider 注册均已退役
    expect(existsSync(LEGACY_GUARD_FILE)).toBe(false)
    expect(identityModuleSource).not.toContain('SysUserMfaTotpStatusGuard')
  })

  it('账本：permission-exemption 登记（owner/reason/expiresAt），不再登记 dynamic-authorization', () => {
    const exemption = ROUTE_COVERAGE_EXEMPTIONS.find((entry) => entry.handler === HANDLER)
    expect(exemption, `${HANDLER} 缺少 permission-exemption 账本登记`).toBeDefined()
    expect(exemption?.owner).toBe('identity/mfa/totp')
    expect(exemption?.reason).toContain('self-service')
    expect(exemption?.reason).toContain('assertCanManageFactors')
    expect(Date.parse(exemption?.expiresAt ?? '')).toBeGreaterThan(Date.now())

    const dynamic = AUTH_COVERAGE_REGISTRY.filter(
      (entry) => entry.kind === 'dynamic-authorization' && entry.handler === HANDLER,
    )
    expect(dynamic, '旧 dynamic-authorization 例外未清理').toEqual([])
    expect(
      AUTH_COVERAGE_REGISTRY.some((entry) => entry.reason.includes('SysUserMfaTotpStatusGuard')),
      '账本理由仍提到已退役的 SysUserMfaTotpStatusGuard',
    ).toBe(false)
  })

  it('安全语义保留：敏感二次验证 + VisitorDeny 仍在 controller 方法上', () => {
    // 精确到方法块，避免被类级/其它方法的装饰器混淆。
    const start = controllerSource.indexOf("@Put('status')")
    const end = controllerSource.indexOf('async updateStatus', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const block = controllerSource.slice(start, end)

    expect(block).toContain('@WalnutAdminGuardRequireSensitive(')
    expect(block).toContain('@WalnutAdminDecoratorVisitorDeny()')
    expect(block).toContain('@WalnutTx()')
    expect(block).not.toContain('@UseGuards(')
    expect(block).not.toContain('@WalnutAdminDecoratorHasPermission(')
  })

  it('权限点已退役：contract 无该常量、seed 菜单 / 角色授权无残留', () => {
    expect(
      (SystemPermissions.USER as Record<string, unknown>).MFA_TOTP,
      'contract 仍保留已退役的 MFA_TOTP 权限组（contract:permissions 反孤儿会红）',
    ).toBeUndefined()

    const menuSource = readFileSync(join(SERVER_ROOT, 'db/seed/sys_menu.json'), 'utf8')
    const roleMenuSource = readFileSync(join(SERVER_ROOT, 'db/seed/sys_role_menu.json'), 'utf8')
    expect(menuSource).not.toContain(LEGACY_PERMISSION)
    expect(roleMenuSource).not.toContain(LEGACY_MENU_ID)
  })
})
