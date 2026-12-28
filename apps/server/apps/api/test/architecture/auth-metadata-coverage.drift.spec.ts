import { describe, expect, it } from 'vitest'
import { AUTH_ENTRY_REGISTRY, AUTH_PUBLIC_CLIENT_TYPE_EXEMPTIONS } from './auth-entry.registry'
import { buildAuthMetadataReport, formatAuthMetadataReport } from './auth-metadata.report'
import {
  scanAuthFlowHandlers,
  scanAuthMetadataGateways,
  scanAuthMetadataHandlers,
  scanAuthMetadataSource,
} from './auth-metadata.scan'
import {
  AUTH_COVERAGE_REGISTRY,
  AUTH_METADATA_EXCEPTIONS,
  AUTHENTICATED_ONLY_LEDGER,
  ROUTE_COVERAGE_EXEMPTIONS,
} from './permission-coverage.registry'

/**
 * K3.5 准入元数据覆盖门禁（硬失败）：扫描 apps/api/src + libs 的 @Controller / @WebSocketGateway；
 * CRUD / 类级 Public / @Sse / socket 消息 handler 都进清单；每个 handler 恰好一个类别
 * （Public / AuthenticatedOnly / RequireAccess），Public 必须有 reason；entry 账本 diff=0；
 * 豁免表悬空 / 重复 / 过期 / 冗余即红。判据见 auth-kernel-refactor-plan K3.5。
 */

const handlers = scanAuthMetadataHandlers()
const gateways = scanAuthMetadataGateways()
const entryHandlers = scanAuthFlowHandlers()
const report = buildAuthMetadataReport(handlers, gateways)

const byHandler = new Map(handlers.map((handler) => [handler.handler, handler]))
const ledgerByKey = new Map(
  AUTH_COVERAGE_REGISTRY.map((item) => [`${item.kind}:${item.handler}`, item]),
)

const TODAY = new Date()
TODAY.setHours(0, 0, 0, 0)

function isValidEntry(entry: (typeof AUTH_COVERAGE_REGISTRY)[number]): boolean {
  const expires = new Date(entry.expiresAt)
  return (
    entry.handler.trim() !== '' &&
    entry.owner.trim() !== '' &&
    entry.reason.trim() !== '' &&
    !Number.isNaN(expires.getTime()) &&
    expires >= TODAY
  )
}

function hasMetadataException(handler: string): boolean {
  const entry = ledgerByKey.get(`metadata-exception:${handler}`)
  return entry !== undefined && isValidEntry(entry)
}

/** 非 Public handler 的类别数量（RequireAccess / AuthenticatedOnly 只能二选一） */
function admissionCategories(handler: (typeof handlers)[number]): string[] {
  if (handler.isPublic) return ['public']
  const categories: string[] = []
  if (handler.access) categories.push('access')
  if (handler.authenticatedOnly) categories.push('authenticated-only')
  return categories
}

function formatOffenders(list: readonly { handler: string; file: string }[]): string {
  return list.map((item) => `  - ${item.handler} (${item.file})`).join('\n')
}

const missingCategory = handlers.filter(
  (handler) => admissionCategories(handler).length === 0 && !hasMetadataException(handler.handler),
)
const doubleCategory = handlers.filter((handler) => admissionCategories(handler).length > 1)
const publicWithoutReason = handlers.filter(
  (handler) => handler.isPublic && (handler.publicReason ?? '').trim() === '',
)
const classLevelPublicNotNarrowed = handlers.filter(
  (handler) =>
    handler.publicSource === 'class' &&
    handler.clientTypes.length === 0 &&
    !hasMetadataException(handler.handler),
)

