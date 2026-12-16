<script lang="tsx" setup>
import type { MeSecurityTab1Status, SystemUserIdentityType } from '@walnut/api-types'
import type { DropdownOption } from 'naive-ui'
import { WalnutAdminConstSysUserIdentityType } from '@walnut/contract/identity'
import WIcon from '@walnut/ui/components/Icon/index'
import { onBeforeMount, ref, useTemplateRef } from 'vue'
import {
  getSecurityTab1StatusAPI2,
  sendCodeForVerifyAPI,
  unBindUserIdentityAPI,
  updateUserIdentityStatusAPI,
} from '@/api/system/user_identity'
import { useAppConfirm } from '@/hooks/component/useConfirm'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppI18n } from '@/locales/index'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import WMeTabSecurityTab1Opaque from './opaque.vue'

import WMeTabSecurityTab1OTP from './otp.vue'

defineOptions({
  name: 'WMeTabSecurityTab1',
  defaultView: false,
})

const { t } = useAppI18n()
const userStoreProfile = useAppStoreUserProfile()

const opaqueRef = useTemplateRef('opaqueRef')
const optRef = useTemplateRef('optRef')
const status = ref<Partial<MeSecurityTab1Status>>({})

function onSetPassword() {
  opaqueRef.value?.onOpen()
}

function getOpaqueDescription() {
  const password = status.value.password
  if (password?.set && password?.usable === false) {
    return t('security.opaque.desc.resetRequired')
  }
  return password?.set
    ? t('security.opaque.desc', { userName: userStoreProfile.getUserName })
    : t('security.opaque.desc.unset')
}

function getIconType(item?: MeSecurityTab1Status['phoneNumber']) {
  if (item?.bound && item?.verified) return 'info'
  if (item?.bound && !item?.verified) return 'warning'
  return 'default'
}

function getDescription(item: MeSecurityTab1Status['phoneNumber'], type: SystemUserIdentityType) {
  if (!item?.bound) {
    if (type === WalnutAdminConstSysUserIdentityType.PHONE_NUMBER) {
      return t('security.phone.desc')
    }
    if (type === WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS) {
      return t('security.email.desc')
    }
  }

  const value = item.maskedValue || '******'

  if (!item.verified) {
    return value + t('security.otp.unverify')
  }

  return value + t('security.otp.verified')
}

async function onBind(type: SystemUserIdentityType) {
  const res = await getSecurityTab1StatusAPI2('security')
  const securityBound = res[type].bound && res[type].verified
  optRef.value?.onOpen(type, securityBound, res[type].maskedValue)
}

async function onUnbind(type: SystemUserIdentityType) {
  await unBindUserIdentityAPI(type, 'login')
  useAppMsgSuccess()
  await onInit()
}

async function onChange(type: SystemUserIdentityType) {
  const res = await getSecurityTab1StatusAPI2('security')
  const securityBound = res[type].bound && res[type].verified
  optRef.value?.onOpen(type, securityBound, res[type].maskedValue)
}

async function onVerify(type: SystemUserIdentityType) {
  await sendCodeForVerifyAPI(type, 'login')
  optRef.value?.onOpenVerifyModal(type)
}

async function onInit() {
  const res = await getSecurityTab1StatusAPI2('login')
  status.value = Object.assign(status.value, res)
}

function dropdownOptions(type: SystemUserIdentityType): DropdownOption[] {
  return [
    {
      label: status.value[type]?.status ? t('dict.status.false') : t('dict.status.true'),
      key: 0,
      icon: () => (
        <WIcon
          icon={
            status.value[type]?.status
              ? 'mdi:toggle-switch-off-outline'
              : 'mdi:toggle-switch-outline'
          }
        ></WIcon>
      ),
      disabled: !status.value[type]?.bound || !status.value[type]?.verified,
    },
    {
      label: t('app.base.rebind'),
      key: 1,
      icon: () => <WIcon icon="mdi:link-variant"></WIcon>,
      disabled: !status.value[type]?.bound,
    },
    {
      label: t('app.base.verify'),
      key: 2,
      show: status.value[type]?.bound && !status.value[type]?.verified,
      icon: () => <WIcon icon="mdi:link-variant"></WIcon>,
    },
    {
      label: t('app.base.unbind'),
      key: 3,
      disabled: !status.value[type]?.bound && status.value[type]?.verified,
      icon: () => <WIcon icon="mdi:backup-restore"></WIcon>,
    },
  ]
}

