<script lang="ts" setup>
import type { SelectMixedOption } from 'naive-ui/es/select/src/interface'
import type { ValueOfAppConstLocale } from '@/const/app'
import { onBeforeMount } from 'vue'
import { useAppStoreLocale } from '@/store/modules/app/app-locale'
import { withErrorBoundary } from '@/utils/error/withErrorBoundary'

defineOptions({
  name: 'AppStoreLocalePicker',
})

const appStoreLocale = useAppStoreLocale()

// 两个入口都是 Pinia action（内部 await 请求，可能 reject），而消费方都不接返回值：
// `onBeforeMount` 的回调丢弃 promise，`n-popselect` 的 `@update:value` 是 naive-ui
// 直接调用 props（`call(onUpdateValue, ...)`，不走 Vue 的 emit 包装）⇒ 用错误边界收口
const onGetLangListPublic = withErrorBoundary('AppLocalePicker.onGetLangListPublic', async () => {
  await appStoreLocale.onGetLangListPublic()
})

const onUpdateLocale = withErrorBoundary(
  'AppLocalePicker.onLoadMessageCache',
  async (locale: ValueOfAppConstLocale) => {
    await appStoreLocale.onLoadMessageCache(locale)
  },
)

onBeforeMount(() => {
  void onGetLangListPublic()
})
</script>

<template>
  <n-popselect
    :value="appStoreLocale.locale"
    :options="appStoreLocale.getLangList as SelectMixedOption[]"
    @update:value="onUpdateLocale"
  >
    <WIcon icon="carbon:language" width="28" />
  </n-popselect>
</template>
