<script setup lang="ts">
import type { ICompVendorJSONEditorProps } from './types'
import { createReusableTemplate } from '@vueuse/core'
import WModal from '@walnut/ui-composite/components/Modal/index'
import WButton from '@walnut/ui/components/Button/index'
import { useUiT } from '@walnut/ui/i18n'
import { useUiDarkMode } from '@walnut/ui/theme'
import JsonEditorVue from 'json-editor-vue'
import { ref } from 'vue'
// 暗色主题变量随组件分发（与迁移前的 `/assets/css/json-editor-dark.css` 内容一致）：
// 规则只作用于 `.jse-theme-dark`，未启用暗色时不会影响样式。
import './json-editor-dark.css'

defineOptions({
  name: 'WCompVendorJSONEditor',
})

const { button = false, modalTitle } = defineProps<ICompVendorJSONEditorProps>()
const value = defineModel<Record<string, any>>('value')

// 暗色 / 文案走宿主座位：包内不再 import admin 的 useAppDark 与模板 `$t`
const isDark = useUiDarkMode()
const t = useUiT()

const [DefineJSONEditor, ReuseJSONEditor] = createReusableTemplate()

const showModal = ref(false)

function onOpenModal() {
  showModal.value = true
}
</script>

<template>
  <div>
    <DefineJSONEditor>
      <!-- @vue-expect-error mode -->
      <JsonEditorVue
        v-model="value"
        mode="tree"
        :class="{ 'jse-theme-dark': isDark }"
        v-bind="$attrs"
      />
    </DefineJSONEditor>

    <template v-if="button">
      <WButton type="primary" @click="onOpenModal">
        {{ t('app.base.checkOrEdit', undefined, 'Check/Edit') }}
      </WButton>

      <WModal
        v-model:show="showModal"
        width="60%"
        :title="modalTitle"
        :close-on-esc="false"
        :closable="false"
        :mask-closable="false"
        :fullscreen="false"
        @yes="showModal = false"
      >
        <ReuseJSONEditor />
      </WModal>
    </template>

    <ReuseJSONEditor v-else />
  </div>
</template>
