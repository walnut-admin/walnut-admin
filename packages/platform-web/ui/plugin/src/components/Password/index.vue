<script lang="ts" setup>
import type { ProgressStatus } from 'naive-ui'
import type { EffectScope } from 'vue'
import type { ICompExtraPasswordProps } from './types'
import { useDebounceFn } from '@vueuse/core'
import { LOGIN_MAX_LENGTH, LOGIN_MIN_LENGTH } from '@walnut/contract'
import WCapsLockTooltip from '@walnut/ui-composite/components/CapsLockTooltip/index'
import { useUiT } from '@walnut/ui/i18n'
import { ZxcvbnFactory } from '@zxcvbn-ts/core'
import { NInput, NProgress } from 'naive-ui'
import { effectScope, onUnmounted, ref, watch } from 'vue'
import { statusTable } from './utils'

defineOptions({
  name: 'WCompExtraPasswordInput',
})

// 缺省长度取合同常量（D3 8..80）：调用方不传时与 server 文档 / OPAQUE 表单同一口径
const {
  maxlength = LOGIN_MAX_LENGTH,
  minlength = LOGIN_MIN_LENGTH,
  progress = false,
  capslock = false,
  inputProps,
} = defineProps<ICompExtraPasswordProps>()

const emits = defineEmits<{ submit: [] }>()

// CapsLockTooltip 的文案由调用方传入（包层不写 `$t`）；这里从 UI i18n 座位取宿主翻译
const t = useUiT()

const value = defineModel<string | null | undefined>('value', { required: true })

// zxcvbn-ts 4 移除了模块级 `zxcvbnAsync`，改成工厂实例：`new ZxcvbnFactory(options).checkAsync()`。
// 本仓从未安装语言包（@zxcvbn-ts/language-*），v3 也是无字典模式（只按猜测复杂度打分）。
const zxcvbn = new ZxcvbnFactory()

const percentage = ref(0)
const status = ref<ProgressStatus>('success')

async function calculatePasswordStrength(password: string | null | undefined) {
  if (!password) {
    percentage.value = 0
    status.value = 'success'
    return
  }

  try {
    const result = await zxcvbn.checkAsync(password)
    const score = result?.score ?? 0

    status.value = statusTable[score] ?? 'success'
    percentage.value = (score + 1) * 20
  } catch (error) {
    console.error('Password strength calculation failed:', error)
    percentage.value = 0
    status.value = 'success'
  }
}

let scope: EffectScope

if (progress) {
  scope = effectScope()

  scope.run(() => {
    const debouncedCalculate = useDebounceFn(calculatePasswordStrength, 200)

    watch(
      () => value.value,
      (newValue) => {
        debouncedCalculate(newValue)
      },
      { immediate: true },
    )
  })
}

onUnmounted(() => {
  scope?.stop()
})

function onKeyup() {
  emits('submit')
}
</script>

<template>
  <div class="w-full">
    <WCapsLockTooltip
      :lock="capslock"
      :tooltip-text="t('comp.password.capslock', undefined, 'Caps lock is on')"
    >
      <template #default="{ onTargetBlur, onTargetFocus }">
        <NInput
          v-model:value="value"
          type="password"
          show-password-on="click"
          :placeholder="placeholder"
          :maxlength="maxlength"
          :minlength="minlength"
          clearable
          :input-props="{
            autocomplete: 'current-password',
            ...inputProps,
          }"
          @keyup.enter="onKeyup"
          @focus="onTargetFocus"
          @blur="onTargetBlur"
        />
      </template>
    </WCapsLockTooltip>

    <NProgress
      v-if="progress"
      class="mt-2"
      :height="10"
      type="line"
      :percentage="percentage"
      :show-indicator="false"
      :status="status"
    />
  </div>
</template>
