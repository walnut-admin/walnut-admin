<script lang="ts" setup>
import type { PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'
import type { InputInst } from 'naive-ui'
import type { ComputedRef, InputHTMLAttributes } from 'vue'
import { startAuthentication } from '@simplewebauthn/browser'
import { BACKUP_CODE_MAX_LENGTH, VERIFY_CODE_LENGTH } from '@walnut/contract'
import { WalnutAdminConstSysUserMfaType } from '@walnut/contract/mfa'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { computed, nextTick, onBeforeMount, ref, useTemplateRef, watch } from 'vue'
import {
  authMfaStatusAPI,
  authMfaTotpVerifyAPI,
  authMfaWebauthnAuthenticateOptionsAPI,
  authMfaWebauthnAuthenticateVerifyAPI,
} from '@/api/auth/mfa'
import { useAppFallbackI18n } from '@/locales/fallback'
import { useAppI18n } from '@/locales/index'
import { mainoutMfaVerifiedRoute } from '@/router/routes/mainout'
import { useAppStoreRoute } from '@/store/modules/app/app-route'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { getWebAuthnErrorMessage } from '../MfaRequired/shared'
import { isBackupCodeInput, resolveEffectiveTrustedForMethod } from './trusted'

defineOptions({
  name: 'MfaVerify',
})

interface MfaMethod {
  key: string
  name: string | ComputedRef<string>
  description: string | ComputedRef<string>
  icon: string
  enabled?: boolean
}

const { t } = useAppI18n()
const { tr } = useAppFallbackI18n()
const userStoreAuth = useAppStoreUserAuth()
const appStoreRoute = useAppStoreRoute()
const nInputRef = useTemplateRef<InputInst>('nInputRef')

const currentStep = ref(1)
const loading = ref(false)
const selectedMethod = ref<string>('')
const verifyCode = ref('')
const errorMessage = ref('')
const authenticationOptions = ref<PublicKeyCredentialRequestOptionsJSON>()
const trusted = ref(false)

/**
 * E2E 稳定选择器要落在**真实 `<input>`** 上（`input-props` 才是它的落点）。
 * `InputHTMLAttributes` 类型没有 `data-*` 索引签名，所以这里做一次窄 cast，
 * 而不是把 testid 写在 `NInput` 组件上（那会落到包裹层 `<div>`，`fill()` 点不到）。
 */
const mfaCodeInputProps = { 'data-testid': 'mfa-code-input' } as unknown as InputHTMLAttributes

// MFA 方法值集的单一真源是 @walnut/contract（server 侧同一数组做 enum 校验）
const [mfaTotp, mfaWebauthn] = WalnutAdminConstSysUserMfaType

const mfaMethods = ref<MfaMethod[]>([
  {
    key: mfaTotp,
    name: computed(() => t('mfa.totp')),
    description: computed(() => t('mfa.totp.desc')),
    icon: 'simple-icons:google',
    enabled: false,
  },
  {
    key: mfaWebauthn,
    name: computed(() => t('mfa.webauthn')),
    description: computed(() => t('mfa.webauthn.desc')),
    icon: 'simple-icons:webauthn',
    enabled: false,
  },
])

/**
 * 同一端点兼收 TOTP（6 位数字）与备用码（`XXXX-XXXX-XXXX`，14 字符），
 * 服务端 DTO 约束 6..20 —— UI 跟随放长到 20，否则备用码登录不可达。
 */
// C6：长度取合同常量 —— 下限是 TOTP 码长、上限（input maxlength）是备用码上限；
// 服务端 `SysUserMfaDeviceVerifyTotpDTO` 是 6..20，同源。
const canVerify = computed(() => verifyCode.value.length >= VERIFY_CODE_LENGTH)

/**
 * 当前 TOTP 输入疑似备用码：禁用并清空「信任设备」（服务端对备用码始终按 trusted=false 处理）。
 * 该判定只作用于 TOTP 输入；WebAuthn 的「信任设备」不受影响。
 */
const backupCodeInput = computed(
  () => selectedMethod.value === mfaTotp && isBackupCodeInput(verifyCode.value),
)

/** WebAuthn 若启用，方法选择步也提供「信任设备」开关（点击卡片即发起验证）。 */
const webauthnEnabled = computed(
  () => mfaMethods.value.find((method) => method.key === mfaWebauthn)?.enabled === true,
)

watch(backupCodeInput, (isBackup) => {
  if (isBackup) trusted.value = false
})

async function onInit() {
  try {
    loading.value = true
    const res = await authMfaStatusAPI()
    mfaMethods.value = mfaMethods.value.map((method) => {
      const target = res.find((item) => item.type === method.key)
      method.enabled = target?.enabled || false
      return method
    })
  } finally {
    loading.value = false
  }
}

function selectMethod(methodKey: string) {
  const method = mfaMethods.value.find((m) => m.key === methodKey && m.enabled)
  if (!method) return

  selectedMethod.value = methodKey
  currentStep.value = 2
  errorMessage.value = ''

  if (methodKey === mfaTotp) {
    nextTick(() => {
      nInputRef.value?.focus()
    })
  } else if (methodKey === mfaWebauthn) {
    performWebAuthnVerification()
  }
}

// NButton / NInput 直接调用 onClick / onKeyup prop ⇒ 用错误边界接住 rejection
// （提示仍由 axios 拦截器负责；WebAuthn 分支有自己的 catch + errorMessage，见 performWebAuthnVerification）
const verifyTotp = withErrorBoundary('verifyTotp', async () => {
  if (!canVerify.value) return

  try {
    loading.value = true
    errorMessage.value = ''

    const { accessToken } = await authMfaTotpVerifyAPI({
      trusted: resolveEffectiveTrustedForMethod(mfaTotp, trusted.value, verifyCode.value),
      code: verifyCode.value,
    })

    await userStoreAuth.ExecuteCoreFnAfterAuth(accessToken)
    appStoreRoute.removeDynamicAuthRoute(mainoutMfaVerifiedRoute)
  } finally {
    loading.value = false
  }
})

async function performWebAuthnVerification() {
  try {
    loading.value = true
    errorMessage.value = ''

    const res = await authMfaWebauthnAuthenticateOptionsAPI()
    authenticationOptions.value = res.options

    await nextTick()

    const authResponse = await startAuthentication({
      optionsJSON: authenticationOptions.value!,
    })

    const { accessToken } = await authMfaWebauthnAuthenticateVerifyAPI({
      response: authResponse,
      trusted: resolveEffectiveTrustedForMethod(mfaWebauthn, trusted.value),
    })

    await userStoreAuth.ExecuteCoreFnAfterAuth(accessToken)
    // 与 TOTP 路径保持一致：验证成功后移除动态注册的 /mfa-verified 认证路由
    appStoreRoute.removeDynamicAuthRoute(mainoutMfaVerifiedRoute)
  } catch (error: any) {
    console.error('WebAuthn verification failed:', error)
    errorMessage.value = getWebAuthnErrorMessage(error)
    currentStep.value = 1
    selectedMethod.value = ''
  } finally {
    loading.value = false
  }
}

function goBackToMethodSelection() {
  currentStep.value = 1
  selectedMethod.value = ''
  verifyCode.value = ''
  errorMessage.value = ''
  trusted.value = false
}

onBeforeMount(async () => {
  await onInit()
})
</script>

<template>
  <div class="max-w-4xl min-w-[280px] w-full">
    <div class="mb-8 text-center">
      <div
        class="mb-4 h-20 w-20 inline-flex items-center justify-center rounded-full bg-info text-white"
      >
        <WIcon icon="carbon-security" height="32" />
      </div>
      <h1 class="mb-2 text-3xl font-bold">
        {{ $t('app.security.tab2') }}
      </h1>
      <p class="text-base">
        {{ $t('mfa.verify.title2') }}
      </p>
    </div>

    <NSteps :current="currentStep" class="mb-8 ml-1/5" content-placement="bottom">
      <NStep :title="$t('security.verify.title1')" />
      <NStep :title="$t('mfa.verify.step2.title')" />
    </NSteps>

    <div v-if="loading && currentStep === 1" class="flex justify-center py-12">
      <NSpin size="large" />
    </div>

    <template v-else-if="currentStep === 1">
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
        <!-- data-testid：E2E 点击 MFA 方法卡（第一个启用的方法）来进入 TOTP 步骤 -->
        <NCard
          v-for="method in mfaMethods.filter((m) => m.enabled)"
          :key="method.key"
          :bordered="true"
          data-testid="mfa-method-card"
          class="cursor-pointer transition-all duration-300 hover:shadow-lg"
          @click="selectMethod(method.key)"
        >
          <div class="flex items-start gap-4">
            <div class="flex-shrink-0">
              <div
                class="h-12 w-12 flex items-center justify-center rounded-lg from-blue-500 to-indigo-600 bg-gradient-to-br"
              >
                <WIcon :icon="method.icon" height="24" class="text-white" />
              </div>
            </div>

            <div class="min-w-0 flex-1">
              <h3 class="mb-1 text-lg font-semibold">
                {{ method.name }}
              </h3>
              <p class="text-sm text-gray-500">
                {{ method.description }}
              </p>
            </div>
          </div>
        </NCard>
      </div>

      <n-checkbox
        v-if="webauthnEnabled"
        v-model:checked="trusted"
        :disabled="loading"
        class="mt-4 w-full flex items-center justify-center"
        data-testid="mfa-trusted-checkbox"
      >
        {{ $t('mfa.trusted') }}
      </n-checkbox>
    </template>

    <div v-else-if="currentStep === 2 && selectedMethod === mfaTotp" class="mx-auto max-w-md">
      <div class="text-center">
        <h3 class="mb-4 text-lg font-semibold">
          {{ $t('app.base.verifyCode.input') }}
        </h3>

        <p class="mb-6 text-sm text-gray-500">
          {{ $t('mfa.totp.verify.title1') }}
        </p>

        <div class="mb-6">
          <!-- data-testid：E2E 填写 TOTP / 备用码的输入框（placeholder 文案不是稳定契约） -->
          <NInput
            ref="nInputRef"
            v-model:value="verifyCode"
            placeholder="000000"
            size="large"
            :maxlength="BACKUP_CODE_MAX_LENGTH"
            :input-props="mfaCodeInputProps"
            :allow-input="(value: string) => /^[A-Za-z0-9-]*$/.test(value)"
            class="text-center text-2xl tracking-widest font-mono"
            @keyup.enter="verifyTotp"
          >
            <template #prefix>
              <WIcon icon="carbon-password" />
            </template>
          </NInput>
        </div>

        <n-checkbox
          v-model:checked="trusted"
          :disabled="loading || backupCodeInput"
          class="mb-4 w-full flex items-center justify-center"
          data-testid="mfa-trusted-checkbox"
        >
          {{ $t('mfa.trusted') }}
        </n-checkbox>
        <p class="mb-6 text-xs text-gray-500" data-testid="mfa-trusted-hint">
          {{
            backupCodeInput
              ? tr(
                  'mfa.trusted.backupCodeHint',
                  '当前输入为备用码：备用码登录不会信任此设备。',
                  'Backup code entered: this device will not be trusted.',
                )
              : tr(
                  'mfa.trusted.totpOnlyHint',
                  '仅对 TOTP 动态码生效；使用备用码登录时不会信任此设备。',
                  'Applies to TOTP codes only; backup codes never trust this device.',
                )
          }}
        </p>

        <NAlert v-if="errorMessage" type="error" class="mb-4">
          {{ errorMessage }}
        </NAlert>

        <NSpace justify="center">
          <NButton :disabled="loading" @click="goBackToMethodSelection">
            {{ $t('app.base.back') }}
          </NButton>
          <!-- data-testid：E2E 的 MFA 提交按钮（当前走 Enter，保留按钮选择器供后续用例使用） -->
          <NButton
            type="primary"
            data-testid="mfa-verify-submit"
            :disabled="!canVerify"
            :loading="loading"
            @click="verifyTotp"
          >
            {{ $t('app.base.verify') }}
          </NButton>
        </NSpace>
      </div>
    </div>

    <div v-else-if="currentStep === 2 && selectedMethod === mfaWebauthn" class="mx-auto max-w-md">
      <div class="py-8 text-center">
        <NSpin size="large" class="mb-6" />

        <h3 class="mb-4 text-lg font-semibold">
          {{ $t('mfa.webauthn.step2.title') }}
        </h3>

        <p class="mb-4 text-gray-500">
          {{ $t('mfa.webauthn.step2.desc') }}
        </p>

        <NAlert type="warning">
          <div class="text-sm">
            <p class="mb-2 font-medium">
              {{ $t('mfa.webauthn.step2.action') }}
            </p>
            <ul class="ml-4 list-disc text-left space-y-1">
              <li>{{ $t('mfa.webauthn.step2.action1') }}</li>
              <li>{{ $t('mfa.webauthn.step2.action2') }}</li>
            </ul>
          </div>
        </NAlert>

        <NAlert v-if="errorMessage" type="error" class="mt-4">
          {{ errorMessage }}
        </NAlert>

        <NButton
          class="mt-6"
          :disabled="loading"
          :loading="loading"
          @click="goBackToMethodSelection"
        >
          {{ $t('app.base.cancel') }}
        </NButton>
      </div>
    </div>
  </div>
</template>
