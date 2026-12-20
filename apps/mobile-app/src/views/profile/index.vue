<script setup lang="ts">
import type { MobileProfileFieldErrors, MobileProfileForm } from '@/api/profile'
import { USER_AGE_MAX, USER_AGE_MIN } from '@walnut/contract'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { profileApi, sessionApi, sessionStore } from '@/api'
import { describeMobileProfileError, profileToForm, validateMobileProfileForm } from '@/api/profile'
import { appLock } from '@/app-lock'
import {
  APP_LOCK_GRACE_TEXT,
  describeAvailability,
  describeEnableFailure,
} from '@/app-lock/messages'
import { canEnableLock } from '@/app-lock/state'
import { isSignKeyRecoveryRequired } from '@/crypto/sign-recovery'

/**
 * 个人资料（app / admin 双域自助）：读取 / 更新 `nickName / description / age / avatar`。
 *
 * 与登录页 / 首页同口径：不按 realm 隐藏入口（服务端按当前 userId 自助）；保存前按
 * contract 常量做本地校验，服务端 40099 仍作为最后兜底。会话被清（40102/40121/…）
 * 时回登录页。
 */

const router = useRouter()

const userName = ref(sessionApi.getSession()?.userName ?? '')
const form = ref<MobileProfileForm>({ nickName: '', bio: '', age: '', avatar: '' })
const fieldErrors = ref<MobileProfileFieldErrors>({})
const loaded = ref(false)
const dirty = ref(false)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const info = ref('')
const avatarBroken = ref(false)
/** R2-B：资料请求因「本机签名密钥需重置」失败 → 给出明确恢复入口（不显示泛化错误）。 */
const recoveryRequired = ref(false)

/** 指纹解锁（L1 本机门禁）设置：开关 / 立即锁定 / 状态说明。 */
const lockState = computed(() => appLock.state)
const lockBusy = computed(
  () => lockState.value.phase === 'enabling' || lockState.value.phase === 'disabling',
)
const lockEnabled = computed(() => lockState.value.enabled)
const lockCanEnable = computed(() => canEnableLock(lockState.value))
const lockBadge = computed(() =>
  lockEnabled.value
    ? '已开启'
    : lockBusy.value
      ? '处理中'
      : lockCanEnable.value
        ? '可开启'
        : '不可用',
)
const lockMessage = ref('')
const lockInfo = ref('')
const lockHint = computed(() => {
  if (lockState.value.enabled) {
    return `已开启：冷启动或离开 App 超过 ${APP_LOCK_GRACE_TEXT}后，需要指纹解锁才能查看会话。`
  }
  if (lockCanEnable.value) {
    return '开启后，每次冷启动或后台超时都会调用系统指纹验证；指纹模板不会离开系统安全区域。'
  }
  return describeAvailability(lockState.value.status)
})
/** 已支持强生物识别，但未录入指纹 / 未设安全锁屏：可跳系统设置。 */
const lockCanOpenSettings = computed(() => {
  const status = lockState.value.status
  return (
    lockState.value.initialized && status.supported && (!status.enrolled || !status.deviceSecure)
  )
})

const avatarPreview = computed(() => {
  const value = form.value.avatar.trim()
  return /^(?:https?:\/\/\S+|\/(?!\/)\S*)$/i.test(value) ? value : ''
})

const initial = computed(() => {
  const name = form.value.nickName.trim() || userName.value
  return name ? name.slice(0, 1).toUpperCase() : 'W'
})

const canSave = computed(() => loaded.value && dirty.value && !loading.value && !saving.value)
const agePlaceholder = `可选 ${USER_AGE_MIN}-${USER_AGE_MAX}`

function toLogin(): void {
  void router.replace({ name: 'login' })
}

function backHome(): void {
  void router.push({ name: 'home' })
}

function openSignRecovery(): void {
  void router.push({ name: 'sign-recovery' })
}

function handleInput(field: keyof MobileProfileForm): void {
  dirty.value = true
  info.value = ''
  const next = { ...fieldErrors.value }
  delete next[field]
  fieldErrors.value = next
  if (field === 'avatar') avatarBroken.value = false
}

