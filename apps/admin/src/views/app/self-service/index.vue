<script lang="ts" setup>
import type { IOtpType, IWalnutAdminOpaquePasswordStatus } from '@walnut/contract'
import type { SelfServicePasswordValidationCode } from './self-service-password'
import type { AuthSessionItem } from '@/api/auth/session'
import type { ISessionRow } from '@/views/me/tabs/security/tab3/session-model'
import { LOGIN_MAX_LENGTH, LOGIN_MIN_LENGTH, OtpType, SystemPermissions } from '@walnut/contract'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  opaquePasswordStatusAPI,
  opaqueReauthOtpSendAPI,
  opaqueReauthOtpVerifyAPI,
} from '@/api/auth/opaque'
import { listSessionsAPI, revokeAllSessionsAPI, revokeSessionAPI } from '@/api/auth/session'
import { updateProfileAPI } from '@/api/system/user_me'
import { updatePreferenceBasicAPI, updateThemePreferenceAPI } from '@/api/system/user_preference'
import { useAppConfirm } from '@/hooks/component/useConfirm'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppI18n } from '@/locales/index'
import { useAppStoreLocale } from '@/store/modules/app/app-locale'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserPreference } from '@/store/modules/user/user-preference'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import {
  assertAdminNewPasswordAcceptable,
  resolveAdminPasswordErrorMessage,
} from '@/utils/auth/password'
import { isVisitorOnlyUser } from '@/utils/auth/visitor'
import {
  listSessionRows,
  runRevokeAllAction,
  runRevokeSessionAction,
} from '@/views/me/tabs/security/tab3/session-model'
import { useSelfServiceText } from './messages'
import { buildProfileUpdatePayload, createSelfServiceProfileForm } from './self-service'
import {
  resolveSelfServicePasswordMode,
  resolveSelfServicePasswordStatusKey,
  validateSelfServicePasswordForm,
} from './self-service-password'

/**
 * app realm 最小自助页（计划 §5.4）：账号信息 + 口令（统一 OPAQUE）+ 会话管理 + 偏好 + 退出；
 * 不调用任何 admin-only MFA / 设备 / 身份绑定 / 锁屏接口。
 */
defineOptions({
  name: 'AppSelfService',
})

const { t } = useSelfServiceText()
const { t: tGlobal } = useAppI18n()

const userStoreProfile = useAppStoreUserProfile()
const userStorePermission = useAppStoreUserPermission()
const userStorePreference = useAppStoreUserPreference()
const userStoreAuth = useAppStoreUserAuth()
const appStoreLocale = useAppStoreLocale()

const canUpdateProfile = computed(() =>
  userStorePermission.hasPermission(SystemPermissions.USER.UPDATE_PROFILE),
)

const profileForm = reactive(createSelfServiceProfileForm(userStoreProfile.profile))
watch(
  () => userStoreProfile.profile,
  (profile) => {
    Object.assign(profileForm, createSelfServiceProfileForm(profile))
  },
  { deep: true },
)

const profileSaving = ref(false)
const profileError = ref('')

const onSaveProfile = withErrorBoundary('AppSelfService.onSaveProfile', async () => {
  if (!canUpdateProfile.value || profileSaving.value) return

  profileSaving.value = true
  profileError.value = ''

  try {
    await updateProfileAPI(buildProfileUpdatePayload(profileForm))
    useAppMsgSuccess(t('profileSaved'))
    await userStoreProfile.getProfile()
  } catch {
    profileError.value = t('profileSaveFailed')
  } finally {
    profileSaving.value = false
  }
})

const passwordStatus = ref<IWalnutAdminOpaquePasswordStatus | null>(null)
const passwordStatusLoading = ref(false)
const passwordStatusError = ref('')
const passwordSubmitting = ref(false)
const passwordError = ref('')
const passwordNotice = ref('')
const passwordForm = reactive({
  currentPassword: '',
  newPassword: '',
  confirmPassword: '',
})
const reauthChannel = ref<IOtpType>(OtpType.EMAIL)
const reauthCode = ref('')
const reauthSending = ref(false)
const reauthCountdown = ref(0)
let reauthTimer: ReturnType<typeof setInterval> | null = null

const passwordMode = computed(() => resolveSelfServicePasswordMode(passwordStatus.value))
const passwordStatusKey = computed(() => resolveSelfServicePasswordStatusKey(passwordStatus.value))
const passwordStatusText = computed(() => {
  if (passwordStatusKey.value === 'usable') return t('passwordStatusUsable')
  if (passwordStatusKey.value === 'resetRequired') return t('passwordStatusResetRequired')
  return t('passwordStatusUnset')
})

