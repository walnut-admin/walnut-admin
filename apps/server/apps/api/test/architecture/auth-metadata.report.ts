import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { computeAuthAdmissionSourceDigest } from '@walnut-server/config/utils/auth-admission-source-digest'

import type { IAuthMetadataGateway, IAuthMetadataHandler } from './auth-metadata.scan'
import { scanAuthMetadataGateways, scanAuthMetadataHandlers } from './auth-metadata.scan'

/**
 * K3.5 · 准入元数据覆盖报告生成器（只读源码，不修改任何文件）。
 *
 * 验收报告零缺失：按 controller 分组列出「缺 realm / 缺 client / 缺类别 / 类级 Public
 * 未收窄 / Public 缺 reason / socket 未覆盖」。`auth-metadata-coverage.drift.spec.ts`
 * 用同一份数据做硬失败判定；本文件负责汇总、打印，以及生成**可提交的 JSON 清单**
 * （`pnpm walnut auth:manifest`），供 K6 生产启动闸核对源码版本。
 */

export interface IAuthMetadataReportIssue {
  handler: string
  route: string
  entryKind: IAuthMetadataHandler['entryKind']
  category: 'public' | 'realm' | 'authenticated-only' | 'missing'
  realms: readonly string[]
  clientTypes: readonly string[]
  flags: readonly string[]
}

export interface IAuthMetadataReportGroup {
  controller: string
  file: string
  handlers: IAuthMetadataReportIssue[]
  counts: {
    missingRealm: number
    missingClient: number
    missingCategory: number
    classPublicNotNarrowed: number
    publicMissingReason: number
  }
}

export interface IAuthMetadataSocketReport {
  gateway: IAuthMetadataGateway['gateway']
  file: string
  messageHandlers: number
  realms: readonly string[]
  clientTypes: readonly string[]
  authenticatedOnly: boolean
  /** 零消息 handler 且没有类级准入声明 = 无法证明这个 socket 入口属于谁 */
  covered: boolean
}

export interface IAuthMetadataReport {
  generatedAt: string
  /**
   * `missingClient` 是诊断项，不是门禁项：非 Public 端点省略 clientType 表示
   * 「该 realm 的所有端都允许」；只有类级 Public 必须显式收窄 clientType。
   */
  totals: {
    handlers: number
    controllers: number
    missingRealm: number
    missingClient: number
    missingCategory: number
    classLevelPublicNotNarrowed: number
    publicMissingReason: number
    sockets: number
    socketMessageHandlers: number
    socketsUncovered: number
  }
  groups: readonly IAuthMetadataReportGroup[]
  sockets: readonly IAuthMetadataSocketReport[]
}

/**
 * 可提交清单（`apps/server/auth-admission-coverage.json`）的 totals。
 *
 * 与 `IAuthMetadataReport.totals` 是两个面：报告是给人看的全量诊断，清单只留
 * **启动闸要判定的计数**。字段名与扫描器内部名解耦（`classPublicUnscoped` /
 * `socketUncovered`），避免将来改报告结构时把已提交清单的契约一起改掉。
 */
export interface IAuthMetadataManifestTotals {
  handlers: number
  controllers: number
  missingRealm: number
  missingCategory: number
  missingPublicReason: number
  classPublicUnscoped: number
  socketUncovered: number
}

/** 清单里的缺失计数键（`handlers` / `controllers` 是「扫描面有牙」的计数，不是缺失项） */
export const AUTH_METADATA_MANIFEST_MISSING_KEYS = [
  'missingRealm',
  'missingCategory',
  'missingPublicReason',
  'classPublicUnscoped',
  'socketUncovered',
] as const satisfies readonly (keyof IAuthMetadataManifestTotals)[]

export interface IAuthMetadataManifest {
  generatedAt: string
  sourceDigest: string
  totals: IAuthMetadataManifestTotals
  /**
   * 五个缺失计数是否全为 0。**冗余字段**：启动闸会重新算一遍并要求两者一致 ——
   * 手写的 `allZero: true` 配非零计数的清单必须红，而不是被这个布尔值掩盖。
   */
  allZero: boolean
}

function categoryOf(handler: IAuthMetadataHandler): IAuthMetadataReportIssue['category'] {
  if (handler.isPublic) return 'public'
  if (handler.authenticatedOnly) return 'authenticated-only'
  if (handler.realms.length > 0) return 'realm'
  return 'missing'
}

function flagsOf(handler: IAuthMetadataHandler): string[] {
  const flags: string[] = []

  if (handler.isPublic && (handler.publicReason ?? '').trim() === '') flags.push('public-reason')
  if (
    handler.publicSource === 'class' &&
    handler.clientTypes.length === 0 &&
    handler.entryKind !== 'ws'
  ) {
    flags.push('class-public-not-narrowed')
  }
  if (!handler.isPublic && handler.realms.length === 0 && !handler.authenticatedOnly) {
    flags.push('category')
  }
  if (!handler.isPublic && handler.authenticatedOnly && handler.realms.length > 0) {
    flags.push('double-category')
  }
  if (handler.clientTypes.length === 0) flags.push('client')
  if (!handler.isPublic && !handler.authenticatedOnly && handler.realms.length === 0) {
    flags.push('realm')
  }

  return flags
}

