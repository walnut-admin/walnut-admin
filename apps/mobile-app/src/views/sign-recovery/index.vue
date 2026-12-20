<script setup lang="ts">
import type { SignRecoveryMode } from './sign-recovery-flow'
import type { SignRecoveryRequirement } from '@/crypto/sign-recovery'
import { onBeforeUnmount, ref } from 'vue'
import { useRouter } from 'vue-router'
import { http, sessionApi, sessionStore } from '@/api'
import { readSignRecoveryRequirement } from '@/crypto/sign-recovery'
import { clearMobileSignRecoveryState, readMobileSignRecoveryState } from '@/http/business/flows'
import { mfaStepUpTracker } from '@/session/mfa-step-up'
import { describeSignRecoveryError, resolveSignRecoveryMode } from './sign-recovery-flow'

/**
 * R2-B 旧签名密钥丢失恢复页（mobile-app）：自动 reset 被拒 → 请求层 onSignRecoveryRequired
 * push 本页；也可从个人资料页「安全重置本设备密钥」进入。
 *
 * 恢复方式（都走服务端既有安全校验，不绕过、不伪造成功）：
 * 1) 直接申请 `reset {}`：刚重新登录（5 分钟 fresh-login 窗口）时由服务端直接放行；
 * 2) 内联 MFA（TOTP 动态码 / 备用码）：`reset { method:'mfa', credential }`；
 * 3) 退出并重新登录：重新登录后下一次带签请求自动 reset（fresh-login 证明）。
 */
const router = useRouter()

const requirement = ref<SignRecoveryRequirement | null>(readMobileSignRecoveryState())
const mode = ref<SignRecoveryMode>(resolveSignRecoveryMode(requirement.value))
const code = ref('')
const busy = ref(false)
const errorMessage = ref('')
const infoMessage = ref('')

function enterRequirement(next: SignRecoveryRequirement | null): void {
  requirement.value = next
  mode.value = resolveSignRecoveryMode(next)
}

/** `reset {}`：fresh-login 窗口内直接放行；40119 → 展示内联 MFA 表单。 */
async function attemptReset(): Promise<void> {
  if (busy.value) return
  busy.value = true
  errorMessage.value = ''
  infoMessage.value = '正在向服务端申请安全重置…'
  try {
    await http.resetSignKey({})
    infoMessage.value = '本机签名密钥已安全重置并重新登记。'
    mode.value = 'done'
  } catch (reason) {
    // 40119 / 40000 / 42900 / 会话类：按服务端返回重新决定下一步（mfa / relogin）；不当作成功。
    enterRequirement(readSignRecoveryRequirement(reason))
    errorMessage.value = describeSignRecoveryError(reason)
    infoMessage.value = ''
  } finally {
    busy.value = false
  }
}

async function submitTotp(): Promise<void> {
  if (busy.value) return
  const credential = code.value.trim()
  if (credential === '') {
    errorMessage.value = '请输入 MFA 动态码或备用码'
    return
  }
  busy.value = true
  errorMessage.value = ''
  infoMessage.value = ''
  try {
    await http.resetSignKey({ method: 'mfa', credential })
    code.value = ''
    infoMessage.value = '本机签名密钥已安全重置并重新登记。'
    mode.value = 'done'
  } catch (reason) {
    // 错码 / 方式不可用 / 限流：留在本页可重试或改走重新登录。
    errorMessage.value = describeSignRecoveryError(reason)
  } finally {
    busy.value = false
  }
}

/** 退出并重新登录：重新登录（新 sessionKey）后自动 reset 闸门解除，服务端以 fresh-login 放行。 */
async function relogin(): Promise<void> {
  if (busy.value) return
  busy.value = true
  errorMessage.value = ''
  try {
    await sessionApi.signout()
  } catch {
    // 服务端撤 RT 失败不阻塞本地登出（与登录页 MFA 错误退出口同口径）。
    sessionStore.clearAuthSession()
    await sessionStore.flush()
    mfaStepUpTracker.clear()
  } finally {
    busy.value = false
  }
  await router.replace({ name: 'login' })
}

function goHome(): void {
  void router.replace({ name: 'home' })
}

function goBack(): void {
  if (window.history.length > 1) {
    router.back()
    return
  }
  void router.replace({ name: 'home' })
}

onBeforeUnmount(() => {
  // 需求只用于进入本页时的初始态；离开后清掉，下一次直接进入从「尝试重置」开始。
  clearMobileSignRecoveryState()
})
</script>