function describePasswordValidation(code: SelfServicePasswordValidationCode): string {
  switch (code) {
    case 'currentRequired':
      return t('passwordCurrentRequired')
    case 'newRequired':
      return t('passwordNewRequired')
    case 'confirmRequired':
      return t('passwordConfirmRequired')
    case 'notMatch':
      return t('passwordNotMatch')
    case 'empty':
    case 'whitespace':
      return t('passwordEmpty')
    case 'tooShort':
      return t('passwordTooShort', { min: LOGIN_MIN_LENGTH })
    case 'tooLong':
      return t('passwordTooLong', { max: LOGIN_MAX_LENGTH })
    case 'matchesIdentifier':
      return t('passwordMatchesIdentifier')
  }
}

function describePasswordActionError(error: unknown): string {
  const resolved = resolveAdminPasswordErrorMessage(error)
  if (resolved) {
    return resolved.params ? tGlobal(resolved.key, resolved.params) : tGlobal(resolved.key)
  }

  if (error !== null && typeof error === 'object') {
    const msg = (error as { msg?: unknown }).msg ?? (error as { message?: unknown }).message
    if (typeof msg === 'string' && msg !== '') return msg
  }

  return t('passwordSaveFailed')
}

function stopReauthCountdown() {
  if (reauthTimer !== null) {
    clearInterval(reauthTimer)
    reauthTimer = null
  }
}

function startReauthCountdown() {
  stopReauthCountdown()
  reauthCountdown.value = 60
  reauthTimer = setInterval(() => {
    reauthCountdown.value -= 1
    if (reauthCountdown.value <= 0) {
      reauthCountdown.value = 0
      stopReauthCountdown()
    }
  }, 1000)
}

async function loadPasswordStatus() {
  if (passwordStatusLoading.value) return

  passwordStatusLoading.value = true
  passwordStatusError.value = ''

  try {
    passwordStatus.value = await opaquePasswordStatusAPI()
  } catch {
    passwordStatusError.value = t('passwordLoadFailed')
  } finally {
    passwordStatusLoading.value = false
  }
}

const onSendReauthCode = withErrorBoundary('AppSelfService.onSendReauthCode', async () => {
  if (reauthSending.value || reauthCountdown.value > 0) return

  passwordError.value = ''
  passwordNotice.value = ''
  reauthSending.value = true

  try {
    await opaqueReauthOtpSendAPI({ type: reauthChannel.value })
    passwordNotice.value = t('codeSent')
    startReauthCountdown()
  } catch (error) {
    passwordError.value = describePasswordActionError(error)
  } finally {
    reauthSending.value = false
  }
})

const onSubmitPassword = withErrorBoundary('AppSelfService.onSubmitPassword', async () => {
  if (passwordSubmitting.value || passwordStatus.value === null) return

  passwordError.value = ''
  passwordNotice.value = ''
  const identifier = userStoreProfile.getUserName ?? ''
  const mode = passwordMode.value

  if (mode === 'setup' && reauthCode.value.trim() === '') {
    passwordError.value = t('codeRequired')
    return
  }

  const validation = validateSelfServicePasswordForm({
    mode,
    currentPassword: passwordForm.currentPassword,
    newPassword: passwordForm.newPassword,
    confirmPassword: passwordForm.confirmPassword,
    identifier,
  })

  if (!validation.ok && validation.code !== null) {
    passwordError.value = describePasswordValidation(validation.code)
    return
  }

  passwordSubmitting.value = true

  try {
    if (mode === 'change') {
      await userStoreAuth.changePasswordWithOpaque(
        passwordForm.currentPassword,
        passwordForm.newPassword,
      )
      useAppMsgSuccess(t('passwordChanged'))
    } else {
      // 先做策略 + 泄露检查再消费 OTP：不合规 / 命中泄露时保留验证码可立即重试
      try {
        await assertAdminNewPasswordAcceptable(passwordForm.newPassword, identifier)
      } catch (error) {
        passwordError.value = describePasswordActionError(error)
        return
      }

      const ticket = await opaqueReauthOtpVerifyAPI({
        type: reauthChannel.value,
        verifyCode: reauthCode.value.trim(),
      })
      await userStoreAuth.registerPasswordWithOpaque(passwordForm.newPassword, ticket.reauthToken, {
        passwordChecked: true,
      })
      useAppMsgSuccess(t('passwordSet'))
    }

    passwordForm.currentPassword = ''
    passwordForm.newPassword = ''
    passwordForm.confirmPassword = ''
    reauthCode.value = ''
    // 服务端改密 / 设置成功后已撤销全部会话：本地清态并回登录页
    await userStoreAuth.Signout(false)
  } catch (error) {
    passwordError.value = describePasswordActionError(error)
  } finally {
    passwordSubmitting.value = false
  }
})

