<script setup lang="ts">
import type { Fn } from '@walnut/types'
import type { LocaleMessages } from '@/i18n/messages'
import type { ProjectedEntry } from '@/navigation/menu-projection'
import { Locale } from '@walnut/contract'
import { stripApiPrefix } from '@walnut/utils/sign-raw'
import { definePageJson } from 'weapp-vite/json'
import { computed, onShow, onUnload, ref } from 'wevu'
import { getLocaleMessages } from '@/api/locale'
import { TAB_PAGE_SHELL_CLASS } from '@/app-page-registry'
import PageShell from '@/components/PageShell/index.vue'
import { keepAliveKey } from '@/composables/keep-alive'
import { useKeepAliveData } from '@/composables/useKeepAlive'
import { t } from '@/i18n'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import {
  getNavigationProjection,
  subscribeNavigationProjection,
  syncCustomTabBar,
} from '@/navigation/navigation'
import { guardProtectedPageOnShow } from '@/pages/login/guard'

definePageJson({
  // 静态标题只是冷启动占位；运行期由 usePageTitle 按当前语言覆盖
  // （语言包来自后端，见 src/i18n/app-chrome.ts）。
  navigationBarTitleText: '首页',
  // 本地组件用 JSON 宏显式登记组件的输出路径（页面必须直引 index.vue，
  // 且 import 本身不生成 usingComponents）。Wot UI 的 `wd-*` 由 resolver 登记。
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()
const shellClass = computed(() =>
  [themeClass.value, TAB_PAGE_SHELL_CLASS].filter(Boolean).join(' '),
)
// 导航栏 / 页面标题与 tabBar 同 key：语言包暂无 miniapp.tab.* 时走 fallback。
const pageTitle = usePageTitle('miniapp.tab.home', '首页')

// 菜单投影的二级入口：真实 /auth/permissions 在登录 / 刷新 / 角色变化后会重拉，
// 页面用 wevu ref + 投影订阅响应式刷新（不再 setup 时读一次固定）。
const menuEntries = ref<ProjectedEntry[]>([])

function syncMenuEntries(): void {
  menuEntries.value = getNavigationProjection().entries
}

syncMenuEntries()

const unsubscribeProjection = subscribeNavigationProjection(() => {
  syncMenuEntries()
  syncCustomTabBar()
})

onUnload(() => {
  unsubscribeProjection()
})

function entryTitle(entry: ProjectedEntry): string {
  return entry.titleKey ? t(entry.titleKey, entry.fallbackTitle) : entry.fallbackTitle
}

function groupTitle(entry: ProjectedEntry): string {
  if (!entry.groupKey) return ''
  const fallback = entry.groupFallbackTitle || entry.groupKey
  return entry.groupTitleKey ? t(entry.groupTitleKey, fallback) : fallback
}

/** 入口已按 group 排序：只在组的第一项前渲染组标题。 */
function showGroupTitle(index: number): boolean {
  const entries = menuEntries.value
  const entry = entries[index]
  if (!entry?.groupKey) return false
  return index === 0 || entries[index - 1]?.groupKey !== entry.groupKey
}

function openEntry(entry: ProjectedEntry): void {
  wx.navigateTo({ url: `/${entry.route}` })
}

// 文案集中在一个 computed 里：它读 `t()` 底层的 wevu ref，语言包到达 / 切换语言时
// 整体失效重算，模板绑定随之更新（不要用模板内联 t()，wevu 非 vdom，统一走响应式源）。
const labels = computed(() => ({
  subtitle: t('miniapp.home.subtitle', 'weapp-vite + wevu + Wot UI'),
  localePack: t('dict.app_cache_type.locales', '后端语言包'),
  loadFailed: t('app.base.failure', '加载失败'),
  probe: t('miniapp.home.probe', '共享层探针'),
  fnType: t('miniapp.home.fnType', 'Fn 类型示范'),
  messageCount: t('miniapp.home.messageCount', '共'),
  messageUnit: t('miniapp.home.messageUnit', '条消息'),
  sampleKeys: t('miniapp.home.sampleKeys', '示例 key'),
  dynamicEntries: t('miniapp.home.dynamicEntries', '动态入口（菜单投影）'),
  dynamicEntriesHint: t(
    'miniapp.home.dynamicEntriesHint',
    '来自 GET /auth/permissions 菜单投影；点击用 navigateTo 打开已注册的非 tab 页。',
  ),
}))

// 语言包走 keep-alive 数据层：首次进入 status=loading（骨架屏），成功后缓存；
// 切 tab 回来 / 页面重建时直接读缓存（不闪骨架），onShow 只做后台静默刷新。
const {
  data: localeMessages,
  status,
  errorMessage,
  refreshing,
  load: loadLocaleMessages,
  refresh: refreshLocaleMessages,
} = useKeepAliveData<LocaleMessages>({
  key: keepAliveKey('home', 'locale-messages:zh_CN'),
  // HttpClient 当前不接 AbortSignal：迟到响应由 keep-alive 的请求 seq / 会话代数丢弃。
  fetcher: () => getLocaleMessages(Locale.zh_CN),
})

const messageCount = computed(() =>
  localeMessages.value ? Object.keys(localeMessages.value).length : 0,
)
const sampleKeys = computed(() =>
  localeMessages.value ? Object.keys(localeMessages.value).slice(0, 3) : [],
)

// 加载态骨架的占位行：两行分别对应成功态的「共 N 条消息」与「示例 key」。
// 宽高用 rpx 字符串传给 Wot UI（数字会被它按 px 处理），与正文 26rpx 字号接近。
const skeletonRows = [
  { width: '58%', height: '28rpx' },
  { width: '86%', height: '28rpx' },
]

// --- 共享层探针（的验收面之一）---
// `@walnut/contract` 路由常量、`@walnut/utils` 子路径、`@walnut/types` 类型三者都走
// resolve.conditions 的 `source` 条件直接吃源码，不再需要旧构建链的 alias hack。
const apiPathProbe = stripApiPrefix('/w/v1/system/locale/message/zh_CN', 'w', 1)
const upper: Fn<string, string> = (value) => value.toUpperCase()
const fnProbe = upper('walnut')
// 构建期 env：页面直接展示，便于在 DevTools 里确认注入了哪个基址（不写死地址）。
const apiBaseURL = import.meta.env.VITE_MINIAPP_API_BASE_URL

// 按钮：错误态（无缓存）走前台加载回到骨架屏；已有缓存只做后台静默刷新。
function reloadLocaleMessages() {
  if (status.value === 'error') void loadLocaleMessages()
  else void refreshLocaleMessages()
}

// 页面级登录守卫：切 tab 不触发 App.onShow，已打开的首页实例靠每次 onShow 复检；
// token 在运行期被清（退出 / 40102 / 外部清 storage）后立即弹回登录页（见 guard.ts）。
onShow(() => {
  guardProtectedPageOnShow()
  // 投影可能在后台刷新（登录 / 刷新 / 角色变化）：每次显示重新对齐入口列表。
  syncMenuEntries()
  // custom-tab-bar 每个 tab 页各一个实例：用当前路由同步选中态（方案 C）。
  syncCustomTabBar()
})

// 刷新按钮的文案同时承担加载 / 错误态提示：不用 Wot UI 的 `loading` 态，
// 因为其内部对象形式 v-bind 会被小程序构建忽略、导致 spinner 视觉降级。
const refreshLabel = computed(() => {
  if (status.value === 'loading') return t('miniapp.home.loading', '加载中…')
  if (status.value === 'error') return t('miniapp.home.retry', '重试')
  if (refreshing.value) return t('miniapp.home.refreshing', '刷新中…')
  return t('app.base.refresh', '刷新')
})
</script>

<template>
  <PageShell :class="shellClass" :title="pageTitle" :subtitle="labels.subtitle">
    <view class="flex flex-col gap-6">
      <view class="card">
        <text class="card__title">{{ labels.localePack }}（{{ Locale.zh_CN }}）</text>
        <!-- 请求进行中显示骨架屏（Wot UI 的 wd-skeleton，颜色走 --wot-filled-strong，
             亮暗主题自动适配）；成功 / 错误态沿用原文本行。 -->
        <view v-if="status === 'loading'" class="card__skeleton">
          <wd-skeleton :row-col="skeletonRows" animation="gradient" />
        </view>
        <text v-else-if="status === 'error'" class="card__line card__line--error">
          {{ labels.loadFailed }}: {{ errorMessage }}
        </text>
        <template v-else>
          <text class="card__line">
            {{ labels.messageCount }} {{ messageCount }} {{ labels.messageUnit }}
          </text>
          <text class="card__line"> {{ labels.sampleKeys }}：{{ sampleKeys.join('、') }} </text>
        </template>
        <view class="mt-4">
          <!-- 加载态用 disabled + 文案表达（避免 Wot UI 内部对象 v-bind 的 spinner 降级，D20）；
               错误态文案切到「重试」。 -->
          <wd-button
            size="small"
            type="primary"
            :disabled="status === 'loading' || refreshing"
            @click="reloadLocaleMessages"
          >
            {{ refreshLabel }}
          </wd-button>
        </view>
      </view>

      <view v-if="menuEntries.length > 0">
        <text class="section__title">{{ labels.dynamicEntries }}</text>
        <view class="card menu-card">
          <view v-for="(entry, index) in menuEntries" :key="entry.pageKey" class="menu-card__item">
            <text v-if="showGroupTitle(index)" class="menu-card__group">
              {{ groupTitle(entry) }}
            </text>
            <view class="menu-card__row" @click="openEntry(entry)">
              <text class="menu-card__title">{{ entryTitle(entry) }}</text>
              <text class="menu-card__arrow">›</text>
            </view>
          </view>
          <text class="menu-card__hint">{{ labels.dynamicEntriesHint }}</text>
        </view>
      </view>

      <view>
        <text class="section__title">{{ labels.probe }}</text>
        <wd-cell-group border>
          <wd-cell title="stripApiPrefix" :value="apiPathProbe" />
          <wd-cell :title="labels.fnType" :value="fnProbe" />
          <wd-cell title="API base" layout="vertical" value-align="left">
            <!-- 演示 --wot-* → Tailwind 设计 token 的映射（D5），只映射用到的语义色。 -->
            <text class="text-sm text-wot-text-secondary">{{ apiBaseURL }}</text>
          </wd-cell>
        </wd-cell-group>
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

.card__skeleton {
  margin-top: 8rpx;
  /* 占住与成功态两行文本相近的高度，避免骨架 → 内容时卡片跳动。 */
  min-height: 96rpx;
}

.card__line {
  display: block;
  margin-top: 8rpx;
  color: var(--app-text-secondary);
  font-size: 26rpx;
  word-break: break-all;
}

.card__line--error {
  color: var(--app-danger);
}

.section__title {
  display: block;
  margin-bottom: 16rpx;
  color: var(--app-text-muted);
  font-size: 26rpx;
}

.menu-card__group {
  display: block;
  padding: 12rpx 0 8rpx;
  color: var(--app-text-muted);
  font-size: 24rpx;
}

.menu-card__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 88rpx;
  border-top: 1rpx solid var(--app-border);
}

.menu-card__title {
  color: var(--app-text);
  font-size: 28rpx;
}

.menu-card__arrow {
  color: var(--app-text-muted);
  font-size: 36rpx;
  line-height: 1;
}

.menu-card__hint {
  display: block;
  margin-top: 12rpx;
  color: var(--app-text-muted);
  font-size: 24rpx;
  line-height: 1.5;
}
</style>
