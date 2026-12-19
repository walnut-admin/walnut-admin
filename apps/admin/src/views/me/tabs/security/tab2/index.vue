<script lang="tsx" setup>
import type { AuthMfaWebauthnCredential, MeMfaStatus } from '@walnut/api-types'
import type { DropdownOption } from 'naive-ui'
import type { IMfaActionContext } from './mfa-actions'
import { SystemPermissions } from '@walnut/contract'
import WIcon from '@walnut/ui/components/Icon/index'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { computed, onBeforeMount, ref, useTemplateRef } from 'vue'
import {
  authMfaTotpUnbindAPI,
  authMfaTotpUpdateStatusAPI,
  authMfaWebauthnListAPI,
  authMfaWebauthnUnbindAPI,
} from '@/api/auth/mfa'
import { getMfaStatusAPI } from '@/api/system/user_me'
import { useAppConfirm } from '@/hooks/component/useConfirm'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppFallbackI18n } from '@/locales/fallback'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { isVisitorOnlyUser } from '@/utils/auth/visitor'
import TotpModal from '@/views/error/MfaRequired/totpModal.vue'
import WebauthnModal from '@/views/error/MfaRequired/webauthnModal.vue'
import {
  canBindWebauthn,
  canUnbindWebauthnCredential,
  formatMfaCredentialTime,
  getTotpActions,
  loadMfaTabData,
  runConfirmedMfaAction,
  runUnbindWebauthnAction,
} from './mfa-actions'
import RegenerateBackupCodesModal from './RegenerateBackupCodesModal.vue'

defineOptions({
  name: 'WMeTabSecurityTab2',
  defaultView: false,
})

const { t, tr } = useAppFallbackI18n()
const userStoreProfile = useAppStoreUserProfile()
const userStorePermission = useAppStoreUserPermission()

const totpModalRef = useTemplateRef('totpModalRef')
const webauthnModalRef = useTemplateRef('webauthnModalRef')
const regenerateBackupCodesModalRef = useTemplateRef<
  InstanceType<typeof RegenerateBackupCodesModal>
>('regenerateBackupCodesModalRef')

const loading = ref(true)
const actionLoading = ref(false)
const unbindingCredentialId = ref<string | null>(null)
const loadError = ref('')
const credentialLoadError = ref('')
const status = ref<MeMfaStatus>({
  totp: { status: false, verified: false },
  webauthn: { status: false, verified: false },
})
const webauthnCredentials = ref<AuthMfaWebauthnCredential[]>([])

const visitorOnly = computed(() =>
  isVisitorOnlyUser(userStoreProfile.profile, userStorePermission.permissions),
)

const actionContext = computed<IMfaActionContext>(() => ({
  status: status.value,
  visitorOnly: visitorOnly.value,
  canUpdateTotpStatus: userStorePermission.hasPermission(
    SystemPermissions.USER.MFA_TOTP.UPDATE_STATUS,
  ),
}))

const totpActions = computed(() => getTotpActions(actionContext.value))
const showBindWebauthn = computed(() => canBindWebauthn(actionContext.value))
const canUnbindWebauthn = computed(() => canUnbindWebauthnCredential(actionContext.value))

const totpDropdownOptions = computed<DropdownOption[]>(() => {
  const options: DropdownOption[] = []

  if (totpActions.value.includes('toggle')) {
    options.push({
      label: status.value.totp.status ? t('dict.status.false') : t('dict.status.true'),
      key: 'toggle',
      icon: () => (
        <WIcon
          icon={
            status.value.totp.status ? 'mdi:toggle-switch-off-outline' : 'mdi:toggle-switch-outline'
          }
        ></WIcon>
      ),
    })
  }

  if (totpActions.value.includes('regenerateBackupCodes')) {
    options.push({
      label: tr('mfa.totp.regenerate.action', '重新生成备用码', 'Regenerate backup codes'),
      key: 'regenerateBackupCodes',
      icon: () => <WIcon icon="mdi:key-change"></WIcon>,
    })
  }

  if (totpActions.value.includes('rebind')) {
    options.push({
      label: t('app.base.rebind'),
      key: 'rebind',
      icon: () => <WIcon icon="mdi:link-variant"></WIcon>,
    })
  }

  if (totpActions.value.includes('unbind')) {
    options.push({
      label: t('app.base.unbind'),
      key: 'unbind',
      icon: () => <WIcon icon="mdi:backup-restore"></WIcon>,
    })
  }

  return options
})

