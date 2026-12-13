import type { Dirent } from 'node:fs'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

/**
 * K7a · realm 权威（drift）：realm 只来自账号 `user.realm`。
 *
 * `getRealmByClientType` 仍然保留（K7a 不删，避免与 K7b 冲突），但只允许出现在
 * **注册默认 / 历史解释 / 策略表 / 测试** 这些明确登记的位置。登录、会话、刷新、
 * 数据权限等决策链新增使用即红 —— 那些链路必须消费 `user.realm` / `payload.realm`。
 *
 * K7b 放宽载体域时，把这里的 allowlist 收紧即可；这份清单就是「剩余使用点」的
 * 唯一真源（与 `realm-decision-source.drift.spec.ts` 互补：那份管 4012x 抛出点）。
 */

const SERVER_ROOT = process.cwd()
const REPO_ROOT = resolve(SERVER_ROOT, '../..')
const SERVER_ROOTS = ['apps/api/src', 'libs']
const CONTRACT_ROOT = resolve(REPO_ROOT, 'packages/platform-any/contract/src')

interface IAllowedUse {
  file: string
  reason: string
}

/**
 * 允许使用 `getRealmByClientType` 的文件（仓库相对路径）。
 * 新增条目必须写清「为什么它不是 realm 权威决策」；K7b 只允许继续缩短。
 */
const ALLOWED_USES: readonly IAllowedUse[] = [
  {
    file: 'packages/platform-any/contract/src/client.ts',
    reason: '定义 + resolveByClientType 的历史解释（K7b 只留诊断 / 迁移兼容）',
  },
  {
    file: 'libs/auth/src/modules/client/client-policy.service.ts',
    reason: 'resolveByClientType 仅诊断 / 管理面使用（决策链必须显式传 realm）',
  },
  {
    file: 'libs/auth/src/modules/admission/auth-policy.service.ts',
    reason: '匿名入口声明端 / pre-auth CAP 的 legacy 解释（尚无账号 realm 可读）',
  },
  {
    file: 'libs/system/src/logs/auth/shared/log.auth.shared.service.ts',
    reason: '匿名登录审计没有账号时的历史回退（无 user 可读）',
  },
  {
    file: 'apps/api/src/modules/security/sign/miniapp-sign.controller.ts',
    reason: '小程序签名静态端点（miniapp 专属，历史静态白名单）',
  },
]

/**
 * 这些文件是 realm 权威决策链：**任何** `getRealmByClientType` 使用都必须红，
 * 即使有人把它加进 ALLOWED_USES 也不应通过（登记录入需要改这份名单并说明）。
 */
const DECISION_FILES = [
  'libs/auth/src/modules/otp/otp.service.ts',
  'libs/auth/src/modules/app-password/app-password.service.ts',
  'libs/auth/src/modules/wechat/wechat-auth.service.ts',
  'libs/auth/src/modules/shared/shared.service.ts',
  'libs/auth/src/modules/refresh/shared/refresh.shared.service.ts',
  'libs/auth/src/modules/jwt/access-payload.validator.ts',
  'libs/auth/src/modules/jwt/jwt-access.strategy.ts',
  'libs/auth/src/modules/admission/auth-policy.service.ts#realm-authority-functions',
  'libs/guards/src/authorization/rbac-authorization.provider.ts',
  'libs/auth/src/modules/maintenance/session-maintenance.service.ts',
  'libs/auth/src/modules/maintenance/session-maintenance.basic.repository.ts',
  'libs/auth/src/modules/client/client-context.ts',
  'apps/api/src/middleware/src/auth-context.middleware.ts',
  'libs/auth/src/modules/login-intent/login-intent.qr.service.ts',
  'libs/auth/src/modules/login-intent/login-intent.device.service.ts',
  'libs/identity/src/user/shared/user.shared.service.ts',
] as const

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

function toServerRelative(abs: string): string {
  return abs.slice(resolve(SERVER_ROOT).length + 1).replaceAll('\\', '/')
}

function toRepoRelative(abs: string): string {
  return abs.slice(REPO_ROOT.length + 1).replaceAll('\\', '/')
}

