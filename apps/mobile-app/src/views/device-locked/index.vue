<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { profileApi, sessionStore } from '@/api'
import {
  clearMobileDeviceBlockState,
  readMobileDeviceBlockView,
  rememberMobileDeviceLoginNotice,
} from '@/http/business/flows'
import { getMobileAuthClientForStore } from '@/session/auth-client'
import { mfaStepUpTracker } from '@/session/mfa-step-up'

/**
 * 40606 设备锁定页（mobile 独立页，onForbidden → replace 进入）；锁定不撤 RT、不清会话。
 * 文案 / 动作 / severity 来自 resolver（actions: route/refresh/logout）：「重新检测」仅用户手动
 * 触发一次受保护请求，成功才回首页；「退出登录」只清本地 + 登录页一次性原因。设备号脱敏展示。
 */
const router = useRouter()
// 同 device-blocked：冻结 resolution 用 shallowRef，避免深层 reactive 的 proxy invariant 错误。
const view = shallowRef(readMobileDeviceBlockView('locked', sessionStore.getDeviceId()))
const copyText = computed(() => ({
  title: view.value.resolution.copy.fallbackTitle ?? '设备已被锁定',
  message:
    view.value.resolution.copy.fallbackMessage ??
    '此设备已被管理员锁定，解锁后可重新检测并继续使用。',
}))
const busy = ref(false)
const feedback = ref('')

onMounted(() => {
  view.value = readMobileDeviceBlockView('locked', sessionStore.getDeviceId())
})

async function copyDeviceId(): Promise<void> {
  const raw = view.value.rawDeviceId
  if (raw === '') {
    feedback.value = '未读取到设备编号，请直接联系管理员。'
    return
  }
  try {
    await navigator.clipboard.writeText(raw)
    feedback.value = '设备编号已复制，请发送给管理员处理。'
  } catch {
    feedback.value = '复制失败，请向管理员提供页面上的脱敏编号。'
  }
}

function contactAdmin(): void {
  void copyDeviceId()
  feedback.value =
    '请将设备编号发送给管理员处理。管理员解锁后，回到本页点击「重新检测」即可继续使用；本页不会自动重试。'
}

async function recheck(): Promise<void> {
  if (busy.value) return
  busy.value = true
  feedback.value = '正在重新检测设备状态…'
  // 仅用户手动入口：清掉旧状态，用一次受保护请求重新走 DeviceGuard；成功才回首页。
  clearMobileDeviceBlockState()
  try {
    await profileApi.getProfile()
    clearMobileDeviceBlockState()
    await router.replace({ name: 'home' })
  } catch {
    // 仍被锁定：请求层 onForbidden 已记录最新状态并把用户留在本页；其它失败只给提示，不自动重试。
    view.value = readMobileDeviceBlockView('locked', sessionStore.getDeviceId())
    feedback.value = '设备仍处于锁定状态，或检测失败。请在管理员解锁后再次点击「重新检测」。'
  } finally {
    busy.value = false
  }
}

async function logout(): Promise<void> {
  if (busy.value) return
  busy.value = true
  // 锁定不撤 RT；退出只清本地会话（不发会撞 40606 的 signout / revoke API），回登录页带一次性原因。
  rememberMobileDeviceLoginNotice('locked')
  clearMobileDeviceBlockState()
  try {
    // auth-sdk clearSession：作废在途 refresh（version++）+ 清 step-up / 持久化 + flush；不发网络。
    await getMobileAuthClientForStore(sessionStore).clearSession('unauthenticated')
  } catch {
    // SDK 清理异常兜底：本地会话 + step-up 标记仍必须清掉，继续回登录页。
    sessionStore.clearAuthSession()
    mfaStepUpTracker.clear()
    await sessionStore.flush().catch(() => undefined)
  } finally {
    busy.value = false
  }
  await router.replace({ name: 'login' })
}
</script>