const sessions = ref<AuthSessionItem[]>([])
const sessionsLoading = ref(false)
const sessionsError = ref('')
const revokingSid = ref<string | null>(null)
const revokingAll = ref(false)
const keepCurrent = ref(true)

const readOnly = computed(() =>
  isVisitorOnlyUser(userStoreProfile.profile, userStorePermission.permissions),
)

const sessionRows = computed<ISessionRow[]>(() =>
  listSessionRows(sessions.value, { visitorOnly: readOnly.value }),
)

async function loadSessions() {
  if (sessionsLoading.value) return

  sessionsLoading.value = true
  sessionsError.value = ''

  try {
    const res = await listSessionsAPI()
    sessions.value = res.items ?? []
  } catch {
    sessionsError.value = t('sessionsLoadFailed')
  } finally {
    sessionsLoading.value = false
  }
}

const onRevokeSession = withErrorBoundary(
  'AppSelfService.onRevokeSession',
  async (row: ISessionRow) => {
    if (row.sid === null) return

    await runRevokeSessionAction({
      row: { sid: row.sid, current: row.current },
      visitorOnly: readOnly.value,
      confirm: async () => {
        const message = row.current ? t('signoutWarning') : t('confirmRevoke')
        const { confirmed } = await useAppConfirm(message, { maskClosable: false })
        return confirmed
      },
      revoke: async (sid) => {
        revokingSid.value = sid
        try {
          await revokeSessionAPI(sid)
        } finally {
          revokingSid.value = null
        }
      },
      onRevoked: async () => {
        if (row.current) {
          await userStoreAuth.Signout(false)
          return
        }
        useAppMsgSuccess()
        await loadSessions()
      },
    })
  },
)

const onRevokeAll = withErrorBoundary('AppSelfService.onRevokeAll', async () => {
  await runRevokeAllAction({
    sessionCount: sessions.value.length,
    visitorOnly: readOnly.value,
    keepCurrent: keepCurrent.value,
    confirm: async () => {
      const message = keepCurrent.value ? t('confirmRevokeOthers') : t('confirmRevokeAll')
      const { confirmed } = await useAppConfirm(message, { maskClosable: false })
      return confirmed
    },
    revokeAll: async (keep) => {
      revokingAll.value = true
      try {
        return await revokeAllSessionsAPI(keep)
      } finally {
        revokingAll.value = false
      }
    },
    onRevoked: async (result, meta) => {
      useAppMsgSuccess(t('revoked', { revoked: result.revoked }))
      if (!meta.keepCurrent) {
        await userStoreAuth.Signout(false)
        return
      }
      await loadSessions()
    },
  })
})

const langOptions = computed(() => appStoreLocale.getLangList as { label: string; value: string }[])

const preferencesSaving = ref(false)
const preferencesError = ref('')

const onSavePreferences = withErrorBoundary('AppSelfService.onSavePreferences', async () => {
  if (preferencesSaving.value) return

  preferencesSaving.value = true
  preferencesError.value = ''

  try {
    await updatePreferenceBasicAPI(userStorePreference.basic)
    await updateThemePreferenceAPI(userStorePreference.theme)
    useAppMsgSuccess(t('preferencesSaved'))
  } catch {
    preferencesError.value = t('preferencesSaveFailed')
  } finally {
    preferencesSaving.value = false
  }
})

const onSignout = withErrorBoundary('AppSelfService.onSignout', async () => {
  const { confirmed } = await useAppConfirm(t('signoutWarning'))
  if (confirmed) await userStoreAuth.Signout()
})

onMounted(() => {
  void loadSessions()
  void loadPasswordStatus()
  // 语言列表为公共只读接口；失败不影响自助页其余功能
  void appStoreLocale.onGetLangListPublic().catch(() => {})
})

onBeforeUnmount(stopReauthCountdown)
</script>

