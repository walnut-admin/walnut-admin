import type { BaseSortParams } from '@walnut/contract'
import type { DataTableBaseColumn, DataTableSortState } from 'naive-ui'
import type { ComputedRef } from 'vue'
import type { WTable } from '../types'
import { getBoolean } from '@walnut/client/browser/shared'
import { useAppI18n } from '@/locales/index'
import { useAppStoreLocale } from '@/store/modules/app/app-locale'

// naive-ui 根入口不导出 SorterMultiple（只在 data-table/src/interface 私有路径），从公开列类型派生。
type SorterMultiple = Extract<NonNullable<DataTableBaseColumn['sorter']>, { multiple: number }>

export const extendedTablePropKeys: (keyof WTable.Props)[] = [
  'testId',
  'localeUniqueKey',
  'auths',
  'apiProps',
  'queryFormProps',
  'headerLeftBuiltInActions',
  'headerLeftExtraActions',
  'polling',
  'columnSetting',
]

export { getBuiltInActionAuth } from './action-auth'

export function generateDefaultSortParams<T>(columns: WTable.Column<T>[]) {
  return columns
    ?.map((i) => {
      if (i.defaultSortOrder) {
        return {
          columnKey: i.key,
          order: i.defaultSortOrder,
        }
      }
      return undefined
    })
    .filter(Boolean) as DataTableSortState[]
}

/**
 * @description generate base sort object
 */
export function generateSortParams<T>(
  sort: DataTableSortState | DataTableSortState[],
): BaseSortParams<T> {
  const getBase = (i: DataTableSortState) => ({
    field: i.columnKey as keyof T,
    order: i.order,
    priority: (i.sorter as SorterMultiple)?.multiple ?? 1,
  })

  if (Array.isArray(sort)) {
    if (sort.some((i) => i.order === false)) {
      return sort.filter((i) => i.order !== false).map(getBase)
    }

    return sort.map(getBase)
  } else {
    if (sort.order === false) return []

    return [getBase(sort)]
  }
}

/**
 * @description generate table item title base on different config
 */
export function getTableTranslated<T>(
  props: ComputedRef<Partial<WTable.Props<T>>>,
  item: WTable.Column<T>,
  helpMsg = false,
): string {
  const { t } = useAppI18n()

  const appStoreLocale = useAppStoreLocale()

  // if locale is false, return raw title
  if (item.locale === false) return item.title as string

  // dict column title
  if (item.extendType === 'dict' && item.useDictNameAsTitle) return t(`dict.name.${item.dictType}`)

  // title is set has the highest priority
  if (typeof item._rawTitle === 'string' && appStoreLocale.isBaseI18nKey(item._rawTitle)) {
    return t(`app.base.${item._rawTitle}`)
  }

  const key = props.value.localeUniqueKey

  const isLocale = key && getBoolean(item.locale)

  const isHelpMsg = (key: string) => (helpMsg ? `${key}.helpMsg` : key)

  const path = item.key

  return isLocale && path
    ? appStoreLocale.isBaseI18nKey(path as string)
      ? t(`app.base.${path}`)
      : t(isHelpMsg(`table.${key}.${path}`))
    : typeof item.title === 'string'
      ? t(item.title)
      : t(item._rawTitle!)
}