export function buildAuthMetadataReport(
  handlers: readonly IAuthMetadataHandler[] = scanAuthMetadataHandlers(),
  gateways: readonly IAuthMetadataGateway[] = scanAuthMetadataGateways(),
): IAuthMetadataReport {
  const groupsByController = new Map<string, IAuthMetadataReportGroup>()

  for (const handler of handlers) {
    const issue: IAuthMetadataReportIssue = {
      handler: handler.handler,
      route: handler.route,
      entryKind: handler.entryKind,
      category: categoryOf(handler),
      realms: handler.realms,
      clientTypes: handler.clientTypes,
      flags: flagsOf(handler),
    }

    const key = `${handler.file}::${handler.controller}`
    const existing = groupsByController.get(key)

    if (existing === undefined) {
      groupsByController.set(key, {
        controller: handler.controller,
        file: handler.file,
        handlers: [issue],
        counts: {
          missingRealm: issue.flags.includes('realm') ? 1 : 0,
          missingClient: issue.flags.includes('client') ? 1 : 0,
          missingCategory: issue.flags.includes('category') ? 1 : 0,
          classPublicNotNarrowed: issue.flags.includes('class-public-not-narrowed') ? 1 : 0,
          publicMissingReason: issue.flags.includes('public-reason') ? 1 : 0,
        },
      })
      continue
    }

    existing.handlers.push(issue)
    existing.counts.missingRealm += issue.flags.includes('realm') ? 1 : 0
    existing.counts.missingClient += issue.flags.includes('client') ? 1 : 0
    existing.counts.missingCategory += issue.flags.includes('category') ? 1 : 0
    existing.counts.classPublicNotNarrowed += issue.flags.includes('class-public-not-narrowed')
      ? 1
      : 0
    existing.counts.publicMissingReason += issue.flags.includes('public-reason') ? 1 : 0
  }

  const groups = [...groupsByController.values()].sort((a, b) =>
    `${a.file}::${a.controller}`.localeCompare(`${b.file}::${b.controller}`),
  )

  const sockets: IAuthMetadataSocketReport[] = gateways
    .map((gateway) => {
      const handlersCovered = gateway.messageHandlers.every(
        (handler) => handler.isPublic || handler.realms.length > 0 || handler.authenticatedOnly,
      )

      return {
        gateway: gateway.gateway,
        file: gateway.file,
        messageHandlers: gateway.messageHandlers.length,
        realms: gateway.realms,
        clientTypes: gateway.clientTypes,
        authenticatedOnly: gateway.authenticatedOnly,
        covered:
          gateway.realms.length > 0 ||
          gateway.clientTypes.length > 0 ||
          gateway.authenticatedOnly ||
          (gateway.messageHandlers.length > 0 && handlersCovered),
      }
    })
    .sort((a, b) => a.gateway.localeCompare(b.gateway))

  const totals = {
    handlers: handlers.length,
    controllers: groups.length,
    missingRealm: groups.reduce((sum, group) => sum + group.counts.missingRealm, 0),
    missingClient: groups.reduce((sum, group) => sum + group.counts.missingClient, 0),
    missingCategory: groups.reduce((sum, group) => sum + group.counts.missingCategory, 0),
    classLevelPublicNotNarrowed: groups.reduce(
      (sum, group) => sum + group.counts.classPublicNotNarrowed,
      0,
    ),
    publicMissingReason: groups.reduce((sum, group) => sum + group.counts.publicMissingReason, 0),
    sockets: sockets.length,
    socketMessageHandlers: sockets.reduce((sum, socket) => sum + socket.messageHandlers, 0),
    socketsUncovered: sockets.filter((socket) => !socket.covered).length,
  }

  return {
    generatedAt: new Date().toISOString(),
    totals,
    groups,
    sockets,
  }
}

/** 报告 totals → 清单 totals（唯一映射点；字段改名只改这里） */
export function authMetadataManifestTotalsOf(
  report: IAuthMetadataReport,
): IAuthMetadataManifestTotals {
  return {
    handlers: report.totals.handlers,
    controllers: report.totals.controllers,
    missingRealm: report.totals.missingRealm,
    missingCategory: report.totals.missingCategory,
    missingPublicReason: report.totals.publicMissingReason,
    classPublicUnscoped: report.totals.classLevelPublicNotNarrowed,
    socketUncovered: report.totals.socketsUncovered,
  }
}

/** 清单的 `allZero` 判据：五个缺失计数全 0（不做隐式布尔转换） */
export function isAuthMetadataManifestAllZero(totals: IAuthMetadataManifestTotals): boolean {
  return AUTH_METADATA_MANIFEST_MISSING_KEYS.every((key) => totals[key] === 0)
}

/**
 * 生成清单 JSON（不落盘）。`generatedAt` / `sourceDigest` 都可由调用方注入，
 * 用例才能断言「同源码同 digest ⇒ 同字节」。
 */
