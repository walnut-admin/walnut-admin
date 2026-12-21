<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { http } from '@/api'
import {
  getMobileAccountLockedActions,
  getMobileAccountLockedMessage,
  MOBILE_ACCOUNT_LOCKED_TITLE,
} from '@/http/business/flows'

/**
 * 40118（账号锁定）锁定页（mobile-app）。
 *
 * - 由请求层 `onAccountLocked` → router.replace 进入（不保留可返回的上一页）；
 * - 主文案：服务端 `msg` 已本地化为中文时展示它，否则用 resolver 中文兜底（避免混入 `Account Locked`）；
 *   **不发起任何业务请求 / 不自动重试** → 不会循环 40118；
 * - 唯一主操作「返回登录页」：`http.signout()` best-effort 撤服务端 RT + auth-sdk 清本地会话 /
 *   signKey / step-up 标记（`signout` 走 JwtRefreshGuard，不依赖 AT 锁守卫），随后回 `/login`；
 * - 错误本身仍由请求层以 `account-locked` 抛出（不会静默成功）。
 */
const router = useRouter()
const message = ref(getMobileAccountLockedMessage())
const busy = ref(false)
// resolver（mobile override）：40118 = route + logout（无 retry / 无 Web 解锁面板）→ 只渲染退出登录。
const lockedActions = getMobileAccountLockedActions()
const canLogout = lockedActions.includes('logout')

onMounted(() => {
  message.value = getMobileAccountLockedMessage()
})

async function backToLogin(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    // best-effort 撤 RT + 清本地（signout 内部吞掉撤会话失败，保证本地清态）。
    await http.signout()
  } catch {
    // 撤会话异常不阻断回登录页。
  } finally {
    busy.value = false
  }
  await router.replace({ name: 'login' })
}
</script>

<template>
  <main class="account-locked" data-testid="account-locked-page">
    <section class="panel">
      <div class="badge" aria-hidden="true">!</div>
      <p class="eyebrow">Walnut · 账号保护</p>
      <h1 class="title">{{ MOBILE_ACCOUNT_LOCKED_TITLE }}</h1>
      <p class="message" role="alert" data-testid="account-locked-message">{{ message }}</p>
      <p class="hint">
        为保护账号安全，锁定期间无法继续操作。请先在已解锁的设备上解除锁定，或联系管理员；随后返回登录页重新登录。
      </p>
      <div class="actions">
        <button
          v-if="canLogout"
          type="button"
          class="primary"
          :disabled="busy"
          data-testid="account-locked-login"
          @click="backToLogin"
        >
          {{ busy ? '正在返回登录页…' : '返回登录页' }}
        </button>
      </div>
      <p class="footnote">
        本页不会自动重试被拒绝的请求；返回登录页会清除本机会话，并尽力撤销本设备的刷新令牌，不影响其他设备。
      </p>
    </section>
  </main>
</template>

<style scoped>
.account-locked {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: 28px 20px calc(28px + env(safe-area-inset-bottom));
  background: radial-gradient(80% 50% at 50% 0%, rgba(239, 68, 68, 0.16), transparent 70%), #0f172a;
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
  border: 1px solid #f87171;
  border-radius: 50%;
  background: rgba(127, 29, 29, 0.55);
  color: #fca5a5;
  font-size: 34px;
  font-weight: 700;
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
  margin: 0 0 14px;
  padding: 12px 14px;
  border-radius: 10px;
  background: #431418;
  color: #fca5a5;
  font-size: 14px;
  line-height: 1.6;
  word-break: break-word;
}

.hint {
  margin: 0 0 18px;
  font-size: 13px;
  line-height: 1.65;
  color: #cbd5e1;
}

.actions {
  width: 100%;
}

.primary {
  width: 100%;
  padding: 13px 12px;
  border: 0;
  border-radius: 11px;
  background: #0ea5e9;
  color: #06202f;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}

.primary:disabled {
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
