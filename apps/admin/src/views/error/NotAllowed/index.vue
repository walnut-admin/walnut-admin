<script lang="ts" setup>
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { computed, watch } from 'vue'
import { useAppMessage } from '@/hooks/component/useMessage'
import { useRouterQuery } from '@/hooks/web/useRouterQuery'
import { useAppI18n } from '@/locales/index'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { showDevicePage } from '@/utils/http/business/device-page'
import {
  findNotAllowedPresentationByType,
  legacyDevicePageForNotAllowedType,
} from '@/utils/http/business/error-presentation'

/**
 * `/not-allowed?type=…` 访问受限页。
 *
 * `type` 由 `effects.onForbidden` 从 `@walnut/error-presentation` 的 `notAllowedType` 写入
 * （不再有手写 `ADMIN_NOT_ALLOWED_ROUTE_MAP`）；本页反向按集中表现算「type → 文案 / severity」，
 * 不复制码表。i18n 优先用 resolver 的 `copy` key；`errors.notAllowed.*` 尚未入 seed 时回落
 * 既有 `app.base.*` 文案（中英双语，本轮补了 4 个缺失 type key）。
 * 旧链接 `?type=deviceLocked|deviceBanned` 兼容重定向到专用设备页。
 */
defineOptions({
  name: 'AppErrorNotAllowed',
})

const userStoreAuth = useAppStoreUserAuth()

const type = useRouterQuery('type')
const { t } = useAppI18n()

const presentation = computed(
  () =>
    findNotAllowedPresentationByType(type.value) ?? findNotAllowedPresentationByType('notAllowed'),
)

function translatedOrNull(key: string | undefined): string | null {
  if (key === undefined || key === '') return null
  const value = t(key)
  return value !== '' && value !== key ? value : null
}

const title = computed(() => {
  return translatedOrNull(presentation.value?.resolution.copy.titleKey) ?? t('app.base.notAllowed')
})

const typeLabel = computed(() => {
  const raw = type.value ?? 'notAllowed'
  return (
    translatedOrNull(`app.base.${raw}`) ?? presentation.value?.resolution.copy.fallbackTitle ?? raw
  )
})

const description = computed(() => {
  return (
    translatedOrNull(presentation.value?.resolution.copy.messageKey) ??
    t('app.base.notAllowedDetail', { type: typeLabel.value })
  )
})

const resultStatus = computed<'warning' | 'error'>(() => {
  const severity = presentation.value?.resolution.severity
  return severity === 'error' || severity === 'critical' ? 'error' : 'warning'
})

function onContactAdmin() {
  useAppMessage().warning(t('app.base.wip'))
}

// n-button 直接调用 onClick prop（`call(onClick, e)`）⇒ 用错误边界接住 rejection
const onGoToAuth = withErrorBoundary('onGoToAuth', async () => {
  await userStoreAuth.Signout()
})

// 旧链接兼容：`/not-allowed?type=deviceBanned|deviceLocked` → 专用设备页（记录状态 + 跳转）。
watch(
  type,
  async (value) => {
    const page = legacyDevicePageForNotAllowedType(value)
    if (page === null) return
    await showDevicePage({ page, code: page === 'device-blocked' ? 40607 : 40606 })
  },
  { immediate: true },
)
</script>

<template>
  <div class="max-w-4xl min-w-[280px] w-full flex items-center justify-center bg-bodyColor">
    <n-result
      :status="resultStatus"
      :title="title"
      :description="description"
      data-testid="not-allowed-result"
    >
      <template #footer>
        <div class="flex flex-row flex-nowrap items-center justify-center gap-x-2">
          <n-button type="info" data-testid="not-allowed-back" @click="onGoToAuth">
            {{ $t('app.base.back') }}
          </n-button>

          <n-button type="warning" data-testid="not-allowed-contact" @click="onContactAdmin">
            {{ $t('app.base.contactAdmin') }}
          </n-button>
        </div>
      </template>
    </n-result>
  </div>
</template>
