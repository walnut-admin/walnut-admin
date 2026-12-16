<script lang="ts" setup>
import { useAppFallbackI18n } from '@/locales/fallback'

defineOptions({
  name: 'VisitorReadonlyNotice',
})

const { tr } = useAppFallbackI18n()
</script>

<template>
  <div class="p-4">
    <n-alert type="info" :show-icon="true">
      {{
        tr(
          'app.base.visitorReadonly',
          '当前为访客账号（只读），该页面数据不对访客开放。',
          'You are signed in as a read-only visitor; this page is not available to visitors.',
        )
      }}
    </n-alert>
  </div>
</template>
