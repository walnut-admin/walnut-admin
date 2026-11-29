import type { OptionDataItem, Recordable } from 'easy-fns-ts'
import { getBoolean } from '@walnut/client/browser/shared'
import { reactive } from 'vue'
import { AppConstCacheKeyStrategy, AppConstMenuTernal, AppConstMenuType } from '@/const/menu'

/**
 * @link https://stackoverflow.com/questions/47062922/how-to-get-all-keys-with-values-from-nested-objects
 */
export function deepKeys(t: Recordable, pre: any[] = []): string[] {
  if (Array.isArray(t)) {
    return []
  } else if (Object(t) === t) {
    return Object.entries(t).flatMap(([k, v]) => deepKeys(v, [...pre, k]))
  } else {
    return [pre.join('.')]
  }
}

/**
 * @description Generate view options arr through vite feature `glob`
 * see more https://vitejs.dev/guide/features.html#glob-import
 *
 * 用**非 eager** 的 glob：eager 形态会在本模块求值时把全部视图静态拉进来，而
 * `views/system/menu/index.vue` 自己也在 `views/**` 里 —— 「菜单配置页 → 全部视图 →
 * 本模块」构成一条真实的模块求值环（`pnpm walnut lint:cycles` 的 glob 边已纳入判定）。
 * 改成懒加载后，加载器数组本身不进运行时图；选项在首次被消费（菜单表单 setup）时
 * 异步补齐，菜单项点击仍按路由的懒加载节奏取视图。
 */
export function getViewsOptions() {
  const viewModules = import.meta.glob<{ defaultView?: boolean; name?: string }>(
    '@/views/**/*.vue',
    { import: 'default' },
  )

  // 表单 schema 在 setup 里同步构建、`componentProp` 通过 `v-bind` 原样传给 n-select，
  // 所以这里用 reactive 数组「先给出空壳、异步原地填充」—— 替换数组引用的话 select 看不到更新。
  const viewOptions = reactive<OptionDataItem<{ name?: string }>[]>([])
  const nameOptions = reactive<{ value: string | undefined; label: string | undefined }[]>([])

  void Promise.all(
    Object.entries(viewModules).map(async ([key, load]) => [key, await load()] as const),
  )
    .then((entries) => {
      for (const [key, value] of entries) {
        const field = key.replace('/src/views/', '').replace('.vue', '')

        // This is custom prop for filter vue files
        // If don't want vue file to be seen in `viewOptions`, set `defaultView` to false
        // For example, we set `defaultView` false in `404/500/auth` pages, so these pages won't be able to config in `system/menu` page
        if (getBoolean(value.defaultView)) {
          viewOptions.push({
            value: field,
            label: `@/views/${field}.vue`,
            name: value.name,
          })
        }
      }

      nameOptions.push(
        ...viewOptions.map((i) => ({
          value: i.name,
          label: i.name,
        })),
      )
    })
    .catch((error: unknown) => {
      console.error('[getViewsOptions]', error)
    })

  return { viewOptions, nameOptions }
}

export const menuTypeOptions: OptionDataItem[] = [
  {
    value: AppConstMenuType.CATALOG,
    label: 'Catalog',
  },
  {
    value: AppConstMenuType.MENU,
    label: 'Menu',
  },
  {
    value: AppConstMenuType.ELEMENT,
    label: 'Element',
  },
]

export const menuTernalOptions: OptionDataItem[] = [
  {
    value: AppConstMenuTernal.NONE,
    label: 'Normal',
  },
  {
    value: AppConstMenuTernal.EXTERNAL,
    label: 'External',
  },
  {
    value: AppConstMenuTernal.INTERNAL,
    label: 'Internal',
  },
]

export const cacheKeyStrategyOptions: OptionDataItem[] = [
  {
    value: AppConstCacheKeyStrategy.NAME,
    label: 'Name',
  },
  {
    value: AppConstCacheKeyStrategy.PATH,
    label: 'Path',
  },
  {
    value: AppConstCacheKeyStrategy.CUSTOM,
    label: 'Custom',
  },
]