const authenticatedOnlyHandlers = handlers.filter((handler) => handler.authenticatedOnly)
const authenticatedOnlyRegistered = new Set(AUTHENTICATED_ONLY_LEDGER.map((item) => item.handler))
const authenticatedOnlyUnregistered = authenticatedOnlyHandlers.filter(
  (handler) => !authenticatedOnlyRegistered.has(handler.handler),
)
const authenticatedOnlyStale = AUTHENTICATED_ONLY_LEDGER.filter(
  (item) => byHandler.get(item.handler)?.authenticatedOnly !== true,
)

// 管理面（system / app-domain / app 组合根）不得用 AuthenticatedOnly 绕过准入声明。
const MANAGEMENT_PATH_PREFIXES = [
  'apps/api/src/modules/system/',
  'apps/api/src/app/',
  'libs/app-domain/',
]
/**
 * 管理面路径下允许 `@AuthenticatedOnly` 的**自助 controller 白名单**（逐类登记，不是路径豁免）。
 * `SysUserMeController` 的 profile / mfa-status / role switch / roleMode switch 都是当前
 * userId 自助操作，四端登录后都必须可用；每个 handler 仍必须
 * 在 authenticated-only 账本登记。新增自助类必须同时改这里 + 账本，不允许放宽整段路径。
 */
const MANAGEMENT_SELF_SERVICE_CONTROLLERS = new Set([
  'SysUserMeController',
  'SysUserPreferenceController',
  'SysUserIdentityController',
  'SysUserMfaTotpController',
  'SysUserMfaWebauthnController',
  'SysUserLockController',
  'AppSettingController',
])
const authenticatedOnlyOnManagement = authenticatedOnlyHandlers.filter(
  (handler) =>
    MANAGEMENT_PATH_PREFIXES.some((prefix) => handler.file.startsWith(prefix)) &&
    !MANAGEMENT_SELF_SERVICE_CONTROLLERS.has(handler.controller),
)
const staleManagementSelfService = [...MANAGEMENT_SELF_SERVICE_CONTROLLERS].filter(
  (controller) => !authenticatedOnlyHandlers.some((handler) => handler.controller === controller),
)

const duplicateLedgerKeys = AUTH_COVERAGE_REGISTRY.map(
  (item) => `${item.kind}:${item.handler}`,
).filter((key, index, keys) => keys.indexOf(key) !== index)

const danglingLedgerEntries = AUTH_COVERAGE_REGISTRY.filter(
  (entry) =>
    !byHandler.has(entry.handler) &&
    gateways.every((gateway) => gateway.gateway !== entry.handler.split('.')[0]),
)

const strayPermissionExemptions = ROUTE_COVERAGE_EXEMPTIONS.filter((entry) => {
  const handler = byHandler.get(entry.handler)
  return handler !== undefined && handler.isPublic
})

const staleMetadataExceptions = AUTH_METADATA_EXCEPTIONS.filter((entry) => {
  const handler = byHandler.get(entry.handler)
  return handler === undefined || !handler.isPublic || handler.clientTypes.length > 0
})

const socketsWithoutAdmission = gateways.filter(
  (gateway) =>
    !gateway.access &&
    gateway.clientTypes.length === 0 &&
    !gateway.authenticatedOnly &&
    gateway.messageHandlers.some((handler) => admissionCategories(handler).length !== 1),
)

const wsHandlers = handlers.filter((handler) => handler.entryKind === 'ws')

/**
 * Public + @RequireClientType 但**不是 login entry** 的端点：AdmissionGuard entry 只认
 * `@AuthFlow('login')`，没有它（或只有 `@AuthFlow('refresh')`）时 clientType 白名单
 * 不参与运行期准入，等于纸面声明。必须逐条登记为非入口
 * （`AUTH_PUBLIC_CLIENT_TYPE_EXEMPTIONS`）或补 `@AuthFlow('login')`。
 */
