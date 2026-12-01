/**
 * `server-consts.ts` 的源码解析 parity（C8 review 挂账转正，C12 收口）。
 *
 * 背景：`lib/server-consts.ts` 是 e2e 侧对 **server-only** 常量（Redis 键 / `app_setting` 键 /
 * 风控因子）的唯一镜像。这些值不进 `@walnut/contract`（没有跨端消费者），所以它们**没有**
 * 任何跨端 parity 门禁 —— server 改键名 / 键形时，e2e 只会在**全量跑**时撞出「键不存在」
 * 或更糟：读到空集合后断言静默通过。本文件把镜像与 server 真源做机械对账。
 *
 * 落点为什么在 e2e 自测而不是 `tooling/scripts`：
 * - 判定对象就是本包的 `lib/server-consts.ts`（import 它本身，而不是再解析一份源码）；
 * - 成本 = 既有的 `vitest`（`turbo run test` / prepush 的 test 段已经覆盖），不需要新命令、
 *   bin、prepush 段或 CI 步骤（tooling 侧的 `contract:*` 命令族是跨端契约的闸，这里是
 *   e2e 私有镜像与 server 实现的锁步——放一起会让 `contract:*` 多背一项「e2e 实现细节」）。
 *
 * 判据：
 * - `ServerCacheKey` / `ServerSettingKey` / `RISK_FACTOR`：镜像的每个键**都存在**于 server
 *   真源且值**逐字相等**（键名与值都钉）；
 * - `ServerRiskKey`：e2e 的键名与 server 的 `redis` 表键名不同（`DEVICE` ↔ `deviceInfo`），
 *   因此按**值集合**对账；`IP_BLACKLIST` 来自 `ip.service.ts` 的私有字段；
 * - `PREFIX` / `APP_AUTH_PREFIX` 是派生前缀（server 没有同名单值常量）：分别钉
 *   `getWalnutAdminCacheKey` 的前缀字面量与「至少是某个设置键的前缀」；
 * - `SENSITIVE_OP_KEY_PREFIX` 钉 `sensitive.service.ts` 的模板串字面量。
 *
 * server 侧全部**源码解析**（不 import server 运行时：那会把整个 Nest 依赖图拖进 e2e 的单测）。
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  RISK_FACTOR,
  SENSITIVE_OP_KEY_PREFIX,
  ServerCacheKey,
  ServerRiskKey,
  ServerSettingKey,
} from './server-consts.ts'

/** 向上找仓库根（vitest 的 cwd 是 apps/e2e；不依赖 package.json 的路径别名） */
function findRepoRoot(start: string): string {
  let dir = resolve(start)
  for (;;) {
    try {
      readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8')
      return dir
    } catch {
      const parent = dirname(dir)
      if (parent === dir) throw new Error(`从 ${start} 向上找不到仓库根（pnpm-workspace.yaml）`)
      dir = parent
    }
  }
}

const REPO_ROOT = findRepoRoot(process.cwd())

/** server 真源文件（相对仓库根） */
export const SERVER_CONST_CACHE_FILE = 'apps/server/libs/const/src/app/cache.ts'
export const SERVER_CACHE_SERVICE_FILE = 'apps/server/libs/cache/src/cache.service.ts'
export const SERVER_SENSITIVE_SERVICE_FILE =
  'apps/server/libs/security/src/sensitive/sensitive.service.ts'
export const SERVER_RISK_CONFIG_FILE = 'apps/server/libs/security/src/risk/risk.config.service.ts'
export const SERVER_IP_SERVICE_FILE = 'apps/server/libs/ip/src/ip.service.ts'

/** 与 check-seed 同款剥注释（字符串里的 `//` 原样保留） */
function stripComments(text: string): string {
  let stripped = ''
  let quote: string | null = null

  for (let i = 0; i < text.length; i++) {
    const char = text[i]

    if (quote !== null) {
      stripped += char
      if (char === '\\') {
        stripped += text[++i] ?? ''
        continue
      }
      if (char === quote) quote = null
      continue
    }

    if (char === "'" || char === '"' || char === '`') {
      quote = char
      stripped += char
      continue
    }

    if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      stripped += '\n'
      continue
    }

    if (char === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
      stripped += ' '
      continue
    }

    stripped += char
  }

  return stripped
}

