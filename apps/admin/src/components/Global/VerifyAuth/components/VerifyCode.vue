<script lang="ts" setup>
import type { Ref } from 'vue'
import type { VerifyAuthMethod } from '../types'
import { useState } from '@walnut/client/hooks/core/useState'
import { BACKUP_CODE_MAX_LENGTH, VERIFY_CODE_LENGTH } from '@walnut/contract'
import { computed, inject } from 'vue'
import { useForm } from '@/components/UI/Form'
import { withErrorBoundary } from '@/utils/error/withErrorBoundary'

/**
 * Step 3: Verification Code Input
 * Handles SMS, Email, and TOTP verification code input
 * Uses WForm with Raw:InputOtp - consistent with otp.vue pattern
 */

defineOptions({
  name: 'WCompBusinessVerifyAuthVerifyCode',
})

const emit = defineEmits<{
  (e: 'verify', code: string): void
}>()

const selectedMethod = inject<Ref<VerifyAuthMethod>>('selectedMethod')!

/**
 * TOTP 走 `/system/user/mfa/totp/verify`，服务端 DTO 是 6..20（TOTP 6 位数字 +
 * 备用码 `XXXX-XXXX-XXXX`）；SMS / Email 仍是 6 位数字码。两种输入的控件形态不同：
 * 前者用普通输入框（长度可变），后者用 OTP 分格输入。
 */
const isTotp = computed(() => selectedMethod.value?.type === 'totp')

// Form data - using useState pattern from otp.vue
const { stateRef: formData } = useState({
  verifyCode: [] as string[],
  verifyCodeText: '',
  description: null,
})

const [register] = useForm<typeof formData.value>({
  baseRules: true,
  schemas: [
    {
      type: 'Base:Slot',
      formProp: {
        path: 'description',
        showLabel: false,
      },
      visibleProp: {
        vIf: computed(() => !!selectedMethod.value?.maskedValue),
      },
    },
    {
      type: 'Raw:InputOtp',
      formProp: {
        path: 'verifyCode',
        labelPlacement: 'top',
        labelAlign: 'left',
      },
      visibleProp: {
        vIf: computed(() => !isTotp.value),
      },
      componentProp: {
        block: true,
        // `Raw:InputOtp` 是 naive-ui 的 `n-input-otp`，它直接调用 props.onFinish
        // （源码 `call(onFinish, value)`，不走 Vue 的 emit 包装）⇒ 用错误边界接住 rejection
        onFinish: withErrorBoundary('onVerify', onVerify),
      },
    },
    {
      type: 'Base:Input',
      formProp: {
        path: 'verifyCodeText',
        labelPlacement: 'top',
        labelAlign: 'left',
      },
      visibleProp: {
        vIf: isTotp,
      },
      componentProp: {
        // C6：上限取合同常量（server `SysUserMfaDeviceVerifyTotpDTO` 的 maxLen 同源）
        maxlength: BACKUP_CODE_MAX_LENGTH,
        clearable: true,
        placeholder: '000000 / XXXX-XXXX-XXXX',
        // 输满 6 位后按回车即可提交；备用码继续输入到 14 位也可以（服务端会归一化分段）
        onKeyupEnter: withErrorBoundary('onVerify', onVerify),
      },
    },
  ],
})

/**
 * Handle verification submit
 */
async function onVerify() {
  // TOTP 通道：6..20（备用码 14 字符）；SMS / Email 通道仍是 6 位分格码
  const code = isTotp.value
    ? formData.value.verifyCodeText.trim()
    : formData.value.verifyCode.join('')

  if (code.length < VERIFY_CODE_LENGTH || code.length > BACKUP_CODE_MAX_LENGTH) {
    return
  }

  emit('verify', code)
}

/**
 * 给弹窗底部「验证」按钮的显式提交入口（E1 发现该按钮此前没有 click handler，
 * 只能靠 6 位输满的 onFinish 提交）。未输满时 no-op —— 与 onFinish 同一判据。
 */
defineExpose({ submit: onVerify })
</script>

<template>
  <!-- data-testid：二次验证弹窗的验证码步骤（40119 旅程填完 6 位码即由 onFinish 自动提交） -->
  <div data-testid="verify-auth-code">
    <!-- @vue-generic {typeof formData.value} -->
    <WForm :model="formData" @hook="register">
      <template #description>
        <div class="mb-4 text-center text-sm text-gray-500">
          {{ selectedMethod.maskedValue }}
        </div>
      </template>
    </WForm>
  </div>
</template>
