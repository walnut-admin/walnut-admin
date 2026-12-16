<script lang="tsx" setup>
import type { MeMfaStatus } from '@walnut/api-types'
import type { DropdownOption } from 'naive-ui'
import type { IMfaActionContext } from './mfa-actions'
import { SystemPermissions } from '@walnut/contract'
import WIcon from '@walnut/ui/components/Icon/index'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { computed, onBeforeMount, ref, useTemplateRef } from 'vue'
import { authMfaTotpUnbindAPI, authMfaTotpUpdateStatusAPI } from '@/api/auth/mfa'
import { getMfaStatusAPI } from '@/api/system/user_me'
import { useAppConfirm } from '@/hooks/component/useConfirm'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppFallbackI18n } from '@/locales/fallback'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { isVisitorOnlyUser } from '@/utils/auth/visitor'
import TotpModal from '@/views/error/MfaRequired/totpModal.vue'
import WebauthnModal from '@/views/error/MfaRequired/webauthnModal.vue'
import { canBindWebauthn, getTotpActions, runConfirmedMfaAction } from './mfa-actions'

defineOptions({
  name: 'WMeTabSecurityTab2',
  defaultView: false,
})

const { t, tr } = useAppFallbackI18n()
const userStoreProfile = useAppStoreUserProfile()
const userStorePermission = useAppStoreUserPermission()

const totpModalRef = useTemplateRef('totpModalRef')
const webauthnModalRef = useTemplateRef('webauthnModalRef')

const loading = ref(true)
const actionLoading = ref(false)
const loadError = ref('')
const status = ref<MeMfaStatus>({
  totp: { status: false, verified: false },
  webauthn: { status: false, verified: false },
})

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

  try {
    status.value = await getMfaStatusAPI()
  } catch {
    // 错误提示由响应拦截器 toast；这里只保留可重试的受控错误态。
    loadError.value = tr(
      'mfa.loadFailed',
      '加载 MFA 状态失败，请稍后重试',
      'Failed to load MFA status. Please try again.',
    )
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

const onBindWebauthn = withErrorBoundary('onBindWebauthn', async () => {
  await webauthnModalRef.value?.onBind()
})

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
        <n-button
          v-if="showBindWebauthn"
          type="primary"
          size="small"
          :loading="actionLoading"
          @click="onBindWebauthn"
        >
          {{ $t('app.base.bind') }}
        </n-button>

        <n-tag v-else-if="status.webauthn.verified" type="success" size="small">
          {{ $t('app.base.enabled') }}
        </n-tag>
      </template>
      <n-thing
        :title="$t('mfa.webauthn')"
        :description="
          status.webauthn.verified
            ? $t('app.security.webauthn.desc')
            : $t('app.security.webauthn.desc.unset')
        "
        description-class="text-sm text-gray-400"
      />
    </n-list-item>
  </n-list>

  <TotpModal ref="totpModalRef" @success="onInit" />
  <WebauthnModal ref="webauthnModalRef" @success="onInit" />
</template>
