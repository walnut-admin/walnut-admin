import type { ICompExtraScrollbarInst } from '@walnut/ui-composite/components/Scrollbar/index'
import type { Nullable } from 'easy-fns-ts'
import { computed, nextTick, ref, watch } from 'vue'
import { useAppRoute } from '@/router/index'
import { useAppStoreAdapter } from '@/store/modules/app/app-adapter'
import { useAppStoreTab } from '@/store/modules/app/app-tab'

/**
 * @description App Tab Core Function
 */
export function useTabs() {
  const appStoreTab = useAppStoreTab()
  const appStoreAdapter = useAppStoreAdapter()

  const route = useAppRoute()

  const scrollRef = ref<Nullable<ICompExtraScrollbarInst>>(null)
  const isOverflow = ref(false)

  // 单一真源在 store（`getCurrentIndex` 用 `undefined` 表达「无当前标签」）；这里不再
  // 自己 `findIndex`，避免同一个 `-1` 哨兵在滚动路径上再出现一次。
  const getCurrentRouteTabIndex = computed(() => appStoreTab.getCurrentIndex)

  const onScrollToCurrentTab = async () => {
    await nextTick()

    const index = getCurrentRouteTabIndex.value

    // 当前路由还没对应的标签页（首帧 / 黑名单路由）时不滚动
    if (index === undefined) return

    // scroll by index
    // If is mobile, just scroll to current route tab index
    scrollRef.value?.scrollToIndex(
      appStoreAdapter.isMobile ? index : appStoreTab.leaveRoomForTabs(index),
    )
  }

  const onUpdateOverflow = () => {
    isOverflow.value = scrollRef.value?.getIsOverflow() as boolean
  }

  watch(
    () => route,
    async (v) => {
      // Build tab
      appStoreTab.createTabs(appStoreTab.createTabByRoute(v))

      await nextTick()

      // use device to trigger Scroll
      appStoreAdapter.getDevice && (await onScrollToCurrentTab())
    },
    {
      immediate: true,
      deep: true,
    },
  )

  watch(
    () => appStoreTab.tabs,
    async () => {
      await nextTick()
      onUpdateOverflow()
    },
    {
      deep: true,
      immediate: true,
    },
  )

  return {
    scrollRef,
    isOverflow,
    onUpdateOverflow,
    onScrollToCurrentTab,
  }
}
