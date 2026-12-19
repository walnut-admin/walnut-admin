<script lang="ts" setup>
import type { ISessionRow } from './session-model'
import type { AuthSessionItem } from '@/api/auth/session'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { computed, ref } from 'vue'
import { listSessionsAPI, revokeAllSessionsAPI, revokeSessionAPI } from '@/api/auth/session'
import { useAppConfirm } from '@/hooks/component/useConfirm'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppFallbackI18n } from '@/locales/fallback'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { isVisitorOnlyUser } from '@/utils/auth/visitor'
import { listSessionRows, runRevokeAllAction, runRevokeSessionAction } from './session-model'

defineOptions({
  name: 'WMeTabSecurityTab3Session',
  defaultView: false,
})

const { t, tr } = useAppFallbackI18n()
const userStoreProfile = useAppStoreUserProfile()
const userStorePermission = useAppStoreUserPermission()
const userStoreAuth = useAppStoreUserAuth()

const visible = ref(false)
const loading = ref(false)
const loadError = ref('')
const sessions = ref<AuthSessionItem[]>([])
const revokingSid = ref<string | null>(null)
const revokingAll = ref(false)
const keepCurrent = ref(true)

/** visitor-only 只读访客：可查看自己的会话，但不可撤销（写操作隐藏）。 */
const readOnly = computed(() =>
  isVisitorOnlyUser(userStoreProfile.profile, userStorePermission.permissions),
)

const rows = computed<ISessionRow[]>(() =>
  listSessionRows(sessions.value, { visitorOnly: readOnly.value }),
)

async function onInit() {
  loading.value = true
  loadError.value = ''

  try {
    const res = await listSessionsAPI()
    sessions.value = res.items ?? []
  } catch {
    // 错误提示由响应拦截器负责 toast；页面保留可重试的受控错误态，不向 onBeforeMount 抛致命 rejection。
    loadError.value = tr(
      'app.security.sessions.loadFailed',
      '加载会话失败，请稍后重试',
      'Failed to load sessions. Please try again.',
    )
  } finally {
    loading.value = false
  }
}

async function onRefresh() {
  await onInit()
}

const onRevokeSession = withErrorBoundary('onRevokeSession', async (row: ISessionRow) => {
  if (row.sid === null) return

  await runRevokeSessionAction({
    row: { sid: row.sid, current: row.current },
    visitorOnly: readOnly.value,
    confirm: async () => {
      const message = row.current
        ? t('app.user.signout.warning')
        : tr(
            'app.security.sessions.confirmRevoke',
            '确定要撤销该会话吗？',
            'Are you sure you want to revoke this session?',
          )
      const { confirmed } = await useAppConfirm(message, { maskClosable: false })
      return confirmed
    },
    revoke: async (sid) => {
      revokingSid.value = sid
      try {
        await revokeSessionAPI(sid)
      } finally {
        revokingSid.value = null
      }
    },
    onRevoked: async () => {
      if (row.current) {
        visible.value = false
        useAppMsgSuccess()
        // 当前会话已撤销：清本地态并回登录页，避免下一次请求再撞 40101 自愈链。
        await userStoreAuth.Signout(false)
        return
      }
      useAppMsgSuccess()
      await onInit()
    },
  })
})

const onRevokeAll = withErrorBoundary('onRevokeAll', async () => {
  await runRevokeAllAction({
    sessionCount: sessions.value.length,
    visitorOnly: readOnly.value,
    keepCurrent: keepCurrent.value,
    confirm: async () => {
      const message = keepCurrent.value
        ? tr(
            'app.security.sessions.confirmRevokeOthers',
            '确定要撤销其他设备的会话吗？',
            'Revoke all other sessions?',
          )
        : tr(
            'app.security.sessions.confirmRevokeAll',
            '确定要撤销全部会话（包括当前会话）吗？',
            'Revoke all sessions, including the current one?',
          )
      const { confirmed } = await useAppConfirm(message, { maskClosable: false })
      return confirmed
    },
    revokeAll: async (keep) => {
      revokingAll.value = true
      try {
        return await revokeAllSessionsAPI(keep)
      } finally {
        revokingAll.value = false
      }
    },
    onRevoked: async (result, meta) => {
      useAppMsgSuccess(
        tr(
          'app.security.sessions.revoked',
          '已撤销 {revoked} 个会话',
          'Revoked {revoked} session(s)',
          { revoked: result.revoked },
        ),
      )
      if (!meta.keepCurrent) {
        visible.value = false
        await userStoreAuth.Signout(false)
        return
      }
      await onInit()
    },
  })
})

