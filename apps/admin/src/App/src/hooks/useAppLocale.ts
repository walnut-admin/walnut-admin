import type { ValueOfAppConstLocale } from '@/const/app'
import { watch } from 'vue'
import { useAppStoreLocale } from '@/store/modules/app/app-locale'
import { useAppStoreUserPreference } from '@/store/modules/user/user-preference'
import { withErrorBoundary } from '@/utils/error/withErrorBoundary'

export function useAppLocale() {
  const userStorePreference = useAppStoreUserPreference()
  const appStoreLocale = useAppStoreLocale()

  // 语言包接口失败时 action 会 reject，而 watch 回调没人接返回值 ⇒ 用错误边界收口
  const onLocaleChange = withErrorBoundary(
    'useAppLocale.onLoadMessageCache',
    async (locale: ValueOfAppConstLocale) => {
      await appStoreLocale.onLoadMessageCache(locale)
    },
  )

  watch(
    () => userStorePreference.getLocale,
    (v) => {
      void onLocaleChange(v)
    },
    {
      immediate: true,
    },
  )
}
