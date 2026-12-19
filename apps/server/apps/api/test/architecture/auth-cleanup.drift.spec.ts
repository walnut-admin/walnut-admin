import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { SysUserDeviceEntity } from '@walnut-server/identity'
import { SystemEndpointRoutes, SystemRoutes } from '@walnut/contract'
import * as ContractDomain from '@walnut/contract/domain'
import { getMetadataArgsStorage } from 'typeorm'
import { describe, expect, it } from 'vitest'
import { AUTH_PIPELINE_GUARD_SEQUENCE } from './auth-pipeline.registry'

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

/**
 * K6 清理门禁：过渡开关 / 过渡装饰器 / 第二套判定 / 手写准入不再出现。
 * 只扫生产源码（`apps/api/src` + `libs`，排除 `__tests__` 与 `*.spec.ts`）；
 * 历史文档（plans / research / review）允许保留旧名字作为历史证据。
 */
const K6_SOURCE_ROOTS = ['apps/api/src', 'libs'] as const

/** 历史开关已彻底移除：生产源码零命中（仅 retired 账本保留名字） */
const LEGACY_AUTH_ENV_PATTERN = /AUTH_REALM_ENFORCE|AUTH_CLIENT_ENFORCE|AUTH_ADMISSION_OBLIGATIONS/
const RETIRED_ENV_LEDGER = 'libs/config/src/env-registry.ts'
const TRANSITION_DECORATOR_PATTERN = /SignFreeNative|CapFreeNative/
const HANDWRITTEN_ADMISSION_PATTERN = /resolveClientContext|assertEndpointClientAllowed/
const REQUEST_USER_PATTERN = /\b(?:request|req)\s*\.\s*user\b/

/** guard 类 → 源码文件（phase 门禁读源码用；新增 guard 必须在这里登记） */
const GUARD_SOURCE_FILES: Record<string, string> = {
  WalnutAdminGuardIP: 'libs/guards/src/guards/ip.guard.ts',
  WalnutAdminGuardSecurity: 'libs/guards/src/guards/security.guard.ts',
  WalnutAdminGuardDevice: 'libs/guards/src/guards/device.guard.ts',
  WalnutAdminGuardRisk: 'libs/guards/src/guards/risk.guard.ts',
  WalnutAdminGuardCap: 'libs/guards/src/guards/cap.guard.ts',
  JwtAccessGuard: 'libs/auth/src/modules/jwt/jwt-access.guard.ts',
  WalnutAdminGuardRealm: 'libs/guards/src/guards/realm.guard.ts',
  WalnutAdminGuardMFA: 'libs/guards/src/guards/mfa.guard.ts',
  WalnutAdminGuardSign: 'libs/guards/src/guards/sign.guard.ts',
  WalnutAdminGuardLock: 'libs/guards/src/guards/lock.guard.ts',
  WalnutAdminGuardThrottler: 'libs/guards/src/guards/throttler.guard.ts',
  WalnutAdminGuardAuthorization: 'libs/guards/src/guards/authorization.guard.ts',
}

function walkProductionSource(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-stage') {
      continue
    }

    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue
      walkProductionSource(abs, out)
      continue
    }

    if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) {
      out.push(abs)
    }
  }

  return out
}

function stripTsComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const k6SourceFiles = K6_SOURCE_ROOTS.flatMap((root) =>
  walkProductionSource(resolve(SERVER_ROOT, root)),
).map((abs) => ({
  file: abs.slice(SERVER_ROOT.length + 1).replaceAll('\\', '/'),
  code: stripTsComments(readFileSync(abs, 'utf8')),
}))

describe('k6 清理门禁：旧开关 / 过渡装饰器 / 手写准入不再出现', () => {
  it('旧 env（AUTH_*_ENFORCE / AUTH_ADMISSION_OBLIGATIONS）生产源码零命中（账本除外）', () => {
    const offenders = k6SourceFiles
      .filter(({ file }) => file !== RETIRED_ENV_LEDGER)
      .filter(({ code }) => LEGACY_AUTH_ENV_PATTERN.test(code))
      .map(({ file }) => file)

    expect(
      offenders,
      `旧 AUTH_*_ENFORCE / AUTH_ADMISSION_OBLIGATIONS 仍在：${offenders.join(', ')}`,
    ).toEqual([])
  })

  it('signFreeNative / CapFreeNative 过渡装饰器零命中', () => {
    const offenders = k6SourceFiles
      .filter(({ code }) => TRANSITION_DECORATOR_PATTERN.test(code))
      .map(({ file }) => file)

    expect(offenders, `过渡装饰器残留：${offenders.join(', ')}`).toEqual([])
  })

  it('resolveClientContext / assertEndpointClientAllowed 手写准入零命中', () => {
    const offenders = k6SourceFiles
      .filter(({ code }) => HANDWRITTEN_ADMISSION_PATTERN.test(code))
      .map(({ file }) => file)

    expect(offenders, `手写准入残留：${offenders.join(', ')}`).toEqual([])
  })

  it('jwt 之前的 guard 不读 request.user（同一类在后续 phase 注册才豁免）', () => {
    const earlyPhases = new Set(['pre-auth', 'authentication'])
    const offenders: string[] = []

    for (const entry of AUTH_PIPELINE_GUARD_SEQUENCE) {
      if (!earlyPhases.has(entry.phase)) continue

      const relative = GUARD_SOURCE_FILES[entry.className]
      if (relative === undefined) {
        offenders.push(`${entry.className}（未登记源码文件）`)
        continue
      }

      const code = stripTsComments(readServer(relative))
      if (!REQUEST_USER_PATTERN.test(code)) continue

      // phase 白名单：同一 guard 还注册在 post-auth / admission / authorization /
      // throttling 时才允许在 pre-auth 读 request.user 做 stage 分支（Risk / Cap）。
      const dualPhase = AUTH_PIPELINE_GUARD_SEQUENCE.some(
        (candidate) => candidate.className === entry.className && !earlyPhases.has(candidate.phase),
      )

      if (!dualPhase) {
        offenders.push(`${entry.className} (${relative}, phase=${entry.phase})`)
      }
    }

    expect(offenders, `JWT 之前读取 request.user：\n${offenders.join('\n')}`).toEqual([])
  })
})
