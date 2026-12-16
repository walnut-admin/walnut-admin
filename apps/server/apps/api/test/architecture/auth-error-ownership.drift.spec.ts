import type { Dirent } from 'node:fs'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

/**
 * K4 · 4012x 错误码 owner（drift）。
 *
 * 40121 = 身份不一致 / realm facts（JWT 内核 + 刷新 policy + RealmGuard all）；
 * 40122 = 端点 realm/client 不允许（RealmGuard all + 入口白名单 + OAuth state 绑定）。
 * 其他刷新码 40101/40102/40120/40123/40124 不进入 RealmGuard。
 */

const SERVER_ROOT = process.cwd()
const SOURCE_ROOTS = ['apps/api/src', 'libs']

const CODE_OWNERS: Record<string, readonly string[]> = {
  '40121': [
    'libs/auth/src/modules/admission/auth-policy.service.ts',
    'libs/auth/src/modules/jwt/access-payload.validator.ts',
    'libs/auth/src/modules/refresh/shared/refresh.shared.service.ts',
    'libs/guards/src/guards/realm.guard.ts',
    'libs/exceptions/src/business/auth.ts',
    'libs/app-domain/src/error/error.controller.ts',
    // WS 握手：消费 policy decision 的 40121 语义（socket.io 只能回 Error）
    'apps/api/src/socket/socket.middleware.ts',
    // 只读策略目录投影（auth.kernel-error-ownership 文档表，不抛出）
    'libs/auth/src/modules/policy-center/policy-center.registry.ts',
  ],
  '40122': [
    'libs/auth/src/modules/admission/auth-policy.service.ts',
    // 纯 resolver：只产出受控决策码（40122）供 policy service / registration 消费
    'libs/auth/src/modules/admission/auth-policy.resolver.ts',
    // OTP 注册策略读取失败：共享入口 fail-closed（由 evaluateRegistration 决策 40122 映射）
    'libs/auth/src/modules/otp/otp.service.ts',
    'libs/auth/src/modules/jwt/access-payload.validator.ts',
    'libs/auth/src/modules/refresh/shared/refresh.shared.service.ts',
    'libs/auth/src/modules/oauth/shared/oauth-state.service.ts',
    'libs/auth/src/modules/wechat/wechat-auth.service.ts',
    'libs/guards/src/guards/realm.guard.ts',
    'apps/api/src/modules/security/sign/miniapp-sign.controller.ts',
    'libs/exceptions/src/business/auth.ts',
    'libs/app-domain/src/error/error.controller.ts',
    // 只读策略目录投影（auth.kernel-error-ownership 文档表，不抛出）
    'libs/auth/src/modules/policy-center/policy-center.registry.ts',
  ],
}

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

const sourceByRelative = new Map(
  SOURCE_ROOTS.flatMap((root) => walk(resolve(SERVER_ROOT, root))).map((abs) => [
    toRepoRelative(abs),
    stripComments(readFileSync(abs, 'utf8')),
  ]),
)

describe('auth-error-ownership drift：40121 / 40122 抛出点', () => {
  for (const [code, owners] of Object.entries(CODE_OWNERS)) {
    it(`${code} 只出现在 owner 白名单`, () => {
      const offenders = [...sourceByRelative.entries()]
        .filter(([file]) => !file.endsWith('.d.ts'))
        .filter(([file]) => !file.includes('/metrics/') && !file.includes('/i18n'))
        .filter(([, source]) => new RegExp(`\\b${code}\\b`).test(source))
        .map(([file]) => file)
        .filter((file) => !owners.includes(file))

      expect(offenders, `${code} 抛出点越界：${offenders.join(', ')}`).toEqual([])
    })
  }

  it('准入守卫不抛 40101/40120/40123/40124 的异常类', () => {
    const code = sourceByRelative.get('libs/guards/src/guards/realm.guard.ts') ?? ''
    const forbidden = [
      'WalnutAdminExceptionAccessTokenExpired',
      'WalnutAdminExceptionAuthzVersionStale',
      'WalnutAdminExceptionSessionAbsoluteExpired',
      'WalnutAdminExceptionRefreshTokenReuseDetected',
    ]

    for (const name of forbidden) {
      expect(code).not.toContain(name)
    }
  })

  it('40099 不再由登录 controller / strategy 手写抛出（entry 只有 RealmGuard）', () => {
    const offenders = [...sourceByRelative.entries()]
      .filter(([file]) => /controller\.ts$|strategy\.ts$/.test(file))
      .filter(([file]) =>
        /apps\/api\/src\/modules\/auth\/|\/modules\/(?:otp|opaque|google|wechat)\//.test(file),
      )
      .filter(([, source]) => /WalnutAdminExceptionRequestDataError/.test(source))
      .map(([file]) => file)

    expect(offenders, `入口层仍有手写 40099：${offenders.join(', ')}`).toEqual([])
  })
})