async function loadProfile(): Promise<void> {
  if (loading.value) return

  loading.value = true
  error.value = ''
  recoveryRequired.value = false
  try {
    const profile = await profileApi.getProfile()
    form.value = profileToForm(profile)
    userName.value = sessionStore.getSession()?.userName ?? userName.value
    loaded.value = true
    dirty.value = false
    fieldErrors.value = {}
    avatarBroken.value = false
  } catch (reason) {
    if (sessionStore.getSession() === null) {
      toLogin()
      return
    }
    loaded.value = false
    recoveryRequired.value = isSignKeyRecoveryRequired(reason)
    error.value = recoveryRequired.value
      ? '本机设备签名密钥已丢失，需要先完成安全重置。'
      : describeMobileProfileError(reason)
  } finally {
    loading.value = false
  }
}

async function saveProfile(): Promise<void> {
  if (!loaded.value || saving.value) return

  error.value = ''
  info.value = ''
  recoveryRequired.value = false

  const built = validateMobileProfileForm(form.value)
  if (!built.ok) {
    fieldErrors.value = built.errors
    error.value = '请先修正表单中的错误'
    return
  }

  fieldErrors.value = {}
  saving.value = true
  try {
    const updated = await profileApi.updateProfile(built.payload)
    if (updated !== null && typeof updated === 'object') {
      form.value = profileToForm(updated)
    }
    dirty.value = false
    loaded.value = true
    avatarBroken.value = false
    info.value = '个人资料已更新'
  } catch (reason) {
    if (sessionStore.getSession() === null) {
      toLogin()
      return
    }
    recoveryRequired.value = isSignKeyRecoveryRequired(reason)
    error.value = recoveryRequired.value
      ? '本机设备签名密钥已丢失，需要先完成安全重置。'
      : describeMobileProfileError(reason)
  } finally {
    saving.value = false
  }
}

async function enableBiometricLock(): Promise<void> {
  if (lockBusy.value) return
  lockMessage.value = ''
  lockInfo.value = ''
  const outcome = await appLock.enableLock()
  if (!outcome.ok) {
    lockMessage.value = describeEnableFailure(outcome.reason)
    return
  }
  lockInfo.value = '指纹解锁已开启'
}

async function disableBiometricLock(): Promise<void> {
  if (lockBusy.value) return
  lockMessage.value = ''
  lockInfo.value = ''
  const outcome = await appLock.disableLock()
  if (!outcome.ok) {
    lockMessage.value = '关闭指纹解锁失败，请重试'
    return
  }
  lockInfo.value = '指纹解锁已关闭'
}

async function lockNow(): Promise<void> {
  lockMessage.value = ''
  lockInfo.value = ''
  await appLock.lockNow()
}

async function openBiometricSettings(): Promise<void> {
  lockMessage.value = ''
  lockInfo.value = ''
  const outcome = await appLock.openEnrollmentSettings()
  if (!outcome.ok) {
    lockMessage.value = describeEnableFailure(outcome.reason)
    return
  }
  if (outcome.opened === false) {
    lockMessage.value = '无法打开系统设置，请手动前往「系统设置 → 安全 → 指纹」录入。'
  }
}

onMounted(() => {
  void loadProfile()
  void appLock.refreshStatus()
})
</script>

