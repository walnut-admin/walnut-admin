import type { Dirent } from 'node:fs'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SERVER_ROOT } from './module-graph'

/**
 * K0 · AuthContext 写入边界（drift）：
 * 1. 只有 middleware 能创建/替换 `req.auth`；其余代码只调 writer setter 或只读；
 * 2. 只有 middleware / DeviceGuard / finalize / context barrel 能 import writer；
 * 3. subject 与 writer 不得出现 isRoot / isVisitorOnly / effective* 等授权派生结论
 *    （必须由 K1/K5 的 AuthorizationProvider 实时计算，JWT 预算会重新打开提权面）；
 * 4. K0 零行为保护：40101 断言被 stage='post-auth' 门控；middleware 在 CookieParser /
 *    Fingerprint 之后、finalize 在 ALS 之前注册；K1 写 stage 后才启用该断言。
 */

const WRITER_FILE = 'libs/auth/src/modules/context/auth-context.writer.ts'
const CONTEXT_BARREL_FILE = 'libs/auth/src/modules/context/index.ts'
const MIDDLEWARE_FILE = 'apps/api/src/middleware/src/auth-context.middleware.ts'
const DEVICE_GUARD_FILE = 'libs/guards/src/guards/device.guard.ts'
const FINALIZE_FILE = 'libs/guards/src/interceptors/request/auth-context-finalize.interceptor.ts'
const TYPES_FILE = 'libs/types/src/walnut-admin/auth-context.d.ts'
const MIDDLEWARE_MODULE_FILE = 'apps/api/src/middleware/middleware.module.ts'
const APP_MODULE_FILE = 'apps/api/src/app/app.module.ts'
const JWT_STRATEGY_FILE = 'libs/auth/src/modules/jwt/jwt-access.strategy.ts'

/** 允许 import writer 的文件（写入口的授权消费者；K1 增加 JWT strategy） */
const WRITER_IMPORTERS = new Set([
  MIDDLEWARE_FILE,
  DEVICE_GUARD_FILE,
  FINALIZE_FILE,
  JWT_STRATEGY_FILE,
  CONTEXT_BARREL_FILE,
])

/** 允许直接写 `req.auth` 的文件（创建点；freeze 由 writer 原地完成，不需要再次赋值） */
const REQ_AUTH_CREATORS = new Set([MIDDLEWARE_FILE])

const SOURCE_ROOTS = ['apps/api/src', 'libs']

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function isTestFile(name: string): boolean {
  return name.endsWith('.spec.ts') || name.endsWith('.test.ts')
}

function walk(dir: string): string[] {
  const entries: Dirent[] = readdirSync(dir, { withFileTypes: true })
  const files: string[] = []

  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'dist-stage') {
      continue
    }

    const abs = join(dir, entry.name)

    if (entry.isDirectory()) {
      if (entry.name === '__tests__') {
        continue
      }
      files.push(...walk(abs))
      continue
    }

    if (entry.name.endsWith('.ts') && !isTestFile(entry.name)) {
      files.push(abs)
    }
  }

  return files
}

function toRepoRelative(abs: string): string {
  return abs.slice(resolve(SERVER_ROOT).length + 1).replaceAll('\\', '/')
}

function read(relativePath: string): string {
  return readFileSync(resolve(SERVER_ROOT, relativePath), 'utf8')
}

const sourceFiles = SOURCE_ROOTS.flatMap((root) => walk(resolve(SERVER_ROOT, root)))

describe('auth-context-write drift：写入口唯一', () => {
  it('只有 AuthContextMiddleware 可以给 req.auth 赋值', () => {
    // `auth === undefined` 不算赋值：`=` 后面不能再跟 `=`
    const assignment = /\b(?:req|request|this\.request)\s*\.\s*auth\s*=(?!=)/
    const offenders = sourceFiles
      .map((abs) => ({ file: toRepoRelative(abs), code: stripComments(readFileSync(abs, 'utf8')) }))
      .filter(({ code }) => assignment.test(code))
      .map(({ file }) => file)
      .filter((file) => !REQ_AUTH_CREATORS.has(file))

    expect(offenders, `只有 middleware 能创建 req.auth：${offenders.join(', ')}`).toEqual([])
  })

  it('没有文件直接改写 req.auth 的嵌套字段（只能走 writer setter）', () => {
    const nestedWrite =
      /\b(?:req|request)\s*\.\s*auth\s*\.\s*[a-z_$][\w$]*(?:\s*\.\s*[a-z_$][\w$]*)*\s*(?:=(?!=)|\+=|-=|\+\+|--)/i

    const offenders = sourceFiles
      .filter((abs) => {
        const code = stripComments(readFileSync(abs, 'utf8'))
        return nestedWrite.test(code)
      })
      .map(toRepoRelative)

    expect(offenders, `禁止越过 writer 直接改写 req.auth：${offenders.join(', ')}`).toEqual([])
  })

  it('只有 5 个授权消费者 import auth-context.writer', () => {
    const offenders = sourceFiles
      .filter((abs) => {
        const relative = toRepoRelative(abs)
        if (WRITER_IMPORTERS.has(relative)) {
          return false
        }
        return /auth-context\.writer/.test(stripComments(readFileSync(abs, 'utf8')))
      })
      .map(toRepoRelative)

    expect(
      offenders,
      `handler / service 只读类型，不得 import writer：${offenders.join(', ')}`,
    ).toEqual([])
  })
})