async function onInit() {
  loading.value = true
  loadError.value = ''
  credentialLoadError.value = ''

  try {
    // 状态与 WebAuthn 凭据列表独立加载：列表失败只降级凭据区，不拖垮整卡。
    const result = await loadMfaTabData({
      getStatus: getMfaStatusAPI,
      listCredentials: authMfaWebauthnListAPI,
    })

    if (result.status !== null) {
      status.value = result.status
    } else if (result.statusFailed) {
      // 错误提示由响应拦截器 toast；这里只保留可重试的受控错误态。
      loadError.value = tr(
        'mfa.loadFailed',
        '加载 MFA 状态失败，请稍后重试',
        'Failed to load MFA status. Please try again.',
      )
    }

    webauthnCredentials.value = result.credentials
    if (result.credentialsFailed) {
      credentialLoadError.value = tr(
        'mfa.credentialsLoadFailed',
        '加载 WebAuthn 凭证失败，请稍后重试',
        'Failed to load WebAuthn credentials. Please try again.',
      )
    }
  } finally {
    loading.value = false
  }
}

async function onRefresh() {
  await onInit()
}

const onBindTotp = withErrorBoundary('onBindTotp', async () => {
  await totpModalRef.value?.onBind()
})

const onRegenerateBackupCodes = withErrorBoundary('onRegenerateBackupCodes', async () => {
  await regenerateBackupCodesModalRef.value?.onOpen()
})

const onBindWebauthn = withErrorBoundary('onBindWebauthn', async () => {
  await webauthnModalRef.value?.onBind()
})

const onUnbindWebauthn = withErrorBoundary(
  'onUnbindWebauthn',
  async (credential: AuthMfaWebauthnCredential) => {
    await runUnbindWebauthnAction({
      credentialId: credential.id,
      visitorOnly: visitorOnly.value,
      confirm: async () => {
        const message = tr(
          'app.security.webauthn.unbindConfirm',
          '确定要解绑 WebAuthn 凭证「{name}」吗？解绑后该凭证将无法用于二次验证。',
          'Unbind WebAuthn credential "{name}"? It will no longer be usable for two-factor verification.',
          { name: credential.name },
        )
        const { confirmed } = await useAppConfirm(message, { maskClosable: false })
        return confirmed
      },
      unbind: async (credentialId) => {
        unbindingCredentialId.value = credentialId
        try {
          await authMfaWebauthnUnbindAPI(credentialId)
        } finally {
          unbindingCredentialId.value = null
        }
      },
      onSuccess: async () => {
        useAppMsgSuccess()
        await onInit()
      },
    })
  },
)

async function confirmMfaAction(message: string): Promise<boolean> {
  const { confirmed } = await useAppConfirm(message, { maskClosable: false })
  return confirmed
}

async function runTotpAction(
  action: () => Promise<unknown>,
  confirmText: string,
  afterSuccess?: () => Promise<void>,
) {
  await runConfirmedMfaAction({
    confirm: () => confirmMfaAction(confirmText),
    action: async () => {
      actionLoading.value = true
      try {
        await action()
      } finally {
        actionLoading.value = false
      }
    },
    onSuccess: async () => {
      useAppMsgSuccess()
      await onInit()
      await afterSuccess?.()
    },
  })
}

// n-dropdown 直接调用 onSelect prop（`call(onSelect, key, node)`）⇒ 用错误边界接住 rejection
const onTotpSelect = withErrorBoundary('onTotpSelect', async (key: string | number) => {
  if (key === 'toggle') {
    await runTotpAction(
      () => authMfaTotpUpdateStatusAPI(!status.value.totp.status),
      t('app.base.confirm'),
    )
    return
  }

  if (key === 'unbind') {
    await runTotpAction(() => authMfaTotpUnbindAPI(), t('mfa.totp.unbind'))
    return
  }

  if (key === 'regenerateBackupCodes') {
    await onRegenerateBackupCodes()
    return
  }

  if (key === 'rebind') {
    await runTotpAction(
      () => authMfaTotpUnbindAPI(),
      t('mfa.totp.unbind'),
      async () => {
        await totpModalRef.value?.onBind()
      },
    )
  }
})

onBeforeMount(onInit)
</script>

