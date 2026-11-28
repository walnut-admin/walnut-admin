<script lang="ts" setup>
import { useAppMsgError, useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useStoreCompCapJS } from '@/store/modules/component/comp-capjs'
import { withErrorBoundary } from '@/utils/error/withErrorBoundary'

defineOptions({
  name: 'CapDemo',
  defaultView: false,
})

const compStoreCapJS = useStoreCompCapJS()

// n-button 直接调用 onClick prop（`call(onClick, e)`）⇒ 用错误边界接住 rejection
const onNormalMode = withErrorBoundary('onNormalMode', async () => {
  await compStoreCapJS.onOpenCapModal(async (token) => {
    useAppMsgSuccess(token)
  })
})

const onInvisible = withErrorBoundary('onInvisible', async () => {
  const token = await compStoreCapJS.refreshCapJSToken()
  if (!token) {
    useAppMsgError('refresh cap js token failed')
    return
  }
  useAppMsgSuccess(token)
})
</script>

<template>
  <WDemoCard title="Cap">
    <n-button class="mb-2" :loading="compStoreCapJS.loading" @click="onNormalMode">
      Cap Validate
    </n-button>
    <br />
    <n-button :loading="compStoreCapJS.loading" @click="onInvisible">
      Cap Invisible Validate
    </n-button>
  </WDemoCard>
</template>
