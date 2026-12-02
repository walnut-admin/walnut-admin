import type { Driver, DriveStep } from 'driver.js'
import { tryOnUnmounted } from '@vueuse/core'
import { getCookie, setCookie } from '@walnut/client/browser/cookie'
import { useLinkTag } from '@walnut/client/hooks/web/useLinkTag'
import { driver } from 'driver.js'
import { shallowRef, watch } from 'vue'
import { isDark } from '@/hooks/app/useAppDark'
import { useAppI18n } from '@/locales/index'

export function useDriver(key: string, steps: DriveStep[]) {
  const driverInst = shallowRef<Driver>()

  const cookieKey = `driver-${key}`

  const { t } = useAppI18n()
  const { toggleLink } = useLinkTag('/assets/css/driver-dark.css')

  watch(
    () => isDark.value,
    async (v) => {
      if (v) {
        await toggleLink()
      } else {
        import('driver.js/dist/driver.css')
      }
    },
    { immediate: true },
  )

  driverInst.value = driver({
    animate: true,
    showProgress: true,
    disableActiveInteraction: true,
    allowClose: false,
    onNextClick() {
      if (!driverInst.value?.hasNextStep()) {
        setCookie(cookieKey, true, 60 * 60 * 24 * 30)
      }
      driverInst.value?.moveNext()
    },
    doneBtnText: t('app.base.done'),
    nextBtnText: t('app.base.next'),
    prevBtnText: t('app.base.prev'),
    steps,
  })

  function onDrive() {
    const showDriver = getCookie(cookieKey)
    if (!showDriver) {
      driverInst.value?.drive()
    }
  }

  function onDestory() {
    driverInst.value?.destroy()
  }

  tryOnUnmounted(onDestory)

  return { onDrive, onDestory }
}
