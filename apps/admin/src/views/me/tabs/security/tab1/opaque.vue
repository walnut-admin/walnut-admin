<script lang="ts" setup>
import { useState } from '@walnut/client/hooks/core/useState'
import { LOGIN_MAX_LENGTH, LOGIN_MIN_LENGTH } from '@walnut/contract'
import { computed, ref } from 'vue'
import { useForm } from '@/components/UI/Form'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppI18n } from '@/locales/index'
import { useAppStoreAdapter } from '@/store/modules/app/app-adapter'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'

defineOptions({
  name: 'WMeTabSecurityTab1Opaque',
  defaultView: false,
})

const appStoreAdapter = useAppStoreAdapter()
const userStoreAuth = useAppStoreUserAuth()

const { t } = useAppI18n()

const loading = ref(false)

// D3（2026-11-30 拍板）：登录口令 8..80，与设置口令表单 / Extra:Password 缺省值同源
const min = LOGIN_MIN_LENGTH
const max = LOGIN_MAX_LENGTH

const { stateRef: formData, resetState: resetFormData } = useState({
  currentPassword: undefined,
  newPassword: undefined,
  newPasswordConfirm: undefined,
})

const [register, { onOpen, onClose }] = useForm<typeof formData.value>({
  inline: true,
  labelPlacement: appStoreAdapter.isMobile ? 'top' : 'left',
  labelAlign: appStoreAdapter.isMobile ? 'left' : 'right',
  labelWidth: 120,

  dialogPreset: 'modal',
  dialogProps: {
    width: '40%',
    closable: true,
    autoFocus: false,
    fullscreen: false,
    title: computed(() => t('app.security.opaque.title')),
    onYes: async (_, done) => {
      try {
        // P1-9：改密前必须先证明持有当前口令（服务端再认证票据）。
        // 没有口令的账号（OTP 自助注册）走登录页「忘记密码」自助设置。
        await userStoreAuth.changePasswordWithOpaque(
          formData.value.currentPassword!,
          formData.value.newPasswordConfirm!,
        )
        useAppMsgSuccess()
        resetFormData()
      } finally {
        done()
      }

      //   const { confirmed, inst } = await useAppConfirm(t('app.base.switchRole.confirm', { roleName: getCurrentRoleName.value }), { maskClosable: false })
      //   if (confirmed) {
      //     try {
      //       await switchRoleAPI(formData.value.roleId!)
      //       useAppMessage()
      //       await userStoreAuth.ExecuteAfterSwitchRole()
      //     }
      //     finally {
      //       done()
      //     }
      //   }
      //   else {
      //     inst.destroy()
      //     // TODO onYes need to expose close fn
      //     done()
      //   }
    },
    onNo: (close) => {
      close()
    },
  },

  baseRules: true,

  rules: {
    currentPassword: [
      {
        min,
        message: computed(() => t('form.base.rule.min', { min })),
        trigger: ['input', 'blur'],
      },
      {
        max,
        message: computed(() => t('form.base.rule.max', { max })),
        trigger: ['input', 'blur'],
      },
    ],
    newPassword: [
      {
        min,
        message: computed(() => t('form.base.rule.min', { min })),
        trigger: ['input', 'blur'],
      },
      {
        max,
        message: computed(() => t('form.base.rule.max', { max })),
        trigger: ['input', 'blur'],
      },
    ],
    newPasswordConfirm: [
      {
        min,
        message: computed(() => t('form.base.rule.min', { min })),
        trigger: ['input', 'blur'],
      },
      {
        max,
        message: computed(() => t('form.base.rule.max', { max })),
        trigger: ['input', 'blur'],
      },
      {
        validator: (_, val) => val === formData.value.newPassword,
        message: computed(() => t('app.base.pass.new.notMatch')),
        trigger: ['input', 'blur'],
      },
    ],
  },

  disabled: computed(() => loading.value),
  schemas: [
    {
      type: 'Extra:Password',
      formProp: {
        path: 'currentPassword',
        label: computed(() => t('app.base.password')),
        first: true,
      },
      componentProp: {
        clearable: true,
        capslock: true,
        minlength: min,
        maxlength: max,
        inputProps: {
          autocomplete: 'current-password',
        },
      },
    },
    {
      type: 'Extra:Password',
      formProp: {
        path: 'newPassword',
        label: computed(() => t('app.base.pass.new')),
        first: true,
      },
      componentProp: {
        clearable: true,
        capslock: true,
        progress: true,
        minlength: min,
        maxlength: max,
      },
    },
    {
      type: 'Extra:Password',
      formProp: {
        path: 'newPasswordConfirm',
        label: computed(() => t('app.base.pass.new.confirm')),
        first: true,
      },
      componentProp: {
        clearable: true,
        capslock: true,
        progress: true,
        minlength: min,
        maxlength: max,
      },
    },
  ],
})

defineExpose({
  onOpen,
  onClose,
})
</script>

<template>
  <!-- @vue-generic {typeof formData.value} -->
  <WForm :model="formData" @hook="register" />
</template>
