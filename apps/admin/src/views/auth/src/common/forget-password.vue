<script lang="ts" setup>
import type { IOtpType } from '@walnut/contract/identity'
import { LOGIN_MAX_LENGTH, LOGIN_MIN_LENGTH } from '@walnut/contract'
import {
  NAlert,
  NButton,
  NForm,
  NFormItem,
  NInput,
  NModal,
  NRadioButton,
  NRadioGroup,
  NSpace,
  useMessage,
} from 'naive-ui'
import { computed, onBeforeUnmount, ref } from 'vue'
import { passwordForgetSendAPI } from '@/api/auth/password'
import { useAppI18n } from '@/locales/index'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import {
  assertAdminNewPasswordAcceptable,
  resolveAdminPasswordErrorMessage,
} from '@/utils/auth/password'

/**
 * 忘记口令：匿名 OTP → OPAQUE 重置。
 *
 * 账号不存在 / 已停用时服务端对 `send` 静默 no-op（不回显枚举信号）—— 因此这里对
 * 「发送成功」一律提示已发送；真正的判据在 `start`（验码统一 40000）。
 *
 * 没有口令的账号（OTP 自助注册）也走本流程设置首枚口令；成功后服务端全端下线，
 * 用户用新口令重新登录。
 */
defineOptions({
  name: 'AuthForgetPassword',
})

const { t } = useAppI18n()
const message = useMessage()
const userStoreAuth = useAppStoreUserAuth()

const show = ref(false)
const loading = ref(false)
const sending = ref(false)
const countdown = ref(0)
let timer: ReturnType<typeof setInterval> | null = null

const form = ref({
  type: 'email' as IOtpType,
  identifier: '',
  verifyCode: '',
  newPassword: '',
  newPasswordConfirm: '',
})

const identifierLabel = computed(() =>
  form.value.type === 'sms' ? t('app.base.phoneNumber') : t('app.base.emailAddress'),
)

const canSend = computed(
  () => form.value.identifier.trim().length > 0 && !sending.value && countdown.value === 0,
)

function stopTimer() {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

function startCountdown() {
  stopTimer()
  countdown.value = 60
  timer = setInterval(() => {
    countdown.value -= 1
    if (countdown.value <= 0) stopTimer()
  }, 1000)
}

function resetForm() {
  form.value = {
    type: 'email',
    identifier: '',
    verifyCode: '',
    newPassword: '',
    newPasswordConfirm: '',
  }
  stopTimer()
  countdown.value = 0
}

function open() {
  resetForm()
  show.value = true
}

function close() {
  show.value = false
  resetForm()
}

function onChangeType(type: IOtpType) {
  form.value.type = type
  form.value.identifier = ''
  form.value.verifyCode = ''
  stopTimer()
  countdown.value = 0
}

async function onSendCode() {
  if (!canSend.value) return

  sending.value = true
  try {
    await passwordForgetSendAPI({
      type: form.value.type,
      identifier: form.value.identifier.trim(),
    })
    message.success(t('app.base.success'))
    startCountdown()
  } finally {
    sending.value = false
  }
}

async function onSubmit() {
  if (loading.value) return

  const identifier = form.value.identifier.trim()

  if (identifier.length === 0 || form.value.verifyCode.trim().length === 0) {
    message.warning(t('app.base.failure'))
    return
  }

  if (form.value.newPassword !== form.value.newPasswordConfirm) {
    message.warning(t('app.base.pass.new.notMatch'))
    return
  }

  try {
    await assertAdminNewPasswordAcceptable(form.value.newPassword, identifier)
  } catch (error) {
    const resolved = resolveAdminPasswordErrorMessage(error)
    const warning = resolved
      ? resolved.params
        ? t(resolved.key, resolved.params)
        : t(resolved.key)
      : t('app.base.failure')
    message.warning(warning)
    return
  }

  loading.value = true
  try {
    await userStoreAuth.ForgetPasswordWithOtp({
      type: form.value.type,
      identifier,
      verifyCode: form.value.verifyCode.trim(),
      newPassword: form.value.newPassword,
    })
    message.success(t('app.base.success'))
    close()
  } catch (error) {
    const resolved = resolveAdminPasswordErrorMessage(error)
    if (resolved) {
      message.warning(resolved.params ? t(resolved.key, resolved.params) : t(resolved.key))
    } else {
      console.error(error)
    }
  } finally {
    loading.value = false
  }
}

onBeforeUnmount(stopTimer)

defineExpose({ open })
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    :title="t('form.app.auth.forget')"
    :style="{ width: '460px' }"
    :mask-closable="false"
  >
    <NAlert type="info" :bordered="false" class="mb-4">
      {{ t('app.security.opaque') }}
    </NAlert>

    <NRadioGroup :value="form.type" class="mb-4" @update:value="onChangeType($event as IOtpType)">
      <NRadioButton value="email">
        {{ t('app.base.emailAddress') }}
      </NRadioButton>
      <NRadioButton value="sms">
        {{ t('app.base.phoneNumber') }}
      </NRadioButton>
    </NRadioGroup>

    <NForm label-placement="top">
      <NFormItem :label="identifierLabel">
        <NInput
          v-model:value="form.identifier"
          clearable
          :placeholder="identifierLabel"
          data-testid="forget-identifier"
        />
      </NFormItem>

      <NFormItem :label="t('app.base.verifyCode')">
        <NSpace :wrap="false" class="w-full">
          <NInput
            v-model:value="form.verifyCode"
            clearable
            class="flex-1"
            data-testid="forget-verify-code"
          />
          <NButton
            :disabled="!canSend"
            :loading="sending"
            data-testid="forget-send-code"
            @click="onSendCode"
          >
            {{ countdown > 0 ? `${countdown}s` : t('comp.verifyInput.send') }}
          </NButton>
        </NSpace>
      </NFormItem>

      <NFormItem :label="t('app.base.pass.new')">
        <NInput
          v-model:value="form.newPassword"
          type="password"
          show-password-on="click"
          :minlength="LOGIN_MIN_LENGTH"
          :maxlength="LOGIN_MAX_LENGTH"
          data-testid="forget-new-password"
        />
      </NFormItem>

      <NFormItem :label="t('app.base.pass.new.confirm')">
        <NInput
          v-model:value="form.newPasswordConfirm"
          type="password"
          show-password-on="click"
          :minlength="LOGIN_MIN_LENGTH"
          :maxlength="LOGIN_MAX_LENGTH"
          data-testid="forget-new-password-confirm"
        />
      </NFormItem>
    </NForm>

    <template #footer>
      <NSpace justify="end">
        <NButton data-testid="forget-cancel" @click="close">
          {{ t('app.base.no') }}
        </NButton>
        <NButton type="primary" :loading="loading" data-testid="forget-submit" @click="onSubmit">
          {{ t('app.base.save') }}
        </NButton>
      </NSpace>
    </template>
  </NModal>
</template>
