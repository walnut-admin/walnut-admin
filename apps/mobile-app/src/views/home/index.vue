<script setup lang="ts">
import type { MobileAuthCapabilities } from '@/api/capabilities'
import type { StoredAuthSession } from '@/session/session'
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { authCapabilitiesApi, http, sessionApi, sessionStore } from '@/api'
import { isMobileQrConfirmEnabled } from '@/api/capabilities'
import { appLock } from '@/app-lock'
import { decodeAccessTokenPayload } from '@/session/jwt'

/**
 * 会话首页（M1 登录地基 + M2 扫码入口）。
 *
 * 单 APK：所有已认证账号在服务端声明载体具备扫码确认能力时显示扫码入口；
 * 扫码确认成功后会带 `?qr=approved` 回到本页，最终确认资格由服务端校验。
 *
 * 杀进程恢复：`sessionApi.restore()` 在 AT 仍在窗口内时直接复用；过期则用 body RT
 * 刷新一次。服务端终态（RT 过期 / 重用 / 端不一致）清态回登录；网络错误保留会话。
 */

const route = useRoute()
const router = useRouter()
const session = ref<StoredAuthSession | null>(sessionApi.getSession())
const deviceId = ref(sessionStore.getDeviceId())
const busy = ref(false)
const error = ref('')
const info = ref('')
/** undefined = 探测中；null = 失败；false/true 由服务端能力决定 */
const qrCapabilities = ref<MobileAuthCapabilities | null | undefined>(undefined)

const payload = computed(() =>
  session.value === null ? null : decodeAccessTokenPayload(session.value.accessToken),
)

const qrApproved = computed(() => route.query.qr === 'approved')
const canScan = computed(
  () => session.value !== null && isMobileQrConfirmEnabled(qrCapabilities.value),
)

const expiresAtText = computed(() => {
  const exp = payload.value?.exp
  if (typeof exp !== 'number' || !Number.isFinite(exp)) {
    return '未知'
  }
  return new Date(exp * 1000).toLocaleString()
})

function formatShort(value: string, keep = 12): string {
  if (value.length <= keep) return value
  return `${value.slice(0, keep)}…`
}

function toLogin(): void {
  void router.replace({ name: 'login' })
}

onMounted(async () => {
  void authCapabilitiesApi.load().then((value) => {
    qrCapabilities.value = value
  })
  const result = await sessionApi.restore()
  if (result !== 'restored') {
    toLogin()
    return
  }
  session.value = sessionApi.getSession()
  deviceId.value = sessionStore.getDeviceId()
})

async function refreshSession(): Promise<void> {
  error.value = ''
  info.value = ''
  busy.value = true
  try {
    await http.refresh()
    session.value = sessionApi.getSession()
    info.value = '会话已刷新'
  } catch (reason) {
    if (sessionApi.getSession() === null) {
      toLogin()
      return
    }
    error.value = reason instanceof Error ? reason.message : '刷新失败'
  } finally {
    busy.value = false
  }
}

async function signout(): Promise<void> {
  error.value = ''
  info.value = ''
  busy.value = true
  try {
    // 显式登出同时清本机指纹锁（vault + key + enabled）并撤 RT / 清会话；由 controller 统一收口。
    await appLock.logout()
  } finally {
    busy.value = false
    toLogin()
  }
}
</script>

<template>
  <main class="home" data-testid="home-screen">
    <header class="hero">
      <p class="eyebrow">Walnut · 移动端</p>
      <h1 class="title">已登录</h1>
      <p class="subtitle"><code>mobile-app</code></p>
    </header>

    <section v-if="session" class="card">
      <dl class="facts">
        <div>
          <dt>用户</dt>
          <dd data-testid="session-user">{{ session.userName || '（未命名）' }}</dd>
        </div>
        <div>
          <dt>设备</dt>
          <dd data-testid="session-device">
            {{ deviceId ? formatShort(deviceId, 12) : '未登记' }}
          </dd>
        </div>
        <div>
          <dt>Access Token 过期</dt>
          <dd>{{ expiresAtText }}</dd>
        </div>
        <div>
          <dt>sessionKey</dt>
          <dd>{{ session.sessionKey ? '已持久化' : '缺失' }}</dd>
        </div>
        <div>
          <dt>Refresh Token</dt>
          <dd>{{ session.refreshToken ? '已持久化（body 通道）' : '缺失' }}</dd>
        </div>
      </dl>
    </section>

    <p v-if="qrApproved" class="info" data-testid="qr-approved-banner">
      已确认，请回到网页完成登录。
    </p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="info" class="info">{{ info }}</p>

    <div class="actions">
      <button
        type="button"
        class="secondary"
        :disabled="busy"
        data-testid="profile-entry"
        @click="router.push({ name: 'profile' })"
      >
        个人资料
      </button>
      <button
        type="button"
        class="secondary"
        :disabled="busy"
        data-testid="shared-entry"
        @click="router.push({ name: 'shared' })"
      >
        共享能力
      </button>
      <button
        v-if="canScan"
        type="button"
        class="primary"
        :disabled="busy"
        data-testid="scan-entry"
        @click="router.push({ name: 'scan' })"
      >
        扫码确认登录
      </button>
      <button type="button" class="secondary" :disabled="busy" @click="refreshSession">
        刷新会话
      </button>
      <button type="button" class="danger" :disabled="busy" @click="signout">退出登录</button>
    </div>
  </main>
</template>

<style scoped>
.home {
  display: flex;
  flex-direction: column;
  gap: 20px;
  max-width: 440px;
  min-height: 100vh;
  margin: 0 auto;
  padding: 48px 20px calc(24px + env(safe-area-inset-bottom));
}

.hero {
  text-align: center;
}

.eyebrow {
  margin: 0;
  font-size: 12px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: #64748b;
}

.title {
  margin: 8px 0;
  font-size: 30px;
  font-weight: 700;
}

.subtitle {
  margin: 0;
  font-size: 12px;
  color: #94a3b8;
}

.subtitle code {
  color: #cbd5e1;
}

.card {
  padding: 20px;
  border: 1px solid #334155;
  border-radius: 16px;
  background: #1e293b;
}

.facts {
  display: grid;
  gap: 14px;
  margin: 0;
}

dt {
  margin-bottom: 4px;
  font-size: 12px;
  color: #94a3b8;
}

dd {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
  word-break: break-all;
}

.actions {
  display: grid;
  gap: 10px;
}

.primary,
.secondary,
.danger {
  padding: 12px;
  border: 0;
  border-radius: 10px;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.primary {
  background: #2563eb;
  color: #eff6ff;
}

.secondary {
  background: #334155;
  color: #e2e8f0;
}

.danger {
  background: #7f1d1d;
  color: #fecaca;
}

.primary:disabled,
.secondary:disabled,
.danger:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.error,
.info {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13px;
}

.error {
  background: #431418;
  color: #fca5a5;
}

.info {
  background: #0c2a38;
  color: #7dd3fc;
}
</style>
