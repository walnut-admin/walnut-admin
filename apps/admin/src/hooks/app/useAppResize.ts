import { tryOnBeforeMount } from '@vueuse/core'
import { useAppBreakpoints } from '@walnut/client/hooks/vueuse/useBreakpoints'
import { useWindowResize } from '@walnut/client/hooks/vueuse/useResize'
import { AppConstBreakpoint } from '@/const/app'
import { useAppStoreAdapter } from '@/store/modules/app/app-adapter'
import { useAppStoreMenu } from '@/store/modules/app/app-menu'

export function useAppResize() {
  const appStoreAdapter = useAppStoreAdapter()
  const appStoreMenu = useAppStoreMenu()

  const breakpoints = useAppBreakpoints()

  const handler = () => {
    if (breakpoints.isSmaller('sm')) {
      // when mobile
      // 1.isMobile => true
      // 2.device => 'mobile'

      appStoreAdapter.setDevice(AppConstBreakpoint.MOBILE)
      appStoreMenu.setCollapse(false)
      // appSetting.settings.app.layout = AppConstLayoutMode.LEFT_MENU
    }

    if (breakpoints.isInBetween('sm', 'lg')) {
      // when tablet
      // 1.isMobile => false
      // 2.device => 'tablet'

      appStoreAdapter.setDevice(AppConstBreakpoint.TABLET)
      appStoreMenu.setCollapse(true)
    }

    if (breakpoints.isInBetween('lg', 'xl')) {
      // when laptop
      // 1.isMobile => false
      // 2.device => 'laptop'

      appStoreAdapter.setDevice(AppConstBreakpoint.LAPTOP)
      appStoreMenu.setCollapse(false)
    }

    if (breakpoints.isGreater('xl')) {
      // when desktop
      // 1.isMobile => false
      // 2.device => 'desktop'

      appStoreAdapter.setDevice(AppConstBreakpoint.DESKTOP)
      appStoreMenu.setCollapse(false)
    }
  }

  useWindowResize(handler)

  tryOnBeforeMount(() => handler())
}
