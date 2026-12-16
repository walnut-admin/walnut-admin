import type { Dirent } from 'node:fs'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

/**
 * K4 · realm / clientType 判定来源（drift）。
 *
 * 判据（auth-kernel-refactor-plan K4）：
 * - controller / strategy / service 不再手写端白名单（`resolveClientContext` /
 *   `assertEndpointClientAllowed` 清零）；
 * - 40121 / 40122 的抛出点只在白名单文件（RealmGuard / admission policy / JWT 内核 /
 *   refresh policy / OAuth state / wechat 账号域 / 显式 static 端点）；
 * - `libs/guards` 的 RealmGuard 只读 AuthContext，不读 `request.user`（重复 K1 边界）。
 */

const SERVER_ROOT = process.cwd()
const SOURCE_ROOTS = ['apps/api/src', 'libs']

/** 允许抛 / 映射 40121 / 40122 的文件（新增必须在这里说明 owner） */
const AUTH_2X_OWNERS = new Set([
  // 定义与全局错误映射
  'libs/exceptions/src/business/auth.ts',
  'libs/app-domain/src/error/error.controller.ts',
  // 准入决策 / 守卫 / JWT 内核 / 刷新 policy / OAuth state / wechat 账号域
  'libs/auth/src/modules/admission/auth-policy.service.ts',
  // 纯 resolver（决策码由 policy service / registration 映射为受控异常）
  'libs/auth/src/modules/admission/auth-policy.resolver.ts',
  // OTP 注册决策：只在策略读取失败时抛 40122（与 admission policy 同一 owner）
  'libs/auth/src/modules/otp/otp.service.ts',
  'libs/auth/src/modules/jwt/access-payload.validator.ts',
  'libs/auth/src/modules/jwt/jwt-access.guard.ts',
  'libs/auth/src/modules/refresh/shared/refresh.shared.service.ts',
  // 登录签发：端策略不可满足时在会话/RT 创建前拒绝（40122）
  'libs/auth/src/modules/shared/shared.service.ts',
  // OPAQUE 登录入口：凭据证明后复读登录入口策略（40122/40137 原样透传，不降级成 40103）
  'libs/auth/src/modules/opaque/user/opaque.user.service.ts',
  // 统一 OPAQUE 登录（admin + app）：同一入口策略拒绝原样透传（40122/40137）
  'libs/auth/src/modules/opaque/user/opaque.login.service.ts',
  // OPAQUE 客户端能力闸：miniapp（opaqueClient:false）在 observe 模式同样受控拒绝 40122
  'apps/api/src/modules/auth/modules/opaque/opaque.client-type.guard.ts',
  'libs/auth/src/modules/oauth/shared/oauth-state.service.ts',
  'libs/auth/src/modules/wechat/wechat-auth.service.ts',
  'libs/guards/src/guards/realm.guard.ts',
  // static 端点：小程序签名材料只允许 miniapp 端读取
  'apps/api/src/modules/security/sign/miniapp-sign.controller.ts',
  // QR exchange：请求自报 clientType × 票内 web.clientType 的一致性（计划 §3.1 要求 40121）。
  // 输入是已签发票上的服务端绑定值，不是匿名入口白名单；准入仍只由 RealmGuard 执行。
  'libs/auth/src/modules/login-intent/login-intent.qr.service.ts',
  // device claim：同一张票在领取时做「请求声明端 × 票内 web.clientType」一致性校验
  // （与 QR exchange 同一口径）；票内值由服务端写入，不是匿名入口白名单。
  'libs/auth/src/modules/login-intent/login-intent.device.service.ts',
])

/** 登录入口目录：这些文件不得再 import client-context（手写准入） */
const AUTH_ENTRY_ROOTS = [
  'apps/api/src/modules/auth/modules/otp',
  'apps/api/src/modules/auth/modules/opaque',
  'apps/api/src/modules/auth/modules/google',
  'apps/api/src/modules/auth/modules/wechat',
  'apps/api/src/modules/auth/modules/oauth',
  'libs/auth/src/modules/otp',
  'libs/auth/src/modules/opaque',
  'libs/auth/src/modules/google',
  'libs/auth/src/modules/wechat',
]