/**
 * 从源码取 `export const NAME = { KEY: '字面量', … } as const` 的键值表。
 *
 * 找不到块 / 一个值都没解析到 —— 直接抛：空表会让 parity 永远通过。
 */
export function parseConstObject(text: string, name: string): Map<string, string> {
  const block = new RegExp(`export const ${name}\\s*=\\s*\\{([\\s\\S]*?)\\}\\s*as const`).exec(
    stripComments(text),
  )?.[1]
  if (block === undefined)
    throw new Error(`找不到 \`export const ${name} = { … } as const\`（server 真源形态变了）`)

  const entries = [...block.matchAll(/([a-z_$][\w$]*)\s*:\s*'([^']*)'/gi)].map(
    (match) => [match[1]!, match[2]!] as const,
  )
  if (entries.length === 0)
    throw new Error(`${name} 里没有解析到任何 \`KEY: '字面量'\`（空表会让 parity 静默通过）`)

  return new Map(entries)
}

/** 取类字段上的对象字面量（`readonly redis = { … } as const`） */
export function parseFieldObject(text: string, field: string): Map<string, string> {
  const block = new RegExp(`${field}\\s*=\\s*\\{([\\s\\S]*?)\\}\\s*as const`).exec(
    stripComments(text),
  )?.[1]
  if (block === undefined)
    throw new Error(`找不到 ${field} = { … } as const（server 真源形态变了）`)

  const entries = [...block.matchAll(/([a-z_$][\w$]*)\s*:\s*'([^']*)'/gi)].map(
    (match) => [match[1]!, match[2]!] as const,
  )
  if (entries.length === 0) throw new Error(`${field} 里没有解析到任何字符串值`)
  return new Map(entries)
}

/**
 * 镜像 ↔ 真源（按键值逐字对账）。`ignoredKeys` 只用于派生前缀（没有同名 server 常量）。
 */
export function diffMirror(
  label: string,
  mirror: Readonly<Record<string, string>>,
  truth: ReadonlyMap<string, string>,
  ignoredKeys: readonly string[] = [],
): string[] {
  const problems: string[] = []
  for (const [key, value] of Object.entries(mirror)) {
    if (ignoredKeys.includes(key)) continue
    if (!truth.has(key)) {
      problems.push(`${label}.${key} 在 server 真源里不存在（键名漂移）`)
      continue
    }
    if (truth.get(key) !== value)
      problems.push(
        `${label}.${key} = ${JSON.stringify(value)}，server 真源是 ${JSON.stringify(truth.get(key))}`,
      )
  }
  return problems
}

/** 镜像 ↔ 真源（按值集合对账；server 键名与 e2e 键名不同的形态） */
export function diffMirrorValues(
  label: string,
  mirror: Readonly<Record<string, string>>,
  truthValues: readonly string[],
): string[] {
  const allowed = new Set(truthValues)
  return Object.entries(mirror)
    .filter(([, value]) => !allowed.has(value))
    .map(([key, value]) => `${label}.${key} = ${JSON.stringify(value)} 不在 server 真源的值集合里`)
}

const read = (rel: string): string => readFileSync(join(REPO_ROOT, rel), 'utf8')