<template>
  <main class="profile" data-testid="profile-screen">
    <header class="hero">
      <button type="button" class="back" aria-label="返回首页" @click="backHome">‹ 返回</button>
      <div class="avatar-wrap">
        <img
          v-if="avatarPreview && !avatarBroken"
          class="avatar"
          :src="avatarPreview"
          alt="头像预览"
          data-testid="avatar-preview"
          @error="avatarBroken = true"
        />
        <span v-else class="avatar avatar-fallback" data-testid="avatar-fallback">
          {{ initial }}
        </span>
      </div>
      <h1 class="title">个人资料</h1>
      <p class="subtitle">{{ userName ? `@${userName}` : '账号自助资料' }}</p>
    </header>

    <section class="card">
      <p v-if="loading" class="hint" data-testid="profile-loading">正在加载个人资料…</p>
      <p v-else-if="!loaded" class="hint" data-testid="profile-not-loaded">
        资料尚未加载成功，请点击「重新加载」后再保存。
      </p>

      <template v-else>
        <label class="field">
          <span>昵称</span>
          <input
            v-model="form.nickName"
            type="text"
            placeholder="请输入昵称"
            autocomplete="nickname"
            :disabled="saving"
            data-testid="profile-nickname"
            @input="handleInput('nickName')"
          />
          <small v-if="fieldErrors.nickName" class="field-error">{{ fieldErrors.nickName }}</small>
        </label>

        <label class="field">
          <span>个人简介</span>
          <textarea
            v-model="form.bio"
            rows="3"
            placeholder="介绍一下自己（可选）"
            :disabled="saving"
            data-testid="profile-bio"
            @input="handleInput('bio')"
          />
          <small v-if="fieldErrors.bio" class="field-error">{{ fieldErrors.bio }}</small>
        </label>

        <label class="field">
          <span>年龄</span>
          <input
            v-model="form.age"
            type="text"
            inputmode="numeric"
            :placeholder="agePlaceholder"
            :disabled="saving"
            data-testid="profile-age"
            @input="handleInput('age')"
          />
          <small v-if="fieldErrors.age" class="field-error">{{ fieldErrors.age }}</small>
        </label>

        <label class="field">
          <span>头像地址</span>
          <input
            v-model="form.avatar"
            type="url"
            placeholder="https://… 或 /uploads/avatar.png（可选）"
            autocomplete="url"
            :disabled="saving"
            data-testid="profile-avatar"
            @input="handleInput('avatar')"
          />
          <small v-if="fieldErrors.avatar" class="field-error">{{ fieldErrors.avatar }}</small>
          <small v-else-if="avatarPreview && avatarBroken" class="field-error">
            头像预览加载失败，请检查地址是否可访问。
          </small>
        </label>
      </template>

      <p v-if="error" class="error" role="alert" data-testid="profile-error">{{ error }}</p>
      <button
        v-if="recoveryRequired"
        type="button"
        class="secondary"
        data-testid="profile-sign-recovery-entry"
        @click="openSignRecovery"
      >
        安全重置本设备密钥
      </button>
      <p v-if="info" class="info" data-testid="profile-info">{{ info }}</p>

      <div class="actions">
        <button
          v-if="!loaded && !loading"
          type="button"
          class="secondary"
          :disabled="loading"
          data-testid="profile-retry"
          @click="loadProfile"
        >
          重新加载
        </button>
        <button
          type="button"
          class="primary"
          :disabled="!canSave"
          data-testid="profile-save"
          @click="saveProfile"
        >
          {{ saving ? '保存中…' : '保存资料' }}
        </button>
      </div>
    </section>

    <section class="card security" data-testid="app-lock-card">
      <div class="security-head">
        <div>
          <h2 class="security-title">指纹解锁</h2>
          <p class="hint">本机应用锁（Android）</p>
        </div>
        <span class="badge" :class="{ on: lockEnabled }" data-testid="app-lock-state">
          {{ lockBadge }}
        </span>
      </div>

      <p class="hint" data-testid="app-lock-hint">{{ lockHint }}</p>

      <p v-if="lockMessage" class="error" role="alert" data-testid="app-lock-message">
        {{ lockMessage }}
      </p>
      <p v-if="lockInfo" class="info" data-testid="app-lock-info">{{ lockInfo }}</p>

      <div class="actions">
        <button
          v-if="lockEnabled"
          type="button"
          class="secondary"
          :disabled="lockBusy"
          data-testid="app-lock-lock-now"
          @click="lockNow"
        >
          立即锁定
        </button>
        <button
          v-if="lockEnabled"
          type="button"
          class="secondary"
          :disabled="lockBusy"
          data-testid="app-lock-disable"
          @click="disableBiometricLock"
        >
          {{ lockBusy ? '处理中…' : '关闭指纹解锁' }}
        </button>
        <button
          v-else-if="lockCanEnable"
          type="button"
          class="primary"
          :disabled="lockBusy"
          data-testid="app-lock-enable"
          @click="enableBiometricLock"
        >
          {{ lockBusy ? '等待系统验证…' : '开启指纹解锁' }}
        </button>
        <button
          v-else-if="lockCanOpenSettings"
          type="button"
          class="secondary"
          data-testid="app-lock-open-settings"
          @click="openBiometricSettings"
        >
          去系统设置录入指纹
        </button>
      </div>

      <p class="security-note">
        指纹解锁只保护「进入 App」这一步（本机 UX 门禁），不替代服务端认证； AT/RT/sessionKey
        仍在原安全存储中，不绑定生物识别。请妥善保留验证码 / 密码登录方式。
      </p>
    </section>

    <section class="card security" data-testid="sign-key-card">
      <div class="security-head">
        <div>
          <h2 class="security-title">设备签名密钥</h2>
          <p class="hint">请求签名与设备身份</p>
        </div>
      </div>

      <p class="hint">
        本机密钥丢失或损坏时（清理数据 / 换机 /
        密钥损坏），服务端仍登记着旧公钥：换钥必须证明持有旧私钥。
        请通过 MFA 验证码或退出后重新登录完成安全重置；重置不会修改密码、不会撤销其它设备。
      </p>

      <div class="actions">
        <button
          type="button"
          class="secondary"
          data-testid="sign-key-recovery-entry"
          @click="openSignRecovery"
        >
          安全重置本设备密钥
        </button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.profile {
  display: flex;
  flex-direction: column;
  gap: 20px;
  max-width: 440px;
  min-height: 100vh;
  margin: 0 auto;
  padding: 24px 20px calc(24px + env(safe-area-inset-bottom));
}