export function buildAuthMetadataReportJson(
  report: IAuthMetadataReport = buildAuthMetadataReport(),
  sourceDigest: string = computeAuthAdmissionSourceDigest(),
  generatedAt: string = new Date().toISOString(),
): IAuthMetadataManifest {
  const totals = authMetadataManifestTotalsOf(report)

  return {
    generatedAt,
    sourceDigest,
    totals,
    allZero: isAuthMetadataManifestAllZero(totals),
  }
}

/** 严格 ISO（`Date#toISOString()` 的形态）：启动闸与生成器共用同一判据 */
export function isAuthMetadataIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const time = Date.parse(value)
  return !Number.isNaN(time) && new Date(time).toISOString() === value
}

/** 同 digest 时沿用旧 `generatedAt`，让「重新生成 + git diff --exit-code」幂等；digest 变了才落新时间戳。 */
function readReusableGeneratedAt(outPath: string, sourceDigest: string): string | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(outPath, 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return null
    const manifest = parsed as Partial<IAuthMetadataManifest>
    return manifest.sourceDigest === sourceDigest &&
      isAuthMetadataIsoTimestamp(manifest.generatedAt)
      ? manifest.generatedAt
      : null
  } catch {
    // 首次生成 / 已有文件损坏：按新文件处理（损坏的那份本来也不允许提交）。
    return null
  }
}

export interface IWriteAuthMetadataReportOptions {
  /** 已扫描好的报告（缺省现扫；用例复用同一份数据） */
  report?: IAuthMetadataReport
  /** 已算好的源码 digest（缺省按 `serverRoot` 现算） */
  sourceDigest?: string
  /** 显式时间戳（缺省沿用同 digest 旧清单的 generatedAt，否则 `new Date().toISOString()`） */
  generatedAt?: string
  /** 扫描根（缺省 `process.cwd()`；必须是 `apps/server`） */
  serverRoot?: string
}

/**
 * 生成并写出清单（`pnpm walnut auth:manifest` 的落盘面）。
 *
 * 输出形状：`{ generatedAt, sourceDigest, totals, allZero }`，缩进 2 + 末尾换行。
 * 不打印 / 不写任何源码内容。
 */
export function writeAuthMetadataReport(
  outPath: string,
  options: IWriteAuthMetadataReportOptions = {},
): IAuthMetadataManifest {
  const serverRoot = options.serverRoot ?? process.cwd()
  const report = options.report ?? buildAuthMetadataReport()
  const sourceDigest = options.sourceDigest ?? computeAuthAdmissionSourceDigest(serverRoot)
  const generatedAt =
    options.generatedAt ??
    readReusableGeneratedAt(outPath, sourceDigest) ??
    new Date().toISOString()
  const manifest = buildAuthMetadataReportJson(report, sourceDigest, generatedAt)

  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`)

  return manifest
}

export function formatAuthMetadataReport(report: IAuthMetadataReport): string {
  const lines: string[] = [
    `[auth-metadata] generatedAt=${report.generatedAt}`,
    `[auth-metadata] handlers=${report.totals.handlers} controllers=${report.totals.controllers}` +
      ` missingRealm=${report.totals.missingRealm} missingClient=${report.totals.missingClient}` +
      ` missingCategory=${report.totals.missingCategory}` +
      ` classPublicNotNarrowed=${report.totals.classLevelPublicNotNarrowed}` +
      ` publicMissingReason=${report.totals.publicMissingReason}` +
      ` sockets=${report.totals.sockets} socketMessageHandlers=${report.totals.socketMessageHandlers}` +
      ` socketsUncovered=${report.totals.socketsUncovered}`,
  ]

  for (const group of report.groups) {
    lines.push('')
    lines.push(
      `--- ${group.file} :: ${group.controller}` +
        ` (missingRealm=${group.counts.missingRealm} missingClient=${group.counts.missingClient}` +
        ` missingCategory=${group.counts.missingCategory}` +
        ` classPublicNotNarrowed=${group.counts.classPublicNotNarrowed}` +
        ` publicMissingReason=${group.counts.publicMissingReason})`,
    )

    for (const handler of group.handlers) {
      const flags = handler.flags.length > 0 ? ` !${handler.flags.join(',')}` : ''
      lines.push(
        `  [${handler.entryKind}] ${handler.route} ${handler.handler}` +
          ` category=${handler.category} realms=${handler.realms.join('|') || '-'}` +
          ` clients=${handler.clientTypes.join('|') || '-'}${flags}`,
      )
    }
  }

  lines.push('')
  lines.push('=== websocket gateways ===')

  for (const socket of report.sockets) {
    lines.push(
      `  ${socket.covered ? 'OK ' : 'MISS'} ${socket.gateway} (${socket.file})` +
        ` messageHandlers=${socket.messageHandlers} realms=${socket.realms.join('|') || '-'}` +
        ` clients=${socket.clientTypes.join('|') || '-'}` +
        ` authenticatedOnly=${socket.authenticatedOnly}`,
    )
  }

  return lines.join('\n')
}

export function printAuthMetadataReport(): void {
  console.log(formatAuthMetadataReport(buildAuthMetadataReport()))
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  printAuthMetadataReport()
}
