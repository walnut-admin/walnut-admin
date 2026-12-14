import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

/* eslint-disable no-template-curly-in-string -- 扫描器用例必须包含字面量插值语法 */

/**
 * 认证相关日志的脱敏机械门禁。
 *
 * auth 相关 logger / console 调用里不得直接插值 jti / token / sessionKey / password / secret /
 * verifyCode 原文；允许 digestLogIdentifier / mask* / 仅长度 / 类型判断。URL 面同理：path / url
 * 可能带出 query 里的 access_token / secret / js_code。
 *
 * 豁免必须登记 owner + reason + 遗留 ID。单测只能证明已知调用点不泄漏；新增一个裸插值不会
 * 让行为测试变红，而这条静态门禁会。
 */

const SERVER_ROOT = process.cwd()

/** 认证面源码根（相对 apps/server）。 */
const SCAN_ROOTS = [
  'libs/auth/src',
  'libs/guards/src',
  'libs/token/src',
  'libs/security/src',
  'libs/exceptions/src',
  'apps/api/src/modules/auth',
  'apps/api/src/modules/system/identity',
  'apps/api/src/socket',
  // 全局入站日志（R1-3C-5）：url / query / params / body 都在这里落盘
  'apps/api/src/middleware',
  // DB / 审计面（operate-log requestData、app_error payload）
  'libs/crud/src',
  'libs/app-domain/src',
] as const

const SENSITIVE_IDENTIFIER =
  /\b(?:jti|rtJti|atJti|refreshToken|refresh_token|accessToken|access_token|sessionKey|session_key|password|passwd|secret|verifyCode|verify_code|reauthToken|resetToken|identifier|userName|finish|verifier|cookie|authorization)\b/i

const URL_LIKE_IDENTIFIER = /\b(?:path|url|href)\b/i

/** `req.path` / `request.path` 不含 query，是安全的；`request.url` / 裸 `path` 变量可能带 query。 */
function isUrlLikeExpression(expression: string): boolean {
  if (/\b(?:req|request)\.path\b/.test(expression)) return false
  return URL_LIKE_IDENTIFIER.test(expression)
}

const SANITIZER =
  /digestLogIdentifier|maskEmail|maskPhone|maskSensitiveFields|maskRequestSensitiveFields|scrubSensitiveLogText|maskIdentityValue|\.length|typeof |Boolean\(|!!/

/**
 * `url: req.originalUrl` / `body: req.body` 是**字段赋值**，不是模板插值，通用扫描器看不到。
 * 收窄口径：`req.originalUrl` 后接 `.split('?')` / `?.split('?')` 视为已剥 query；
 * `body:` 后直接出现 `req.body`（允许外层括号）才算裸传 —— `body: mask*(req.body)` 不命中；
 * 旧实现的 `body: isProd ? ... : (req.body as Recordable)` 会被命中。
 */
const RAW_REQUEST_URL_FIELD = /url:\s*req\.originalUrl\b(?!\??\.split\b)/
const RAW_REQUEST_BODY_FIELD = /body:\s*(?:isProd\s*\?[^:]*:\s*)?\(?req\.body\b/

const LOGGER_MIDDLEWARE_SOURCE = 'apps/api/src/middleware/src/logger.middleware.ts'
const MASK_UTILS_SOURCE = 'libs/utils/src/mask.ts'

/**
 * 入站日志敏感键的「只增不减」基线（R1-3C-5 及后续复验）。
 * 删掉任意一个键 = 对应凭据 / 登录标识重新落 info 日志或 DB 审计面，门禁必须红。
 */
const REQUIRED_REQUEST_LOG_SENSITIVE_KEYS = [
  'code',
  'js_code',
  'phoneCode',
  'loginCode',
  'bindTicket',
  'access_token',
  'state',
  'ticket',
  'nonce',
  'sign',
  'signature',
  'verifyCode',
  'identifier',
  'userName',
  'reauthToken',
  'resetToken',
  'finish',
  'verifier',
] as const

/** 从共享 utils 源码里读敏感键数组（不依赖运行时导出，删数组本身也会红）。 */
function readRequestLogSensitiveKeys(source: string): string[] {
  const block = source.match(/const REQUEST_LOG_SENSITIVE_KEYS = \[([\s\S]*?)\]\s*as const/)
  if (block === null) return []

  return [...(block[1] ?? '').matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '')
}

const LOG_CALL =
  /(?:this\.)?logger\.(?:log|warn|error|debug|verbose)\s*\(|console\.(?:log|warn|error|info)\s*\(/g

interface ILogRedactionExemption {
  fileFragment: string
  identifier: 'sensitive' | 'url'
  owner: string
  reason: string
  legacyId: string
}

/**
 * 已知豁免（必须能对应到计划/留痕里的遗留 ID）。
 *
 * 当前为空：微信通道已收口（见 `wechat-api.service.ts` 的 `toLogPathname`），
 * 不再对任何目录做临时放过。需要豁免时在这里登记 owner + reason + legacyId。
 */
const EXEMPTIONS: readonly ILogRedactionExemption[] = []

export interface ILogRedactionViolation {
  file: string
  line: number
  expression: string
  identifier: 'sensitive' | 'url'
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = resolve(dir, entry.name)

    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue
      walk(file, out)
    } else if (file.endsWith('.ts')) {
      out.push(file)
    }
  }

  return out
}

/** 从 `(` 起做括号配平，返回调用参数文本（不把模板里的括号算成参数括号）。 */
function readCallArguments(source: string, openParenIndex: number): string | null {
  let depth = 0
  let inString: string | null = null
  let escaped = false

  for (let index = openParenIndex; index < source.length; index += 1) {
    const char = source[index]

    if (inString !== null) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === inString) inString = null
      continue
    }

    if (char === '"' || char === "'" || char === '`') {
      inString = char
    } else if (char === '(') {
      depth += 1
    } else if (char === ')') {
      depth -= 1
      if (depth === 0) return source.slice(openParenIndex + 1, index)
    }
  }

  return null
}