describe('auth-context-write drift：subject 只含原始事实', () => {
  const computedFacts = [
    /\bisRoot\b/,
    /\bisVisitorOnly\b/,
    /\beffectiveRoleNames?\b/,
    /\beffectiveRoleMode\b/,
  ]

  it('authContext 类型声明不出现授权派生结论', () => {
    const code = stripComments(read(TYPES_FILE))

    for (const pattern of computedFacts) {
      expect(code, `${TYPES_FILE} 不得声明 ${String(pattern)}`).not.toMatch(pattern)
    }
  })

  it('writer 不透传授权派生结论', () => {
    const code = stripComments(read(WRITER_FILE))

    for (const pattern of computedFacts) {
      expect(code, `${WRITER_FILE} 不得写入 ${String(pattern)}`).not.toMatch(pattern)
    }
  })

  it('subject 形状声明只含原始事实字段', () => {
    const code = stripComments(read(TYPES_FILE))
    const block = /interface IWalnutAdminAuthSubjectFacts \{([\s\S]*?)\n {2}\}/.exec(code)

    if (block === null) {
      throw new Error(`${TYPES_FILE} 里找不到 IWalnutAdminAuthSubjectFacts`)
    }

    const fields = [...(block[1] ?? '').matchAll(/^\s{4}([a-z_$][\w$]*)\??:/gim)].map(
      (match) => match[1],
    )

    expect(fields.sort()).toEqual(
      [
        'authzVersion',
        'clientType',
        'currentRoleName',
        'deviceId',
        'mfaSetup',
        'mfaVerified',
        'realm',
        'roleIds',
        'roleMode',
        'roleNames',
        'sessionId',
        'userId',
      ].sort(),
    )
  })
})

describe('auth-context-write drift：K0 零行为变化的注册顺序与门控', () => {
  it('authContextMiddleware 注册在 CookieParser / Fingerprint 之后', () => {
    const code = read(MIDDLEWARE_MODULE_FILE)
    const cookieParser = code.indexOf('CookieParserMiddleware,')
    const fingerprint = code.indexOf('FingerprintMiddleware,')
    const authContext = code.indexOf('AuthContextMiddleware,')

    expect(cookieParser, 'middleware.module.ts 缺少 CookieParserMiddleware').toBeGreaterThan(-1)
    expect(fingerprint, 'middleware.module.ts 缺少 FingerprintMiddleware').toBeGreaterThan(-1)
    expect(authContext, 'middleware.module.ts 缺少 AuthContextMiddleware').toBeGreaterThan(-1)
    expect(authContext).toBeGreaterThan(cookieParser)
    expect(authContext).toBeGreaterThan(fingerprint)
  })

  it('authContextFinalizeInterceptor 注册在 ALS 拦截器之前', () => {
    const code = read(APP_MODULE_FILE)
    const finalize = code.indexOf('useClass: AuthContextFinalizeInterceptor,')
    const als = code.indexOf('useClass: ALSRequestInterceptor,')

    expect(finalize, 'app.module.ts 缺少 AuthContextFinalizeInterceptor').toBeGreaterThan(-1)
    expect(als, 'app.module.ts 缺少 ALSRequestInterceptor').toBeGreaterThan(-1)
    expect(finalize).toBeLessThan(als)
  })

  it('finalize 的 40101 断言被 stage=post-auth 门控（K0 恒 pre-auth ⇒ no-op）', () => {
    const code = stripComments(read(FINALIZE_FILE))

    expect(code).toContain("auth.stage === 'post-auth'")
    expect(code).toContain('auth.subject === null')
  })

  it('阶段推进：JWT strategy 是 stage=post-auth 的唯一推进点（facts 之后）', () => {
    const code = stripComments(read(JWT_STRATEGY_FILE))

    expect(code).toContain("setAuthContextStage(context, 'post-auth')")
    expect(code.indexOf('setAuthContextSubject')).toBeLessThan(
      code.indexOf("setAuthContextStage(context, 'post-auth')"),
    )
    expect(code.indexOf('setAuthContextRealmFacts')).toBeLessThan(
      code.indexOf("setAuthContextStage(context, 'post-auth')"),
    )
  })
})
