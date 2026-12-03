<script lang="ts" setup>
import type { ICompExtraEmailInputProps } from './types'
import { useSharedNavigatorLanguage } from '@walnut/client/hooks/vueuse/useNavigatorLanguage'
import { NAutoComplete } from 'naive-ui'
import { computed } from 'vue'
import data, { defaultSuffix } from './data'

defineOptions({
  name: 'WCompExtraEmailInput',
})

defineProps<ICompExtraEmailInputProps>()
const value = defineModel<string | null | undefined>('value', { required: true })

const { language } = useSharedNavigatorLanguage()

function transformOptions(val: string[]) {
  return val.map((suffix) => {
    const prefix = value.value?.split('@')[0]
    return {
      label: prefix + suffix,
      value: prefix + suffix,
    }
  })
}

const getOptions = computed(() => {
  const iso2 = new Intl.Locale(language.value!).region
  const target = data.find((i) => i.iso2 === iso2)

  return transformOptions(target ? target.suffix : defaultSuffix)
})
</script>

<template>
  <NAutoComplete
    v-model:value="value!"
    :disabled="disabled"
    :input-props="{
      autocomplete: 'disabled',
    }"
    clearable
    blur-after-select
    :options="getOptions"
    :placeholder="placeholderText"
  />
</template>
