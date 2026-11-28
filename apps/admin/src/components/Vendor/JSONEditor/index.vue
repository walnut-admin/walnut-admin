<script setup lang="ts">
import type { ICompVendorJSONEditorProps } from './types'
import { createReusableTemplate } from '@vueuse/core'
import { useLinkTag } from '@walnut/client/hooks/web/useLinkTag'
import JsonEditorVue from 'json-editor-vue'
import { ref, watch } from 'vue'
import { isDark } from '@/hooks/app/useAppDark'

defineOptions({
  name: 'WCompVendorJSONEditor',
})

const { button = false, modalTitle } = defineProps<ICompVendorJSONEditorProps>()
const value = defineModel<Record<string, any>>('value')

const { loadLink } = useLinkTag('/assets/css/json-editor-dark.css')
const [DefineJSONEditor, ReuseJSONEditor] = createReusableTemplate()

const showModal = ref(false)

function onOpenModal() {
  showModal.value = true
}

watch(
  () => isDark.value,
  async (v) => {
    if (v) {
      await loadLink()
    }
  },
  { immediate: true },
)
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
        {{ $t('app.base.checkOrEdit') }}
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