function isExempt(file: string, identifier: 'sensitive' | 'url'): boolean {
  return EXEMPTIONS.some(
    (exemption) => file.includes(exemption.fileFragment) && exemption.identifier === identifier,
  )
}

export function collectLogRedactionViolations(
  source: string,
  file = '<source>',
): ILogRedactionViolation[] {
  const violations: ILogRedactionViolation[] = []

  for (const match of source.matchAll(LOG_CALL)) {
    const openParenIndex = (match.index ?? 0) + match[0].length - 1
    const args = readCallArguments(source, openParenIndex)
    if (args === null) continue

    for (const template of args.matchAll(/\$\{([^}]*)\}/g)) {
      const expression = (template[1] ?? '').trim()
      if (expression === '' || SANITIZER.test(expression)) continue

      const identifier = SENSITIVE_IDENTIFIER.test(expression)
        ? 'sensitive'
        : isUrlLikeExpression(expression)
          ? 'url'
          : null

      if (identifier === null || isExempt(file, identifier)) continue

      violations.push({
        file,
        line: source.slice(0, (match.index ?? 0) + (template.index ?? 0)).split('\n').length,
        expression,
        identifier,
      })
    }
  }

  return violations
}

function collectRepoViolations(): ILogRedactionViolation[] {
  const violations: ILogRedactionViolation[] = []

  for (const root of SCAN_ROOTS) {
    for (const file of walk(resolve(SERVER_ROOT, root))) {
      const relative = file
        .replaceAll('\\', '/')
        .replace(`${SERVER_ROOT.replaceAll('\\', '/')}/`, '')
      violations.push(...collectLogRedactionViolations(readFileSync(file, 'utf8'), relative))
    }
  }

  return violations
}

