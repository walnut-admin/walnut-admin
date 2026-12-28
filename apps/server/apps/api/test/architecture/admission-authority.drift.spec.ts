import type { Dirent } from 'node:fs'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

/**
 * 准入权威（drift）：
 * - 准入元数据只表达「Public / AuthenticatedOnly / RequireAccess / RequireClientType / AuthFlow」，
 *   准入守卫 `admission.guard.ts` 是唯一准入 owner，只读 AuthContext + AuthPolicyService；
 * - 40121 / 40122 抛出点集中在登记 owner（AdmissionGuard / admission policy / JWT 内核 / refresh /
 *   OAuth state / 显式 static 端点）；
 * - 登录、会话、刷新与授权决策统一消费 AuthPolicyService，不另建账号维度事实；
 * - 端策略按 `clientType` 单维缓存 / 读行；`resolveByClientType` 不进入决策链；
 * - 手写端准入（resolveClientContext / assertEndpointClientAllowed）零命中。
 */

const SERVER_ROOT = process.cwd()
const SOURCE_ROOTS = ['apps/api/src', 'libs']

/** 允许抛 / 映射 40121 / 40122 的文件（新增必须在这里说明 owner） */
const AUTH_2X_OWNERS = new Set([
  // 定义与全局错误映射
  'libs/exceptions/src/business/auth.ts',
  'libs/app-domain/src/error/error.controller.ts',
  // 准入决策 / 守卫 / JWT 内核 / 刷新 policy / OAuth state / 登录入口
  'libs/auth/src/modules/admission/auth-policy.service.ts',
  // 纯 resolver（决策码由 policy service / registration 映射为受控异常）
  'libs/auth/src/modules/admission/auth-policy.resolver.ts',
  // OTP 注册决策：只在策略读取失败时抛 40122（与 admission policy 同一 owner）
  'libs/auth/src/modules/otp/otp.service.ts',
  'libs/auth/src/modules/jwt/access-payload.validator.ts',
  'libs/auth/src/modules/jwt/jwt-access.guard.ts',
  'libs/auth/src/modules/refresh/shared/refresh.shared.service.ts',
  // 登录签发：端策略不可满足时在会话 / RT 创建前拒绝（40122）
  'libs/auth/src/modules/shared/shared.service.ts',
  // OPAQUE 登录入口：凭据证明后复读登录入口策略（40122 原样透传，不降级成 40103）
  'libs/auth/src/modules/opaque/user/opaque.user.service.ts',
  'libs/auth/src/modules/opaque/user/opaque.login.service.ts',
  // OPAQUE 客户端能力闸：声明不支持 opaqueClient 的载体（如伪造能力）受控拒绝
  'apps/api/src/modules/auth/modules/opaque/opaque.client-type.guard.ts',
  'libs/auth/src/modules/oauth/shared/oauth-state.service.ts',
  'libs/auth/src/modules/wechat/wechat-auth.service.ts',
  'libs/guards/src/guards/admission.guard.ts',
  // QR exchange：请求自报 clientType × 票内 web.clientType 的一致性（40121）。
  // 输入是已签发票上的服务端绑定值，不是匿名入口白名单；准入仍只由 AdmissionGuard 执行。
  'libs/auth/src/modules/login-intent/login-intent.qr.service.ts',
  // device claim：同一张票在领取时做「请求声明端 × 票内 web.clientType」一致性校验；
  // 票内值由服务端写入，不是匿名入口白名单。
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
    if (
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.spec.ts') &&
      !entry.name.endsWith('.test.ts')
    ) {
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

describe('admission-authority drift：手写准入调用点清零', () => {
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

describe('admission-authority drift：AdmissionGuard 输入面与决策 owner', () => {
  const guardFile = 'libs/guards/src/guards/admission.guard.ts'
  const guardCode = sourceByRelative.get(guardFile) ?? ''

  it('准入守卫只消费 AuthContext，不读 request.user', () => {
    expect(guardCode).not.toBe('')
    expect(guardCode).not.toMatch(/\b(?:request|req)\s*\.\s*user\b/)
  })

  it('准入守卫通过 AuthPolicyService 的 entry / access 决策，不复制判定链', () => {
    expect(guardCode).toContain('AuthPolicyService')
    expect(guardCode).toContain('evaluateEntry')
    expect(guardCode).toContain('evaluateAccess')
  })

  it('40121 / 40122 异常类只出现在 owner 白名单（含 40099 owner）', () => {
    const offenders = [...sourceByRelative.entries()]
      .filter(([, code]) =>
        /WalnutAdminExceptionClientMismatch|WalnutAdminExceptionClientNotAllowed/.test(code),
      )
      .map(([file]) => file)
      .filter((file) => !AUTH_2X_OWNERS.has(file))
      .filter((file) => !file.startsWith('libs/auth/src/modules/admission/__tests__/'))

    expect(
      offenders,
      `40121/40122 抛出点越界（只能由 AdmissionGuard / admission policy / JWT / refresh 拥有）：${offenders.join(', ')}`,
    ).toEqual([])
  })

  it('准入守卫不接管 40101 / 40120 / 40123 / 40124 的异常类', () => {
    for (const exception of [
      'WalnutAdminExceptionAccessTokenExpired',
      'WalnutAdminExceptionAuthzVersionStale',
      'WalnutAdminExceptionSessionAbsoluteExpired',
      'WalnutAdminExceptionRefreshTokenReuseDetected',
    ]) {
      expect(guardCode, `AdmissionGuard 不得抛 ${exception}`).not.toContain(exception)
    }
  })

  it('入口层（controller / strategy）不手写 40099', () => {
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

describe('admission-authority drift：决策消费同一服务 + 端策略单维', () => {
  it('jwt 内核、刷新与登录服务都消费同一个准入决策服务', () => {
    expect(sourceByRelative.get('libs/auth/src/modules/jwt/access-payload.validator.ts')).toContain(
      'evaluateIdentityConsistency',
    )
    expect(
      sourceByRelative.get('libs/auth/src/modules/refresh/shared/refresh.shared.service.ts'),
    ).toContain('evaluateRefresh')
    for (const file of [
      'libs/auth/src/modules/opaque/user/opaque.login.service.ts',
      'libs/auth/src/modules/oauth/shared/oauth-login.service.ts',
      'libs/auth/src/modules/otp/otp.service.ts',
    ]) {
      expect(sourceByRelative.get(file), `${file} 必须消费准入决策服务`).toContain(
        'assertLoginEntryAllowed',
      )
    }
  })

  it('决策链不得调用 resolveByClientType（只允许诊断 / 管理面）', () => {
    const offenders = [...sourceByRelative.entries()]
      .filter(
        ([file]) =>
          file.startsWith('libs/auth/src/modules/admission/') ||
          file.startsWith('libs/guards/src/'),
      )
      .filter(([, code]) => /resolveByClientType\s*\(/.test(code))
      .map(([file]) => file)

    expect(offenders, `决策链出现 resolveByClientType：${offenders.join(', ')}`).toEqual([])
  })

  it('策略缓存键 / 读行都只按 clientType 单维', () => {
    const service =
      sourceByRelative.get('libs/auth/src/modules/client/client-policy.service.ts') ?? ''
    expect(service).toContain('const key = clientType')
    expect(service).toContain('findByClientType(clientType')
    expect(service).toMatch(/resolve\(clientType: IWalnutAdminClientType\)/)

    const repo =
      sourceByRelative.get('libs/auth/src/modules/client/repo/client-policy.repo.service.ts') ?? ''
    expect(repo).toContain('client_type = :clientType')
    expect(repo).toContain('async findByClientType(clientType: IWalnutAdminClientType')
  })

  it('准入守卫不读写授权派生结论（无 isRoot / isVisitorOnly / effectiveRole* 预算）', () => {
    const code = sourceByRelative.get('libs/guards/src/guards/admission.guard.ts') ?? ''
    for (const pattern of [
      /\bisRoot\b/,
      /\bisVisitorOnly\b/,
      /\beffectiveRoleNames?\b/,
      /\beffectiveRoleMode\b/,
    ]) {
      expect(code, `AdmissionGuard 不得出现 ${String(pattern)}`).not.toMatch(pattern)
    }
  })
})
