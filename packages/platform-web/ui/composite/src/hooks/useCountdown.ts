import { useIntervalFn } from '@vueuse/core'
import { useAppStorageSync } from '@walnut/client/persistent/storage/sync'
import { useUiT } from '@walnut/ui/i18n'
import { onBeforeMount, ref } from 'vue'
import { WALNUT_UI_COUNTDOWN_STORAGE_KEY } from '../const/persistent'

/**
 * 倒计时持久化 Map 的存储键。
 *
 * 真源是 `../const/persistent` 的 `WALNUT_UI_COUNTDOWN_STORAGE_KEY`（`'COUNTDOWN_MAP'`）：
 * 宿主的 `AppConstPersistKey.COUNTDOWN` 也从那里 import，两边读写同一份持久化数据。
 */
const COUNTDOWN_STORAGE_KEY = WALNUT_UI_COUNTDOWN_STORAGE_KEY

const buttonRetryMapPersistent = useAppStorageSync<Map<string, number>>(
  COUNTDOWN_STORAGE_KEY,
  new Map<string, number>(),
)

/**
 * 倒计时（持久化 Map + i18n 文案）。
 *
 * P2 从 admin 的 `hooks/component/useCountdown` 迁入 composite：`VerifyCode` 是本包的成员，
 * 不能再依赖 admin 的 `ButtonRetry` 包装。`i18n` 走 `useUiT()` 座位 —— 模板不写 `$t`，
 * 宿主在 bootstrap 里 provide `UI_I18N_SEAT` 后由它提供真实翻译。
 */
export function useCountdownStorage({
  persistKey,
  persistSeconds = 60,
  onCountdownComplete,
}: {
  persistKey?: string
  persistSeconds?: number
  onCountdownComplete?: () => void
}) {
  const t = useUiT()

  const retryText = ref<string>()
  const _leftSeconds = ref<number>(persistSeconds)

  function readStart(): number | undefined {
    return persistKey ? buttonRetryMapPersistent.value?.get(persistKey) : undefined
  }

  function writeStart(ts: number) {
    if (persistKey) {
      buttonRetryMapPersistent.value?.set(persistKey, ts)
    }
  }

  function clearPersist() {
    if (persistKey) {
      buttonRetryMapPersistent.value?.delete(persistKey)
    }
  }

  const { pause, resume } = useIntervalFn(
    () => {
      retryText.value = t(
        'comp.countdown.label',
        {
          delay: _leftSeconds.value,
        },
        'Resend in {delay}s',
      )

      if (--_leftSeconds.value < 0) {
        pause()
        retryText.value = undefined
        _leftSeconds.value = persistSeconds
        clearPersist()
        onCountdownComplete?.()
      }
    },
    1000,
    { immediate: false, immediateCallback: true },
  )

  function startCountdown() {
    if (persistKey && !readStart()) {
      writeStart(Date.now())
    }
    resume()
  }

  function clear() {
    pause()
    retryText.value = undefined
    _leftSeconds.value = persistSeconds
    clearPersist()
    onCountdownComplete?.()
  }

  onBeforeMount(() => {
    if (!persistKey) {
      _leftSeconds.value = persistSeconds
      return
    }

    const start = readStart()
    if (start) {
      const elapsed = Math.round((Date.now() - start) / 1000)
      _leftSeconds.value = Math.max(persistSeconds - elapsed, 0)

      if (_leftSeconds.value > 0) {
        resume()
      } else {
        clearPersist()
        onCountdownComplete?.()
      }
    } else {
      _leftSeconds.value = persistSeconds
    }
  })

  return { retryText, pause, resume: startCountdown, clear }
}
