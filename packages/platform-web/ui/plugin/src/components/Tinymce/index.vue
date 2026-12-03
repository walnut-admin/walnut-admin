<script lang="ts" setup>
import type { RawEditorOptions } from 'tinymce'
import type { ICompVendorTinymceProps } from './types'
import TinymceEditor from '@tinymce/tinymce-vue'
import { useUiLocale } from '@walnut/ui/locale'
import { useUiDarkMode } from '@walnut/ui/theme'
import { genString } from 'easy-fns-ts'
import { NSpin } from 'naive-ui'
import { computed, ref, shallowRef, watch } from 'vue'
import { menubar, plugins, toolbar } from './resource'

defineOptions({
  name: 'WCompVendorTinymce',
  inheritAttrs: false,
})

const props = withDefaults(defineProps<ICompVendorTinymceProps>(), {
  disabled: false,
  width: '100%',
  // 自托管 tinymce 的脚本地址：默认取站点根的 `/vendor/tinymce`（admin 的 public 资产，
  // 2026-11 从后端 public 搬来，4.4 MB / 125 文件）。**宿主必须自备这份 public 资产**，
  // 第二个消费方放在别的路径时用 `scriptSrc` 覆盖。
  scriptSrc: '/vendor/tinymce/tinymce.min.js',
})

const value = defineModel<string>('value')

interface TinymceVueInstance {
  rerender: (p: RawEditorOptions) => Promise<void>
}

const editorId = ref(`tinymce-${genString(8)}`)
// third party libs should use shallowRef !!!
const editorRef = shallowRef<TinymceVueInstance>()

const loading = ref(false)

// 主题 / 语言都走宿主座位：包内不再 import admin 的 hook 与 store
const isDark = useUiDarkMode()
const locale = useUiLocale()

const getSkinName = computed(() => (isDark.value ? 'tinymce-5-dark' : 'tinymce-5'))

const getLangName = computed(() => locale.value)

const tinymceOptions = computed((): RawEditorOptions => {
  return {
    license_key: 'gpl',
    promotion: false,
    selector: `#${editorId.value}`,

    // remove right bottom logo
    branding: false,

    height: props.height,
    width: props.width,

    // theme
    skin: getSkinName.value,
    content_css: getSkinName.value,

    // locale
    directionality: 'ltr',
    language: getLangName.value === 'en_US' ? undefined : getLangName.value,
    language_load: true,

    // settings
    plugins,
    menubar,
    toolbar,

    init_instance_callback() {
      loading.value = false
    },
  }
})

watch(
  () => [getSkinName, getLangName],
  async () => {
    loading.value = true

    await editorRef.value?.rerender(tinymceOptions.value)
  },
  {
    deep: true,
    immediate: true,
  },
)

// 自托管 tinymce 的脚本由宿主的 public 资产提供（站点根相对路径，不走 VITE_PUBLIC_PATH）；
// 默认值见 props 的 `scriptSrc`，第二个消费方放别的路径时覆盖它。
</script>

<template>
  <NSpin :show="loading" class="w-full">
    <TinymceEditor
      :id="editorId"
      ref="editorRef"
      v-model="value"
      :tinymce-script-src="scriptSrc"
      api-key="no-api-key"
      license-key="gpl"
      :init="tinymceOptions"
      model-events="change input keydown blur focus paste"
      :disabled="disabled"
    />
  </NSpin>
</template>