<template>
  <main class="sign-recovery" data-testid="sign-recovery-page">
    <section class="panel">
      <p class="eyebrow">Walnut · 设备安全</p>
      <h1 class="title">安全重置本设备密钥</h1>

      <template v-if="mode === 'done'">
        <p class="success" role="status" data-testid="sign-recovery-done">
          {{ infoMessage || '本机签名密钥已安全重置并重新登记。' }}
        </p>
        <p class="hint">
          服务端已清除旧公钥与 aesKey，并完成首次登记；新的签名材料已生效，可以返回首页继续使用。
        </p>
        <div class="actions">
          <button type="button" class="primary" data-testid="sign-recovery-home" @click="goHome">
            返回首页
          </button>
        </div>
      </template>

      <template v-else>
        <p class="message">
          本机设备签名密钥已丢失或损坏（清理数据 / 换机 / 密钥损坏），而服务端仍登记着旧公钥。
          换钥必须证明持有旧私钥；为避免任何降级，不会只凭登录态放行。请通过服务端的高敏验证完成重置：
          输入 MFA 验证码，或退出后重新登录（重新登录证明）。
        </p>

        <template v-if="mode === 'attempt'">
          <p class="hint">
            如果你刚刚重新登录（5 分钟内），可以直接申请安全重置，无需再输入验证码。
          </p>
          <p v-if="errorMessage" class="error" role="alert" data-testid="sign-recovery-error">
            {{ errorMessage }}
          </p>
          <div class="actions">
            <button
              type="button"
              class="primary"
              :disabled="busy"
              data-testid="sign-recovery-attempt"
              @click="attemptReset"
            >
              {{ busy ? '正在申请…' : '安全检查并重置' }}
            </button>
            <button type="button" class="ghost" :disabled="busy" @click="goBack">返回</button>
          </div>
        </template>

        <template v-else-if="mode === 'mfa'">
          <p class="hint">
            请输入当前账号的 MFA 验证码（6 位动态码）或一枚备用码；服务端验证通过后才会重置。
          </p>
          <label class="field">
            <span>MFA 验证码 / 备用码</span>
            <input
              v-model="code"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              placeholder="000000 或备用码"
              :disabled="busy"
              data-testid="sign-recovery-code"
            />
          </label>
          <p v-if="errorMessage" class="error" role="alert" data-testid="sign-recovery-error">
            {{ errorMessage }}
          </p>
          <div class="actions">
            <button
              type="button"
              class="primary"
              :disabled="busy || code.trim() === ''"
              data-testid="sign-recovery-verify"
              @click="submitTotp"
            >
              {{ busy ? '验证中…' : '验证并重置' }}
            </button>
            <button
              type="button"
              class="secondary"
              :disabled="busy"
              data-testid="sign-recovery-relogin"
              @click="relogin"
            >
              退出并重新登录（重新登录后自动重置）
            </button>
            <button type="button" class="ghost" :disabled="busy" @click="goBack">返回</button>
          </div>
        </template>

        <template v-else>
          <p class="hint" data-testid="sign-recovery-relogin-hint">
            {{
              requirement?.reason === 'no-verify-method'
                ? '当前账号没有可用的 MFA 方式，无法内联验证；请退出后重新登录，重新登录后会自动完成安全重置。'
                : requirement?.reason === 'rate-limited'
                  ? '安全重置尝试过于频繁（服务端限流 8 次 / 60 秒）；请稍后再试，或退出后重新登录。'
                  : '当前无法直接完成安全重置；请退出后重新登录，重新登录后会自动完成安全重置。'
            }}
          </p>
          <p v-if="errorMessage" class="error" role="alert" data-testid="sign-recovery-error">
            {{ errorMessage }}
          </p>
          <div class="actions">
            <button
              type="button"
              class="primary"
              :disabled="busy"
              data-testid="sign-recovery-relogin"
              @click="relogin"
            >
              {{ busy ? '正在退出…' : '退出并重新登录' }}
            </button>
            <button type="button" class="ghost" :disabled="busy" @click="goBack">返回</button>
          </div>
        </template>

        <p class="footnote">
          重置只会清服务端登记的旧公钥 / aesKey
          并重新登记本机设备密钥；不会修改密码、不会撤销其它设备。
          「退出并重新登录」会结束本机会话，重新登录后下一次带签请求会自动完成重置。
        </p>
      </template>
    </section>
  </main>
</template>

<style scoped>
.sign-recovery {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: 28px 20px calc(28px + env(safe-area-inset-bottom));
  background:
    radial-gradient(80% 50% at 50% 0%, rgba(14, 165, 233, 0.16), transparent 70%), #0f172a;
}

.panel {
  width: 100%;
  max-width: 440px;
  padding: 28px 22px 22px;
  border: 1px solid #334155;
  border-radius: 22px;
  background: linear-gradient(165deg, #172554 0%, #1e293b 62%, #1e293b 100%);
}

.eyebrow {
  margin: 0;
  font-size: 11px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: #94a3b8;
}

.title {
  margin: 8px 0 14px;
  font-size: 24px;
  font-weight: 700;
}

.message {
  margin: 0 0 14px;
  padding: 11px 13px;
  border-radius: 10px;
  background: rgba(8, 47, 73, 0.7);
  color: #bae6fd;
  font-size: 13px;
  line-height: 1.65;
}

.success {
  margin: 0 0 12px;
  padding: 11px 13px;
  border-radius: 10px;
  background: rgba(6, 78, 59, 0.75);
  color: #a7f3d0;
  font-size: 13px;
  line-height: 1.6;
}

.field {
  display: grid;
  gap: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  color: #cbd5e1;
}

.field input {
  width: 100%;
  box-sizing: border-box;
  padding: 11px 12px;
  border: 1px solid #475569;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.75);
  color: #f1f5f9;
  font-size: 14px;
  font-family: inherit;
}

.field input:disabled {
  opacity: 0.55;
}

.error {
  margin: 0 0 12px;
  color: #f87171;
  font-size: 12px;
  line-height: 1.6;
}

.hint {
  margin: 0 0 14px;
  font-size: 12px;
  line-height: 1.7;
  color: #94a3b8;
}

.footnote {
  margin: 16px 0 0;
  font-size: 11px;
  line-height: 1.65;
  color: #64748b;
}

.actions {
  display: grid;
  gap: 10px;
}

.primary,
.secondary,
.ghost {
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

.ghost {
  background: transparent;
  color: #94a3b8;
  border: 1px solid #334155;
}

.primary:disabled,
.secondary:disabled,
.ghost:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}
</style>
