<script setup lang="ts">
import type { LocaleType } from '@walnut/contract'
import type { WdInputEvent, WdSwitchEvent } from '@/types/wot-events'
import {
  Locale,
  SystemEndpointRoutes,
  USER_AGE_MAX,
  USER_AGE_MIN,
  WalnutAdminConstAppResponseCode,
} from '@walnut/contract'
import { definePageJson } from 'weapp-vite/json'
import { computed, onShow, ref } from 'wevu'
import { isOpaqueLoginEnabled, loadAuthCapabilitiesCached } from '@/api/auth-capabilities'
import { decodeAccessTokenPayload, getAuthSession } from '@/api/auth-token'
import {
  buildMiniAppProfileUpdate,
  canSaveMiniAppProfile,
  getProfileAPI,
  updateProfileAPI,
} from '@/api/profile'
import { isMiniAppSignRecoveryRequired } from '@/api/sign-recovery'
import { TAB_PAGE_SHELL_CLASS } from '@/app-page-registry'
import PageShell from '@/components/PageShell/index.vue'
import { keepAliveKey } from '@/composables/keep-alive'
import { useKeepAliveValue } from '@/composables/useKeepAlive'
import { t, useI18n } from '@/i18n'
import { applyTabBarTexts, usePageTitle } from '@/i18n/app-chrome'
import { useTheme } from '@/i18n/theme'
import { syncCustomTabBar } from '@/navigation/navigation'
import { guardProtectedPageOnShow } from '@/pages/login/guard'
import { readWotInputValue, readWotSwitchValue } from '@/utils/wot-event'
import { performProfileSignout } from './signout-flow'

definePageJson({
  // 静态标题只是冷启动占位；运行期由 usePageTitle 按当前语言覆盖。
  navigationBarTitleText: '我的',
  usingComponents: {
    'page-shell': '/components/PageShell/index',
  },
})

// 构建信息全部来自构建期注入：contract 常量在编译期被内联，env 来自 .env / 环境变量。
const apiBaseURL = import.meta.env.VITE_MINIAPP_API_BASE_URL
const buildMode = import.meta.env.MODE
const isProd = import.meta.env.PROD
const localeMessageRoute = SystemEndpointRoutes.LOCALE_MESSAGE
const locales = `${Locale.zh_CN} / ${Locale.en_US}`
const successCode = WalnutAdminConstAppResponseCode.SUCCESS

const { locale, setLocale } = useI18n()
const { themeClass, isDark, setTheme } = useTheme()
const shellClass = computed(() =>
  [themeClass.value, TAB_PAGE_SHELL_CLASS].filter(Boolean).join(' '),
)

// 导航栏标题（tabBar 同 key）跟着语言包走；返回值本页不展示，只做导航栏同步。
usePageTitle('miniapp.tab.profile', '我的')

// 页面级登录守卫：tab 切换不触发 App.onShow，本页每次显示都要复检 token（见 guard.ts）。
const passwordEntryVisible = ref(false)

const profileLoading = ref(false)
const profileSaving = ref(false)
/** 至少成功加载过一次服务端资料：false 时禁止编辑 / 保存，避免空白表单覆盖后端数据。 */
const profileLoaded = ref(false)
/** 用户是否改动过表单（无改动不提交，保存成功后重置）。 */
const profileDirty = ref(false)
const profileError = ref('')
const profileNotice = ref('')
/** R2-B：资料请求因「本机签名密钥需重置」失败 → 给出明确恢复入口（不显示泛化错误）。 */
const profileRecoveryRequired = ref(false)
const profileForm = ref({
  nickName: '',
  bio: '',
  age: '',
})
/** 表单编辑代数：在途 loadProfile 响应返回时若代数变了，不能用旧响应覆盖当前草稿。 */
let profileRevision = 0

const canSave = computed(() =>
  canSaveMiniAppProfile({
    loaded: profileLoaded.value,
    dirty: profileDirty.value,
    loading: profileLoading.value,
    saving: profileSaving.value,
  }),
)

