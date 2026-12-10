<script setup lang="ts">
import { definePageJson } from 'weapp-vite/json'
import { computed, onShow, ref, useBindModel } from 'wevu'
import { TAB_PAGE_SHELL_CLASS } from '@/app-page-registry'
import PageShell from '@/components/PageShell/index.vue'
import { keepAliveKey } from '@/composables/keep-alive'
import { useKeepAliveRefs } from '@/composables/useKeepAlive'
import { t } from '@/i18n'
import { usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { syncCustomTabBar } from '@/navigation/navigation'
import { guardProtectedPageOnShow } from '@/pages/login/guard'

definePageJson({
  // 静态标题只是冷启动占位；运行期由 usePageTitle 按当前语言覆盖。
  navigationBarTitleText: '组件',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

const { themeClass } = useTheme()
const pageTitle = usePageTitle('miniapp.tab.components', '组件')
const shellClass = computed(() =>
  [themeClass.value, TAB_PAGE_SHELL_CLASS].filter(Boolean).join(' '),
)

// 页面级登录守卫：tab 切换不触发 App.onShow，本页每次显示都要复检 token（见 guard.ts）。
onShow(() => {
  guardProtectedPageOnShow()
  // custom-tab-bar 每个 tab 页各一个实例：用当前路由同步选中态（方案 C）。
  syncCustomTabBar()
})

// 文案集中在一个 computed 里：读的是 `t()` 底层的 wevu ref，语言切换时整体重算。
const labels = computed(() => ({
  subtitle: t('miniapp.components.subtitle', 'Wot UI 组件演示（仅本地状态）'),
  primaryButton: t('miniapp.components.primaryButton', '主要按钮'),
  success: t('app.base.success', '成功'),
  danger: t('miniapp.components.danger', '危险'),
  clicked: t('miniapp.components.clicked', '已点击'),
  times: t('miniapp.components.times', '次'),
  framework: t('miniapp.components.framework', '框架'),
  style: t('miniapp.components.style', '样式'),
  note: t('miniapp.components.note', '说明'),
  cellHint: t('miniapp.components.cellHint', '单元格只做静态展示，点击不跳转'),
  inputPlaceholder: t('miniapp.components.inputPlaceholder', '输入点什么'),
  currentValue: t('miniapp.components.currentValue', '当前值：'),
  emptyValue: t('miniapp.components.emptyValue', '（空）'),
  current: t('miniapp.components.current', '当前：'),
  switchOn: t('miniapp.components.on', '开'),
  switchOff: t('miniapp.components.off', '关'),
  primaryTag: t('miniapp.components.primaryTag', '主要'),
  warning: t('app.base.warning', '警告'),
  closable: t('miniapp.components.closable', '可关闭'),
  restoreTag: t('miniapp.components.restoreTag', '恢复标签'),
  skeletonToggle: t('miniapp.components.skeletonToggle', '切换加载态'),
  skeletonLoaded: t('miniapp.components.skeletonLoaded', '内容已加载'),
}))

// 演示页只依赖本地状态，不发网络请求。tab 页实例本来常驻；这里再挂一层
// keep-alive 缓存，覆盖 reLaunch 后重建的路径（本地演示态别丢）。
const { clickCount, inputValue, switchValue, tagVisible, skeletonLoading } = useKeepAliveRefs(
  keepAliveKey('components', 'demo-state'),
  {
    clickCount: ref(0),
    inputValue: ref(''),
    switchValue: ref(true),
    tagVisible: ref(true),
    // 本页没有网络请求（纯本地状态），骨架屏按「组件演示」呈现：切换按钮只切展示态，
    // 不伪造请求。首页的真实加载态用的是同一个 wd-skeleton（见 pages/home）。
    skeletonLoading: ref(true),
  },
)

const skeletonRows = [
  { width: '58%', height: '28rpx' },
  { width: '86%', height: '28rpx' },
]

// wevu 的 `v-model` 只保证「可赋值表达式」这一层（见 weapp-vite 文档 vue-sfc 的
// v-model 章节）。实测编译器会给自定义组件事件加 `data-wd-*` 标记，运行时把
// **event.detail** 当作 handler 参数（不是完整事件对象），所以直接 v-model 会把
// detail 写进状态：wd-switch 变成 `{ value: false }`、wd-input 变成 `{ value: '…' }`，
// 页面看起来「点了没反应」。
// 按 wevu README 的双向绑定章节用 useBindModel 适配 detail 结构：
//   · wd-input 的 input 事件 detail 来自原生 input（含 value）；
//   · wd-switch 的 change 事件 detail 是 { value }（组件源码 emit('change', { value })）。
// 显式 parser 是必要的：useBindModel 的默认 parser 期待完整事件对象的 `detail.value`。
const bindModel = useBindModel()
const handleInput = bindModel.on<string>('inputValue', {
  event: 'input',
  parser: (detail: { value: string }) => detail.value,
})
const handleSwitchChange = bindModel.on<boolean, 'change'>('switchValue', {
  event: 'change',
  parser: (detail: { value: boolean }) => detail.value,
})

function handleButtonClick() {
  clickCount.value += 1
}

// 组合文案在 script 侧拼好（WXML 侧只保留一个 mustache，避免相邻表达式在模拟器 /
// 真机上被拆成多个文本节点）。
const clickHint = computed(
  () => `${labels.value.clicked} ${clickCount.value} ${labels.value.times}`,
)
const inputHint = computed(
  () => `${labels.value.currentValue}${inputValue.value || labels.value.emptyValue}`,
)
const switchHint = computed(
  () =>
    `${labels.value.current}${switchValue.value ? labels.value.switchOn : labels.value.switchOff}`,
)
</script>

<template>
  <PageShell :class="shellClass" :title="pageTitle" :subtitle="labels.subtitle">
    <view class="flex flex-col gap-6">
      <view class="demo-card p-4">
        <text class="demo-card__title">wd-button</text>
        <view class="flex flex-wrap gap-3">
          <wd-button size="small" @click="handleButtonClick">{{ labels.primaryButton }}</wd-button>
          <wd-button size="small" type="success" variant="plain">{{ labels.success }}</wd-button>
          <wd-button size="small" type="danger" variant="soft">{{ labels.danger }}</wd-button>
        </view>
        <text class="demo-card__hint">{{ clickHint }}</text>
      </view>

      <view class="demo-card p-4">
        <text class="demo-card__title">wd-cell / wd-cell-group</text>
        <wd-cell-group border>
          <wd-cell :title="labels.framework" value="weapp-vite + wevu" />
          <wd-cell :title="labels.style" value="Tailwind 4 + Wot UI" />
          <wd-cell :title="labels.note" :label="labels.cellHint" value="demo" clickable />
        </wd-cell-group>
      </view>

      <view class="demo-card p-4">
        <text class="demo-card__title">wd-input</text>
        <wd-input
          :model-value="inputValue"
          :placeholder="labels.inputPlaceholder"
          clearable
          @input="handleInput"
        />
        <text class="demo-card__hint">{{ inputHint }}</text>
      </view>

      <view class="demo-card p-4">
        <text class="demo-card__title">wd-switch</text>
        <view class="flex items-center gap-4">
          <wd-switch :model-value="switchValue" @change="handleSwitchChange" />
          <text class="demo-card__hint">{{ switchHint }}</text>
        </view>
      </view>

      <view class="demo-card p-4">
        <text class="demo-card__title">wd-skeleton</text>
        <wd-skeleton v-if="skeletonLoading" :row-col="skeletonRows" animation="gradient" />
        <text v-else class="demo-card__hint">{{ labels.skeletonLoaded }}</text>
        <view class="mt-4">
          <wd-button size="small" variant="plain" @click="skeletonLoading = !skeletonLoading">
            {{ labels.skeletonToggle }}
          </wd-button>
        </view>
      </view>

      <view class="demo-card p-4">
        <text class="demo-card__title">wd-tag</text>
        <view class="flex flex-wrap items-center gap-3">
          <wd-tag type="primary">{{ labels.primaryTag }}</wd-tag>
          <wd-tag type="success" variant="dark">{{ labels.success }}</wd-tag>
          <wd-tag type="warning" variant="plain">{{ labels.warning }}</wd-tag>
          <wd-tag v-if="tagVisible" type="danger" closable @close="tagVisible = false">
            {{ labels.closable }}
          </wd-tag>
          <wd-button v-else size="small" variant="text" @click="tagVisible = true">
            {{ labels.restoreTag }}
          </wd-button>
        </view>
      </view>
    </view>
  </PageShell>
</template>

<style>
.demo-card {
  border: 1rpx solid var(--app-border);
  border-radius: 16rpx;
  background-color: var(--app-surface);
}

.demo-card__title {
  display: block;
  margin-bottom: 16rpx;
  color: var(--app-text);
  font-size: 30rpx;
  font-weight: 600;
}

.demo-card__hint {
  display: block;
  margin-top: 16rpx;
  color: var(--app-text-muted);
  font-size: 24rpx;
}
</style>