/** 去注释：文档里的「不要再用 getRealmByClientType」不算使用点 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const serverFiles = SERVER_ROOTS.flatMap((root) => walk(resolve(SERVER_ROOT, root)))
const contractFiles = walk(CONTRACT_ROOT)

const sourceByRepoRelative = new Map<string, string>()
for (const abs of serverFiles) {
  sourceByRepoRelative.set(toServerRelative(abs), stripComments(readFileSync(abs, 'utf8')))
}
for (const abs of contractFiles) {
  sourceByRepoRelative.set(toRepoRelative(abs), stripComments(readFileSync(abs, 'utf8')))
}

const USES = /getRealmByClientType\s*\(/g

describe('realm-authority drift：getRealmByClientType 使用点', () => {
  it('只允许出现在登记过的注册默认 / 历史解释 / 策略面文件', () => {
    const allowed = new Set(ALLOWED_USES.map((entry) => entry.file))
    const offenders = [...sourceByRepoRelative.entries()]
      .filter(([, code]) => {
        USES.lastIndex = 0
        return USES.test(code)
      })
      .map(([file]) => file)
      .filter((file) => !allowed.has(file))

    expect(
      offenders,
      `realm 权威决策链不得使用 getRealmByClientType（realm 来自 user.realm）：${offenders.join(', ')}`,
    ).toEqual([])
  })

  it('allowlist 不含过期条目（文件已清理 / 不存在）', () => {
    const stale = ALLOWED_USES.filter((entry) => {
      const code = sourceByRepoRelative.get(entry.file)
      if (code === undefined) return true
      USES.lastIndex = 0
      return !USES.test(code)
    }).map((entry) => entry.file)

    expect(stale, `请删除已无使用的 allowlist 条目：${stale.join(', ')}`).toEqual([])
  })

  it('登录 / 会话 / 刷新 / 数据权限决策文件零使用', () => {
    // auth-policy 整文件仍允许端点 / CAP / MFA 策略使用 legacy 映射；
    // 登录身份与 AT×会话一致性这几个方法内部必须零使用。
    const authPolicySlices = [
      ['assertLoginEntryRealm', 'assertCarrierRealm'],
      ['assertCarrierRealm', 'evaluateIdentityConsistency'],
      ['evaluateIdentityConsistency', 'evaluateRefresh'],
    ] as const

    const offenders = DECISION_FILES.filter((file) => {
      const actual = file.split('#')[0]!
      const code = sourceByRepoRelative.get(actual)
      if (code === undefined) return false
      if (file.includes('#realm-authority-functions')) {
        return authPolicySlices.some(([startName, endName]) => {
          const start = code.indexOf(startName)
          const end = code.indexOf(endName, start)
          const slice = start < 0 ? '' : code.slice(start, end < 0 ? undefined : end)
          return /getRealmByClientType/.test(slice)
        })
      }
      USES.lastIndex = 0
      return USES.test(code)
    })

    expect(offenders, `决策链出现 realm 推导：${offenders.join(', ')}`).toEqual([])
  })
})

describe('realm-authority drift：K7b 策略键 (realm, clientType)', () => {
  it('决策链不得调用 resolveByClientType（只允许诊断 / 管理面）', () => {
    const offenders = [...sourceByRepoRelative.entries()]
      .filter(([file]) => !file.includes('__tests__') && !file.endsWith('.spec.ts'))
      .filter(
        ([file]) =>
          file.startsWith('libs/auth/src/modules/admission/') ||
          file.startsWith('libs/guards/src/'),
      )
      .filter(([, code]) => /resolveByClientType\s*\(/.test(code))
      .map(([file]) => file)

    expect(offenders, `决策链出现 resolveByClientType：${offenders.join(', ')}`).toEqual([])
  })

  it('策略缓存键 / 读行都显式带 realm', () => {
    const service =
      sourceByRepoRelative.get('libs/auth/src/modules/client/client-policy.service.ts') ?? ''
    expect(service).toMatch(/\$\{realm\}:\$\{clientType\}/)
    expect(service).toContain('findByRealmAndClientType(realm, clientType')

    const repo =
      sourceByRepoRelative.get('libs/auth/src/modules/client/repo/client-policy.repo.service.ts') ??
      ''
    expect(repo).toContain('realm = :realm AND client_type = :clientType')
    expect(repo).not.toContain('getRealmByClientType')
  })
})

describe('realm-authority drift：可推导 realm 的类型字段已删除', () => {
  it('authContext 类型声明不含 derivedRealm / ClientContext.realm', () => {
    const dts = readFileSync(
      resolve(SERVER_ROOT, 'libs/types/src/walnut-admin/auth-context.d.ts'),
      'utf8',
    )
    expect(dts).not.toContain('derivedRealm')

    const context = sourceByRepoRelative.get('libs/auth/src/modules/client/client-context.ts') ?? ''
    const body =
      context.match(/interface\s+IWalnutAdminClientContext\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(body).not.toMatch(/\brealm\b/)
  })

  it('realmFacts / identity consistency 决策不含 realmMismatch 分支', () => {
    const validator =
      sourceByRepoRelative.get('libs/auth/src/modules/jwt/access-payload.validator.ts') ?? ''
    expect(validator).not.toContain('realmMismatch')
    expect(validator).not.toContain('derivedRealm')

    const policy =
      sourceByRepoRelative.get('libs/auth/src/modules/admission/auth-policy.service.ts') ?? ''
    const consistency = policy.slice(policy.indexOf('evaluateIdentityConsistency'))
    expect(consistency.slice(0, consistency.indexOf('evaluateRefresh'))).not.toContain(
      'getRealmByClientType',
    )
  })
})
