<script lang="tsx" setup>
import type { LoginFormModel } from '@/api/request'
import { NButton, NCheckbox } from 'naive-ui'
import { computed, onMounted, ref } from 'vue'
import { useForm } from '@/components/UI/Form'
import { useAppI18n } from '@/locales/index'
import { useAppStoreNaive } from '@/store/modules/app/app-naive'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { useAuthLoginCapabilityView } from '../useAuthLoginCapabilityView'
import AuthForgetPassword from './forget-password.vue'

defineOptions({
  name: 'SignInWithAccount',
  defaultView: false,
})

const { t } = useAppI18n()
const userStoreAuth = useAppStoreUserAuth()
const appStoreNaive = useAppStoreNaive()
const { view: loginCapabilities } = useAuthLoginCapabilityView()

const accountFormData = ref<LoginFormModel>({
  userName: '',
  password: '',
  rememberMe: true,
})

const forgetPasswordRef = ref<InstanceType<typeof AuthForgetPassword>>()

async function onSubmit() {
  // eslint-disable-next-line ts/no-use-before-define
  const valid = await validate()

  if (!valid) return

  userStoreAuth.setLoading(true)
  try {
    await userStoreAuth.AuthWithOpaque(accountFormData.value)

    // close demonstrate notification
    appStoreNaive.destroyAllNotiInst()
  } finally {
    userStoreAuth.setLoading(false)
  }
}

function onForgetPassword() {
  //匿名 OTP → OPAQUE 重置（没有口令的账号也走这里设置首枚口令）
  forgetPasswordRef.value?.open()
}

const [register, { validate }] = useForm<typeof accountFormData.value>({
  localeUniqueKey: 'app.auth',
  baseRules: true,
  showLabel: false,
  xGap: 0,
  disabled: computed(() => userStoreAuth.getLoading!),
  schemas: [
    {
      type: 'Base:Input',
      formProp: {
        path: 'userName',
        ruleType: 'string',
      },
      componentProp: {
        clearable: true,
        placeholder: t('form.app.auth.identifier'),
        inputProps: {
          autocomplete: 'username',
          placeholder: t('form.app.auth.identifier'),
          'aria-label': t('form.app.auth.identifier'),
          // E2E 稳定选择器：登录用户名/邮箱/手机号输入框（真实 <input> 上；文案与 CSS 类都可能变）
          'data-testid': 'login-username',
        },
      },
      transitionProp: {
        transitionName: 'fade-left-big',
        duration: 500,
      },
    },
    {
      type: 'Extra:Password',
      formProp: {
        path: 'password',
        ruleType: 'string',
      },
      componentProp: {
        onSubmit,
        inputProps: {
          // E2E 稳定选择器：登录密码输入框（Extra:Password 的根是包裹层，testid 必须进 input-props）
          'data-testid': 'login-password',
        },
      },
      transitionProp: {
        transitionName: 'fade-left-big',
        duration: 700,
      },
    },
    {
      type: 'Base:Render',
      formProp: {
        showFeedback: false,
      },
      componentProp: {
        render: ({ formData }) => (
          <div class="w-full hstack justify-between -mt-2">
            <NCheckbox v-model={[formData.rememberMe, 'checked']}>
              {t('form.app.auth.remember')}
            </NCheckbox>

            {loginCapabilities.value.forgetPassword && (
              <NButton
                text
                size="small"
                type="tertiary"
                onClick={onForgetPassword}
                disabled={userStoreAuth.getLoading!}
              >
                {t('form.app.auth.forget')}
              </NButton>
            )}
          </div>
        ),
      },
      transitionProp: {
        transitionName: 'fade-left-big',
        duration: 900,
      },
    },
    {
      type: 'Base:Button',
      formProp: {
        showFeedback: false,
      },
      componentProp: {
        textProp: () => (
          <span class="text-lg text-light-800 font-black uppercase">{t('app.base.signin')}</span>
        ),
        loading: computed(() => userStoreAuth.getLoading!),
        disabled: computed(() => userStoreAuth.getLoading!),
        class: 'w-full rounded-full !bg-gradient-to-r !from-cyan-500 !to-blue-500',
        onClick: onSubmit,
        // E2E 稳定选择器：登录提交按钮（按钮文案来自 DB 语言包，不能当选择器）
        testId: 'login-submit',
      },
      transitionProp: {
        transitionName: 'fade-left-big',
        duration: 1100,
      },
    },
  ],
})

function setFormData(userName: string, password: string) {
  accountFormData.value.userName = userName
  accountFormData.value.password = password
}

onMounted(() => {
  if (userStoreAuth.getRemember) {
    setFormData(userStoreAuth.getRemember!.userName!, userStoreAuth.getRemember!.password!)
  }
})

defineExpose({
  setFormData,
})
</script>

<template>
  <WForm :model="accountFormData" @hook="register" />

  <AuthForgetPassword ref="forgetPasswordRef" />
</template>