async function onOpen() {
  visible.value = true
  await onInit()
}

defineExpose({
  onOpen,
})
</script>

<template>
  <WModal
    v-model:show="visible"
    :title="$t('app.security.sessionStrategy')"
    width="65%"
    height="60%"
    :fullscreen="false"
    :default-button="false"
  >
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div class="text-sm text-gray-400">{{ $t('app.security.sessionStrategy.desc') }}</div>
      <n-space align="center">
        <n-button size="small" :loading="loading || revokingAll" @click="onRefresh">
          {{ $t('app.base.refresh') }}
        </n-button>
        <n-checkbox v-model:checked="keepCurrent" :disabled="readOnly || loading || revokingAll">
          {{ tr('app.security.sessions.keepCurrent', '保留当前会话', 'Keep current session') }}
        </n-checkbox>
        <n-button
          v-if="!readOnly"
          size="small"
          type="error"
          :loading="revokingAll"
          :disabled="loading || rows.length === 0"
          @click="onRevokeAll"
        >
          {{ tr('app.security.sessions.revokeAll', '撤销全部会话', 'Revoke all sessions') }}
        </n-button>
      </n-space>
    </div>

    <n-alert v-if="readOnly" type="info" class="mb-3">
      {{
        tr(
          'app.security.sessions.readOnly',
          '只读访客不可管理登录会话',
          'Read-only visitors cannot manage sessions.',
        )
      }}
    </n-alert>

    <div v-if="loading" class="flex justify-center py-8">
      <n-spin size="large" />
    </div>

    <n-alert v-else-if="loadError" type="error">
      <div class="flex items-center justify-between gap-3">
        <span>{{ loadError }}</span>
        <n-button size="small" @click="onRefresh">{{ $t('app.base.refresh') }}</n-button>
      </div>
    </n-alert>

    <n-empty
      v-else-if="rows.length === 0"
      :description="tr('app.security.sessions.empty', '暂无活跃会话', 'No active sessions')"
      class="py-8"
    />

    <n-list v-else bordered>
      <n-list-item v-for="row in rows" :key="row.key">
        <template #suffix>
          <n-button
            v-if="!readOnly"
            size="small"
            type="error"
            :disabled="!row.canRevoke || revokingAll"
            :loading="revokingSid === row.sid"
            @click="onRevokeSession(row)"
          >
            {{ tr('app.security.sessions.revoke', '撤销会话', 'Revoke') }}
          </n-button>
        </template>

        <n-thing>
          <template #header>
            <div class="flex items-center gap-2">
              <span class="font-mono">{{ row.deviceName || row.deviceId }}</span>
              <n-tag v-if="row.current" type="success" size="tiny">
                {{ tr('app.security.sessions.current', '当前', 'Current') }}
              </n-tag>
            </div>
          </template>

          <template #description>
            <div class="grid grid-cols-1 gap-1 text-sm text-gray-400 md:grid-cols-2">
              <span v-if="row.deviceName">
                {{ tr('app.security.sessions.deviceId', '设备 ID', 'Device ID') }}:
                <span class="font-mono">{{ row.deviceId }}</span>
              </span>
              <span>
                {{ tr('app.security.sessions.realmClient', '域 / 客户端', 'Realm / Client') }}:
                {{ row.realm }} · {{ row.clientType }}
              </span>
              <span>
                {{ tr('app.security.sessions.lastActiveAt', '最后活跃', 'Last Active') }}:
                {{ row.lastActiveAtText }}
              </span>
              <span>{{ $t('app.base.createdAt') }}: {{ row.createdAtText }}</span>
              <span>
                {{ tr('app.security.sessions.expiresAt', '过期时间', 'Expires At') }}:
                {{ row.expiresAtText }}
              </span>
              <span v-if="row.absoluteExpiresAtText !== '-'">
                {{
                  tr('app.security.sessions.absoluteExpiresAt', '绝对过期时间', 'Absolute Expiry')
                }}:
                {{ row.absoluteExpiresAtText }}
              </span>
            </div>
          </template>
        </n-thing>
      </n-list-item>
    </n-list>
  </WModal>
</template>
