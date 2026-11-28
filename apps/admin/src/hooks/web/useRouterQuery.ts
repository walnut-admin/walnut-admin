import { computed } from 'vue'
import { urlQueryEncrypt } from '@/router/guard/modules/encrypt/querys'
import { useAppRoute, useAppRouter } from '@/router/index'
import { useAppStoreSettingScope } from '@/store/modules/setting/setting-scope'
import { withErrorBoundary } from '@/utils/error/withErrorBoundary'

export function useRouterQuery(path: string, defaultValue?: string) {
  const route = useAppRoute()
  const router = useAppRouter()
  const appSettingScope = useAppStoreSettingScope()

  /**
   * Get plaintext query value
   */
  const getResolvedValue = () => {
    if (appSettingScope.getRouterEnhanceWhiteListCondition(route)) return route.query[path]

    return (route.meta?._resolvedQuerys ?? {})[path] ?? defaultValue
  }

  /**
   * Set plaintext query value
   *
   * `router.replace` 在导航失败时 reject（`beforeEach` 里对未知错误是 `throw error`），
   * 而调用方是 computed setter（没人 await）⇒ 整个写入口交给错误边界收口。
   */
  const setResolvedValue = withErrorBoundary(
    'useRouterQuery.setResolvedValue',
    async (val?: string) => {
      if (appSettingScope.getRouterEnhanceWhiteListCondition(route)) {
        // In normal mode, directly write plaintext query
        await router.replace({
          ...router.currentRoute.value,
          query: {
            ...router.currentRoute.value.query,
            [path]: val,
          },
        })
      } else {
        // 1. Get currently decrypted query
        const resolved = { ...(route.meta?._resolvedQuerys ?? {}) }

        // 2. Modify the value corresponding to the path
        if (val == null) {
          delete resolved[path]
        } else {
          resolved[path] = val
        }

        // 3. Re-encrypt the entire object
        const encryptedQuery = await urlQueryEncrypt(JSON.stringify(resolved))

        // 4. Write to _e
        await router.replace({
          ...router.currentRoute.value,
          query: {
            _e: encryptedQuery,
          },
        })
      }
    },
  )

  const routeQuery = computed<string | undefined>({
    get: () => getResolvedValue(),
    set: (val) => {
      void setResolvedValue(val ?? undefined)
    },
  })

  return routeQuery
}
