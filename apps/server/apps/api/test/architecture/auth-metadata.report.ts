import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import type { IAuthMetadataGateway, IAuthMetadataHandler } from './auth-metadata.scan'
import { scanAuthMetadataGateways, scanAuthMetadataHandlers } from './auth-metadata.scan'

/**
 * K3.5 · 准入元数据覆盖报告生成器（只读源码，不修改任何文件）。
 *
 * 验收报告零缺失：按 controller 分组列出「缺 realm / 缺 client / 缺类别 / 类级 Public
 * 未收窄 / Public 缺 reason / socket 未覆盖」。`auth-metadata-coverage.drift.spec.ts`
 * 用同一份数据做硬失败判定；本文件只负责汇总与打印，便于 PR 直接附上全量清单。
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
