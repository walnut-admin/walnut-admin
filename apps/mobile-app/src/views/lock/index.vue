<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { appLock } from '@/app-lock'
import { describeBlock, describeVerifyFailure } from '@/app-lock/messages'

/**
 * 指纹锁屏（App.vue 顶层 gate 渲染，不挂业务路由组件）。
 *
 * - 只展示门禁信息，不展示任何业务数据、不发起任何业务请求；
 * - 进入 locked 时自动弹一次系统 BiometricPrompt（取消后不再自动循环弹，可点按钮重试）；
 * - blocked 显示明确原因 + 「使用其他方式登录」/「重新检测」；fatal 失效由 controller 自动清态回登录；
 * - 本页只是 L1 本机 UX 门禁，不是服务端 step-up。
 */

const state = computed(() => appLock.state)
const recovering = computed(() => state.value.recovering)
const verifying = computed(() => state.value.phase === 'verifying')
const blocked = computed(() => state.value.gate === 'blocked')
const blockCopy = computed(() =>
  state.value.block === null ? null : describeBlock(state.value.block.reason),
)
const title = computed(() => {
  if (recovering.value) return '正在返回登录页…'
  if (blocked.value) return blockCopy.value?.title ?? '指纹解锁暂不可用'
  return '指纹解锁'
})
const subtitle = computed(() => {
  if (recovering.value) return '正在安全退出当前会话，请稍候。'
  if (blocked.value) return '仍可使用验证码或密码登录。'
  return '验证指纹以进入 Walnut'
})
const message = computed(() => {
  if (recovering.value) return ''
  if (blocked.value) return blockCopy.value?.detail ?? '请使用其他方式登录。'
  return describeVerifyFailure(state.value.lastReason)
})
const canRetryBlock = computed(() => {
  const block = state.value.block
  return (
    blocked.value && !recovering.value && block !== null && block.reason !== 'lockout_permanent'
  )
})
const retryLabel = computed(() =>
  state.value.block?.source === 'status' ? '重新检测' : '重试指纹',
)

let autoPrompted = false
let mounted = false
let autoTimer: ReturnType<typeof setTimeout> | null = null

async function attempt(): Promise<void> {
  // covered（切后台的遮挡）期间绝不弹系统验证：App 在后台时 JS 仍会跑，过早 authenticate 会被系统丢弃。
  if (state.value.gate !== 'locked' || state.value.covered || state.value.phase !== 'idle') return
  await appLock.verify()
}

function clearAutoTimer(): void {
  if (autoTimer !== null) {
    clearTimeout(autoTimer)
    autoTimer = null
  }
}

/**
 * 自动弹一次系统验证。延迟 ~350ms：冷启动/回前台时 Activity onResume 与 WebView 事件可能先后交错，
 * 过早 authenticate 会被系统按「应用不在前台」丢弃且不回回调（曾复现 verify 卡在 verifying）。
 */
function maybeAutoPrompt(): void {
  if (!mounted) return
  if (state.value.gate === 'unlocked' || state.value.gate === 'disabled') {
    // 只有当这一轮锁定结束（unlocked / disabled）后才允许下一次自动弹窗。
    autoPrompted = false
    clearAutoTimer()
    return
  }
  // blocked 不自动弹；covered（后台遮挡）也不弹，等回前台 covered=false 后再弹。
  if (state.value.gate !== 'locked' || state.value.covered) return
  if (autoPrompted || autoTimer !== null) return
  autoPrompted = true
  autoTimer = setTimeout(() => {
    autoTimer = null
    if (
      mounted &&
      state.value.gate === 'locked' &&
      !state.value.covered &&
      state.value.phase === 'idle'
    ) {
      void attempt()
    }
  }, 350)
}

onMounted(() => {
  mounted = true
  maybeAutoPrompt()
})

watch(
  () => [state.value.gate, state.value.covered] as const,
  () => {
    maybeAutoPrompt()
  },
)

onBeforeUnmount(() => {
  mounted = false
  clearAutoTimer()
})

async function useAnotherWay(): Promise<void> {
  await appLock.useAnotherWay()
}

async function retry(): Promise<void> {
  // retryAfterBlock 会自己立即 verify；这里抑制随之而来的自动弹窗，避免重复 prompt。
  autoPrompted = true
  clearAutoTimer()
  await appLock.retryAfterBlock()
}
</script>

