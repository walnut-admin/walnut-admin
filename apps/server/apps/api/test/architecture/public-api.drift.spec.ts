import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

import type { IAuthMetadataHandler } from './auth-metadata.scan'
import type { IWalnutRawExpressMount } from './public-api.raw-routes.scan'
import type { WalnutPublicApiFreeFlag } from './public-api.registry'
import { scanAuthMetadataHandlers } from './auth-metadata.scan'
import { scanRawExpressRoutes } from './public-api.raw-routes.scan'
import {
  WALNUT_PUBLIC_API_PROFILES,
  WALNUT_PUBLIC_API_RAW_ROUTES,
  WALNUT_PUBLIC_API_REGISTRY,
} from './public-api.registry'

/**
 * 公共接口暴露台账门禁（test-side；不启动 Nest / DB / Redis）。
 * 运行时事实由 `auth-metadata.scan.ts` 扫描；本 spec 校验 `public-api.registry.ts` 与源码逐项一致，
 * 并守卫：匿名集合 diff=0、`@Public`+reason、Jwt marker 不冲突、login-entry waiver、
 * owner/reviewBy/profile 合法性、类级 Public 逐 handler 登记、文档完整清单覆盖。
 * 细节见 registry 注释与 `apps/docs/src/zh-CN/content/backend/permissions/public-endpoints.md`。
 */

const SERVER_ROOT = process.cwd()
const REPO_ROOT = resolve(SERVER_ROOT, '../..')
const DOCS_PAGE = resolve(
  REPO_ROOT,
  'apps/docs/src/zh-CN/content/backend/permissions/public-endpoints.md',
)

const handlers = scanAuthMetadataHandlers()
const anonymousHandlers = handlers.filter(
  (handler) => handler.isPublic || handler.guardWaivers.jwtFree || handler.guardWaivers.jwtOptional,
)
const byHandler = new Map(handlers.map((handler) => [handler.handler, handler]))
const registryByHandler = new Map(WALNUT_PUBLIC_API_REGISTRY.map((entry) => [entry.handler, entry]))

/** 风险型 Free：login-entry 不能隐式出现 */
const RISKY_LOGIN_ENTRY_FREE = new Set<WalnutPublicApiFreeFlag>([
  'capFree',
  'capFreeNative',
  'deviceFree',
  'signFree',
])

function freeFlagsOf(handler: IAuthMetadataHandler): WalnutPublicApiFreeFlag[] {
  const flags: WalnutPublicApiFreeFlag[] = []
  const waivers = handler.guardWaivers

  if (waivers.jwtFree) flags.push('jwtFree')
  if (waivers.jwtOptional) flags.push('jwtOptional')
  if (waivers.ipFree) flags.push('ipFree')
  if (waivers.deviceFree) flags.push('deviceFree')
  if (waivers.capFree === true) flags.push('capFree')
  if (waivers.capFree === 'native') flags.push('capFreeNative')
  if (waivers.signFree) flags.push('signFree')
  if (waivers.mfaFree) flags.push('mfaFree')
  if (waivers.lockFree) flags.push('lockFree')

  return flags.sort()
}

function extrasOf(handler: IAuthMetadataHandler) {
  return {
    freeResponse: handler.extras.freeResponse,
    responseSignBootstrap: handler.extras.responseSignBootstrap,
    nativePreAuth: handler.extras.nativePreAuth,
    throttle: handler.extras.throttle,
    tx: handler.extras.tx,
    authLog: handler.extras.authLog,
    encryptResponse: handler.extras.encryptResponse,
    dataScopeSystemChannel: handler.extras.dataScopeSystemChannel,
    extraGuards: [...handler.extras.extraGuards],
  }
}

function expectedExtrasOf(entry: (typeof WALNUT_PUBLIC_API_REGISTRY)[number]) {
  const extras = entry.extras ?? {}

  return {
    freeResponse: extras.freeResponse ?? false,
    responseSignBootstrap: extras.responseSignBootstrap ?? false,
    nativePreAuth: extras.nativePreAuth ?? false,
    throttle: extras.throttle ?? false,
    tx: extras.tx ?? false,
    authLog: extras.authLog ?? false,
    encryptResponse: extras.encryptResponse ?? false,
    dataScopeSystemChannel: extras.dataScopeSystemChannel ?? false,
    extraGuards: [...(extras.extraGuards ?? [])],
  }
}

