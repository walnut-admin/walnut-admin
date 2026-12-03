<script lang="ts" setup>
import type { SelectProps } from 'naive-ui'
import type { IStoreUser } from '@/store/types'
import { computed, ref } from 'vue'
import { updatePreferenceBasicAPI } from '@/api/system/user_preference'
import { useForm } from '@/components/UI/Form'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppI18n } from '@/locales/index'
import { useAppStoreAdapter } from '@/store/modules/app/app-adapter'
import { useAppStoreLocale } from '@/store/modules/app/app-locale'
import { useAppStoreUserPreference } from '@/store/modules/user/user-preference'

// naive-ui 根入口不导出 SelectMixedOption（只在 select/src/interface 私有路径），从公开 props 派生。
type SelectMixedOption = NonNullable<SelectProps['options']>[number]

defineOptions({
  name: 'WMeTabPreferenceBasic',
  defaultView: false,
})

const userStorePreference = useAppStoreUserPreference()
const appStoreLocale = useAppStoreLocale()
const appStoreAdapter = useAppStoreAdapter()

const { t } = useAppI18n()

const loading = ref(false)

const [register] = useForm<IStoreUser.Preference.Basic>({
  inline: true,
  labelPlacement: appStoreAdapter.isMobile ? 'top' : 'left',
  labelAlign: appStoreAdapter.isMobile ? 'left' : 'right',
  labelWidth: 120,

  disabled: computed(() => loading.value),
  schemas: [
    {
      type: 'Base:Select',
      formProp: {
        path: 'locale',
        label: computed(() => t('app.base.language')),
      },
      componentProp: {
        options: computed(() => appStoreLocale.getLangList) as unknown as SelectMixedOption[],
      },
    },
    {
      type: 'Base:Button',
      componentProp: {
        textProp: () => t('app.base.save'),
        type: 'primary',
        loading: computed(() => loading.value),
        disabled: computed(() => loading.value),
        debounce: 500,
        onClick: async () => {
          loading.value = true

          try {
            await updatePreferenceBasicAPI(userStorePreference.basic)
            useAppMsgSuccess()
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
  <div class="w-2/5 max-lg:w-full">
    <WForm :model="userStorePreference.basic" @hook="register" />
  </div>
</template>
