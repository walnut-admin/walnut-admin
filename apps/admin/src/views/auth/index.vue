<script lang="ts" setup>
import type { LoginNotice } from '@/utils/http/business/error-flow-state'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppEnvTitle } from '@/hooks/app/useAppEnv'
import { useAppI18n } from '@/locales/index'
import {
  consumeLoginNotice,
  shouldUpgradeLoginNotice,
  subscribeLoginNotice,
} from '@/utils/http/business/error-flow-state'
import { openExternalLink } from '@/utils/window/open'
import St21HoverGlareCard from './src/21st/hover-glare-card.vue'
import St21LetterGlitch from './src/21st/letter-glitch.vue'
import LoginNoticeBanner from './src/common/LoginNoticeBanner.vue'
import AuthFormTab from './src/index.vue'
import { createTitleTyping } from './src/title-typing'
import { useDemonstrate } from './useDemonstrate'

defineOptions({
  name: 'Auth',
  defaultView: false,
})

const { t, locale } = useAppI18n()
const { title: envTitle } = useAppEnvTitle()

const { signInRef } = useDemonstrate()

/**
 * 登录页一次性原因 banner（`once` 语义，内存态，不写 URL / 不落盘）：
 * - 40102 + `meta.revokeReason` / 40109 / 40121 / 40123 / 40124 / 40127 → `describeSessionEndNotice`；
 * - 设备页「退出登录」/ socket 强制下线 → 对应 notice。
 * 挂载时 `consumeLoginNotice()` 取一次并清空全局态，本地 ref 持有展示；同时订阅后续 notice，
 * 迟到且更具体的原因（如 refresh 晚于 FORCE_QUIT 返回的 40102.revokeReason）可升级已展示的
 * 通用 forceQuitOnline，普通/降级 notice 不覆盖当前 banner。卸载时取消订阅。
 */
const loginNotice = ref<LoginNotice | null>(null)
let unsubscribeLoginNotice: (() => void) | null = null

function syncLoginNotice(next: LoginNotice | null): void {
  if (!shouldUpgradeLoginNotice(loginNotice.value, next)) return
  // 升级后仍按 once 语义：立即从全局态消费，只留本页 ref 展示。
  const consumed = consumeLoginNotice()
  if (consumed !== null) loginNotice.value = consumed
}

// 标题打字机自研替代 untyper（原依赖拖入 parse5 + entities）：逐字更新响应式文本，
// 减少动画偏好下直接显示完整文案（见 title-typing.ts）；两行都用相同 startDelay
// （旧 untyper 的 delay 是打完后延迟，不是首字启动延迟）。
const {
  text: title1Text,
  play: playTitle1,
  cancel: cancelTitle1,
} = createTitleTyping(() => t('app.auth.h1'), { startDelay: 100 })
const {
  text: title2Text,
  play: playTitle2,
  cancel: cancelTitle2,
} = createTitleTyping(() => t('app.auth.h2'), { startDelay: 100 })

onMounted(() => {
  loginNotice.value = consumeLoginNotice()
  unsubscribeLoginNotice = subscribeLoginNotice(syncLoginNotice)
})
onBeforeUnmount(() => {
  unsubscribeLoginNotice?.()
  unsubscribeLoginNotice = null
  cancelTitle1()
  cancelTitle2()
})

function onClickBeian() {
  openExternalLink('http://beian.miit.gov.cn/')
}

watch(
  locale,
  () => {
    playTitle1()
    playTitle2()
  },
  { immediate: true },
)
</script>

<template>
  <!-- https://tailwindcomponents.com/component/login-register-form-with-image -->
  <section class="min-h-screen min-w-screen flex items-stretch">
    <div class="relative hidden w-1/2 items-center bg-cover bg-no-repeat lg:flex">
      <div class="abs-center z-10 w-full px-24">
        <h1 id="untyper1" class="text-left text-5xl text-gray-50 font-bold tracking-wide">
          <span class="sr-only">{{ t('app.auth.h1') }}</span>
          <span aria-hidden="true"> {{ title1Text }}<span class="auth-title-cursor">|</span> </span>
        </h1>
        <p id="untyper2" class="my-4 text-3xl text-gray-50">
          <span class="sr-only">{{ t('app.auth.h2') }}</span>
          <span aria-hidden="true"> {{ title2Text }}<span class="auth-title-cursor">|</span> </span>
        </p>
      </div>
      <St21LetterGlitch />
    </div>

    <div
      class="relative w-full flex items-center justify-center overflow-hidden bg-bodyColor text-center lg:w-1/2"
    >
      <div>
        <div class="absolute inset-0 z-10 items-center bg-cover bg-no-repeat lg:hidden">
          <St21LetterGlitch />
        </div>

        <St21HoverGlareCard class="rounded-3xl">
          <n-card hoverable class="relative rounded-3xl light:shadow-2xl">
            <div class="vstack items-center justify-center">
              <h1 class="mb-4 hstack items-center justify-center">
                <img src="/logo.png" :alt="envTitle" class="w-16" />
                <span class="ml-4 whitespace-nowrap text-2xl">
                  {{ envTitle }}
                </span>
              </h1>

              <LoginNoticeBanner v-if="loginNotice" :notice="loginNotice" />

              <div class="w-full">
                <WTransition transition-name="fade-right" appear :duration="500">
                  <AuthFormTab ref="signInRef" />
                </WTransition>
              </div>
            </div>
          </n-card>
        </St21HoverGlareCard>

        <n-text
          class="absolute bottom-4 right-1/2 translate-x-1/2 cursor-pointer"
          @click="onClickBeian"
        >
          黑ICP备2022002207号
        </n-text>
      </div>
    </div>
  </section>
</template>

<style scoped>
.auth-title-cursor {
  display: inline-block;
  margin-left: 2px;
  animation: auth-title-cursor-blink 1s ease-in-out infinite;
}

@keyframes auth-title-cursor-blink {
  0%,
  100% {
    opacity: 1;
  }

  50% {
    opacity: 0.2;
  }
}

@media (prefers-reduced-motion: reduce) {
  .auth-title-cursor {
    opacity: 0.7;
    animation: none;
  }
}
</style>
