<script lang="ts" setup>
import type { IOtpType } from '@walnut/contract/identity'
import type { InputHTMLAttributes } from 'vue'
import { computed, onBeforeUnmount, ref } from 'vue'
import { opaqueReauthOtpSendAPI, opaqueReauthOtpVerifyAPI } from '@/api/auth/opaque'
import { useAppI18n } from '@/locales/index'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'

/**
 * MFA 首次绑定 / 换绑前的再认证弹窗。
 *
 * 服务端要求一枚 `MFA_ENROLL` 一次性 ticket（旧口令或已验证身份的 OTP）才允许
 * generate/bind。本组件把两条既有 reauth 通道收在一个 Promise 里：`onOpen()`
 * resolve 出 ticket；用户取消时 reject（调用方吞掉，不打开 MFA 绑定弹窗）。
 *
 * 40103/40119 都要给出可操作提示（重新验证），而不是只说「凭据错误」。
 */

const emits = defineEmits<{ verified: [token: string] }>()

const { t } = useAppI18n()
const userStoreAuth = useAppStoreUserAuth()
const userStoreProfile = useAppStoreUserProfile()

/** E2E 稳定选择器必须落在真实 `<input>` 上（与 MfaRequired 两个绑定弹窗同口径） */
const passwordInputProps = {
  'data-testid': 'mfa-reauth-password-input',
} as unknown as InputHTMLAttributes
const codeInputProps = {
  'data-testid': 'mfa-reauth-code-input',
} as unknown as InputHTMLAttributes

type ReauthMode = 'password' | 'otp'

const show = ref(false)
const mode = ref<ReauthMode>('password')
const otpType = ref<IOtpType>('email')
const password = ref('')
const verifyCode = ref('')
const loading = ref(false)
const sending = ref(false)
const sent = ref(false)
const errorMessage = ref('')
const cooldown = ref(0)

let resolveTicket: ((token: string) => void) | null = null
let rejectTicket: ((reason?: unknown) => void) | null = null
let cooldownTimer: ReturnType<typeof setInterval> | null = null

const canSubmitPassword = computed(() => password.value.length > 0 && !loading.value)
const canSubmitOtp = computed(() => /^\d{6}$/.test(verifyCode.value) && !loading.value)

function readErrorCode(error: unknown): number | undefined {
  const value = error as { code?: unknown; response?: { data?: { code?: unknown } } } | undefined
  const code = value?.code ?? value?.response?.data?.code
  return typeof code === 'number' ? code : undefined
}

function errorText(error: unknown): string {
  const code = readErrorCode(error)

  // 40103（凭据/票据无效）与 40119（需要再验证）都收敛到同一句可操作提示
  if (code === 40103 || code === 40119) {
    return t('mfa.reauth.required')
  }

  if (error instanceof Error && error.message !== '') {
    return error.message
  }

  return t('app.base.failure')
}

function stopCooldown() {
  if (cooldownTimer !== null) {
    clearInterval(cooldownTimer)
    cooldownTimer = null
  }
}

function startCooldown() {
  stopCooldown()
  cooldown.value = 60
  cooldownTimer = setInterval(() => {
    cooldown.value -= 1
    if (cooldown.value <= 0) {
      stopCooldown()
      cooldown.value = 0
    }
  }, 1000)
}

function reset() {
  mode.value = 'password'
  otpType.value = 'email'
  password.value = ''
  verifyCode.value = ''
  loading.value = false
  sending.value = false
  sent.value = false
  errorMessage.value = ''
  stopCooldown()
  cooldown.value = 0
}

function settle(token: string) {
  const resolve = resolveTicket
  resolveTicket = null
  rejectTicket = null
  show.value = false
  reset()
  resolve?.(token)
  emits('verified', token)
}

function cancel() {
  const reject = rejectTicket
  resolveTicket = null
  rejectTicket = null
  show.value = false
  reset()
  reject?.(new Error('mfa-reauth-cancelled'))
}

function onOpen(): Promise<string> {
  reset()
  show.value = true

  return new Promise<string>((resolve, reject) => {
    resolveTicket = resolve
    rejectTicket = reject
  })
}

/**
 * 解析 OPAQUE identifiers.client 用的登录名：`/mfa-required` 下 profile 被 40114 拦住未加载，
 * 仅依赖 `userStoreProfile.getUserName` 会让首绑再认证恒失败；回退记住我与 AT payload。
 */
function resolveUserName(): string | undefined {
  const profileName = userStoreProfile.getUserName
  if (profileName) {
    return profileName
  }

  const remembered = userStoreAuth.getRemember?.userName
  if (remembered) {
    return remembered
  }

  const token = userStoreAuth.getAccessToken
  if (!token) {
    return undefined
  }

  const segment = token.split('.')[1]
  if (!segment) {
    return undefined
  }

  try {
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    const payload = JSON.parse(atob(padded)) as { userName?: unknown }
    return typeof payload.userName === 'string' ? payload.userName : undefined
  } catch {
    return undefined
  }
}

