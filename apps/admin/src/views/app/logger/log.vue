<script lang="ts" setup>
import { ref } from 'vue'
import { readAppLoggerMoreAPI } from '@/api/app/logger'
import { withErrorBoundary } from '@/utils/error/withErrorBoundary'

// TODO fucking disaster
defineOptions({
  name: 'AppLoggerLog',
})

const props = withDefaults(defineProps<Props>(), {
  pageSize: 30,
})

interface Props {
  keyField: string
  formData: Record<string, any>
  pageSize?: number
}

const page = ref(1)
const hasMore = ref(true)
const loading = ref(false)

// n-log 直接调用 onReachBottom prop（不走 Vue 的 emit 包装）⇒ 用错误边界接住 rejection
const handleReachBottom = withErrorBoundary('handleReachBottom', async () => {
  const key = props.keyField
  const formData = props.formData

  if (!formData[key] || loading.value || !hasMore.value) return

  page.value += 1
  loading.value = true

  try {
    const newContent = await readAppLoggerMoreAPI(formData[key], page.value)
    if (newContent.fileContent?.length) {
      formData.fileContent.push(...newContent.fileContent)
    } else if (
      newContent.fileContent?.length === 0 ||
      (newContent.fileContent?.length as number) < props.pageSize
    ) {
      hasMore.value = false
    }
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <n-log
    class="h-full w-full"
    language="nix"
    :rows="20"
    :loading="loading"
    :lines="props.formData.fileContent"
    @reach-bottom="handleReachBottom"
  />
</template>