.hero {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 24px 16px 20px;
  border: 1px solid #334155;
  border-radius: 20px;
  background: linear-gradient(160deg, #172554 0%, #1e293b 70%);
}

.back {
  position: absolute;
  top: 14px;
  left: 14px;
  padding: 6px 10px;
  border: 0;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.55);
  color: #cbd5e1;
  font-size: 13px;
  cursor: pointer;
}

.avatar-wrap {
  margin-top: 20px;
}

.avatar {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 76px;
  height: 76px;
  border-radius: 50%;
  object-fit: cover;
}

.avatar-fallback {
  border: 1px solid #38bdf8;
  background: #0f172a;
  color: #7dd3fc;
  font-size: 30px;
  font-weight: 700;
}

.title {
  margin: 6px 0 0;
  font-size: 26px;
  font-weight: 700;
}

.subtitle {
  margin: 0;
  font-size: 13px;
  color: #94a3b8;
}

.card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 20px;
  border: 1px solid #334155;
  border-radius: 18px;
  background: #1e293b;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  color: #cbd5e1;
}

.field input,
.field textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 11px 12px;
  border: 1px solid #334155;
  border-radius: 10px;
  background: #0f172a;
  color: #f8fafc;
  font-size: 15px;
  font-family: inherit;
  outline: none;
  resize: vertical;
}

.field input:focus,
.field textarea:focus {
  border-color: #38bdf8;
}

.field input:disabled,
.field textarea:disabled {
  opacity: 0.55;
}

.field-error {
  color: #fca5a5;
  font-size: 12px;
}

.hint {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: #94a3b8;
}

.actions {
  display: grid;
  gap: 10px;
  margin-top: 4px;
}

.primary,
.secondary {
  padding: 12px;
  border: 0;
  border-radius: 10px;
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
  opacity: 0.45;
}

.error,
.info {
  margin: 0;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.5;
}

.error {
  background: #431418;
  color: #fca5a5;
}

.info {
  background: #0c2a38;
  color: #7dd3fc;
}

.security-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.security-title {
  margin: 0 0 2px;
  font-size: 17px;
  font-weight: 700;
}

.security-head .hint {
  font-size: 12px;
  color: #64748b;
}

.badge {
  flex: none;
  padding: 4px 9px;
  border: 1px solid #475569;
  border-radius: 999px;
  background: #0f172a;
  color: #94a3b8;
  font-size: 11px;
  white-space: nowrap;
}

.badge.on {
  border-color: #38bdf8;
  background: #0c2a38;
  color: #7dd3fc;
}

.security-note {
  margin: 0;
  font-size: 11px;
  line-height: 1.65;
  color: #64748b;
}
</style>
