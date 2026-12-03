<script lang="ts" setup generic="T">
import type { ICompUIDescriptionsItem } from '@walnut/ui-composite/components/Descriptions/index'
import { get } from 'lodash-es'
import { computed, onBeforeMount } from 'vue'
import { getDictDataFromMap, initDict } from '@/hooks/core/useDict'
import { useAppI18n } from '@/locales/index'
import { useFormContext } from '../../../hooks/useFormContext'
import { formItemUtils } from '../../../utils'

defineOptions({
  name: 'WFormExtendDesc',
})

const { t } = useAppI18n()

const { formSchemas, formPropsCtx } = useFormContext<T>()

const { getProps: formProps } = formPropsCtx

const getDescItems = computed(() => {
  return formSchemas.value
    .filter((i) => i.formProp?.path)
    .map(
      (i) =>
        ({
          key: i.formProp?.path,
          show: i.descriptionProp?.show,
          value: get(formProps.value.model!, i.formProp?.path as string),
          formatter: i.descriptionProp?.formatter,
          copy: i.descriptionProp?.copy,

          type: i.descriptionProp?.type,
          typeProps: i.descriptionProp?.typeProps,
          label: formItemUtils.getTranslatedString(t, i, formProps.value),
          span: i.descriptionProp?.span ?? formProps.value.descriptionProps?.column,
        }) as ICompUIDescriptionsItem,
    )
})

/**
 * 字典取数是宿主能力：schema 里的 `dictType` 汇总后一次性 `initDict`，
 * 再把 `dictType -> options` 的表交给包层 Descriptions（包内不再内嵌 `useDict`）。
 */
const dictTypes = computed(() => [
  ...new Set(
    formSchemas.value
      .filter((i) => i.descriptionProp?.type === 'dict')
      .map((i) => (i.descriptionProp?.typeProps as { dictType?: string } | undefined)?.dictType)
      .filter((i): i is string => !!i),
  ),
])

const dictOptions = computed(() =>
  Object.fromEntries(dictTypes.value.map((type) => [type, getDictDataFromMap(type) ?? []])),
)

onBeforeMount(async () => {
  if (dictTypes.value.length) await initDict(dictTypes.value)
})
</script>

<template>
  <WDescriptions
    v-bind="formProps.descriptionProps"
    :label-placement="formProps.labelPlacement"
    :label-align="formProps.labelAlign"
    :label-style="{ width: `${formProps.labelWidth}px` }"
    :items="getDescItems"
    :dict-options="dictOptions"
  />
</template>