<template>
  <main class="lock" data-testid="lock-screen">
    <section class="panel">
      <div class="badge" aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          width="34"
          height="34"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
        >
          <path d="M12 3a9 9 0 0 0-9 9v2a9 9 0 0 0 4 7.5" />
          <path d="M12 3a9 9 0 0 1 9 9v2a9 9 0 0 1-2.2 5.8" />
          <path d="M8 12a4 4 0 0 1 8 0c0 3-1 5.5-2.2 7.4" />
          <path d="M12 8v4c0 3.2-.8 5.8-2 7.6" />
          <path d="M6.2 15.2c.5 1.8 1.4 3.3 2.5 4.4" />
        </svg>
      </div>

      <p class="eyebrow">Walnut · 本机应用锁</p>
      <h1 class="title" data-testid="lock-title">{{ title }}</h1>
      <p class="subtitle">{{ subtitle }}</p>

      <p v-if="recovering" class="hint" role="status" data-testid="lock-recovering">
        正在清除本机会话并返回登录页；你的 AT/RT 不会暴露给任何业务页面。
      </p>

      <template v-else-if="blocked">
        <p class="message" role="alert" data-testid="lock-message">{{ message }}</p>
        <div class="actions">
          <button
            type="button"
            class="primary"
            data-testid="lock-use-another-way"
            @click="useAnotherWay"
          >
            使用其他方式登录
          </button>
          <button
            v-if="canRetryBlock"
            type="button"
            class="secondary"
            data-testid="lock-retry"
            @click="retry"
          >
            {{ retryLabel }}
          </button>
        </div>
      </template>

      <template v-else>
        <p v-if="message" class="message" role="status" data-testid="lock-message">{{ message }}</p>
        <p v-else-if="verifying" class="hint" role="status" data-testid="lock-verifying">
          请按系统提示完成指纹验证…
        </p>

        <div class="actions">
          <button
            type="button"
            class="primary"
            :disabled="verifying"
            data-testid="lock-unlock"
            @click="attempt"
          >
            {{ verifying ? '等待指纹验证…' : '指纹解锁' }}
          </button>
          <button
            type="button"
            class="secondary"
            :disabled="verifying"
            data-testid="lock-use-another-way"
            @click="useAnotherWay"
          >
            使用其他方式登录
          </button>
        </div>
      </template>

      <p class="footnote">
        指纹验证由系统完成，指纹模板不会离开系统安全区域；本机应用锁仅用于防止误入/旁人查看，
        不替代服务端认证。
      </p>
    </section>
  </main>
</template>

<style scoped>
.lock {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: 28px 20px calc(28px + env(safe-area-inset-bottom));
  background:
    radial-gradient(80% 50% at 50% 0%, rgba(14, 165, 233, 0.16), transparent 70%), #0f172a;
}

.panel {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  max-width: 420px;
  padding: 32px 22px 22px;
  border: 1px solid #334155;
  border-radius: 22px;
  background: linear-gradient(165deg, #172554 0%, #1e293b 62%, #1e293b 100%);
  text-align: center;
}

.badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 72px;
  height: 72px;
  margin-bottom: 18px;
  border: 1px solid #38bdf8;
  border-radius: 50%;
  background: rgba(8, 47, 73, 0.7);
  color: #7dd3fc;
}

.eyebrow {
  margin: 0;
  font-size: 11px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: #94a3b8;
}

.title {
  margin: 8px 0 6px;
  font-size: 26px;
  font-weight: 700;
}

.subtitle {
  margin: 0 0 18px;
  font-size: 13px;
  line-height: 1.6;
  color: #cbd5e1;
}

.message {
  width: 100%;
  margin: 0 0 14px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #431418;
  color: #fca5a5;
  font-size: 13px;
  line-height: 1.6;
  text-align: left;
}

.hint {
  margin: 0 0 14px;
  font-size: 13px;
  line-height: 1.6;
  color: #94a3b8;
}

.actions {
  display: grid;
  gap: 10px;
  width: 100%;
}

.primary,
.secondary {
  padding: 13px 12px;
  border: 0;
  border-radius: 11px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.primary {
  background: #0ea5e9;
  color: #06202f;
}

.secondary {
  background: #334155;
  color: #e2e8f0;
}

.primary:disabled,
.secondary:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.footnote {
  margin: 18px 0 0;
  font-size: 11px;
  line-height: 1.65;
  color: #64748b;
}
</style>