async function loadProfile(): Promise<void> {
  if (profileLoading.value) return
  // 有未保存改动时不做后台重载：onShow 回来不能覆盖用户刚编辑的草稿。
  if (profileDirty.value) return
  const revisionAtStart = profileRevision
  profileLoading.value = true
  profileError.value = ''
  profileRecoveryRequired.value = false
  try {
    const profile = await getProfileAPI()
    // 请求期间用户改过表单：保留本地草稿，不让在途响应覆盖；等保存 / 下次重载。
    if (profileDirty.value || profileRevision !== revisionAtStart) return
    profileForm.value = {
      nickName: typeof profile?.nickName === 'string' ? profile.nickName : '',
      bio: typeof profile?.description === 'string' ? profile.description : '',
      age: typeof profile?.age === 'number' ? String(profile.age) : '',
    }
    profileLoaded.value = true
    profileDirty.value = false
  } catch (reason) {
    // 初次加载失败保持 profileLoaded=false：禁用编辑 / 保存并展示「重新加载」，
    // 防止空白表单 PUT 覆盖服务端资料；已成功加载过时保留现有表单内容。
    profileRecoveryRequired.value = isMiniAppSignRecoveryRequired(reason)
    profileError.value = profileRecoveryRequired.value
      ? '本机设备签名密钥已丢失，需要先完成安全重置。'
      : t('miniapp.profile.loadFailed', '加载个人资料失败，请稍后重试。')
  } finally {
    profileLoading.value = false
  }
}

function markDirty(): void {
  profileRevision += 1
  profileDirty.value = true
  profileNotice.value = ''
}

function handleNickNameInput(event: WdInputEvent): void {
  profileForm.value.nickName = readWotInputValue(event)
  markDirty()
}

function handleBioInput(event: WdInputEvent): void {
  profileForm.value.bio = readWotInputValue(event)
  markDirty()
}

function handleAgeInput(event: WdInputEvent): void {
  profileForm.value.age = readWotInputValue(event)
  markDirty()
}

async function onSaveProfile(): Promise<void> {
  if (!canSave.value) return
  profileError.value = ''
  profileNotice.value = ''
  profileRecoveryRequired.value = false

  const built = buildMiniAppProfileUpdate(profileForm.value)
  if (!built.ok) {
    profileError.value = t(
      'miniapp.profile.ageInvalid',
      `年龄需为 ${USER_AGE_MIN}-${USER_AGE_MAX} 的整数，可留空。`,
    )
    return
  }

  profileSaving.value = true
  try {
    await updateProfileAPI(built.payload)
    profileDirty.value = false
    profileNotice.value = t('miniapp.profile.saveSuccess', '个人资料已更新')
    await loadProfile()
  } catch (reason) {
    profileRecoveryRequired.value = isMiniAppSignRecoveryRequired(reason)
    profileError.value = profileRecoveryRequired.value
      ? '本机设备签名密钥已丢失，需要先完成安全重置。'
      : t('miniapp.profile.saveFailed', '保存个人资料失败，请稍后重试。')
  } finally {
    profileSaving.value = false
  }
}

onShow(() => {
  guardProtectedPageOnShow()
  // custom-tab-bar 每个 tab 页各一个实例：用当前路由同步选中态（方案 C）。
  syncCustomTabBar()
  void loadAuthCapabilitiesCached().then((caps) => {
    passwordEntryVisible.value = isOpaqueLoginEnabled(caps)
  })
  // loadProfile 自带 dirty / 在途保护：有草稿时跳过，不让后台刷新覆盖编辑。
  void loadProfile()
})

// 会话快照也进 keep-alive：本页没有网络数据，缓存的是身份来源（token → userName），
// 页面重建时少读一次 storage；退出登录走 `clearKeepAlive()` 统一清。
const session = useKeepAliveValue(keepAliveKey('profile', 'auth-session'), getAuthSession).value
const tokenPayload = session ? decodeAccessTokenPayload(session.accessToken) : null
const displayName = computed(
  () => tokenPayload?.userName || session?.userName || t('app.base.none', '暂无'),
)
const isZh = computed(() => locale.value === Locale.zh_CN)
const themeLabel = computed(() => t('app.base.dark', '暗黑模式'))
const languageLabel = computed(() => t('app.base.language', '语言'))
const signoutLabel = computed(() => t('app.user.signout', '退出登录'))

async function switchLocale(next: LocaleType) {
  if (next === locale.value) return
  await setLocale(next)
  // tabBar 是全局 chrome：切换语言后立即覆盖（页面内容由 t() 响应式更新）。
  applyTabBarTexts()
}

function handleThemeChange(event: WdSwitchEvent) {
  const next = readWotSwitchValue(event)
  if (typeof next === 'boolean') setTheme(next ? 'dark' : 'light')
  else setTheme(isDark.value ? 'light' : 'dark')
  // 主题切换不会触发 onShow：custom-tab-bar 的根类 / 选中色要单独推一次。
  syncCustomTabBar()
}