<template>
  <div v-if="loading" class="flex justify-center py-8">
    <n-spin size="large" />
  </div>

  <n-alert v-else-if="loadError" type="error">
    <div class="flex items-center justify-between gap-3">
      <span>{{ loadError }}</span>
      <n-button size="small" @click="onRefresh">{{ $t('app.base.refresh') }}</n-button>
    </div>
  </n-alert>

  <n-list v-else hoverable clickable>
    <n-list-item>
      <template #prefix>
        <WIconButton
          :icon-props="{ icon: 'teenyicons:otp-outline' }"
          :button-props="{ type: status.totp.status ? 'primary' : 'default' }"
        />
      </template>
      <template #suffix>
        <n-button
          v-if="totpActions.includes('bind')"
          type="primary"
          size="small"
          :loading="actionLoading"
          @click="onBindTotp"
        >
          {{ $t('app.base.bind') }}
        </n-button>

        <n-dropdown
          v-else-if="status.totp.verified && totpActions.length > 0"
          trigger="hover"
          :disabled="loading || actionLoading"
          :options="totpDropdownOptions"
          :show-arrow="true"
          placement="top"
          @select="onTotpSelect"
        >
          <n-button type="info" size="small">
            {{ $t('app.base.action') }}
          </n-button>
        </n-dropdown>

        <n-tag v-else-if="!status.totp.verified" type="default" size="small">
          {{ $t('app.base.disabled') }}
        </n-tag>
      </template>
      <n-thing
        :description="status.totp.verified ? $t('app.security.totp.desc') : $t('mfa.totp.desc')"
        description-class="text-sm text-gray-400"
      >
        <template #header>
          {{ $t('mfa.totp') }}
          <n-tag
            v-if="status.totp.verified"
            size="tiny"
            :type="status.totp.status ? 'success' : 'warning'"
          >
            {{ status.totp.status ? $t('app.base.enabled') : $t('app.base.disabled') }}
          </n-tag>
        </template>
        <div
          v-if="status.totp.verified"
          class="mt-2 text-xs"
          style="color: rgba(128, 128, 128, 0.9)"
          data-testid="mfa-totp-recovery-hint"
        >
          {{
            tr(
              'mfa.totp.recovery.hint',
              '身份验证器丢失？请通过“换绑”重新绑定（解绑 + 再认证 + 绑定）；系统不会再次显示旧密钥或二维码。',
              'Lost your authenticator? Use Rebind (unbind + reauth + bind); the old secret and QR code are never shown again.',
            )
          }}
        </div>
      </n-thing>
    </n-list-item>

    <n-list-item>
      <template #prefix>
        <WIconButton
          :icon-props="{ icon: 'simple-icons:webauthn' }"
          :button-props="{ type: status.webauthn.verified ? 'primary' : 'default' }"
        />
      </template>
      <template #suffix>
        <n-space align="center">
          <n-tag v-if="status.webauthn.verified" type="success" size="small">
            {{ $t('app.base.enabled') }}
          </n-tag>
          <n-button
            v-if="showBindWebauthn"
            type="primary"
            size="small"
            :loading="actionLoading"
            :disabled="unbindingCredentialId !== null"
            @click="onBindWebauthn"
          >
            {{ $t('app.base.bind') }}
          </n-button>
        </n-space>
      </template>
      <n-thing
        :title="$t('mfa.webauthn')"
        :description="
          status.webauthn.verified
            ? $t('app.security.webauthn.desc')
            : $t('app.security.webauthn.desc.unset')
        "
        description-class="text-sm text-gray-400"
      >
        <div
          v-if="status.webauthn.verified || webauthnCredentials.length > 0 || credentialLoadError"
          class="mt-3"
        >
          <n-alert v-if="credentialLoadError" type="warning" :show-icon="true">
            {{ credentialLoadError }}
          </n-alert>
          <n-empty
            v-else-if="webauthnCredentials.length === 0"
            size="small"
            :description="
              tr(
                'app.security.webauthn.credential.empty',
                '暂无 WebAuthn 凭证',
                'No WebAuthn credentials',
              )
            "
          />
          <div v-else class="space-y-2">
            <div
              v-for="credential in webauthnCredentials"
              :key="credential.id"
              class="flex items-center justify-between gap-3 rounded px-3 py-2"
              style="border: 1px solid rgba(128, 128, 128, 0.25)"
            >
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-medium">{{ credential.name }}</span>
                  <n-tag size="tiny" :type="credential.status ? 'success' : 'warning'">
                    {{ credential.status ? $t('app.base.enabled') : $t('app.base.disabled') }}
                  </n-tag>
                </div>
                <div class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-400">
                  <span>
                    {{
                      tr('app.security.webauthn.credential.idPrefix', '凭证 ID', 'Credential ID')
                    }}:
                    <span class="font-mono">{{ credential.credentialIdPrefix || '-' }}</span>
                  </span>
                  <span>
                    {{ tr('app.security.webauthn.credential.deviceId', '设备 ID', 'Device ID') }}:
                    <span class="font-mono">{{ credential.deviceId }}</span>
                  </span>
                  <span>
                    {{ $t('app.base.createdAt') }}:
                    {{ formatMfaCredentialTime(credential.createdAt) }}
                  </span>
                  <span>
                    {{
                      tr('app.security.webauthn.credential.lastUsedAt', '最后使用', 'Last Used')
                    }}:
                    {{ formatMfaCredentialTime(credential.lastUsedAt) }}
                  </span>
                </div>
              </div>
              <n-button
                v-if="canUnbindWebauthn"
                size="tiny"
                type="error"
                :loading="unbindingCredentialId === credential.id"
                :disabled="loading || actionLoading || unbindingCredentialId !== null"
                @click="onUnbindWebauthn(credential)"
              >
                {{ $t('app.base.unbind') }}
              </n-button>
            </div>
          </div>
        </div>
      </n-thing>
    </n-list-item>
  </n-list>

  <TotpModal ref="totpModalRef" @success="onInit" />
  <RegenerateBackupCodesModal
    ref="regenerateBackupCodesModalRef"
    :visitor-only="visitorOnly"
    @success="onInit"
  />
  <WebauthnModal ref="webauthnModalRef" @success="onInit" />
</template>