const publicClientTypeWithoutFlow = handlers.filter(
  (handler) => handler.isPublic && handler.clientTypes.length > 0 && handler.authFlow !== 'login',
)
const publicClientTypeExemptionSet = new Set(
  AUTH_PUBLIC_CLIENT_TYPE_EXEMPTIONS.map((entry) => entry.handler),
)
const publicClientTypeUnregistered = publicClientTypeWithoutFlow.filter(
  (handler) => !publicClientTypeExemptionSet.has(handler.handler),
)
const publicClientTypeStaleExemptions = AUTH_PUBLIC_CLIENT_TYPE_EXEMPTIONS.filter(
  (entry) => !publicClientTypeWithoutFlow.some((handler) => handler.handler === entry.handler),
)
const publicClientTypeExceptionsIncomplete = AUTH_PUBLIC_CLIENT_TYPE_EXEMPTIONS.filter(
  (entry) =>
    (entry.handler ?? '').trim() === '' ||
    (entry.reason ?? '').trim() === '' ||
    (entry.owner ?? '').trim() === '',
)

const STRICT_DATE = /^\d{4}-\d{2}-\d{2}$/

/** 非入口豁免要求 `YYYY-MM-DD` 且是真实存在的日期（防日历上不存在的值） */
function isStrictDate(value: string | undefined): boolean {
  if (typeof value !== 'string' || !STRICT_DATE.test(value)) return false
  const time = Date.parse(`${value}T00:00:00.000Z`)
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value
}

const publicClientTypeExceptionsWithBadExpiry = AUTH_PUBLIC_CLIENT_TYPE_EXEMPTIONS.filter(
  (entry) =>
    !isStrictDate(entry.expiresAt) ||
    new Date(`${entry.expiresAt}T00:00:00.000Z`).getTime() <
      Date.UTC(TODAY.getFullYear(), TODAY.getMonth(), TODAY.getDate()),
)

function expectNoIssues(issues: readonly { handler: string; file: string }[], label: string): void {
  expect(
    issues,
    `${label}：\n${formatOffenders(issues)}\n\n${formatAuthMetadataReport(report)}`,
  ).toEqual([])
}