<template>
  <div class="p-4">
    <div class="mb-4 flex flex-col gap-1">
      <h2 class="m-0 text-lg font-semibold">{{ t('title') }}</h2>
      <n-text depth="3" class="text-sm">{{ t('description') }}</n-text>
    </div>

    <n-space vertical :size="16">
      <n-card :title="t('accountTitle')" size="small">
        <n-form label-placement="left" label-width="120" :disabled="profileSaving">
          <n-form-item :label="t('userName')">
            <n-input :value="userStoreProfile.getUserName || ''" readonly />
          </n-form-item>
          <n-form-item :label="t('nickName')">
            <n-input
              v-model:value="profileForm.nickName"
              :disabled="!canUpdateProfile || profileSaving"
            />
          </n-form-item>
          <n-form-item :label="t('bio')">
            <n-input
              v-model:value="profileForm.bio"
              type="textarea"
              :autosize="{ minRows: 2, maxRows: 4 }"
              :disabled="!canUpdateProfile || profileSaving"
            />
          </n-form-item>
        </n-form>

        <n-alert v-if="!canUpdateProfile" type="info" :show-icon="false" class="mb-2">
          {{ t('profileReadonly') }}
        </n-alert>
        <n-alert v-if="profileError" type="error" :show-icon="true" class="mb-2">
          {{ profileError }}
        </n-alert>

        <n-button
          v-if="canUpdateProfile"
          type="primary"
          :loading="profileSaving"
          @click="onSaveProfile"
        >
          {{ t('saveProfile') }}
        </n-button>
      </n-card>

      <n-card :title="t('securityTitle')" size="small">
        <div class="flex flex-col gap-3">
          <div class="flex items-center justify-between gap-2">
            <span class="text-sm font-medium">{{ t('passwordTitle') }}</span>
            <n-button size="small" :loading="passwordStatusLoading" @click="loadPasswordStatus">
              {{ t('refresh') }}
            </n-button>
          </div>

          <n-alert v-if="passwordStatusError" type="error">
            <div class="flex items-center justify-between gap-3">
              <span>{{ passwordStatusError }}</span>
              <n-button size="small" @click="loadPasswordStatus">{{ t('refresh') }}</n-button>
            </div>
          </n-alert>

          <div
            v-else-if="passwordStatusLoading && passwordStatus === null"
            class="flex justify-center py-6"
          >
            <n-spin size="large" />
          </div>

          <template v-else-if="passwordStatus">
            <n-alert :type="passwordStatusKey === 'usable' ? 'success' : 'info'" :show-icon="false">
              {{ passwordStatusText }}
            </n-alert>

            <n-text depth="3" class="text-sm">
              {{ passwordMode === 'change' ? t('passwordChangeHint') : t('passwordSetupHint') }}
            </n-text>

            <n-form label-placement="left" label-width="120" :disabled="passwordSubmitting">
              <n-form-item v-if="passwordMode === 'change'" :label="t('currentPassword')">
                <n-input
                  v-model:value="passwordForm.currentPassword"
                  type="password"
                  show-password-on="click"
                  autocomplete="current-password"
                />
              </n-form-item>

              <template v-else>
                <n-form-item :label="t('reauthChannel')">
                  <n-radio-group
                    v-model:value="reauthChannel"
                    :disabled="reauthSending || passwordSubmitting"
                  >
                    <n-radio-button :value="OtpType.EMAIL">
                      {{ t('emailAddress') }}
                    </n-radio-button>
                    <n-radio-button :value="OtpType.SMS">
                      {{ t('phoneNumber') }}
                    </n-radio-button>
                  </n-radio-group>
                </n-form-item>

                <n-form-item :label="t('codeLabel')">
                  <n-space :wrap="false" class="w-full">
                    <n-input
                      v-model:value="reauthCode"
                      class="flex-1"
                      autocomplete="one-time-code"
                    />
                    <n-button
                      :disabled="reauthSending || reauthCountdown > 0 || passwordSubmitting"
                      :loading="reauthSending"
                      @click="onSendReauthCode"
                    >
                      {{ reauthCountdown > 0 ? `${reauthCountdown}s` : t('sendCode') }}
                    </n-button>
                  </n-space>
                </n-form-item>
              </template>

              <n-form-item :label="t('newPassword')">
                <n-input
                  v-model:value="passwordForm.newPassword"
                  type="password"
                  show-password-on="click"
                  :minlength="LOGIN_MIN_LENGTH"
                  :maxlength="LOGIN_MAX_LENGTH"
                  autocomplete="new-password"
                />
              </n-form-item>

              <n-form-item :label="t('confirmPassword')">
                <n-input
                  v-model:value="passwordForm.confirmPassword"
                  type="password"
                  show-password-on="click"
                  :minlength="LOGIN_MIN_LENGTH"
                  :maxlength="LOGIN_MAX_LENGTH"
                  autocomplete="new-password"
                />
              </n-form-item>
            </n-form>

            <n-alert v-if="passwordNotice" type="success" :show-icon="false">
              {{ passwordNotice }}
            </n-alert>
            <n-alert v-if="passwordError" type="error" :show-icon="true">
              {{ passwordError }}
            </n-alert>

            <div>
              <n-button type="primary" :loading="passwordSubmitting" @click="onSubmitPassword">
                {{ passwordMode === 'change' ? t('changePasswordSubmit') : t('setPasswordSubmit') }}
              </n-button>
            </div>
          </template>
        </div>
      </n-card>

      <n-card :title="t('sessionsTitle')" size="small">
        <template #header-extra>
          <n-space align="center">
            <n-checkbox v-model:checked="keepCurrent" :disabled="readOnly || revokingAll">
              {{ t('keepCurrent') }}
            </n-checkbox>
            <n-button size="small" :loading="sessionsLoading || revokingAll" @click="loadSessions">
              {{ t('refresh') }}
            </n-button>
            <n-button
              v-if="!readOnly"
              size="small"
              type="error"
              :loading="revokingAll"
              :disabled="sessionsLoading || sessionRows.length === 0"
              @click="onRevokeAll"
            >
              {{ t('revokeAll') }}
            </n-button>
          </n-space>
        </template>

        <n-text depth="3" class="mb-3 block text-sm">{{ t('sessionsDescription') }}</n-text>

        <n-alert v-if="readOnly" type="info" class="mb-3">{{ t('readOnly') }}</n-alert>

        <div v-if="sessionsLoading" class="flex justify-center py-8">
          <n-spin size="large" />
        </div>

        <n-alert v-else-if="sessionsError" type="error">
          <div class="flex items-center justify-between gap-3">
            <span>{{ sessionsError }}</span>
            <n-button size="small" @click="loadSessions">{{ t('refresh') }}</n-button>
          </div>
        </n-alert>

        <n-empty v-else-if="sessionRows.length === 0" :description="t('empty')" class="py-8" />

        <n-list v-else bordered>
          <n-list-item v-for="row in sessionRows" :key="row.key">
            <template #suffix>
              <n-button
                v-if="!readOnly"
                size="small"
                type="error"
                :disabled="!row.canRevoke || revokingAll"
                :loading="revokingSid === row.sid"
                @click="onRevokeSession(row)"
              >
                {{ t('revoke') }}
              </n-button>
            </template>

            <n-thing>
              <template #header>
                <div class="flex items-center gap-2">
                  <span class="font-mono">{{ row.deviceName || row.deviceId }}</span>
                  <n-tag v-if="row.current" type="success" size="tiny">
                    {{ t('current') }}
                  </n-tag>
                </div>
              </template>
              <template #description>
                <div class="grid grid-cols-1 gap-1 text-sm text-gray-400 md:grid-cols-2">
                  <span v-if="row.deviceName">
                    {{ t('deviceId') }}: <span class="font-mono">{{ row.deviceId }}</span>
                  </span>
                  <span> {{ t('realmClient') }}: {{ row.realm }} · {{ row.clientType }} </span>
                  <span>{{ t('lastActiveAt') }}: {{ row.lastActiveAtText }}</span>
                  <span>{{ t('createdAt') }}: {{ row.createdAtText }}</span>
                  <span>{{ t('expiresAt') }}: {{ row.expiresAtText }}</span>
                  <span v-if="row.absoluteExpiresAtText !== '-'">
                    {{ t('absoluteExpiresAt') }}: {{ row.absoluteExpiresAtText }}
                  </span>
                </div>
              </template>
            </n-thing>
          </n-list-item>
        </n-list>
      </n-card>

      <n-card :title="t('preferencesTitle')" size="small">
        <n-form label-placement="left" label-width="120" :disabled="preferencesSaving">
          <n-form-item :label="t('language')">
            <n-select
              v-model:value="userStorePreference.basic.locale"
              class="w-56"
              :options="langOptions"
            />
          </n-form-item>
          <n-form-item :label="t('darkTheme')">
            <n-switch v-model:value="userStorePreference.theme.dark" />
          </n-form-item>
        </n-form>

        <n-alert v-if="preferencesError" type="error" :show-icon="true" class="mb-2">
          {{ preferencesError }}
        </n-alert>

        <n-button type="primary" :loading="preferencesSaving" @click="onSavePreferences">
          {{ t('savePreferences') }}
        </n-button>
      </n-card>

      <n-card :title="t('logoutTitle')" size="small">
        <n-text depth="3" class="mb-3 block text-sm">{{ t('logoutDescription') }}</n-text>
        <n-button type="error" @click="onSignout">{{ t('signout') }}</n-button>
      </n-card>
    </n-space>
  </div>
</template>