<template>
  <main class="device-block" data-testid="device-locked-page">
    <section class="panel">
      <div class="badge" :class="{ 'badge--error': view.severity === 'error' }" aria-hidden="true">
        !
      </div>
      <p class="eyebrow">Walnut · 设备保护</p>
      <h1 class="title">{{ copyText.title }}</h1>
      <p class="message" role="alert" data-testid="device-locked-message">{{ copyText.message }}</p>
      <p v-if="view.serverMessage" class="server-message">{{ view.serverMessage }}</p>
      <div v-if="view.maskedDeviceId" class="device">
        <span class="device-label">设备编号</span>
        <span class="device-id" data-testid="device-locked-device-id">{{
          view.maskedDeviceId
        }}</span>
      </div>
      <p class="hint">
        管理员解锁后，点击「重新检测」即可继续使用；解锁前无法访问受保护功能。本页不会自动重试，也不会自动清除会话。
      </p>
      <div class="actions">
        <button
          v-if="view.canRecheck"
          type="button"
          class="primary"
          :disabled="busy"
          data-testid="device-locked-recheck"
          @click="recheck"
        >
          {{ busy ? '正在检测…' : '重新检测' }}
        </button>
        <button
          v-if="view.canLogout"
          type="button"
          class="secondary"
          :disabled="busy"
          data-testid="device-locked-logout"
          @click="logout"
        >
          {{ busy ? '正在退出…' : '退出登录' }}
        </button>
        <button
          type="button"
          class="secondary"
          data-testid="device-locked-contact"
          @click="contactAdmin"
        >
          联系管理员
        </button>
        <button
          type="button"
          class="secondary"
          data-testid="device-locked-copy"
          @click="copyDeviceId"
        >
          复制设备编号
        </button>
      </div>
      <p v-if="feedback" class="feedback" role="status">{{ feedback }}</p>
      <p class="footnote">
        「重新检测」只会发起一次受保护请求重新检查设备状态，不会自动重试或撤销其他设备的会话；仍被锁定时会留在本页。
      </p>
    </section>
  </main>
</template>

<style scoped>
.device-block {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: 28px 20px calc(28px + env(safe-area-inset-bottom));
  background:
    radial-gradient(80% 50% at 50% 0%, rgba(245, 158, 11, 0.14), transparent 70%), #0f172a;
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
  background: linear-gradient(165deg, #1e293b 0%, #172554 62%, #1e293b 100%);
  text-align: center;
}

.badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 72px;
  height: 72px;
  margin-bottom: 18px;
  border: 1px solid #f59e0b;
  border-radius: 50%;
  background: rgba(120, 53, 15, 0.5);
  color: #fcd34d;
  font-size: 34px;
  font-weight: 700;
}

.badge--error {
  border-color: #f87171;
  background: rgba(127, 29, 29, 0.55);
  color: #fca5a5;
}

.eyebrow {
  margin: 0;
  font-size: 11px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: #94a3b8;
}

.title {
  margin: 8px 0 10px;
  font-size: 26px;
  font-weight: 700;
}

.message {
  width: 100%;
  margin: 0 0 12px;
  padding: 12px 14px;
  border-radius: 10px;
  background: #2f1a08;
  color: #fcd34d;
  font-size: 14px;
  line-height: 1.6;
  word-break: break-word;
}

.server-message {
  margin: 0 0 12px;
  font-size: 12px;
  line-height: 1.5;
  color: #94a3b8;
}

.device {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 2px 0 14px;
  padding: 10px 16px;
  border: 1px dashed #475569;
  border-radius: 10px;
}

.device-label {
  font-size: 11px;
  color: #94a3b8;
}

.device-id {
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: #f8fafc;
}

.hint {
  margin: 0 0 18px;
  font-size: 13px;
  line-height: 1.65;
  color: #cbd5e1;
}

.actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
}

.primary,
.secondary {
  width: 100%;
  padding: 12px 12px;
  border-radius: 11px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.primary {
  border: 0;
  background: #0ea5e9;
  color: #06202f;
}

.secondary {
  border: 1px solid #334155;
  background: #0f172a;
  color: #cbd5e1;
}

.primary:disabled,
.secondary:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.feedback {
  margin: 14px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: #7dd3fc;
}

.footnote {
  margin: 16px 0 0;
  font-size: 11px;
  line-height: 1.65;
  color: #64748b;
}
</style>
