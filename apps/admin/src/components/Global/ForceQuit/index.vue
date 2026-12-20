<script lang="ts" setup>
import { describeSessionEndNotice } from '@walnut/error-presentation'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { ref } from 'vue'
import { useCountdownStorage } from '@/hooks/component/useCountdown'
import { useStoreCompForceQuit } from '@/store/modules/component/comp-force-quit'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { rememberLoginNotice } from '@/utils/http/business/error-flow-state'
import { loginNoticeFromSessionEnd } from '@/utils/http/business/error-presentation'

defineOptions({
  name: 'WCompGlobalForceQuit',
  inheritAttrs: false,
})

const loading = ref(false)

const userStoreAuth = useAppStoreUserAuth()
const compStoreForceQuit = useStoreCompForceQuit()

const { retryText, clear, resume } = useCountdownStorage({
  persistKey: 'force-quit',
  persistSeconds: 10,
  // `onCountdownComplete` 是同步契约（`useCountdown` 直接调用、不接 rejection），
  // 而 onForceQuit 是 async（要 await Signout）⇒ 用错误边界接住 rejection
  onCountdownComplete: withErrorBoundary('onForceQuit', onForceQuit),
})

resume()

async function onForceQuit() {
  if (loading.value) return
  loading.value = true

  try {
    clear()
    compStoreForceQuit.onCloseForceQuitModal()
    compStoreForceQuit.$reset()
    // 倒计时结束 / 主动立即退出：与 socket 立即退出共用 forceQuit 原因文案（登录页一次性 banner）。
    // 通用原因优先级低：同会话已有更具体的终态原因（如并发到达的 40102 revokeReason）时不覆盖。
    rememberLoginNotice(
      loginNoticeFromSessionEnd(describeSessionEndNotice({ revokeReason: 'forceQuitOnline' })),
    )
    // 所有 FORCE_QUIT（含倒计时策略）都由服务端撤销会话后下发：只清本地，
    // 不再调 signout API（否则与用户主动登出并发 / 对已撤 RT 再撤 → 40102）。
    await userStoreAuth.Signout(false)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <WModal
    v-model:show="compStoreForceQuit.show!"
    :close-on-esc="false"
    :closable="false"
    :mask-closable="false"
    :default-button="false"
    :fullscreen="false"
    :title="$t('comp.global.forceQuit.title')"
    width="330px"
    type="warning"
  >
    <div class="my-2 text-center text-2xl">
      {{ retryText }}
    </div>

    <template v-if="compStoreForceQuit.getShowQuitButton" #action>
      <div class="text-right">
        <WButton type="warning" :loading="loading" :debounce="500" @click="onForceQuit">
          {{ $t('comp.global.forceQuit.now') }}
        </WButton>
      </div>
    </template>
  </WModal>
</template>
