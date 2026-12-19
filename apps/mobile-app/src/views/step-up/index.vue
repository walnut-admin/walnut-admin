<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  MOBILE_STEP_UP_FALLBACK_MESSAGE,
  readMobileStepUpState,
  resolveMobileStepUp,
} from '@/http/business/flows'

/**
 * 40119（敏感操作 step-up）可操作指引页（mobile-app）。
 *
 * 与登录 MFA（40114/40115）是不同流程：40119 的挑战描述符来自响应 `meta`（level /
 * operationType / availableMethods），由 `StepUpPort` push 进入本页。native 没有 Web 的
 * VerifyAuth 凭据弹窗，本页只提供两个明确选择：
 * - 「我已验证，继续」→ 结清 true → runtime 用 stepUp 预算重放原请求**一次**（仍 40119 则不再弹）；
 * - 「暂不继续」/ 返回 → 结清 false → 不重放，错误由调用页面 inline 呈现；
 * - 页面卸载未选择 → 自动按 false 结清，避免请求悬挂 / 静默成功。
 */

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

const METHOD_LABELS: Readonly<Record<string, string>> = {
  password: '账号密码',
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
const busy = ref(false)

const operationLabel = computed(() => {
  const operationType = state.value?.challenge.operationType
  return operationType === undefined ? '' : (OPERATION_LABELS[operationType] ?? operationType)
})

const levelLabel = computed(() => {
  const level = state.value?.challenge.level
  return level === undefined ? '' : (LEVEL_LABELS[level] ?? level)
})

const methodsLabel = computed(() => {
  const methods = state.value?.challenge.availableMethods ?? []
  if (methods.length === 0) return '按服务端提示完成验证'
  return methods.map((method) => METHOD_LABELS[method] ?? method).join(' / ')
})

const preferredLabel = computed(() => {
  const preferred = state.value?.challenge.preferredMethod
  return preferred === undefined ? '' : (METHOD_LABELS[preferred] ?? preferred)
})

onBeforeUnmount(() => {
  // 未点按钮直接返回 / 被路由替换：按取消结清，绝不让 StepUpPort 悬空。
  if (state.value !== null) resolveMobileStepUp(state.value.id, false)
})

function leave(): void {
  if (window.history.length > 1) {
    router.back()
    return
  }
  void router.replace({ name: 'home' })
}

function finish(ok: boolean): void {
  if (busy.value) return
  busy.value = true
  if (state.value !== null) {
    resolveMobileStepUp(state.value.id, ok)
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
          <div class="row">
            <dt>可用方式</dt>
            <dd>{{ methodsLabel }}</dd>
          </div>
          <div v-if="preferredLabel !== ''" class="row">
            <dt>推荐方式</dt>
            <dd>{{ preferredLabel }}</dd>
          </div>
        </dl>
        <p class="hint">
          请按服务端提示完成敏感操作验证（与登录 MFA / 40115
          是不同流程，不能共用验证码）。完成后点击「我已验证，继续」，本次操作只会重试一次；若仍未通过，将直接提示失败而不会再次弹窗。
        </p>
        <div class="actions">
          <button
            type="button"
            class="primary"
            :disabled="busy"
            data-testid="step-up-confirm"
            @click="finish(true)"
          >
            我已验证，继续
          </button>
          <button
            type="button"
            class="secondary"
            :disabled="busy"
            data-testid="step-up-cancel"
            @click="finish(false)"
          >
            暂不继续
          </button>
        </div>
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
