<script lang="ts" setup>
import type { TypedValueType } from '@walnut/hoc/valueCodec'
import type { StringOrNumber } from 'easy-fns-ts'
import ApiSelect from '@walnut/ui-composite/components/ApiSelect/index'
import { roleAPI } from '@/api/system/role'

defineOptions({
  name: 'WRoleSelect',
})

// 显式声明值语义 props（不再 spread `WithValueProps`）：value 的形态由 valueType /
// multiple 决定，本组件只做业务绑定并把它们转发给 ApiSelect。分隔符序列化归 Form
// 层 codec，本组件不再收 separator。
withDefaults(
  defineProps<{
    value?: any
    multiple?: boolean
    valueType?: TypedValueType
  }>(),
  {
    valueType: 'string',
  },
)

const emit = defineEmits(['update:value'])

function onUpdateValue(val: StringOrNumber | StringOrNumber[]) {
  emit('update:value', val)
}

const listFn = roleAPI.list.bind(roleAPI)
const readFn = roleAPI.read.bind(roleAPI)
</script>

<template>
  <ApiSelect
    :value="value"
    :list-fn="listFn"
    :read-fn="readFn"
    value-field="id"
    label-field="roleName"
    :multiple="multiple"
    :value-type="valueType"
    @update:value="onUpdateValue"
  />
</template>
