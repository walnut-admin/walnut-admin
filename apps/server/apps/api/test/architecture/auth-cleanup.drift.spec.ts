import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { SysUserDeviceEntity } from '@walnut-server/identity'
import { SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import * as ContractDomain from '@walnut/contract/domain'
import { getMetadataArgsStorage } from 'typeorm'
import { describe, expect, it } from 'vitest'

/**
 * 认证半成品清理门禁。
 *
 * 这些都是「代码还在、但业务语义已不存在」的遗留面：空壳 controller / 死路由、
 * 以 UI tab 命名的状态端点、未写入的 link_type 列、硬编码的信任期、自称伪需求的
 * TODO、以及登录与轮换共用的响应类型。行为测试覆盖不到「文件/常量不再存在」，
 * 这里用源码/反射做机械守卫，防止清理后又被加回来。
 */

const SERVER_ROOT = process.cwd()
const REPO_ROOT = resolve(SERVER_ROOT, '../..')

function readRepo(...segments: string[]): string {
  return readFileSync(resolve(REPO_ROOT, ...segments), 'utf8')
}

function readServer(...segments: string[]): string {
  return readFileSync(resolve(SERVER_ROOT, ...segments), 'utf8')
}

describe('auth 半成品清理门禁', () => {
  it('user_oauth 空壳 controller / 模块注册 / 死路由前缀都已删除', () => {
    expect(
      existsSync(
        resolve(SERVER_ROOT, 'apps/api/src/modules/system/identity/user_oauth.controller.ts'),
      ),
      'user_oauth.controller.ts 是无方法空壳，应删除',
    ).toBe(false)

    expect(
      readServer('apps/api/src/modules/system/identity/identity-http.module.ts'),
    ).not.toContain('SysUserOauthController')

    expect('USER_OAUTH' in SystemRoutes, 'routes.ts 仍在导出死前缀 USER_OAUTH').toBe(false)
  })

  it('security-tab2 收敛为正式的 me/mfa-status，且不再留 TODO', () => {
    expect('USER_ME_SECURITY_TAB2' in SystemEndpointRoutes, 'UI tab 命名的路由常量应移除').toBe(
      false,
    )
    expect('USER_ME_MFA_STATUS' in SystemEndpointRoutes, '正式 mfa-status 路由常量缺失').toBe(true)
    expect(
      (SystemEndpointRoutes as Record<string, string>).USER_ME_MFA_STATUS,
      'mfa-status 的 wire 路径必须与 controller 一致',
    ).toBe('/system/user/me/mfa-status')

    const controller = readServer('apps/api/src/modules/system/identity/user.me.controller.ts')
    expect(controller, 'user.me.controller 仍有 TODO').not.toMatch(/TODO/)
    expect(controller, 'user.me.controller 仍保留 security-tab2 命名').not.toContain(
      'security-tab2',
    )
    expect(controller).toContain("@Get('mfa-status')")
  })

  it('linkType 死字段已从实体 / DTO / 契约 / InitSchema 删除，并有删除迁移', () => {
    const entityColumns = getMetadataArgsStorage()
      .columns.filter((column) => column.target === SysUserDeviceEntity)
      .map((column) => column.propertyName)

    expect(entityColumns, 'sys_user_device 实体仍有 linkType 列').not.toContain('linkType')
    expect('DeviceLinkConst' in ContractDomain, 'contract 仍在导出无消费方的 DeviceLinkConst').toBe(
      false,
    )

    expect(readServer('libs/identity/src/user_device/dto/user_device.dto.ts')).not.toContain(
      'linkType',
    )
    expect(readServer('apps/api/migrations/1792922206018-InitSchema.ts')).not.toMatch(
      /link_type\s+varchar/,
    )

    const dropMigration = readdirSync(resolve(SERVER_ROOT, 'apps/api/migrations')).find((file) =>
      /Drop.*LinkType/i.test(file),
    )
    expect(dropMigration, '缺少删除 sys_user_device.link_type 的迁移').toBeDefined()
  })

  it('device trust 到期天数不再硬编码，TOTP unbind 不再自称伪需求', () => {
    const deviceRepo = readServer('libs/identity/src/user_device/repo/user_device.repo.service.ts')
    expect(deviceRepo, 'trustedExpiredDays = 30 硬编码仍在').not.toContain(
      'trustedExpiredDays = 30',
    )
    expect(deviceRepo, 'device repo 仍留 TODO').not.toMatch(/TODO/)

    const totpService = readServer('libs/identity/src/user_mfa/totp/totp.service.ts')
    expect(totpService, 'TOTP service 仍有 TODO').not.toMatch(/TODO/)
    expect(totpService, 'unbindTotp 是已实现语义，不应被删除').toContain('async unbindTotp(')

    const totpModal = readRepo('apps/admin/src/views/error/MfaRequired/totpModal.vue')
    expect(totpModal, 'TOTP 弹窗仍挂着无调用方的 onUnbind').not.toContain('onUnbind')
    expect(totpModal, 'TOTP 弹窗仍有 TODO').not.toMatch(/TODO/)
  })

  it('登录与令牌轮换的前端响应类型分离（AuthSuccessDTO / AuthTokenRotationDTO）', () => {
    const generated = readRepo('packages/generated/api-types/src/index.ts')
    expect(generated, '缺少 AuthTokenRotation 别名（轮换响应不是 AuthSuccessDTO）').toContain(
      "export type AuthTokenRotation = components['schemas']['AuthTokenRotationDTO']",
    )

    expect(readRepo('apps/admin/src/api/auth.ts'), 'refreshTokenAPI 仍用登录响应类型').toContain(
      'AuthTokenRotation',
    )
    expect(
      readRepo('apps/admin/src/api/auth/mfa.ts'),
      'MFA / TOTP / WebAuthn 轮换仍复用登录响应类型',
    ).not.toContain('AuthTokenPayload')

    const mfaController = readServer('apps/api/src/modules/auth/modules/mfa/mfa.controller.ts')
    expect(mfaController, 'mfa.controller 仍把 sid 描述成「共享契约里的可选字段」').not.toContain(
      'sid 是共享契约里的可选字段',
    )
  })

  it('半成品扫描：admin 安全设置与 identity 基础模型不再留占位 TODO', () => {
    const adminTODOFiles = [
      'apps/admin/src/views/me/tabs/security/tab1/index.vue',
      'apps/admin/src/views/me/tabs/security/tab2/index.vue',
      'apps/admin/src/views/me/tabs/security/tab4/index.vue',
      'apps/admin/src/views/error/MfaRequired/webauthnModal.vue',
    ]

    for (const file of adminTODOFiles) {
      expect(readRepo(file), `${file} 仍有 TODO 占位`).not.toMatch(/TODO/)
    }

    expect(
      readServer('libs/identity/src/shared/base.model.ts'),
      'base.model 仍有无人认领的 TODO 提问',
    ).not.toContain('TODO how did i exclude')

    expect(
      readServer('libs/identity/src/user/dto/user.dto.ts'),
      'user.dto 仍有无落点的 OSS TODO',
    ).not.toContain('TODO add oss prefix')
  })
})