describe('3C 日志脱敏门禁', () => {
  it('扫描器 / 字段守卫自测：能抓到裸插值，放过脱敏函数 / 长度 / 非敏感文案', () => {
    expect(
      collectLogRedactionViolations('logger.warn(`jti=${jti}`)').map((item) => item.expression),
    ).toEqual(['jti'])

    expect(
      collectLogRedactionViolations(
        'logger.warn(`jti=${digestLogIdentifier(jti)}, password length=${password.length}`)',
      ),
    ).toEqual([])

    expect(collectLogRedactionViolations('logger.log("Password reset completed")')).toEqual([])

    expect(
      collectLogRedactionViolations('logger.warn(`probe url=${request.url}`)').map(
        (item) => item.identifier,
      ),
    ).toEqual(['url'])

    // 多行调用同样要被扫描（真实代码里 logger 经常换行）
    expect(
      collectLogRedactionViolations(
        ['logger.warn(', '  `sessionKey=${sessionKey}`', '  + `, userId=${userId}`', ')'].join(
          '\n',
        ),
      ).map((item) => item.expression),
    ).toEqual(['sessionKey'])

    // 入站字段守卫的正反例：裸 url / body 命中，已剥 query 与已脱敏的写法放行
    expect('url: req.originalUrl || req.baseUrl').toMatch(RAW_REQUEST_URL_FIELD)
    expect("url: req.originalUrl?.split('?')[0]").not.toMatch(RAW_REQUEST_URL_FIELD)
    expect("url: req.originalUrl.split('?')[0]").not.toMatch(RAW_REQUEST_URL_FIELD)
    expect('body: isProd ? maskSensitiveFields(req.body) : (req.body as Recordable)').toMatch(
      RAW_REQUEST_BODY_FIELD,
    )
    expect('body: maskSensitiveFields(req.body, KEYS)').not.toMatch(RAW_REQUEST_BODY_FIELD)
  })

  it('认证面 / 入站中间件源码没有未豁免的敏感插值 / URL 插值', () => {
    const violations = collectRepoViolations()

    expect(
      violations,
      violations
        .map(
          (item) =>
            `${item.file}:${item.line} [${item.identifier}] \${${item.expression}} —— 请改用 digestLogIdentifier / mask* / 仅长度，或登记豁免（owner + reason + 遗留 ID）`,
        )
        .join('\n'),
    ).toEqual([])

    // 入站日志的原始字段是对象赋值，上面的模板插值扫描器覆盖不到，单独做字段级断言。
    const loggerMiddleware = readFileSync(resolve(SERVER_ROOT, LOGGER_MIDDLEWARE_SOURCE), 'utf8')

    expect(
      loggerMiddleware,
      'url 不得直接使用 req.originalUrl（query 里的 access_token / code / state 会落盘）；只允许 req.path 或剥过 query 的 originalUrl',
    ).not.toMatch(RAW_REQUEST_URL_FIELD)
    expect(
      loggerMiddleware,
      'body 不得裸传 req.body；必须先经 maskSensitiveFields / maskRequestLogPayload 等脱敏',
    ).not.toMatch(RAW_REQUEST_BODY_FIELD)
    expect(
      loggerMiddleware,
      'query / params / body 必须在所有环境脱敏，不能只在 isProd 分支生效',
    ).not.toMatch(/\bisProd\b/)
  })

  it('入站敏感键清单（utils 共享常量）只增不减', () => {
    const source = readFileSync(resolve(SERVER_ROOT, MASK_UTILS_SOURCE), 'utf8')

    expect(
      readRequestLogSensitiveKeys(source),
      '入站敏感键被删除会让一次性凭据 / 登录标识重新进日志或 DB 审计面；只允许新增',
    ).toEqual(expect.arrayContaining([...REQUIRED_REQUEST_LOG_SENSITIVE_KEYS]))
  })

  it('微信出站日志只打 method + pathname，不再有 path/url 插值', () => {
    const source = readFileSync(
      resolve(SERVER_ROOT, 'libs/auth/src/modules/wechat/wechat-api.service.ts'),
      'utf8',
    )

    expect(source, '缺少 pathname 脱敏助手').toContain('function toLogPathname')
    expect(source, '失败日志必须同时带 method 与 pathname').toContain(
      'method=${request.method}, pathname=${pathname}',
    )
    expect(source, '不得再把 path/url 直接插值进日志').not.toMatch(/path=\$\{/)
    expect(collectLogRedactionViolations(source), '微信日志仍会被通用扫描器命中').toEqual([])
  })
})
