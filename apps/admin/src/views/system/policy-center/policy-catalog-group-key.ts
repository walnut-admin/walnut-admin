import { stableStringify } from './stable-json'

export type PolicyCatalogRenderKeyGroupBy = 'boundary' | 'source'

export interface PolicyCatalogRenderKeyRow {
  key: string
  scopeKey: string
  descriptor: {
    group: string
    boundaryClass: string
    description: string
    editable: boolean
    observeAllowed: boolean
  } | null
  effective: {
    value: unknown
    valueHash: string | null
    source: string
    version: number
    readFailed: boolean
    updatedAt: string | null
    mode: string
    configuredMode: string
    modeExpiresAt: string | null
    modeExpired: boolean
    note: string | null
  } | null
  readOnlyReason: string | null
  writable: boolean
}

export interface PolicyCatalogRenderKeyGroup {
  key: string
  rows: readonly PolicyCatalogRenderKeyRow[]
}

export interface PolicyCatalogGroupRenderKeyContext {
  groupBy: PolicyCatalogRenderKeyGroupBy
  locale?: string | null
  canUpdate?: boolean
  catalogHash?: string | null
  columnsSignature?: string | null
}

/**
 * Catalog 分组的稳定渲染 key：Naive UI `n-collapse-item` 插槽首次渲染后会与父数据脱节，
 * key 绑定到分组行/有效值/列签名，数据变化时强制重挂载表格，数据不变时不抖动。
 */
export function buildCatalogGroupRenderKey(
  group: PolicyCatalogRenderKeyGroup,
  context: PolicyCatalogGroupRenderKeyContext,
): string {
  const rows = group.rows.map((row) => {
    const descriptor = row.descriptor
    const effective = row.effective
    return {
      key: row.key,
      scopeKey: row.scopeKey,
      descriptor: descriptor
        ? [
            descriptor.group,
            descriptor.boundaryClass,
            descriptor.description,
            descriptor.editable,
            descriptor.observeAllowed,
          ]
        : null,
      effective: effective
        ? [
            effective.valueHash,
            stableStringify(effective.value),
            effective.source,
            effective.version,
            effective.readFailed,
            effective.updatedAt,
            effective.mode,
            effective.configuredMode,
            effective.modeExpiresAt,
            effective.modeExpired,
            effective.note,
          ]
        : null,
      readOnlyReason: row.readOnlyReason,
      writable: row.writable,
    }
  })

  return stableStringify({
    groupBy: context.groupBy,
    group: group.key,
    locale: context.locale ?? '',
    canUpdate: context.canUpdate === true,
    catalogHash: context.catalogHash ?? '',
    columnsSignature: context.columnsSignature ?? '',
    rows,
  })
}
