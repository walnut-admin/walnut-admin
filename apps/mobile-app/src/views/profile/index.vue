<script setup lang="ts">
import type { MobileProfileFieldErrors, MobileProfileForm } from '@/api/profile'
import { USER_AGE_MAX, USER_AGE_MIN } from '@walnut/contract'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { profileApi, sessionApi, sessionStore } from '@/api'
import { describeMobileProfileError, profileToForm, validateMobileProfileForm } from '@/api/profile'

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
    error.value = describeMobileProfileError(reason)
  } finally {
    loading.value = false
  }
}

async function saveProfile(): Promise<void> {
  if (!loaded.value || saving.value) return

  error.value = ''
  info.value = ''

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
    error.value = describeMobileProfileError(reason)
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void loadProfile()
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
</style>
