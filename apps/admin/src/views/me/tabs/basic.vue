<script lang="ts" setup>
import type { SystemUserProfileUpdateRequest } from '@/api/system/user_me'
import type { WAvatarUploadInst } from '@/components/Business/AvatarUpload'
import { DictTypeNameConst, USER_AGE_MAX, USER_AGE_MIN } from '@walnut/contract'
import { pick } from 'lodash-es'
import { computed, ref, useTemplateRef } from 'vue'
import { updateProfileAPI } from '@/api/system/user_me'
import { useForm } from '@/components/UI/Form'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppI18n } from '@/locales/index'
import { useAppStoreAdapter } from '@/store/modules/app/app-adapter'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'

import WAvatar from '../components/avatar.vue'

defineOptions({
  name: 'WMeTabBasic',
  defaultView: false,
})

const { t } = useAppI18n()
const userStoreProfile = useAppStoreUserProfile()
const appStoreAdapter = useAppStoreAdapter()

const avatarUploadRef = useTemplateRef<WAvatarUploadInst>('avatarUploadRef')

// userName 仅作只读展示（BE-07：登录标识不可自助修改，提交载荷不含它）
type ProfileFormData = SystemUserProfileUpdateRequest & {
  userName?: string
  age?: number | null
}

const formData = ref<ProfileFormData>({
  ...pick(userStoreProfile.profile, [
    'userName',
    'nickName',
    'description',
    'gender',
    'avatar',
    'age',
  ]),
  nickName: userStoreProfile.profile.nickName ?? null,
})

const loading = ref(false)
const tempAvatar = ref()

function onAvatarChange(url: string) {
  tempAvatar.value = url
}

function onAvatarSuccess(url: string) {
  formData.value.avatar = url
}

const [register, { validate }] = useForm<typeof formData.value>({
  localeUniqueKey: 'userInfo',
  baseRules: true,
  labelWidth: 120,

  labelPlacement: appStoreAdapter.isMobile ? 'top' : 'left',
  labelAlign: appStoreAdapter.isMobile ? 'left' : 'right',

  disabled: computed(() => loading.value),

  schemas: [
    {
      type: 'Base:Input',
      formProp: {
        path: 'userName',
        rule: false,
      },
      componentProp: {
        readonly: true,
      },
    },
    {
      type: 'Base:Input',
      formProp: {
        path: 'nickName',
      },
      componentProp: {},
    },
    {
      type: 'Base:Input',
      formProp: {
        path: 'description',
        rule: false,
      },
      componentProp: {
        type: 'textarea',
      },
    },
    {
      type: 'Base:InputNumber',
      formProp: {
        path: 'age',
        rule: false,
      },
      componentProp: {
        min: USER_AGE_MIN,
        max: USER_AGE_MAX,
        precision: 0,
        clearable: true,
      },
    },
    {
      type: 'Business:Dict',
      formProp: {
        path: 'gender',
        label: true,
        rule: false,
      },
      componentProp: {
        dictType: DictTypeNameConst.GBT_SEX,
        renderType: 'radio',
        componentProps: {
          button: true,
        },
      },
    },
    {
      type: 'Base:Button',
      componentProp: {
        textProp: () => t('form.userInfo.submit'),
        type: 'primary',
        loading: computed(() => loading.value),
        disabled: computed(() => loading.value),
        debounce: 500,
        onClick: async () => {
          const valid = await validate()
          if (!valid) return

          loading.value = true

          try {
            const isAvatarUploadSuccess = await avatarUploadRef.value?.onOSSUpload()
            if (!isAvatarUploadSuccess) return

            await updateProfileAPI(
              pick(formData.value, ['nickName', 'avatar', 'description', 'gender', 'age']),
            )
            useAppMsgSuccess()
            await userStoreProfile.getProfile()
          } finally {
            loading.value = false
          }
        },
      },
    },
  ],
})
</script>

<template>
  <n-grid x-gap="12" :cols="appStoreAdapter.isMobile ? 1 : 2" class="flex flex-col md:flex-row">
    <n-gi class="order-1 md:order-2">
      <div class="mb-6 vstack items-center justify-center md:mb-0">
        <WAvatar :value="tempAvatar || formData.avatar" :size="16" />

        <WAvatarUpload
          ref="avatarUploadRef"
          class="mt-4"
          @change="onAvatarChange"
          @success="onAvatarSuccess"
        />
      </div>
    </n-gi>

    <n-gi class="order-2 md:order-1">
      <WForm :model="formData" @hook="register" />
    </n-gi>
  </n-grid>
</template>
