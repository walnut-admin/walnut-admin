<script setup lang="ts">
import { definePageJson } from 'weapp-vite/json'
import { computed, onShow, onUnload, ref } from 'wevu'
import PageShell from '@/components/PageShell/index.vue'
import { t } from '@/i18n'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { getNavigationProjection, subscribeNavigationProjection } from '@/navigation/navigation'
import { guardProtectedPageOnShow } from '@/pages/login/guard'

definePageJson({
  // 静态标题只是冷启动占位；运行期由 usePageTitle 按当前语言覆盖。
  navigationBarTitleText: '关于',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()
const pageTitle = usePageTitle('sys.menu.about', '关于')

// 本页是**二级入口目的地**：菜单行 MiniAppAbout（component=miniapp/about）
// 经 projectMenu 投影成首页入口卡片，再用 navigateTo 打开这里（非 tab 页）。
const projection = ref(getNavigationProjection())
const visibleTabCount = computed(() => projection.value.tabs.filter((tab) => tab.visible).length)
const permissionStrings = computed(() => projection.value.permissionStrings?.join('、') || '—')
const indexRoute = computed(() => projection.value.indexRoute)
const warningCount = computed(() => projection.value.warnings.length)

const unsubscribeProjection = subscribeNavigationProjection((next) => {
  projection.value = next
})

onUnload(() => {
  unsubscribeProjection()
})

const labels = computed(() => ({
  subtitle: t('miniapp.about.subtitle', '由菜单投影到达的二级页面'),
  source: t('miniapp.about.source', '来源'),
  sourceValue: t('miniapp.about.sourceValue', 'GET /auth/permissions 实时投影'),
  entry: t('miniapp.about.entry', '入口'),
  pageKey: t('miniapp.about.pageKey', 'pageKey'),
  route: t('miniapp.about.route', '页面路径'),
  projection: t('miniapp.about.projection', '投影结果'),
  visibleTabs: t('miniapp.about.visibleTabs', '可见 tab'),
  indexRoute: t('miniapp.about.indexRoute', '默认首页'),
  permissions: t('miniapp.about.permissions', '权限串'),
  warnings: t('miniapp.about.warnings', '告警'),
  note: t(
    'miniapp.about.note',
    '页面集合在构建期由 page registry 固定；菜单只能在固定成员内重排、改文案/图标、隐藏，以及声明二级入口。',
  ),
}))

// 页面级登录守卫：非 tab 页同样可能被 navigateTo / 深链直接打开，无 token 立即弹回登录页。
onShow(() => {
  guardProtectedPageOnShow()
})
</script>

<template>
  <PageShell :class="themeClass" :title="pageTitle" :subtitle="labels.subtitle">
    <view class="flex flex-col gap-6">
      <view class="card">
        <text class="card__title">{{ labels.entry }}</text>
        <view class="info-row">
          <text class="info-row__label">{{ labels.pageKey }}</text>
          <text class="info-row__value">miniapp/about</text>
        </view>
        <view class="info-row">
          <text class="info-row__label">{{ labels.route }}</text>
          <text class="info-row__value">pages/about/index</text>
        </view>
        <view class="info-row">
          <text class="info-row__label">{{ labels.source }}</text>
          <text class="info-row__value">{{ labels.sourceValue }}</text>
        </view>
      </view>

      <view class="card">
        <text class="card__title">{{ labels.projection }}</text>
        <view class="info-row">
          <text class="info-row__label">{{ labels.visibleTabs }}</text>
          <text class="info-row__value">{{ visibleTabCount }}</text>
        </view>
        <view class="info-row">
          <text class="info-row__label">{{ labels.indexRoute }}</text>
          <text class="info-row__value">{{ indexRoute }}</text>
        </view>
        <view class="info-row">
          <text class="info-row__label">{{ labels.permissions }}</text>
          <text class="info-row__value">{{ permissionStrings }}</text>
        </view>
        <view class="info-row">
          <text class="info-row__label">{{ labels.warnings }}</text>
          <text class="info-row__value">{{ warningCount }}</text>
        </view>
      </view>

      <view class="note-card">
        <text class="note-card__line">{{ labels.note }}</text>
      </view>
    </view>
  </PageShell>
</template>

<style>
.card {
  padding: 24rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 16rpx;
  background-color: var(--app-surface);
}

.card__title {
  display: block;
  margin-bottom: 12rpx;
  color: var(--app-text);
  font-size: 30rpx;
  font-weight: 600;
}

.info-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  padding: 12rpx 0;
  gap: 24rpx;
}

.info-row + .info-row {
  border-top: 1rpx solid var(--app-border);
}

.info-row__label {
  flex: none;
  color: var(--app-text-muted);
  font-size: 26rpx;
}

.info-row__value {
  color: var(--app-text-secondary);
  font-size: 26rpx;
  text-align: right;
  word-break: break-all;
}

.note-card {
  padding: 24rpx;
  border: 1rpx dashed var(--app-border);
  border-radius: 16rpx;
}

.note-card__line {
  color: var(--app-text-muted);
  font-size: 26rpx;
  line-height: 1.6;
}
</style>