function performSignout() {
  // 同步清态 / 回登录页由 signout-flow 保证：先 signout() 同步快照 AT/RT，再 clear + reLaunch。
  // 服务端撤 RT 仍在后台 best-effort 进行（失败不阻断本地登出）。
  void performProfileSignout()
}

function openPasswordPage() {
  wx.navigateTo({ url: '/pages/password/index' })
}

function openSignRecoveryPage() {
  wx.navigateTo({ url: '/pages/sign-recovery/index' })
}

function handleSignout() {
  wx.showModal({
    title: signoutLabel.value,
    content: t('app.user.signout.warning', '确认要退出登录吗？'),
    success: (res) => {
      if (res.confirm) void performSignout()
    },
  })
}
</script>

<template>
  <PageShell
    :class="shellClass"
    :title="t('sys.menu.account', '个人中心')"
    :subtitle="t('miniapp.profile.subtitle', '偏好设置与构建信息')"
  >
    <view class="flex flex-col gap-6">
      <view>
        <text class="section__title">{{ t('app.user.center.account', '账号') }}</text>
        <wd-cell-group border>
          <wd-cell :title="t('app.base.userName', '用户名')" :value="displayName" />
          <wd-cell
            v-if="passwordEntryVisible"
            :title="t('miniapp.password.title', '账号密码')"
            :value="t('miniapp.password.entry', '设置 / 修改')"
            is-link
            @click="openPasswordPage"
          />
          <wd-cell title="设备签名密钥" value="安全重置" is-link @click="openSignRecoveryPage" />
        </wd-cell-group>
      </view>

      <view>
        <text class="section__title">{{ t('miniapp.profile.edit.title', '个人资料') }}</text>
        <view class="pref-card">
          <view class="profile-field">
            <text class="pref-row__label">{{ t('app.base.nickName', '昵称') }}</text>
            <wd-input
              :model-value="profileForm.nickName"
              :placeholder="t('miniapp.profile.edit.nickNamePlaceholder', '请输入昵称')"
              :disabled="!profileLoaded || profileLoading || profileSaving"
              clearable
              @input="handleNickNameInput"
            />
          </view>
          <view class="profile-field">
            <text class="pref-row__label">{{ t('app.base.description', '个人简介') }}</text>
            <wd-input
              :model-value="profileForm.bio"
              :placeholder="t('miniapp.profile.edit.bioPlaceholder', '介绍一下自己（可选）')"
              :disabled="!profileLoaded || profileLoading || profileSaving"
              clearable
              @input="handleBioInput"
            />
          </view>
          <view class="profile-field">
            <text class="pref-row__label">{{ t('app.base.age', '年龄') }}</text>
            <wd-input
              :model-value="profileForm.age"
              type="number"
              :maxlength="3"
              :placeholder="
                t('miniapp.profile.edit.agePlaceholder', `可选 ${USER_AGE_MIN}-${USER_AGE_MAX}`)
              "
              :disabled="!profileLoaded || profileLoading || profileSaving"
              clearable
              @input="handleAgeInput"
            />
          </view>
          <text v-if="profileLoading" class="profile-hint">
            {{ t('comp.base.loading', '加载中…') }}
          </text>
          <text v-if="profileError" class="profile-error">{{ profileError }}</text>
          <wd-button
            v-if="profileRecoveryRequired"
            size="small"
            data-testid="profile-sign-recovery-entry"
            @click="openSignRecoveryPage"
          >
            安全重置本设备密钥
          </wd-button>
          <text v-if="profileNotice" class="profile-success">{{ profileNotice }}</text>
          <view class="profile-actions">
            <wd-button v-if="!profileLoaded && !profileLoading" size="small" @click="loadProfile">
              {{ t('miniapp.profile.retry', '重新加载') }}
            </wd-button>
            <wd-button
              type="primary"
              size="small"
              :loading="profileSaving"
              :disabled="!canSave"
              @click="onSaveProfile"
            >
              {{ t('miniapp.profile.edit.save', '保存资料') }}
            </wd-button>
          </view>
        </view>
      </view>

      <view>
        <text class="section__title">{{ t('app.user.center.preference', '偏好设置') }}</text>
        <view class="pref-card">
          <view class="pref-row">
            <text class="pref-row__label">{{ themeLabel }}</text>
            <wd-switch :model-value="isDark" @change="handleThemeChange" />
          </view>

          <view class="pref-row">
            <text class="pref-row__label">{{ languageLabel }}</text>
            <view class="pref-row__actions">
              <wd-button
                size="small"
                :type="isZh ? 'primary' : 'info'"
                :variant="isZh ? 'base' : 'plain'"
                @click="switchLocale(Locale.zh_CN)"
              >
                中文
              </wd-button>
              <wd-button
                size="small"
                :type="isZh ? 'info' : 'primary'"
                :variant="isZh ? 'plain' : 'base'"
                @click="switchLocale(Locale.en_US)"
              >
                English
              </wd-button>
            </view>
          </view>
        </view>
      </view>

      <view>
        <text class="section__title">
          {{ t('miniapp.profile.contract', '共享契约') }}（@walnut/contract）
        </text>
        <wd-cell-group border>
          <wd-cell
            :title="t('miniapp.profile.localeRoute', '语言包路由')"
            :value="localeMessageRoute"
          />
          <wd-cell :title="languageLabel" :value="locales" />
          <wd-cell
            :title="t('miniapp.profile.successCode', '成功响应码')"
            :value="`${successCode}`"
          />
        </wd-cell-group>
      </view>

      <view>
        <text class="section__title">{{ t('miniapp.profile.build', '构建环境') }}</text>
        <wd-cell-group border>
          <wd-cell :title="t('miniapp.profile.buildMode', '构建模式')" :value="buildMode" />
          <wd-cell
            :title="t('miniapp.profile.prodBuild', '生产包')"
            :value="isProd ? t('miniapp.profile.yes', '是') : t('miniapp.profile.no', '否')"
          />
          <wd-cell title="API base" layout="vertical" value-align="left">
            <text class="text-sm text-wot-text-secondary">{{ apiBaseURL }}</text>
          </wd-cell>
        </wd-cell-group>
      </view>

      <view class="note-card">
        <text class="note-card__title">{{ t('miniapp.profile.migration', '迁移说明') }}</text>
        <text class="note-card__line">
          已完成 weapp-vite 迁移（Batch 0-6）：Wot UI 2.5.1（实验兼容层）与 Tailwind 4
          已接入，旧框架依赖与构建链已退场。
        </text>
        <text class="note-card__line">
          主题偏好与语言偏好保存在本机（wx storage），启动时恢复；退出登录会清本地 token。
        </text>
        <view class="mt-4">
          <wd-tag type="success" variant="light">
            {{ t('miniapp.profile.migrated', '迁移完成') }}
          </wd-tag>
        </view>
      </view>

      <view class="signout">
        <wd-button type="danger" variant="plain" block @click="handleSignout">
          {{ signoutLabel }}
        </wd-button>
      </view>
    </view>
  </PageShell>