describe('k3.5 · 准入元数据覆盖（硬失败）', () => {
  it('扫描面有牙：HTTP / SSE / WebSocket / CRUD / 类级 Public 都进入清单', () => {
    expect(handlers.length).toBeGreaterThan(180)
    expect(new Set(handlers.map((handler) => handler.controller)).size).toBeGreaterThan(45)
    expect(handlers.some((handler) => handler.isPublic)).toBe(true)
    expect(handlers.some((handler) => !handler.isPublic)).toBe(true)
    expect(handlers.some((handler) => handler.access)).toBe(true)
    expect(handlers.some((handler) => handler.authenticatedOnly)).toBe(true)
    expect(handlers.some((handler) => handler.entryKind === 'sse')).toBe(true)
    expect(gateways.length).toBeGreaterThan(0)

    // fixture：CRUD 复合装饰器与 @SubscribeMessage 都进入扫描，生命周期钩子不进
    const fixture = scanAuthMetadataSource(`
import { Controller, WebSocketGateway } from '@nestjs/common'
import { SubscribeMessage } from '@nestjs/websockets'
import { WalnutAdminDecoratorList } from '@walnut-server/crud'
import { RequireAccess } from '@walnut-server/guards'

@Controller('fixture')
export class FixtureController {
  @RequireAccess()
  @WalnutAdminDecoratorList()
  list() {}
}

@WebSocketGateway({ namespace: 'fixture' })
export class FixtureGateway {
  afterInit() {}
  handleConnection() {}
  @SubscribeMessage('ping')
  ping() {}
}
`)
    expect(
      fixture.handlers.find((handler) => handler.handler === 'FixtureController.list'),
    ).toMatchObject({
      method: 'POST',
      route: '/fixture/list',
      access: true,
    })
    expect(fixture.gateways).toHaveLength(1)
    expect(fixture.gateways[0]?.messageHandlers.map((handler) => handler.handler)).toEqual([
      'FixtureGateway.ping',
    ])
    expect(fixture.gateways[0]?.messageHandlers[0]?.entryKind).toBe('ws')

    // CRUD 复合装饰器解析成真实路由（不是 method=NONE）
    expect(byHandler.get('AppDemoController.list')).toMatchObject({
      method: 'POST',
      route: '/app/demo/list',
    })
    // 类级 Public 被识别成 publicSource=class
    expect(byHandler.get('SecurityCapController.getChallenge')).toMatchObject({
      isPublic: true,
      publicSource: 'class',
    })
    // @Sse 入口
    expect(byHandler.get('OAuthGiteeController.sse')).toMatchObject({ entryKind: 'sse' })
  })

  it('每个非 Public handler 恰好一个准入类别（RequireAccess / AuthenticatedOnly）', () => {
    expectNoIssues(
      missingCategory,
      '以下 handler 缺准入类别（@RequireAccess / @AuthenticatedOnly）',
    )
    expectNoIssues(doubleCategory, '以下 handler 同时声明了多个准入类别')
  })

  it('每个 Public handler 有非空 reason，且不与 AuthenticatedOnly 混用', () => {
    expectNoIssues(publicWithoutReason, '以下 Public handler 缺 @Public({ reason })')
    expect(
      handlers
        .filter((handler) => handler.isPublic && handler.authenticatedOnly)
        .map((handler) => handler.handler),
      'Public 与 AuthenticatedOnly 不能同时声明',
    ).toEqual([])
  })

  it('类级 Public 的每个 handler 都有显式 clientType 或 metadata-exception', () => {
    expectNoIssues(
      classLevelPublicNotNarrowed,
      '以下类级 Public handler 没有显式 @RequireClientType，也没有 metadata-exception 登记',
    )
  })

  it('entry 集合冻结：@AuthFlow handler 与 auth-entry.registry diff = 0', () => {
    const scanned = entryHandlers
      .map((handler) => ({
        handler: handler.handler,
        method: handler.method,
        route: handler.route,
        flow: handler.authFlow,
        clientTypes: [...handler.clientTypes],
      }))
      .sort((a, b) => a.handler.localeCompare(b.handler))

    const registered = AUTH_ENTRY_REGISTRY.map((entry) => ({
      handler: entry.handler,
      method: entry.method,
      route: entry.route,
      flow: entry.flow,
      clientTypes: [...entry.clientTypes],
    })).sort((a, b) => a.handler.localeCompare(b.handler))

    expect(scanned).toEqual(registered)
  })

  it('public + clientType 必须带 @AuthFlow 或登记为非入口（否则运行期白名单不执行）', () => {
    // 扫描面有牙：当下确实存在「非 entry 的 Public + clientType」端点（基础设施面）。
    expect(publicClientTypeWithoutFlow.length).toBeGreaterThan(0)

    expectNoIssues(
      publicClientTypeUnregistered,
      '以下 Public + @RequireClientType 端点没有 @AuthFlow，也未登记 AUTH_PUBLIC_CLIENT_TYPE_EXEMPTIONS',
    )
    expect(
      publicClientTypeStaleExemptions.map((entry) => entry.handler),
      '以下非入口登记已失效（源码已补 @AuthFlow / 不再是 Public+clientType）',
    ).toEqual([])
    expect(
      publicClientTypeExceptionsIncomplete.map((entry) => entry.handler),
      '以下非入口登记缺 handler / reason / owner',
    ).toEqual([])
    expect(
      publicClientTypeExceptionsWithBadExpiry.map(
        (entry) => `${entry.handler} (expiresAt=${String(entry.expiresAt)})`,
      ),
      '以下非入口登记 expiresAt 非法或已过期（必须 YYYY-MM-DD 且未过期；过期即红，须复核是否仍需豁免）',
    ).toEqual([])

    const duplicates = AUTH_PUBLIC_CLIENT_TYPE_EXEMPTIONS.map((entry) => entry.handler).filter(
      (handler, index, all) => all.indexOf(handler) !== index,
    )
    expect(duplicates, `非入口登记重复：\n${duplicates.join('\n')}`).toEqual([])
  })

  it('@AuthenticatedOnly 全部登记，且没有管理面端点借它绕过准入声明', () => {
    expectNoIssues(
      authenticatedOnlyUnregistered,
      '以下 @AuthenticatedOnly handler 未在 registry 登记 owner/reason/expiresAt',
    )
    expect(
      authenticatedOnlyStale.map((entry) => entry.handler),
      '以下 authenticated-only 登记已冗余（源码里不再是 @AuthenticatedOnly）',
    ).toEqual([])
    expectNoIssues(
      authenticatedOnlyOnManagement,
      '管理面端点不得使用 @AuthenticatedOnly（必须声明 @RequireAccess）',
    )
    expect(
      staleManagementSelfService,
      `以下管理面自助白名单已失效（源码里不再有 @AuthenticatedOnly handler）：\n${staleManagementSelfService.join('\n')}`,
    ).toEqual([])
  })

  it('metadata-exception 只用于 Public 且未声明 clientType 的入口（OAuth callback）', () => {
    const stale = staleMetadataExceptions.map((entry) => entry.handler)
    expect(stale, `以下 metadata-exception 登记不成立：\n${stale.join('\n')}`).toEqual([])
  })

  it('豁免 / 账本：owner/reason/expiresAt 非空、未过期、不重复、不悬空', () => {
    const incomplete = AUTH_COVERAGE_REGISTRY.filter(
      (entry) =>
        entry.owner.trim() === '' || entry.reason.trim() === '' || entry.expiresAt.trim() === '',
    ).map((entry) => `${entry.kind}:${entry.handler}`)
    expect(incomplete, `以下登记缺 owner/reason/expiresAt：\n${incomplete.join('\n')}`).toEqual([])

    const expired = AUTH_COVERAGE_REGISTRY.filter((entry) => !isValidEntry(entry)).map(
      (entry) => `${entry.kind}:${entry.handler} (expiresAt=${entry.expiresAt})`,
    )
    expect(expired, `以下登记已过期或日期非法：\n${expired.join('\n')}`).toEqual([])

    expect(
      duplicateLedgerKeys,
      `以下登记重复（kind + handler）：\n${duplicateLedgerKeys.join('\n')}`,
    ).toEqual([])

    const dangling = danglingLedgerEntries.map((entry) => `${entry.kind}:${entry.handler}`)
    expect(dangling, `以下登记指向不存在的 handler：\n${dangling.join('\n')}`).toEqual([])

    const redundantPermission = strayPermissionExemptions.map((entry) => entry.handler)
    expect(
      redundantPermission,
      `以下 permission-exemption 已冗余（handler 已是 Public）：\n${redundantPermission.join('\n')}`,
    ).toEqual([])
  })

  it('webSocket：生命周期钩子不进清单；每个 gateway 有类级准入声明', () => {
    expect(wsHandlers.length).toBe(
      gateways.reduce((sum, gateway) => sum + gateway.messageHandlers.length, 0),
    )
    const uncovered = socketsWithoutAdmission.map(
      (gateway) => `${gateway.gateway} (${gateway.file})`,
    )
    expect(uncovered, `以下 gateway 没有类级准入声明：\n${uncovered.join('\n')}`).toEqual([])
  })

  it('报告零缺失（PR 附件口径）：缺类别 / 缺 reason / 类级 Public 未收窄 / socket 未覆盖', () => {
    expect(
      report.totals.missingCategory +
        report.totals.publicMissingReason +
        report.totals.classLevelPublicNotNarrowed +
        report.totals.socketsUncovered,
      formatAuthMetadataReport(report),
    ).toBe(0)
  })
})
