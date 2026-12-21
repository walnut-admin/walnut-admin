<script lang="ts" setup>
import { computed, ref } from 'vue'
import { useAppI18n } from '@/locales/index'
import { AppRouter } from '@/router/index'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import {
  DEVICE_PAGE_CODES,
  deviceLockedRetryLocation,
  leaveDevicePage,
  rememberDeviceBlockedLogoutNotice,
  rememberDeviceLockedLogoutNotice,
} from '@/utils/http/business/device-page'
import { readDeviceBlockState } from '@/utils/http/business/error-flow-state'
import { errorCopyText, resolveAdminError } from '@/utils/http/business/error-presentation'

/**
 * 40606 / 40607 专用设备页（路由 `/device-locked` / `/device-blocked`，同一 SFC 以 `kind` 区分）。
 *
 * 表现完全来自 `@walnut/error-presentation`（web surface）：
 * - 40606 device-locked：`actions: [route, refresh, logout]` → 重新检测 + 退出登录 + 联系管理员；
 * - 40607 device-blocked：`actions: [route, logout, clear-session]` → 只给退出登录 + 联系管理员
 *   （**不提供会循环的「返回登录」/重新检测**；解禁后需重新登录）。
 * 文案优先 `t(copyKey)`、缺词条回落 resolver 中文 fallback；设备号只展示脱敏值（`maskDeviceId`）。
 */
defineOptions({
  name: 'AppErrorDeviceStatus',
})

const props = defineProps<{ kind: 'blocked' | 'locked' }>()

const { t } = useAppI18n()
const userStoreAuth = useAppStoreUserAuth()

const page = computed<'device-blocked' | 'device-locked'>(() =>
  props.kind === 'blocked' ? 'device-blocked' : 'device-locked',
)
const state = ref(readDeviceBlockState())

const code = computed(() => DEVICE_PAGE_CODES[page.value])
const resolution = computed(() => resolveAdminError(code.value))
const title = computed(() => errorCopyText(resolution.value.copy, 'title', t))
const message = computed(() => errorCopyText(resolution.value.copy, 'message', t))
const resultStatus = computed<'warning' | 'error'>(() =>
  resolution.value.severity === 'error' || resolution.value.severity === 'critical'
    ? 'error'
    : 'warning',
)

/** 手动入口只在 resolver `actions` 里出现时才渲染（`retry`/`refresh` 绝不自动触发）。 */
const canRetry = computed(
  () => resolution.value.actions.includes('refresh') || resolution.value.actions.includes('retry'),
)
const canLogout = computed(() => resolution.value.actions.includes('logout'))
/** 封禁（device-banned）vs 锁定（device-locked）：由集中表 tags 区分，决定退出登录是否调 signout API。 */
const isBlocked = computed(() => resolution.value.tags.includes('device-banned'))

const deviceIdMasked = computed(() => state.value?.deviceIdMasked ?? null)

const showContactHint = ref(false)
const busy = ref(false)

async function onRetry() {
  if (busy.value) return
  busy.value = true
  try {
    // 先取返回路径（读状态）→ 清设备页状态（否则设备页守卫会把导航拦回本页）→ 回被拦路径。
    // 若设备仍未解锁：目标页请求再次 40606 → onForbidden → 回到本页（不自动重试、无死循环）。
    const target = deviceLockedRetryLocation()
    leaveDevicePage()
    await AppRouter.replace(target)
  } finally {
    busy.value = false
  }
}

async function onLogout() {
  if (busy.value) return
  busy.value = true
  try {
    // 先记录登录页一次性原因（Signout 清会话状态但不清 loginNotice）。
    if (isBlocked.value) rememberDeviceBlockedLogoutNotice()
    else rememberDeviceLockedLogoutNotice()
    leaveDevicePage()
    // banned：服务端已撤 RT → 只清本地（不再发会 40102 / 循环的 signout API）；
    // locked：RT 仍现役 → 正常 Signout（带 API；signout 是 DeviceFree 端点）。两者都由 Signout 跳登录页。
    await userStoreAuth.Signout(!isBlocked.value)
  } finally {
    busy.value = false
  }
}

function onContactAdmin() {
  showContactHint.value = true
}
</script>

<template>
  <div class="max-w-4xl min-w-[280px] w-full flex items-center justify-center bg-bodyColor">
    <n-result
      :status="resultStatus"
      :title="title"
      :description="message"
      data-testid="device-status-result"
    >
      <template #footer>
        <div class="flex flex-col items-center gap-y-2">
          <div class="flex flex-row flex-nowrap items-center justify-center gap-x-2">
            <n-button
              v-if="canRetry"
              type="primary"
              :loading="busy"
              data-testid="device-retry"
              @click="onRetry"
            >
              {{ $t('app.base.recheckDevice') }}
            </n-button>

            <n-button
              v-if="canLogout"
              type="info"
              :loading="busy"
              data-testid="device-logout"
              @click="onLogout"
            >
              {{ $t('app.user.signout') }}
            </n-button>

            <n-button type="warning" data-testid="device-contact-admin" @click="onContactAdmin">
              {{ $t('app.base.contactAdmin') }}
            </n-button>
          </div>

          <p v-if="deviceIdMasked" class="text-sm" data-testid="device-id-masked">
            {{ $t('app.base.deviceId') }}: {{ deviceIdMasked }}
          </p>

          <p
            v-if="showContactHint"
            class="text-sm text-orange-500"
            data-testid="device-contact-hint"
          >
            {{ $t('app.base.contactAdmin') }} · {{ $t('app.base.deviceId') }}:
            {{ deviceIdMasked ?? '—' }}
          </p>
        </div>
      </template>
    </n-result>
  </div>
</template>