function walk(dir: string, out: string[] = []): string[] {
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }

  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-stage') {
      continue
    }
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue
      walk(abs, out)
      continue
    }
    if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) {
      out.push(abs)
    }
  }

  return out
}

function toRepoRelative(abs: string): string {
  return abs.slice(resolve(SERVER_ROOT).length + 1).replaceAll('\\', '/')
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const sourceFiles = SOURCE_ROOTS.flatMap((root) => walk(resolve(SERVER_ROOT, root)))
const sourceByRelative = new Map(
  sourceFiles.map((abs) => [toRepoRelative(abs), stripComments(readFileSync(abs, 'utf8'))]),
)

describe('realm-decision-source drift：手写准入调用点清零', () => {
  it('apps/api/src + libs 内不再出现 resolveClientContext / assertEndpointClientAllowed', () => {
    const offenders = [...sourceByRelative.entries()]
      .filter(([, code]) => /resolveClientContext|assertEndpointClientAllowed/.test(code))
      .map(([file]) => file)

    expect(offenders, `手写端准入仍在：${offenders.join(', ')}`).toEqual([])
  })

  it('登录入口目录不再 import 旧的手写准入函数', () => {
    const offenders = [...sourceByRelative.entries()]
      .filter(([file]) => AUTH_ENTRY_ROOTS.some((root) => file.startsWith(root)))
      .filter(([, code]) =>
        /import\s*(?:type\s*)?\{[^}]*\b(?:resolveClientContext|assertEndpointClientAllowed)\b/.test(
          code,
        ),
      )
      .map(([file]) => file)

    expect(offenders).toEqual([])
  })
})

describe('realm-decision-source drift：4012x 抛出点 owner', () => {
  it('异常类 ClientMismatch / ClientNotAllowed 只出现在白名单文件', () => {
    const offenders = [...sourceByRelative.entries()]
      .filter(([, code]) =>
        /WalnutAdminExceptionClientMismatch|WalnutAdminExceptionClientNotAllowed/.test(code),
      )
      .map(([file]) => file)
      .filter((file) => !AUTH_2X_OWNERS.has(file))
      .filter((file) => !file.startsWith('libs/auth/src/modules/admission/__tests__/'))

    expect(
      offenders,
      `40121/40122 抛出点越界（只能由 RealmGuard / admission policy / JWT / refresh 拥有）：${offenders.join(', ')}`,
    ).toEqual([])
  })

  it('准入守卫不接管 40101 / 40120 / 40123 / 40124 的异常类', () => {
    const code = sourceByRelative.get('libs/guards/src/guards/realm.guard.ts') ?? ''

    for (const exception of [
      'WalnutAdminExceptionAccessTokenExpired',
      'WalnutAdminExceptionAuthzVersionStale',
      'WalnutAdminExceptionSessionAbsoluteExpired',
      'WalnutAdminExceptionRefreshTokenReuseDetected',
    ]) {
      expect(code, `RealmGuard 不得抛 ${exception}`).not.toContain(exception)
    }
  })

  it('jwt 内核、刷新与登录服务都消费同一个准入决策服务', () => {
    expect(sourceByRelative.get('libs/auth/src/modules/jwt/access-payload.validator.ts')).toContain(
      'evaluateIdentityConsistency',
    )
    expect(
      sourceByRelative.get('libs/auth/src/modules/refresh/shared/refresh.shared.service.ts'),
    ).toContain('evaluateRefresh')
    expect(sourceByRelative.get('libs/auth/src/modules/shared/shared.service.ts')).toContain(
      'assertCarrierRealm',
    )
  })
})
