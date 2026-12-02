<script lang="ts" setup>
import type { InputInst } from 'naive-ui'
import type { ICompUIInputProps } from './types'
import { useClipboard } from '@vueuse/core'
import { clearIllegalChars, upperFirst } from 'easy-fns-ts'
import { NButton, NInput } from 'naive-ui'
import { useTemplateRef } from 'vue'
import WIcon from '../Icon/index.vue'
import WMessage from '../Message/index.vue'

defineOptions({
  name: 'WCompUIInput',
})

const props = withDefaults(defineProps<ICompUIInputProps>(), {})

const emits = defineEmits<{ click: [e: MouseEvent]; keyupEnter: [e: KeyboardEvent] }>()

const inputRef = useTemplateRef<InputInst>('inputRef')

const inputValue = defineModel<string>('value')

/**
 * `copiable` 的复制反馈。
 *
 * 原实现渲染 admin 的 `Copy`（composite 层，带 `$t` 与 `IconButton`）；base 不能反向依赖它，
 * 所以这里用 `@vueuse/core` 的剪贴板能力 + base Icon 自包含实现，交互与「复制成功变绿」一致。
 */
const { copy, copied } = useClipboard({ copiedDuring: 3000, legacy: true })

async function onCopy(e: MouseEvent) {
  if (!inputValue.value) return
  await copy(inputValue.value)
  e.stopPropagation()
}

function onInputValue(val: string) {
  if (!props.pair) {
    props.blackList?.length && (val = clearIllegalChars(val, props.blackList!))
    props.valueModifiers?.trim && (val = val.trim())
    props.valueModifiers?.capitalize && (val = upperFirst(val))
    props.valueModifiers?.uppercase && (val = val.toLocaleUpperCase())
  }
  inputValue.value = val
}

function onClick(e: MouseEvent) {
  e.preventDefault()
  e.stopPropagation()
  emits('click', e)
}

function onKeyupEnter(e: KeyboardEvent) {
  emits('keyupEnter', e)
}

defineExpose({
  focus: () => inputRef.value?.focus(),
  blur: () => inputRef.value?.blur(),
})
</script>

<template>
  <NInput
    v-model:value="inputValue"
    @update:value="onInputValue"
    @click="onClick"
    @keyup.enter="onKeyupEnter"
  >
    <template #prefix>
      <div v-if="prefix" :class="prefixClass">
        {{ prefix }}
      </div>
      <WIcon v-else-if="prefixIcon" :icon="prefixIcon" />
      <slot v-else name="prefix" />
    </template>

    <template #suffix>
      <div v-if="suffix" :class="suffixClass">
        {{ suffix }}
      </div>
      <WIcon v-else-if="suffixIcon" :icon="suffixIcon" />
      <NButton
        v-else-if="copiable"
        text
        size="tiny"
        :type="copied ? 'success' : 'info'"
        :disabled="!inputValue"
        @click.prevent.stop="onCopy"
      >
        <template #icon>
          <WIcon :icon="copied ? 'ant-design:check-circle-outlined' : 'ant-design:copy-outlined'" />
        </template>
      </NButton>
      <WMessage v-else-if="helpMessage" :msg="helpMessage" />
      <slot v-else name="suffix" />
    </template>
  </NInput>
</template>
