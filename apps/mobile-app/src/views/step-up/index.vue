<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useRouter } from 'vue-router'
import { sendSecurityCodeAPI, verifySensitiveAPI } from '@/api/sensitive'
import {
  MOBILE_STEP_UP_FALLBACK_MESSAGE,
  readMobileStepUpState,
  resolveMobileStepUp,
} from '@/http/business/flows'

/**
 * 40119（敏感操作 step-up）验证页（mobile-app）。
 *
 * Round7 P0：服务端不再接受「设备级 15 分钟授权后无票重放」。本页按 40119 `meta` 的
 * `level / operationType / challengeId / availableMethods` 采集验证码，调
 * `POST /security/sensitive/verify` 换一次性 `{ ticket, expiresAt }`；成功后结清
 * `StepUpPort`，runtime 自动带 `X-Sign-Ticket` 重放目标请求一次（消费即焚）。
 *
 * - 可用方式来自服务端（mfa → TOTP / 备用码；sms / email 先发码到安全身份）；
 * - 验证失败停留在本页可重试（challenge 不消费）；取消 / 返回 / 卸载 → false 不重放；
 * - 重放后仍 40119 → stepUp 预算耗尽，不再弹页、不再循环（需用户重新发起操作）。
 */

type StepUpMethod = 'mfa' | 'sms' | 'email'

const OPERATION_LABELS: Readonly<Record<string, string>> = {
  password_change: '修改密码',
  email_change: '变更邮箱',
  email_bind: '绑定邮箱',
  email_status_toggle: '邮箱状态变更',
  phone_change: '变更手机号',
  phone_bind: '绑定手机号',
  phone_status_toggle: '手机号状态变更',
  identity_manage: '管理登录身份',
  user_admin_manage: '管理员敏感操作',
}

const METHOD_LABELS: Readonly<Record<StepUpMethod, string>> = {
  sms: '短信验证码',
  email: '邮箱验证码',
  mfa: 'MFA 验证码',
}

const LEVEL_LABELS: Readonly<Record<string, string>> = {
  basic: '基础',
  account_critical: '账号安全',
  financial: '资金安全',
  admin_critical: '管理员安全',
}

const router = useRouter()
const state = ref(readMobileStepUpState())
const selectedMethod = ref<StepUpMethod | null>(null)
const code = ref('')
const sending = ref(false)
const sent = ref(false)
const busy = ref(false)
const errorMessage = ref('')

const methods = computed<StepUpMethod[]>(() => {
  const list = state.value?.challenge.availableMethods ?? []
  return list.filter(
    (method): method is StepUpMethod => method === 'mfa' || method === 'sms' || method === 'email',
  )
})

const preferred = state.value?.challenge.preferredMethod
if (preferred === 'mfa' || preferred === 'sms' || preferred === 'email') {
  selectedMethod.value = preferred
}

const operationLabel = computed(() => {
  const operationType = state.value?.challenge.operationType
  return operationType === undefined ? '' : (OPERATION_LABELS[operationType] ?? operationType)
})

const levelLabel = computed(() => {
  const level = state.value?.challenge.level
  return level === undefined ? '' : (LEVEL_LABELS[level] ?? level)
})

const challengeMissing = computed(() => {
  const challengeId = state.value?.challenge.challengeId
  return typeof challengeId !== 'string' || challengeId === ''
})

onBeforeUnmount(() => {
  // 未点按钮直接返回 / 被路由替换：按取消结清，绝不让 StepUpPort 悬空。
  if (state.value !== null) resolveMobileStepUp(state.value.id, false)
})

function selectMethod(method: StepUpMethod): void {
  if (busy.value) return
  selectedMethod.value = method
  code.value = ''
  sent.value = false
  errorMessage.value = ''
}

async function sendCode(): Promise<void> {
  const method = selectedMethod.value
  if (sending.value || busy.value || (method !== 'sms' && method !== 'email')) return
  sending.value = true
  errorMessage.value = ''
  try {
    await sendSecurityCodeAPI(method)
    sent.value = true
  } catch {
    sent.value = false
    errorMessage.value = '验证码发送失败，请稍后重试'
  } finally {
    sending.value = false
  }
}

async function submit(): Promise<void> {
  const active = state.value
  const method = selectedMethod.value
  if (active === null || method === null || busy.value) return

  const challengeId = active.challenge.challengeId
  if (typeof challengeId !== 'string' || challengeId === '') {
    errorMessage.value = '验证请求已失效，请返回上一页重新操作'
    return
  }

  const credential = code.value.trim()
  if (credential === '') {
    errorMessage.value = '请输入验证码'
    return
  }

  // 短信 / 邮箱必须先发码（与 admin VerifyAuth 同一 `send-code` 端点）；
  // 未点发码直接提交时由这里补发一次并提示用户查收。
  if (method !== 'mfa' && !sent.value) {
    await sendCode()
    if (!sent.value) return
    return
  }

  busy.value = true
  errorMessage.value = ''
  try {
    const issued = await verifySensitiveAPI({
      level: active.challenge.level,
      operationType: active.challenge.operationType,
      method,
      credential,
      challengeId,
    })
    if (typeof issued?.ticket !== 'string' || issued.ticket === '') {
      throw new Error('missing sensitive ticket')
    }
    resolveMobileStepUp(active.id, { ticket: issued.ticket, expiresAt: issued.expiresAt })
    state.value = null
    leave()
  } catch {
    // 验证码错 / challenge 失效：停在验证步可重试（40119 → 重新发起操作获得新 challenge）
    errorMessage.value = '验证失败，请检查验证码后重试'
    busy.value = false
  }
}

