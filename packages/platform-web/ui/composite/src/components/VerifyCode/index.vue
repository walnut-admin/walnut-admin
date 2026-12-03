<script lang="ts" setup>
import type { ICompExtraVerifyCodeProps } from './types'
import { useUiFormItem } from '@walnut/ui/form-item'
import { useUiT } from '@walnut/ui/i18n'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { NInputOtp } from 'naive-ui'
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useCountdownStorage } from '../../hooks/useCountdown'
import WButtonRetry from '../ButtonRetry/presentational.vue'

defineOptions({
  name: 'WCompExtraVerifyCode',
})

const props = withDefaults(defineProps<ICompExtraVerifyCodeProps>(), {
  // Boolean prop 缺省会被 Vue 转成 false（挡住表单项的 disabled 继承），显式声明 undefined
  status: undefined,
  disabled: undefined,
  size: undefined,
})

const t = useUiT()

// 不要用 naive 的 useFormItem：它会 provide(null) 截断 disabled / status / size 的继承。
// 座位只补「输完后触发校验」，继承交给 naive 自己处理。
const formItem = useUiFormItem()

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
  formItem?.triggerValidate('input')
  await props.onFinish!(value.value!)
})

// 复刻 naive useFormItem 的卸载清理：v-if 切换字段时，旧字段的错误态不应残留到新字段
onBeforeUnmount(() => {
  formItem?.restoreValidation()
})
</script>

<template>
  <div class="grid grid-cols-24">
    <NInputOtp
      v-model:value="OTPValue"
      class="col-span-18 mr-2"
      :status="status"
      :disabled="disabled"
      :size="size"
      @finish="onOTPFinish"
    />

    <WButtonRetry class="col-span-6" type="info" text :countdown-text="retryText" @click="onClick">
      {{ t('comp.verifyInput.send', undefined, 'Send code') }}
    </WButtonRetry>
  </div>
</template>
