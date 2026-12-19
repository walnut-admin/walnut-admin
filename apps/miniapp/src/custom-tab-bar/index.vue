<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'wevu'
import { t } from '@/i18n'
import { getThemeClassName, useTheme } from '@/i18n/theme'
import {
  buildTabBarView,
  getNavigationProjection,
  readCurrentRoute,
  subscribeNavigationProjection,
  syncCustomTabBar,
} from '@/navigation/navigation'

/**
 * custom-tab-bar：`app.json` 的 `tabBar.custom: true` 后由这个组件渲染底栏
 * （weapp-vite 会把 `src/custom-tab-bar/index.vue` 自动作为组件入口，产物 4 件套）。
 *
 * 边界（调研 §2.4）：
 *   · `list` 仍是构建期 registry 完整声明，本组件只在**固定成员**里渲染投影结果；
 *   · 每个 tab 页各有一个组件实例，选中态由页面 `onShow` 调 `syncCustomTabBar()` 推送
 *     （`getTabBar()?.setData`，glass-easel 的时序由 navigation.ts 做短延迟重试）；
 *   · `custom: true` 时 `wx.setTabBarItem` 失效 —— `applyTabBarTexts` 在 custom 模式
 */

const { themeClass: initialThemeClass } = useTheme()

const initialView = buildTabBarView(
  getNavigationProjection(),
  (key, fallback) => (key ? t(key, fallback) : fallback),
  initialThemeClass.value,
  readCurrentRoute(),
)

const tabs = ref(initialView.tabs)
const selected = ref(initialView.selected)
const themeClass = ref(initialView.themeClass)

function isActive(index: number): boolean {
  return (selected.value < 0 ? 0 : selected.value) === index
}

function refreshFromProjection(): void {
  const view = buildTabBarView(
    getNavigationProjection(),
    (key, fallback) => (key ? t(key, fallback) : fallback),
    getThemeClassName(),
    readCurrentRoute(),
  )
  tabs.value = view.tabs
  selected.value = view.selected
  themeClass.value = view.themeClass
}

const unsubscribeProjection = subscribeNavigationProjection(refreshFromProjection)

onMounted(() => {
  // 组件挂载时页面栈已就绪：补一次选中态 / 主题（页面 onShow 可能先于组件创建）。
  syncCustomTabBar()
})

onUnmounted(() => {
  unsubscribeProjection()
})

function handleTabClick(index: number): void {
  const tab = tabs.value[index]
  if (!tab) return

  // 先更新本地选中态（视觉立即反馈），页面 onShow 会再以路由为准同步一次。
  selected.value = index
  wx.switchTab({ url: `/${tab.route}` })
}
</script>

<template>
  <view class="tab-bar" :class="themeClass">
    <view
      v-for="(tab, index) in tabs"
      :key="tab.pageKey"
      class="tab-bar__item"
      :class="isActive(index) ? 'tab-bar__item--active' : ''"
      @click="handleTabClick(index)"
    >
      <view class="tab-bar__icon-wrap">
        <image
          class="tab-bar__icon"
          :src="isActive(index) ? tab.selectedIconPath : tab.iconPath"
          mode="aspectFit"
        />
        <view v-if="tab.badge" class="tab-bar__badge">
          <text class="tab-bar__badge-text">{{ tab.badge }}</text>
        </view>
      </view>
      <text class="tab-bar__label">{{ tab.text }}</text>
    </view>
  </view>
</template>
