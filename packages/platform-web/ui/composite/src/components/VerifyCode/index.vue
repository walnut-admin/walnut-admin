<script lang="ts" setup>
import type { ICompExtraVerifyCodeProps } from './types'
import { useUiT } from '@walnut/ui/i18n'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { NInputOtp } from 'naive-ui'
import { useFormItem } from 'naive-ui/es/_mixins'
import { nextTick, ref, watch } from 'vue'
import { useCountdownStorage } from '../../hooks/useCountdown'
import WButtonRetry from '../ButtonRetry/presentational.vue'

defineOptions({
  name: 'WCompExtraVerifyCode',
})

const props = defineProps<ICompExtraVerifyCodeProps>()

const t = useUiT()

const formItem = useFormItem(props)
const { nTriggerFormInput, mergedDisabledRef, mergedStatusRef, mergedSizeRef } = formItem

const OTPValue = ref<string[]>()

const value = defineModel<string>('value')

watch(
  () => OTPValue.value,
  (v) => {
    if (!v || !v.length) return
    value.value = v.join('')
  },
)

/**
 * 倒计时（持久化 Map + i18n 文案）从 admin 的 `ButtonRetry` 包装迁到本包：
 * `VerifyCode` 是 composite 成员，不能依赖 admin 的包装层。
 */
const { retryText, resume: onStartButtonCountdown } = useCountdownStorage({
  persistKey: props.retryKey,
  persistSeconds: props.retrySeconds,
})

async function onClick() {
  if (!props?.onBeforeCountdown) {
    onStartButtonCountdown()
    return
  }

  const canVerify = await props.onBeforeCountdown()

  if (canVerify) {
    onStartButtonCountdown()
  }
}

// n-input-otp 直接调用 props.onFinish（不走 Vue 的 emit 包装）⇒ 用错误边界接住 rejection；
// `onFinish` 的契约本身是 Promise，必须 await/return 才能把 rejection 交给边界
const onOTPFinish = withErrorBoundary('onOTPFinish', async () => {
  await nextTick()
  nTriggerFormInput()
  await props.onFinish!(value.value!)
})
</script>

<template>
  <div class="grid grid-cols-24">
    <NInputOtp
      v-model:value="OTPValue"
      class="col-span-18 mr-2"
      :status="mergedStatusRef"
      :disabled="mergedDisabledRef"
      :size="mergedSizeRef"
      @finish="onOTPFinish"
    />

    <WButtonRetry class="col-span-6" type="info" text :countdown-text="retryText" @click="onClick">
      {{ t('comp.verifyInput.send', undefined, 'Send code') }}
    </WButtonRetry>
  </div>
</template>