function leave(): void {
  if (window.history.length > 1) {
    router.back()
    return
  }
  void router.replace({ name: 'home' })
}

function cancel(): void {
  if (busy.value) return
  busy.value = true
  if (state.value !== null) {
    resolveMobileStepUp(state.value.id, false)
    state.value = null
  }
  leave()
}
</script>

<template>
  <main class="step-up" data-testid="step-up-page">
    <section class="panel">
      <p class="eyebrow">Walnut · 敏感操作</p>
      <h1 class="title">二次验证</h1>

      <template v-if="state === null">
        <p class="hint" data-testid="step-up-empty">
          验证请求已结束或已过期，请返回上一页重新操作。
        </p>
        <div class="actions">
          <button type="button" class="secondary" @click="leave">返回</button>
        </div>
      </template>

      <template v-else>
        <p class="message">{{ MOBILE_STEP_UP_FALLBACK_MESSAGE }}</p>
        <dl class="meta">
          <div class="row">
            <dt>操作类型</dt>
            <dd>{{ operationLabel }}</dd>
          </div>
          <div class="row">
            <dt>安全等级</dt>
            <dd>{{ levelLabel }}</dd>
          </div>
        </dl>

        <p v-if="challengeMissing" class="error" data-testid="step-up-expired">
          验证请求已失效，请返回上一页重新操作。
        </p>

        <template v-else>
          <div class="methods">
            <button
              v-for="method in methods"
              :key="method"
              type="button"
              class="method"
              :class="{ 'method--active': selectedMethod === method }"
              :data-testid="`step-up-method-${method}`"
              @click="selectMethod(method)"
            >
              {{ METHOD_LABELS[method] }}
            </button>
          </div>

          <div v-if="selectedMethod !== null" class="field">
            <input
              v-model="code"
              class="code-input"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              :placeholder="
                selectedMethod === 'mfa' ? '请输入 MFA 验证码 / 备用码' : '请输入验证码'
              "
              data-testid="step-up-code"
            />
            <button
              v-if="selectedMethod !== 'mfa'"
              type="button"
              class="send"
              :disabled="sending || busy"
              data-testid="step-up-send"
              @click="sendCode"
            >
              {{ sent ? '重新发送验证码' : '发送验证码' }}
            </button>
            <p v-if="sent" class="hint">验证码已发送，请查收后输入。</p>
          </div>

          <p v-if="errorMessage !== ''" class="error" data-testid="step-up-error">
            {{ errorMessage }}
          </p>

          <div class="actions">
            <button
              type="button"
              class="primary"
              :disabled="busy || sending || selectedMethod === null || code.trim() === ''"
              data-testid="step-up-submit"
              @click="submit"
            >
              {{ busy ? '验证中…' : '验证并继续' }}
            </button>
            <button
              type="button"
              class="secondary"
              :disabled="busy"
              data-testid="step-up-cancel"
              @click="cancel"
            >
              暂不继续
            </button>
          </div>
        </template>
      </template>
    </section>
  </main>
</template>

<style scoped>
.step-up {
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

.meta {
  margin: 0 0 14px;
  padding: 10px 14px;
  border-radius: 12px;
  background: rgba(15, 23, 42, 0.65);
}

.row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 0;
  font-size: 13px;
}

.row dt {
  color: #94a3b8;
}

.row dd {
  margin: 0;
  color: #e2e8f0;
  text-align: right;
  word-break: break-word;
}

.methods {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0 0 12px;
}

.method {
  padding: 8px 14px;
  border: 1px solid #475569;
  border-radius: 999px;
  background: transparent;
  color: #e2e8f0;
  font-size: 13px;
  cursor: pointer;
}

.method--active {
  border-color: #0ea5e9;
  color: #7dd3fc;
  background: rgba(14, 165, 233, 0.16);
}

.field {
  display: grid;
  gap: 9px;
  margin-bottom: 12px;
}

.code-input {
  width: 100%;
  box-sizing: border-box;
  padding: 11px 12px;
  border: 1px solid #475569;
  border-radius: 10px;
  background: rgba(15, 23, 42, 0.75);
  color: #f1f5f9;
  font-size: 14px;
}

.send {
  padding: 10px 12px;
  border: 1px solid #475569;
  border-radius: 10px;
  background: #334155;
  color: #e2e8f0;
  font-size: 13px;
  cursor: pointer;
}

.send:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.error {
  margin: 0 0 12px;
  color: #f87171;
  font-size: 12px;
  line-height: 1.6;
}

.hint {
  margin: 0 0 18px;
  font-size: 12px;
  line-height: 1.7;
  color: #94a3b8;
}

.actions {
  display: grid;
  gap: 10px;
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
</style>