async function onDropdownSelect(key: number, type: SystemUserIdentityType) {
  if (key === 0) {
    const { confirmed } = await useAppConfirm(t('app.base.confirm'), { maskClosable: false })
    if (confirmed) {
      await updateUserIdentityStatusAPI(type, 'login', {
        status: !status.value[type]?.status,
      })
      useAppMsgSuccess()
      await onInit()
    }
  }

  if (key === 1) {
    onChange(type)
  }

  if (key === 2) {
    onVerify(type)
  }

  if (key === 3) {
    const { confirmed } = await useAppConfirm(t('app.base.confirm'), { maskClosable: false })
    if (confirmed) {
      onUnbind(type)
    }
  }
}

onBeforeMount(onInit)
</script>

<template>
  <n-list hoverable clickable>
    <n-list-item>
      <template #prefix>
        <WIconButton
          :icon-props="{ icon: 'mdi:account' }"
          :button-props="{ type: status.password?.set ? 'info' : 'default' }"
        />
      </template>
      <template #suffix>
        <n-button
          :type="
            status.password?.set
              ? status.password?.usable === false
                ? 'warning'
                : 'primary'
              : 'warning'
          "
          size="small"
          @click="onSetPassword"
        >
          {{ $t('app.base.set') }}
        </n-button>
      </template>
      <n-thing
        :title="$t('app.security.opaque')"
        :description="getOpaqueDescription()"
        description-class="text-sm text-gray-400"
      />
      <WMeTabSecurityTab1Opaque ref="opaqueRef" />
    </n-list-item>

    <n-list-item>
      <template #prefix>
        <WIconButton
          :icon-props="{ icon: 'mdi:cellphone-android' }"
          :button-props="{ type: getIconType(status.phoneNumber) }"
        />
      </template>

      <template #suffix>
        <!-- not bind yet: show bind button -->
        <n-button
          v-if="!status.phoneNumber?.bound"
          type="primary"
          size="small"
          @click="() => onBind(WalnutAdminConstSysUserIdentityType.PHONE_NUMBER)"
        >
          {{ $t('app.base.bind') }}
        </n-button>

        <n-dropdown
          v-else
          trigger="hover"
          :options="dropdownOptions(WalnutAdminConstSysUserIdentityType.PHONE_NUMBER)"
          :show-arrow="true"
          placement="top"
          @select="
            (key: number) => onDropdownSelect(key, WalnutAdminConstSysUserIdentityType.PHONE_NUMBER)
          "
        >
          <n-button type="info" size="small">
            {{ $t('app.base.action') }}
          </n-button>
        </n-dropdown>
      </template>

      <n-thing
        :description="
          getDescription(status.phoneNumber!, WalnutAdminConstSysUserIdentityType.PHONE_NUMBER)
        "
        description-class="text-sm text-gray-400"
      >
        <template #header>
          {{ $t('app.security.phoneNumber') }}

          <n-tag size="tiny" :type="status.phoneNumber?.status ? 'success' : 'warning'">
            {{ status.phoneNumber?.status ? $t('app.base.enabled') : $t('app.base.disabled') }}
          </n-tag>
        </template>
      </n-thing>
    </n-list-item>

    <n-list-item>
      <template #prefix>
        <WIconButton
          :icon-props="{ icon: 'mdi:email' }"
          :button-props="{ type: getIconType(status.emailAddress) }"
        />
      </template>

      <template #suffix>
        <!-- not bind yet: show bind button -->
        <n-button
          v-if="!status.emailAddress?.bound"
          type="primary"
          size="small"
          @click="() => onBind(WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS)"
        >
          {{ $t('app.base.bind') }}
        </n-button>

        <n-dropdown
          v-else
          trigger="hover"
          :options="dropdownOptions(WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS)"
          :show-arrow="true"
          placement="top"
          @select="
            (key: number) =>
              onDropdownSelect(key, WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS)
          "
        >
          <n-button type="info" size="small">
            {{ $t('app.base.action') }}
          </n-button>
        </n-dropdown>
      </template>

      <n-thing
        :description="
          getDescription(status.emailAddress!, WalnutAdminConstSysUserIdentityType.EMAIL_ADDRESS)
        "
        description-class="text-sm text-gray-400"
      >
        <template #header>
          {{ $t('app.security.emailAddress') }}

          <n-tag size="tiny" :type="status.emailAddress?.status ? 'success' : 'warning'">
            {{ status.emailAddress?.status ? $t('app.base.enabled') : $t('app.base.disabled') }}
          </n-tag>
        </template>
      </n-thing>
    </n-list-item>

    <WMeTabSecurityTab1OTP ref="optRef" purpose="login" @success="onInit" />
  </n-list>
</template>
