import type { EffectScope } from 'vue'
import type { ValueOfAppConstLockMode } from '@/const/app'
import {
  debouncedWatch,
  tryOnUnmounted,
  useDocumentVisibility,
  useIdle,
  usePageLeave,
} from '@vueuse/core'
import { effectScope, watch } from 'vue'
import { AppConstLockMode } from '@/const/app'
import { useAppRouter } from '@/router/index'
import { useAppStoreLock } from '@/store/modules/app/app-lock'

/**
 * 锁屏模式的副作用装配。
 *
 * 旧实现：`watch(getLockIdleSec)` 回调里重新赋值 `modeScope` 会丢掉外层引用，旧 scope 的
 * `useIdle` 监听器停不掉；现在拆成固定模式 scope + 可重建 idle 子 scope 并即时跟随设置。
 */
export function useAppLock() {
  let lockScope: EffectScope | null = null
  let modeScope: EffectScope | null = null
  let idleScope: EffectScope | null = null

  const { currentRoute } = useAppRouter()
  const appStoreLock = useAppStoreLock()

  function stopIdle() {
    idleScope?.stop()
    idleScope = null
  }

  function stopMode() {
    stopIdle()
    modeScope?.stop()
    modeScope = null
  }

  function stopLock() {
    lockScope?.stop()
    lockScope = null
  }

  async function tryLock() {
    try {
      await appStoreLock.lock(currentRoute)
    } catch (error) {
      console.log(error)
    }
  }

  /**
   * 按当前秒数建一个 idle 探测器（旧探测器先停）。
   *
   * 必须 `idleScope.run(...)` 包住 `useIdle`：`useIdle` 内部用 `tryOnScopeDispose`
   * 注册清理，没有活动 scope 时监听器会泄漏（这也是 的根因形态）。
   */
  function setupIdleDetector(seconds: () => number) {
    watch(
      seconds,
      (value) => {
        stopIdle()

        if (!value) {
          return
        }

        idleScope = effectScope()
        idleScope.run(() => {
          const { idle } = useIdle(value * 1000)

          watch(idle, async (v) => {
            if (v) {
              await tryLock()
            }
          })
        })
      },
      { immediate: true },
    )
  }

  function setupIdleMode() {
    setupIdleDetector(() => appStoreLock.getLockIdleSec)
  }

  function setupSecurityMode() {
    const isVisible = useDocumentVisibility()
    const isPageLeave = usePageLeave()

    setupIdleDetector(() => appStoreLock.getLockSecuritySec)

    debouncedWatch(
      isPageLeave,
      async (v) => {
        if (v) {
          await tryLock()
        }
      },
      { debounce: 200 },
    )

    watch(isVisible, async (v) => {
      if (!v && appStoreLock.getLockMode === AppConstLockMode.SECURITY) {
        await tryLock()
      }
    })
  }

  function setupLockMode(mode: ValueOfAppConstLockMode) {
    stopMode()

    if (mode !== AppConstLockMode.IDLE && mode !== AppConstLockMode.SECURITY) {
      return
    }

    modeScope = effectScope()
    modeScope.run(() => {
      if (mode === AppConstLockMode.IDLE) {
        setupIdleMode()
      } else {
        setupSecurityMode()
      }
    })
  }

  watch(
    () => appStoreLock.getEnable,
    (enabled) => {
      if (enabled) {
        lockScope = effectScope()
        lockScope.run(() => {
          appStoreLock.logicAfterLock(false)

          watch(() => appStoreLock.getLockMode, setupLockMode, { immediate: true })
        })
      } else {
        appStoreLock.setLocked(false)
        appStoreLock.setLockRoute({})
        stopMode()
        stopLock()
      }
    },
    { immediate: true },
  )

  tryOnUnmounted(() => {
    stopMode()
    stopLock()
  })
}