async function onPasswordSubmit() {
  if (!canSubmitPassword.value) return

  const userName = resolveUserName()
  if (!userName) {
    errorMessage.value = t('app.base.failure')
    return
  }

  loading.value = true
  errorMessage.value = ''

  try {
    // 旧口令 OPAQUE 交换（不签发 token、不建会话），成功即得一性 ticket
    const token = await userStoreAuth.reauthWithOpaque(userName, password.value)
    settle(token)
  } catch (error) {
    errorMessage.value = errorText(error)
  } finally {
    loading.value = false
  }
}

async function onSendCode() {
  if (sending.value || cooldown.value > 0) return

  sending.value = true
  errorMessage.value = ''

  try {
    await opaqueReauthOtpSendAPI({ type: otpType.value })
    sent.value = true
    verifyCode.value = ''
    startCooldown()
  } catch (error) {
    errorMessage.value = errorText(error)
  } finally {
    sending.value = false
  }
}

async function onOtpSubmit() {
  if (!canSubmitOtp.value) return

  loading.value = true
  errorMessage.value = ''

  try {
    const { reauthToken } = await opaqueReauthOtpVerifyAPI({
      type: otpType.value,
      verifyCode: verifyCode.value,
    })
    settle(reauthToken)
  } catch (error) {
    errorMessage.value = errorText(error)
  } finally {
    loading.value = false
  }
}

onBeforeUnmount(() => {
  stopCooldown()
})

defineExpose({ onOpen })
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    :title="$t('mfa.reauth.title')"
    :style="{ width: '520px' }"
    :mask-closable="false"
    :closable="!loading"
    @close="cancel"
  >
    <NAlert type="info" class="mb-4">
      <div class="text-sm">
        {{ $t('mfa.reauth.tip') }}
      </div>
    </NAlert>

    <NTabs v-model:value="mode" type="segment" animated>
      <NTabPane name="password" :tab="$t('app.base.password')">
        <NInput
          v-model:value="password"
          type="password"
          show-password-on="click"
          size="large"
          :placeholder="$t('app.base.password')"
          :disabled="loading"
          :input-props="passwordInputProps"
          class="mt-3"
          @keyup.enter="onPasswordSubmit"
        />
      </NTabPane>

      <NTabPane name="otp" :tab="$t('app.base.verifyCode')">
        <div class="mt-3 flex items-center gap-2">
          <NRadioGroup v-model:value="otpType" :disabled="loading || sending">
            <NRadio value="email">{{ $t('app.base.emailAddress') }}</NRadio>
            <NRadio value="sms">{{ $t('app.base.phoneNumber') }}</NRadio>
          </NRadioGroup>
        </div>

        <div class="mt-3 flex items-center gap-2">
          <NInput
            v-model:value="verifyCode"
            size="large"
            maxlength="6"
            :placeholder="$t('app.base.verifyCode.input')"
            :allow-input="(value: string) => /^\d*$/.test(value)"
            :disabled="loading"
            :input-props="codeInputProps"
            @keyup.enter="onOtpSubmit"
          />
          <NButton
            type="primary"
            :loading="sending"
            :disabled="loading || cooldown > 0"
            data-testid="mfa-reauth-send-btn"
            @click="onSendCode"
          >
            {{ sent && cooldown > 0 ? `${cooldown}s` : $t('mfa.reauth.send') }}
          </NButton>
        </div>

        <div v-if="sent" class="text-success mt-2 text-xs">
          {{ $t('mfa.reauth.sent') }}
        </div>
      </NTabPane>
    </NTabs>

    <NAlert v-if="errorMessage" type="error" class="mt-4">
      {{ errorMessage }}
    </NAlert>

    <template #footer>
      <NSpace justify="end">
        <NButton :disabled="loading" @click="cancel">
          {{ $t('app.base.close') }}
        </NButton>
        <NButton
          v-if="mode === 'password'"
          type="primary"
          :loading="loading"
          :disabled="!canSubmitPassword"
          data-testid="mfa-reauth-submit-btn"
          @click="onPasswordSubmit"
        >
          {{ $t('app.base.verify') }}
        </NButton>
        <NButton
          v-else
          type="primary"
          :loading="loading"
          :disabled="!canSubmitOtp"
          data-testid="mfa-reauth-otp-submit-btn"
          @click="onOtpSubmit"
        >
          {{ $t('app.base.verify') }}
        </NButton>
      </NSpace>
    </template>
  </NModal>
</template>
