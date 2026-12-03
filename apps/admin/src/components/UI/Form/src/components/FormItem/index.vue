<script lang="ts" setup generic="T">
import type { FormItemInst } from 'naive-ui'
import type { WForm } from '../../types'
import { UI_FORM_ITEM_SEAT } from '@walnut/ui/form-item'
import { clone, isBoolean, isFunction, omit } from 'lodash-es'
import { computed, provide, useTemplateRef } from 'vue'
import { getDictNameFromMap } from '@/hooks/core/useDict'
import { useFormContext } from '../../hooks/useFormContext'
import { formItemUtils } from '../../utils'

defineOptions({
  name: 'WCompUIFormItem',
})

const { item } = defineProps<{ item: WForm.Schema.Item<T> }>()

const { formPropsCtx } = useFormContext<T>()
const { getProps } = formPropsCtx

const nFormItemRef = useTemplateRef<FormItemInst>('nFormItemRef')

// 座位只暴露「触发校验 / 恢复校验」两项：组件自己的 status / disabled / size 保持 naive 的
// 继承语义（不再被 naive 的 useFormItem 用 provide(null) 截断）。
provide(UI_FORM_ITEM_SEAT, {
  triggerValidate: (trigger = 'input') => {
    void nFormItemRef.value?.internalValidate(trigger).catch(() => {})
  },
  restoreValidation: () => {
    nFormItemRef.value?.restoreValidation()
  },
})

const getFormItemDictLabel = computed(
  () =>
    (getDictNameFromMap(
      (item as WForm.Schema.SchemaItem.DictSchema<T>).componentProp!.dictType,
    ) as string) ?? '',
)

const getFormItemProps = computed(() => {
  // codec 只服务下面的 fieldValue 绑定层，不能作为 attr 落到 n-form-item
  if (isBoolean(item?.formProp?.rule) && isBoolean(item?.formProp?.label)) {
    return omit(clone(item?.formProp), 'rule', 'label', 'codec')
  }

  if (isBoolean(item?.formProp?.rule)) {
    return omit(clone(item?.formProp), 'rule', 'codec')
  }

  if (isBoolean(item?.formProp?.label)) {
    return omit(clone(item?.formProp), 'label', 'codec')
  }

  return omit(item.formProp, 'codec')
})

// 表单模型 ⇄ 控件值：codec 为空的一侧原样透传，无 codec 的字段行为与改造前一致。
const fieldValue = computed({
  get() {
    const path = item.formProp?.path as string | undefined
    if (!path) return undefined

    const model = getProps.value.model as Record<string, any>
    const raw = model[path]
    return item.formProp?.codec?.decode ? item.formProp.codec.decode(raw) : raw
  },
  set(value: any) {
    const path = item.formProp?.path as string | undefined
    if (!path) return

    const model = getProps.value.model as Record<string, any>
    model[path] = item.formProp?.codec?.encode ? item.formProp.codec.encode(value) : value
  },
})

function FormItemRender() {
  const _item = item as WForm.Schema.SchemaItem.RenderSchema<T>

  return (
    isFunction(_item.componentProp?.render) &&
    _item!.componentProp?.render!({
      formData: getProps.value.model!,
      formProps: getFormItemProps.value,
    })
  )
}

const getBuiltInComp = formItemUtils.getTargetComponent(item)
</script>

<template>
  <n-form-item ref="nFormItemRef" :class="getProps.formItemClass" v-bind="getFormItemProps">
    <template #label>
      <div class="flex flex-row flex-nowrap items-center justify-end gap-x-1">
        <template v-if="item.type === 'Business:Dict' && item.formProp?.label === true">
          {{ $t(getFormItemDictLabel) }}
        </template>
        <template v-else>
          {{ formItemUtils.getTranslatedString($t, item, getProps) }}
        </template>

        <WMessage
          v-if="item.formProp?.labelHelpMessage"
          :msg="formItemUtils.getTranslatedString($t, item, getProps, 'helpMsg')"
        />
      </div>
    </template>

    <template #default>
      <FormItemRender v-if="item.type === 'Base:Render'" />
      <slot v-else-if="item.type === 'Base:Slot'" :name="item.formProp?.path" />
      <component
        :is="getBuiltInComp"
        v-if="getBuiltInComp"
        v-model:value="fieldValue"
        v-bind="item.componentProp"
        :class="getProps.formItemComponentClass"
      />
    </template>
  </n-form-item>
</template>