describe('server-consts ↔ server 真源（源码解析，不 import 运行时）', () => {
  const cacheConst = parseConstObject(read(SERVER_CONST_CACHE_FILE), 'WalnutAdminConstAppCacheKeys')
  const settingConst = parseConstObject(
    read(SERVER_CONST_CACHE_FILE),
    'WalnutAdminConstAppSettingKeys',
  )
  const riskFactors = parseConstObject(read(SERVER_RISK_CONFIG_FILE), 'WalnutAdminConstRiskFactor')
  const riskRedis = parseFieldObject(read(SERVER_RISK_CONFIG_FILE), 'redis')
  const ipService = stripComments(read(SERVER_IP_SERVICE_FILE))
  const ipBlacklist = /ipTempBlackListRedisKey\s*=\s*'([^']+)'/.exec(ipService)?.[1]
  const cacheService = stripComments(read(SERVER_CACHE_SERVICE_FILE))
  // 注意 cache.service.ts 有两处前缀字面量：getDisplayKey 的是带下划线的展示前缀
  // （'WALNUT_CACHE_'），getWalnutAdminCacheKey 的才是拼键前缀（'WALNUT_CACHE' + '_'）。
  const cachePrefix = /function getWalnutAdminCacheKey[\s\S]*?const cachePrefix = '([^']+)'/.exec(
    cacheService,
  )?.[1]
  const sensitivePrefix = /`sensitive_op:/.test(stripComments(read(SERVER_SENSITIVE_SERVICE_FILE)))

  it('serverCacheKey：镜像的每个键都在 WalnutAdminConstAppCacheKeys 里且值逐字相等', () => {
    expect(diffMirror('ServerCacheKey', ServerCacheKey, cacheConst, ['PREFIX'])).toEqual([])
  })

  it('serverCacheKey.PREFIX 与 getWalnutAdminCacheKey 的前缀字面量一致', () => {
    expect(cachePrefix).toBe(ServerCacheKey.PREFIX)
  })

  it('serverSettingKey：镜像的每个键都在 WalnutAdminConstAppSettingKeys 里且值逐字相等', () => {
    expect(
      diffMirror('ServerSettingKey', ServerSettingKey, settingConst, ['APP_AUTH_PREFIX']),
    ).toEqual([])
    // APP_AUTH_PREFIX 不是 server 单值常量，但必须是真实设置键族的前缀（否则它就只是条死常量）
    expect(
      [...settingConst.values()].filter((value) =>
        value.startsWith(ServerSettingKey.APP_AUTH_PREFIX),
      ).length,
    ).toBeGreaterThan(0)
  })

  it('sensitiveOpKeyPrefix 与 sensitive.service.ts 的模板串字面量一致', () => {
    expect(sensitivePrefix).toBe(true)
    expect(read(SERVER_SENSITIVE_SERVICE_FILE)).toContain(`\`${SENSITIVE_OP_KEY_PREFIX}:`)
  })

  it('serverRiskKey：每个值都在 risk 的 redis 表或 ip.service 的真源里（按值对账）', () => {
    expect(ipBlacklist).toBeDefined()
    expect(
      diffMirrorValues('ServerRiskKey', ServerRiskKey, [...riskRedis.values(), ipBlacklist!]),
    ).toEqual([])
  })

  it('riskFactor：键与值都在 WalnutAdminConstRiskFactor 里逐字相等', () => {
    expect(diffMirror('RISK_FACTOR', RISK_FACTOR, riskFactors)).toEqual([])
  })
})

describe('server-consts parity 的负对照（判据不是空转）', () => {
  const truth = new Map([
    ['APP_SETTING', 'APP:SETTING'],
    ['AUTH_SESSIONS', 'AUTH:SESSIONS'],
  ])

  it('值漂移 / 键名漂移都会被逐条报出', () => {
    expect(diffMirror('X', { APP_SETTING: 'APP:SETTING_TYPO' }, truth)).toEqual([
      'X.APP_SETTING = "APP:SETTING_TYPO"，server 真源是 "APP:SETTING"',
    ])
    expect(diffMirror('X', { APP_SETTINGS: 'APP:SETTING' }, truth)).toEqual([
      'X.APP_SETTINGS 在 server 真源里不存在（键名漂移）',
    ])
  })

  it('按值对账：新增一个 server 没有的键形会被报出', () => {
    expect(diffMirrorValues('X', { DEVICE: 'risk:device_v2' }, ['risk:device'])).toEqual([
      'X.DEVICE = "risk:device_v2" 不在 server 真源的值集合里',
    ])
  })

  it('server 真源形态变化（常量块找不到 / 解析为空）⇒ 解析器 fail loudly', () => {
    expect(() =>
      parseConstObject('export const OTHER = { A: 1 }\n', 'WalnutAdminConstAppCacheKeys'),
    ).toThrow(/找不到/)
    expect(() =>
      parseConstObject(
        `export const WalnutAdminConstAppCacheKeys = {\n  A: compute(),\n} as const\n`,
        'WalnutAdminConstAppCacheKeys',
      ),
    ).toThrow(/没有解析到任何/)
  })
})