const STRICT_DATE = /^\d{4}-\d{2}-\d{2}$/
const TODAY = new Date()
TODAY.setHours(0, 0, 0, 0)

function isReviewByValid(value: string): boolean {
  if (!STRICT_DATE.test(value)) return false
  const time = Date.parse(`${value}T00:00:00.000Z`)
  if (Number.isNaN(time)) return false
  if (new Date(time).toISOString().slice(0, 10) !== value) return false
  return time >= Date.UTC(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate())
}

function rawPathShape(path: string): string {
  return path.replace(/\{[^}]+\}/g, '{*}')
}

/** 只认表格首列 `METHOD \`path\`` 的精确写法，避免任意子串命中。 */
function documentedRouteKeys(page: string): Set<string> {
  const keys = new Set<string>()
  for (const line of page.split(/\r?\n/)) {
    const match = /^\|\s*([A-Z]+)\s+`([^`]+)`\s*\|/.exec(line.trim())
    if (match !== null) keys.add(`${match[1]} ${match[2]}`)
  }
  return keys
}

describe('公共接口暴露台账（public-api.drift）', () => {
  it('扫描面有牙：匿名 handler 与登记表都存在', () => {
    expect(handlers.length).toBeGreaterThan(180)
    expect(anonymousHandlers.length).toBeGreaterThan(0)
    expect(WALNUT_PUBLIC_API_REGISTRY.length).toBe(anonymousHandlers.length)
    expect(anonymousHandlers.some((handler) => handler.publicAuth === 'optional')).toBe(true)
    expect(anonymousHandlers.some((handler) => handler.authFlow === 'login')).toBe(true)
    expect(anonymousHandlers.some((handler) => handler.publicSource === 'class')).toBe(true)
  })

  it('匿名 handler 集合与台账 diff = 0（不多不少）', () => {
    const scanned = new Set(anonymousHandlers.map((handler) => handler.handler))
    const registered = new Set(registryByHandler.keys())

    const unregistered = [...scanned].filter((handler) => !registered.has(handler)).sort()
    const unknown = [...registered].filter((handler) => !byHandler.has(handler)).sort()

    expect(unregistered, '以下匿名 handler 未登记 profile/owner/reason/reviewBy').toEqual([])
    expect(unknown, '以下台账条目在源码里已不是匿名 handler（或已改名）').toEqual([])
  })

  it('每条登记与源码逐项一致（method/route/authFlow/authMode/Free/extras）', () => {
    const mismatches: string[] = []

    for (const entry of WALNUT_PUBLIC_API_REGISTRY) {
      const handler = byHandler.get(entry.handler)
      if (handler === undefined) {
        mismatches.push(`${entry.handler}: 源码中不存在`)
        continue
      }

      const expectedFree = [...entry.expectedFree].sort()
      const actualFree = freeFlagsOf(handler)
      if (handler.publicAuth === null) {
        mismatches.push(`${entry.handler}: 缺少 @Public 元数据`)
      }
      if (handler.method !== entry.method) {
        mismatches.push(`${entry.handler}: method ${handler.method} != ${entry.method}`)
      }
      if (handler.route !== entry.route) {
        mismatches.push(`${entry.handler}: route ${handler.route} != ${entry.route}`)
      }
      if (handler.authFlow !== entry.authFlow) {
        mismatches.push(
          `${entry.handler}: authFlow ${String(handler.authFlow)} != ${String(entry.authFlow)}`,
        )
      }
      if (handler.publicAuth !== entry.authMode) {
        mismatches.push(
          `${entry.handler}: publicAuth ${String(handler.publicAuth)} != ${entry.authMode}`,
        )
      }
      if (JSON.stringify(actualFree) !== JSON.stringify(expectedFree)) {
        mismatches.push(
          `${entry.handler}: explicit free [${actualFree.join(', ')}] != expected [${expectedFree.join(', ')}]`,
        )
      }
      if (JSON.stringify(extrasOf(handler)) !== JSON.stringify(expectedExtrasOf(entry))) {
        mismatches.push(`${entry.handler}: extras 与登记不一致`)
      }
    }

    expect(mismatches, mismatches.join('\n')).toEqual([])
  })

  it('匿名端点必须带 @Public 与 reason；显式 JWT marker 不得与 @Public auth 冲突', () => {
    const violations: string[] = []

    for (const handler of anonymousHandlers) {
      if (handler.publicAuth === null) {
        violations.push(`${handler.handler}: 匿名但缺少 @Public`)
      }
      if ((handler.publicReason ?? '').trim() === '') {
        violations.push(`${handler.handler}: @Public 缺非空 reason`)
      }
      if (handler.publicAuth === 'optional' && handler.guardWaivers.jwtFree) {
        violations.push(`${handler.handler}: @Public optional 与显式 JwtFree 冲突`)
      }
      if (handler.publicAuth === 'none' && handler.guardWaivers.jwtOptional) {
        violations.push(`${handler.handler}: @Public none 与显式 JwtOptional 冲突`)
      }
    }

    // 有牙：当前确有 JwtOptional 端点（preference read + sign handshake 三枚）
    expect(anonymousHandlers.some((handler) => handler.publicAuth === 'optional')).toBe(true)
    expect(violations, violations.join('\n')).toEqual([])
  })

  it('login-entry 不得隐式 CapFree / DeviceFree / SignFree；例外必须有匹配 waiver', () => {
    const violations: string[] = []
    const loginEntries = WALNUT_PUBLIC_API_REGISTRY.filter(
      (entry) => entry.profile === 'login-entry',
    )

    for (const entry of loginEntries) {
      const risky = entry.expectedFree.filter((flag) => RISKY_LOGIN_ENTRY_FREE.has(flag)).sort()

      if (risky.length === 0) {
        if (entry.waiver !== undefined) {
          violations.push(`${entry.handler}: 无风险 Free 却登记了 waiver`)
        }
        continue
      }

      if (entry.waiver === undefined) {
        violations.push(`${entry.handler}: login-entry 含 ${risky.join(', ')} 但缺少显式 waiver`)
        continue
      }

      const waiverFlags = [...entry.waiver.flags].sort()
      if (JSON.stringify(waiverFlags) !== JSON.stringify(risky)) {
        violations.push(
          `${entry.handler}: waiver.flags [${waiverFlags.join(', ')}] 未精确覆盖风险 Free [${risky.join(', ')}]`,
        )
      }
      if (entry.waiver.reason.trim() === '') {
        violations.push(`${entry.handler}: waiver.reason 为空`)
      }
    }

    // 有牙：当前确有显式 CapFree/SignFree/DeviceFree 的 login-entry（WeChat / QR exchange / device claim / summary …）
    expect(loginEntries.some((entry) => entry.waiver !== undefined)).toBe(true)
    expect(loginEntries.every((entry) => entry.authFlow === 'login')).toBe(true)
    expect(violations, violations.join('\n')).toEqual([])
  })

  it('profile 是闭集且 8 类均有代表；handler / raw route 不重复', () => {
    const profiles = new Set<string>([
      ...WALNUT_PUBLIC_API_REGISTRY.map((entry) => entry.profile),
      ...WALNUT_PUBLIC_API_RAW_ROUTES.map((entry) => entry.profile),
    ])

    expect([...profiles].sort()).toEqual([...WALNUT_PUBLIC_API_PROFILES].sort())

    const handlersList = WALNUT_PUBLIC_API_REGISTRY.map((entry) => entry.handler)
    expect(
      handlersList.filter((handler, index) => handlersList.indexOf(handler) !== index),
      'registry handler 重复',
    ).toEqual([])

    const rawKeys = WALNUT_PUBLIC_API_RAW_ROUTES.map((entry) => `${entry.method} ${entry.path}`)
    expect(
      rawKeys.filter((key, index) => rawKeys.indexOf(key) !== index),
      'raw route 重复',
    ).toEqual([])
  })

  it('owner / reason / reviewBy 合法且未过期；profile 值合法', () => {
    const violations: string[] = []
    const profileSet = new Set<string>(WALNUT_PUBLIC_API_PROFILES)

    for (const entry of WALNUT_PUBLIC_API_REGISTRY) {
      if (entry.owner.trim() === '') violations.push(`${entry.handler}: owner 为空`)
      if (entry.reason.trim() === '') violations.push(`${entry.handler}: reason 为空`)
      if (!isReviewByValid(entry.reviewBy)) {
        violations.push(`${entry.handler}: reviewBy 非法或已过期 (${entry.reviewBy})`)
      }
      if (!profileSet.has(entry.profile)) {
        violations.push(`${entry.handler}: 未知 profile ${String(entry.profile)}`)
      }
    }

    for (const entry of WALNUT_PUBLIC_API_RAW_ROUTES) {
      const key = `${entry.method} ${entry.path}`
      if (entry.owner.trim() === '') violations.push(`${key}: owner 为空`)
      if (entry.reason.trim() === '') violations.push(`${key}: reason 为空`)
      if (!isReviewByValid(entry.reviewBy)) {
        violations.push(`${key}: reviewBy 非法或已过期 (${entry.reviewBy})`)
      }
      if (!profileSet.has(entry.profile)) {
        violations.push(`${key}: 未知 profile ${String(entry.profile)}`)
      }
    }

    expect(violations, violations.join('\n')).toEqual([])
  })

  it('类级 @Public 逐 handler 登记，不按类跳过（SecurityCapController 两枚）', () => {
    const classPublicHandlers = handlers.filter((handler) => handler.publicSource === 'class')

    expect(classPublicHandlers.length).toBeGreaterThan(0)
    expect(
      classPublicHandlers
        .filter((handler) => !registryByHandler.has(handler.handler))
        .map((handler) => handler.handler),
      '类级 @Public 的 handler 未逐条进入台账',
    ).toEqual([])
  })

  it('raw Express 路由由三份源码反向扫描，且与台账一致（含 main 接线）', () => {
    const scan = scanRawExpressRoutes(SERVER_ROOT)
    expect(scan.mounts.length).toBeGreaterThan(0)
    expect(scan.wiring).toEqual({ probes: true, metrics: true })
    expect([...new Set(scan.mounts.map((mount) => mount.source))].sort()).toEqual([
      'main.ts',
      'metrics.composition.ts',
      'probes.composition.ts',
    ])

    const registeredByShape = new Map(
      WALNUT_PUBLIC_API_RAW_ROUTES.map((route) => [rawPathShape(route.path), route]),
    )
    const scannedByShape = new Map<string, IWalnutRawExpressMount[]>()
    for (const mount of scan.mounts) {
      const shape = rawPathShape(mount.path)
      scannedByShape.set(shape, [...(scannedByShape.get(shape) ?? []), mount])
    }

    const missing = [...registeredByShape.keys()].filter((shape) => !scannedByShape.has(shape))
    const unregistered = [...scannedByShape.keys()].filter((shape) => !registeredByShape.has(shape))
    expect(missing, `以下登记 raw 路由未在源码找到实际挂载：\n${missing.join('\n')}`).toEqual([])
    expect(unregistered, `以下源码 raw 挂载未登记：\n${unregistered.join('\n')}`).toEqual([])

    for (const route of WALNUT_PUBLIC_API_RAW_ROUTES) {
      const key = `${route.method} ${route.path}`
      const actual = [
        ...new Set(
          (scannedByShape.get(rawPathShape(route.path)) ?? []).map((mount) => mount.mount),
        ),
      ].sort()
      expect(actual, `${key} 的实际挂载形式与台账 mounts 不一致`).toEqual([...route.mounts].sort())
    }
  })

  it('文档页存在且完整清单精确覆盖台账与 raw 路由（按表格首列）', () => {
    expect(existsSync(DOCS_PAGE), `缺少公共接口文档页：${DOCS_PAGE}`).toBe(true)

    const page = readFileSync(DOCS_PAGE, 'utf8')
    const documented = documentedRouteKeys(page)
    const expected = [
      ...WALNUT_PUBLIC_API_REGISTRY.map((entry) => `${entry.method} ${entry.route}`),
      ...WALNUT_PUBLIC_API_RAW_ROUTES.map((entry) => `${entry.method} ${entry.path}`),
    ]
    const expectedSet = new Set(expected)
    const missing = expected.filter((key) => !documented.has(key))
    const unexpected = [...documented].filter((key) => !expectedSet.has(key)).sort()

    expect(missing, `文档完整清单缺少以下端点：\n${missing.join('\n')}`).toEqual([])
    expect(unexpected, `文档表格含未登记端点：\n${unexpected.join('\n')}`).toEqual([])
  })
})