</template>

<style>
.section__title {
  display: block;
  margin-bottom: 16rpx;
  color: var(--app-text-muted);
  font-size: 26rpx;
}

.pref-card {
  padding: 8rpx 24rpx;
  border: 1rpx solid var(--app-border);
  border-radius: 16rpx;
  background-color: var(--app-surface);
}

.pref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 96rpx;
}

.pref-row + .pref-row {
  border-top: 1rpx solid var(--app-border);
}

.pref-row__label {
  color: var(--app-text);
  font-size: 28rpx;
}

.pref-row__actions {
  display: flex;
  gap: 12rpx;
}

.profile-field {
  display: flex;
  flex-direction: column;
  gap: 8rpx;
  padding: 20rpx 0;
}

.profile-field + .profile-field {
  border-top: 1rpx solid var(--app-border);
}

.profile-hint {
  display: block;
  color: var(--app-text-muted);
  font-size: 24rpx;
}

.profile-error {
  display: block;
  color: #dc2626;
  font-size: 24rpx;
}

.profile-success {
  display: block;
  color: #16a34a;
  font-size: 24rpx;
}

.profile-actions {
  padding-top: 16rpx;
}

.note-card {
  padding: 24rpx;
  border: 1rpx dashed var(--app-border);
  border-radius: 16rpx;
}

.note-card__title {
  display: block;
  margin-bottom: 12rpx;
  color: var(--app-text);
  font-size: 30rpx;
  font-weight: 600;
}

.note-card__line {
  display: block;
  margin-top: 8rpx;
  color: var(--app-text-muted);
  font-size: 26rpx;
  line-height: 1.6;
}

.signout {
  padding-top: 8rpx;
}
</style>
