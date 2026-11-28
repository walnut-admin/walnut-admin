import type { RouteLocationRaw } from 'vue-router'
import { computed } from 'vue'
import { useAppRoute, useAppRouter } from '@/router/index'
import { useAppStoreSettingScope } from '@/store/modules/setting/setting-scope'
import { withErrorBoundary } from '@/utils/error/withErrorBoundary'

export function useRouterParam(path: string, defaultValue?: string) {
  const router = useAppRouter()
  const route = useAppRoute()
  const appSettingScope = useAppStoreSettingScope()

  /**
   * `router.replace` 在导航失败时 reject（`beforeEach` 里对未知错误是 `throw error`），
   * 而 computed 的 setter 没人 await 返回值 ⇒ 交给错误边界收口，避免冒到
   * `unhandledrejection`。
   */
  const replaceRoute = withErrorBoundary(
    'useRouterParam.replace',
    async (location: RouteLocationRaw) => {
      await router.replace(location)
    },
  )

  const routeParam = computed({
    get() {
      if (appSettingScope.getRouterEnhanceWhiteListCondition(route))
        return route.params[path] || defaultValue

      return (route.meta?._resolvedParams ?? {})[path] || defaultValue
    },
    set(val) {
      void replaceRoute({
        ...router.currentRoute.value,
        params: { ...router.currentRoute.value.params, [path]: val || defaultValue },
      } as RouteLocationRaw)
    },
  })

  return routeParam
}
