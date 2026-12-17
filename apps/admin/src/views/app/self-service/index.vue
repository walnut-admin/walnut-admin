<script lang="ts" setup>
import type {
  AuthMfaWebauthnCredential,
  MeMfaStatus,
  MeSecurityTab1Status,
} from '@walnut/api-types'
import type { IOtpType, IWalnutAdminOpaquePasswordStatus } from '@walnut/contract'
import type { SelfServicePasswordValidationCode } from './self-service-password'
import type { AuthSessionItem } from '@/api/auth/session'
import type { SystemUserIdentityOAuthItem } from '@/api/system/user_identity'
import type { ISessionRow } from '@/views/me/tabs/security/tab3/session-model'
import {
  LOGIN_MAX_LENGTH,
  LOGIN_MIN_LENGTH,
  OtpType,
  SystemPermissions,
  USER_AGE_MAX,
  USER_AGE_MIN,
} from '@walnut/contract'
import { withErrorBoundary } from '@walnut/utils/error-boundary'
import { computed, onBeforeUnmount, onMounted, reactive, ref, useTemplateRef, watch } from 'vue'
import {
  authMfaTotpUnbindAPI,
  authMfaTotpUpdateStatusAPI,
  authMfaWebauthnListAPI,
  authMfaWebauthnUnbindAPI,
} from '@/api/auth/mfa'
import {
  opaquePasswordStatusAPI,
  opaqueReauthOtpSendAPI,
  opaqueReauthOtpVerifyAPI,
} from '@/api/auth/opaque'
import { listSessionsAPI, revokeAllSessionsAPI, revokeSessionAPI } from '@/api/auth/session'
import {
  bindUserIdentityAPI,
  checkUserIdentityAPI,
  getSecurityTab1StatusAPI2,
  listUserOAuthIdentitiesAPI,
  unBindUserIdentityAPI,
  unbindUserOAuthIdentityAPI,
} from '@/api/system/user_identity'
import { getMfaStatusAPI, updateProfileAPI } from '@/api/system/user_me'
import { updatePreferenceBasicAPI, updateThemePreferenceAPI } from '@/api/system/user_preference'
import { useAppConfirm } from '@/hooks/component/useConfirm'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppFallbackI18n } from '@/locales/fallback'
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
import TotpModal from '@/views/error/MfaRequired/totpModal.vue'
import WebauthnModal from '@/views/error/MfaRequired/webauthnModal.vue'
import {
  listSessionRows,
  runRevokeAllAction,
  runRevokeSessionAction,
} from '@/views/me/tabs/security/tab3/session-model'
import { IDENTITY_CODE_HINT_TR, IDENTITY_CODE_REQUESTED_TR, useSelfServiceText } from './messages'
import { createSelfServiceProfileForm, resolveSelfServiceTotpStatusControl } from './self-service'
import {
  readSelfServiceActionErrorMessage,
  runSelfServiceIdentityBind,
  runSelfServiceIdentitySendCode,
  runSelfServiceOAuthUnbind,
  runSelfServiceProfileSave,
  runSelfServiceTotpToggle,
} from './self-service-actions'
import {
  resolveSelfServicePasswordMode,
  resolveSelfServicePasswordStatusKey,
  validateSelfServicePasswordForm,
} from './self-service-password'

/**
 * app realm 自助页（计划 §5.4 + AU-19）：账号信息（含 age）+
 * 账号绑定（邮箱 / 手机号 OTP 绑定、第三方 OAuth 列表 / 解绑）+ MFA（TOTP / WebAuthn）+
 * 口令（统一 OPAQUE）+ 会话管理 + 偏好 + 退出；
 * 只调用双域自助端点（身份 / MFA / 敏感校验均已对 app realm 开放，由策略决定义务）。
 */
defineOptions({
  name: 'AppSelfService',
})

const { t } = useSelfServiceText()
const { t: tGlobal } = useAppI18n()
const { tr } = useAppFallbackI18n()

const userStoreProfile = useAppStoreUserProfile()
const userStorePermission = useAppStoreUserPermission()
const userStorePreference = useAppStoreUserPreference()
const userStoreAuth = useAppStoreUserAuth()
const appStoreLocale = useAppStoreLocale()

const canUpdateProfile = computed(() =>
  userStorePermission.hasPermission(SystemPermissions.USER.UPDATE_PROFILE),
)

/** 只读访客（admin realm visitor-only）：资料 / 身份 / 第三方绑定 / MFA 均只读展示 */
const readOnly = computed(() =>
  isVisitorOnlyUser(userStoreProfile.profile, userStorePermission.permissions),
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
  const result = await runSelfServiceProfileSave({
    readOnly: readOnly.value,
    canUpdateProfile: canUpdateProfile.value,
    busy: profileSaving.value,
    form: profileForm,
    update: updateProfileAPI,
    refresh: () => userStoreProfile.getProfile(),
    onStart: () => {
      profileSaving.value = true
      profileError.value = ''
    },
    onSuccess: () => {
      useAppMsgSuccess(t('profileSaved'))
    },
    onFailure: () => {
      profileError.value = t('profileSaveFailed')
    },
    onFinish: () => {
      profileSaving.value = false
    },
  })

  if (result === 'invalid') {
    profileError.value = t('ageRange', { min: USER_AGE_MIN, max: USER_AGE_MAX })
  }
})

// ─── 账号绑定（邮箱 / 手机号 OTP + 第三方 OAuth 列表 / 解绑） ─────────────────

type LinkableIdentityType = 'emailAddress' | 'phoneNumber'

const identityStatus = ref<Partial<MeSecurityTab1Status>>({})
const identityLoading = ref(false)
const identityError = ref('')
const identityModalShow = ref(false)
const identityModalType = ref<LinkableIdentityType>('emailAddress')
const identityIdentifier = ref('')
const identityCode = ref('')
const identityStep = ref<'identifier' | 'code'>('identifier')
const identitySending = ref(false)
const identityBinding = ref(false)
const identityModalError = ref('')
const oauthBindings = ref<SystemUserIdentityOAuthItem[]>([])
const oauthLoading = ref(false)
const oauthError = ref('')
const oauthUnbinding = ref<string | null>(null)

async function loadIdentityStatus() {
  if (identityLoading.value) return
  identityLoading.value = true
  identityError.value = ''
  try {
    identityStatus.value = await getSecurityTab1StatusAPI2('login')
  } catch {
    identityError.value = t('identityLoadFailed')
  } finally {
    identityLoading.value = false
  }
}

async function loadOAuthBindings() {
  if (oauthLoading.value) return
  oauthLoading.value = true
  oauthError.value = ''
  try {
    const res = await listUserOAuthIdentitiesAPI()
    oauthBindings.value = Array.isArray(res?.data) ? res.data : []
  } catch {
    oauthError.value = t('identityLoadFailed')
  } finally {
    oauthLoading.value = false
  }
}

function openIdentityBind(type: LinkableIdentityType) {
  if (readOnly.value) return
  identityModalType.value = type
  identityIdentifier.value = ''
  identityCode.value = ''
  identityStep.value = 'identifier'
  identityModalError.value = ''
  identityModalShow.value = true
}

async function onSendIdentityCode() {
  const result = await runSelfServiceIdentitySendCode({
    readOnly: readOnly.value,
    busy: identitySending.value || identityBinding.value,
    type: identityModalType.value,
    identifier: identityIdentifier.value,
    sendCode: async ({ type, identifier }) =>
      await checkUserIdentityAPI(type, 'login', { identifier }),
    onStart: () => {
      identitySending.value = true
      identityModalError.value = ''
    },
    onSent: () => {
      identityStep.value = 'code'
      // check 返回统一接受（防枚举）：对已占用/已绑定目标不发码，文案保持条件式。
      useAppMsgSuccess(tr(...IDENTITY_CODE_REQUESTED_TR))
    },
    onFailure: (error) => {
      identityModalError.value = readSelfServiceActionErrorMessage(error, t('identityBindFailed'))
    },
    onFinish: () => {
      identitySending.value = false
    },
  })

  if (result === 'invalid') {
    identityModalError.value = t('identityBindFailed')
  }
}

async function onConfirmIdentityBind() {
  const result = await runSelfServiceIdentityBind({
    readOnly: readOnly.value,
    busy: identityBinding.value,
    type: identityModalType.value,
    identifier: identityIdentifier.value,
    verifyCode: identityCode.value,
    bind: async ({ type, identifier, verifyCode, setAsSecurity }) =>
      await bindUserIdentityAPI(type, 'login', {
        identifier,
        verifyCode,
        // 默认同落 security 身份：后续敏感操作（解绑 / 改绑）可用该邮箱/手机完成二次验证。
        setAsSecurity,
      }),
    onStart: () => {
      identityBinding.value = true
      identityModalError.value = ''
    },
    onSuccess: async () => {
      identityModalShow.value = false
      useAppMsgSuccess(t('identityBindSuccess'))
      await loadIdentityStatus()
    },
    onFailure: (error) => {
      identityModalError.value = readSelfServiceActionErrorMessage(error, t('identityBindFailed'))
    },
    onFinish: () => {
      identityBinding.value = false
    },
  })

  if (result === 'invalid') {
    identityModalError.value = t('identityBindFailed')
  }
}

const onUnbindIdentity = withErrorBoundary(
  'AppSelfService.onUnbindIdentity',
  async (type: LinkableIdentityType) => {
    if (readOnly.value) return
    const { confirmed } = await useAppConfirm(t('identityUnbindConfirm'), {
      maskClosable: false,
    })
    if (!confirmed) return

    identityError.value = ''
    try {
      await unBindUserIdentityAPI(type, 'login')
      useAppMsgSuccess(t('identityUnbindSuccess'))
      await loadIdentityStatus()
    } catch (error) {
      identityError.value = readSelfServiceActionErrorMessage(error, t('identityUnbindFailed'))
    }
  },
)

const onUnbindOAuth = withErrorBoundary(
  'AppSelfService.onUnbindOAuth',
  async (provider: SystemUserIdentityOAuthItem['provider']) => {
    await runSelfServiceOAuthUnbind({
      readOnly: readOnly.value,
      busy: oauthUnbinding.value !== null,
      provider,
      confirm: async () =>
        (await useAppConfirm(t('oauthUnbindConfirm'), { maskClosable: false })).confirmed,
      unbind: unbindUserOAuthIdentityAPI,
      onStart: () => {
        oauthUnbinding.value = provider
        oauthError.value = ''
      },
      onSuccess: async () => {
        useAppMsgSuccess(t('oauthUnbindSuccess'))
        await loadOAuthBindings()
      },
      onFailure: (error) => {
        oauthError.value = readSelfServiceActionErrorMessage(error, t('oauthUnbindFailed'))
      },
      onFinish: () => {
        oauthUnbinding.value = null
      },
    })
  },
)

const identityCodeHintText = computed(() => tr(...IDENTITY_CODE_HINT_TR))

const identityItems = computed(() => [
  {
    type: 'emailAddress' as const,
    label: t('identityEmail'),
    state: identityStatus.value.emailAddress,
  },
  {
    type: 'phoneNumber' as const,
    label: t('identityPhone'),
    state: identityStatus.value.phoneNumber,
  },
])

function identityStateLabel(state?: { bound?: boolean; verified?: boolean }): string {
  if (state?.bound !== true) return t('identityUnbound')
  return state.verified === true ? t('identityBound') : t('identityUnverified')
}

function oauthProviderLabel(provider: SystemUserIdentityOAuthItem['provider']): string {
  if (provider === 'google-one-tap') return t('oauthProviderGoogle')
  if (provider === 'github') return t('oauthProviderGitHub')
  return t('oauthProviderGitee')
}

// ─── MFA（TOTP / WebAuthn；双域自助，是否必须绑定由端策略决定） ───────────────

const mfaStatus = ref<MeMfaStatus>({
  totp: { status: false, verified: false },
  webauthn: { status: false, verified: false },
})
const mfaLoading = ref(false)
const mfaError = ref('')
const togglingTotp = ref(false)
const webauthnCredentials = ref<AuthMfaWebauthnCredential[]>([])
const totpModalRef = useTemplateRef('totpModalRef')
const webauthnModalRef = useTemplateRef('webauthnModalRef')
const totpStatusControl = computed(() =>
  resolveSelfServiceTotpStatusControl(mfaStatus.value.totp, readOnly.value),
)

async function loadMfa() {
  if (mfaLoading.value) return
  mfaLoading.value = true
  mfaError.value = ''
  try {
    const [status, credentials] = await Promise.all([
      getMfaStatusAPI(),
      authMfaWebauthnListAPI().catch(() => ({ items: [] })),
    ])
    mfaStatus.value = status
    webauthnCredentials.value = Array.isArray(credentials?.items) ? credentials.items : []
  } catch {
    mfaError.value = t('mfaLoadFailed')
  } finally {
    mfaLoading.value = false
  }
}

const onBindTotp = withErrorBoundary('AppSelfService.onBindTotp', async () => {
  if (readOnly.value) return
  await totpModalRef.value?.onBind()
})

const onBindWebauthn = withErrorBoundary('AppSelfService.onBindWebauthn', async () => {
  if (readOnly.value) return
  await webauthnModalRef.value?.onBind()
})

const onUnbindTotp = withErrorBoundary('AppSelfService.onUnbindTotp', async () => {
  if (readOnly.value) return
  const { confirmed } = await useAppConfirm(t('mfaUnbindConfirm'), { maskClosable: false })
  if (!confirmed) return

  mfaError.value = ''
  try {
    await authMfaTotpUnbindAPI()
    useAppMsgSuccess(t('mfaUnbindSuccess'))
    await loadMfa()
  } catch (error) {
    mfaError.value = readSelfServiceActionErrorMessage(error, t('mfaUnbindFailed'))
  }
})

const onToggleTotp = withErrorBoundary('AppSelfService.onToggleTotp', async () => {
  await runSelfServiceTotpToggle({
    readOnly: readOnly.value,
    busy: togglingTotp.value,
    status: mfaStatus.value.totp,
    confirm: async (nextStatus) =>
      (
        await useAppConfirm(t(nextStatus ? 'mfaEnableConfirm' : 'mfaDisableConfirm'), {
          maskClosable: false,
        })
      ).confirmed,
    updateStatus: authMfaTotpUpdateStatusAPI,
    onStart: () => {
      mfaError.value = ''
      togglingTotp.value = true
    },
    onSuccess: async () => {
      useAppMsgSuccess(t('mfaToggleSuccess'))
      await loadMfa()
    },
    onFailure: (error) => {
      mfaError.value = readSelfServiceActionErrorMessage(error, t('mfaToggleFailed'))
    },
    onFinish: () => {
      togglingTotp.value = false
    },
  })
})

const onUnbindWebauthn = withErrorBoundary(
  'AppSelfService.onUnbindWebauthn',
  async (credential: AuthMfaWebauthnCredential) => {
    if (readOnly.value) return
    const { confirmed } = await useAppConfirm(
      t('mfaCredentialUnbindConfirm', { name: credential.name }),
      { maskClosable: false },
    )
    if (!confirmed) return

    mfaError.value = ''
    try {
      await authMfaWebauthnUnbindAPI(credential.id)
      useAppMsgSuccess(t('mfaUnbindSuccess'))
      await loadMfa()
    } catch (error) {
      mfaError.value = readSelfServiceActionErrorMessage(error, t('mfaUnbindFailed'))
    }
  },
)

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
  void loadIdentityStatus()
  void loadOAuthBindings()
  void loadMfa()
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
              :disabled="readOnly || !canUpdateProfile || profileSaving"
            />
          </n-form-item>
          <n-form-item :label="t('bio')">
            <n-input
              v-model:value="profileForm.bio"
              type="textarea"
              :autosize="{ minRows: 2, maxRows: 4 }"
              :disabled="readOnly || !canUpdateProfile || profileSaving"
            />
          </n-form-item>
          <n-form-item :label="t('age')">
            <n-input-number
              v-model:value="profileForm.age"
              :min="USER_AGE_MIN"
              :max="USER_AGE_MAX"
              :precision="0"
              clearable
              :disabled="readOnly || !canUpdateProfile || profileSaving"
            />
          </n-form-item>
        </n-form>

        <n-alert v-if="readOnly || !canUpdateProfile" type="info" :show-icon="false" class="mb-2">
          {{ t('profileReadonly') }}
        </n-alert>
        <n-alert v-if="profileError" type="error" :show-icon="true" class="mb-2">
          {{ profileError }}
        </n-alert>

        <n-button
          v-if="!readOnly && canUpdateProfile"
          type="primary"
          :loading="profileSaving"
          @click="onSaveProfile"
        >
          {{ t('saveProfile') }}
        </n-button>
      </n-card>

      <n-card :title="t('identityTitle')" size="small">
        <n-text depth="3" class="mb-3 block text-sm">{{ t('identityDescription') }}</n-text>

        <n-alert v-if="identityError" type="error" :show-icon="true" class="mb-2">
          {{ identityError }}
        </n-alert>

        <n-spin :show="identityLoading">
          <n-list bordered>
            <n-list-item v-for="item in identityItems" :key="item.type">
              <template #suffix>
                <n-space align="center">
                  <n-tag
                    size="small"
                    :type="
                      item.state?.bound ? (item.state?.verified ? 'success' : 'warning') : 'default'
                    "
                  >
                    {{ identityStateLabel(item.state) }}
                  </n-tag>
                  <n-button
                    v-if="!readOnly && item.state?.bound"
                    size="small"
                    type="error"
                    @click="onUnbindIdentity(item.type)"
                  >
                    {{ t('identityUnbind') }}
                  </n-button>
                  <n-button
                    v-else-if="!readOnly"
                    size="small"
                    type="primary"
                    @click="openIdentityBind(item.type)"
                  >
                    {{ t('identityBind') }}
                  </n-button>
                </n-space>
              </template>
              <n-thing
                :title="item.label"
                :description="
                  item.state?.bound ? item.state.maskedValue || '******' : t('identityUnbound')
                "
              />
            </n-list-item>
          </n-list>
        </n-spin>

        <n-divider title-placement="left">{{ t('oauthTitle') }}</n-divider>
        <n-text depth="3" class="mb-2 block text-sm">{{ t('oauthDescription') }}</n-text>
        <n-alert v-if="oauthError" type="error" :show-icon="true" class="mb-2">
          {{ oauthError }}
        </n-alert>
        <div v-if="oauthLoading" class="flex justify-center py-4">
          <n-spin size="small" />
        </div>
        <n-empty
          v-else-if="oauthBindings.length === 0"
          size="small"
          :description="t('oauthEmpty')"
        />
        <n-list v-else bordered>
          <n-list-item v-for="binding in oauthBindings" :key="binding.id">
            <template #suffix>
              <n-button
                v-if="!readOnly"
                size="small"
                type="error"
                :loading="oauthUnbinding === binding.provider"
                :disabled="oauthUnbinding !== null"
                @click="onUnbindOAuth(binding.provider)"
              >
                {{ t('oauthUnbind') }}
              </n-button>
            </template>
            <n-thing
              :title="oauthProviderLabel(binding.provider)"
              :description="binding.providerIdMasked"
            />
          </n-list-item>
        </n-list>
      </n-card>

      <n-card :title="t('mfaTitle')" size="small">
        <n-text depth="3" class="mb-3 block text-sm">{{ t('mfaDescription') }}</n-text>
        <n-alert v-if="mfaError" type="error" :show-icon="true" class="mb-2">
          {{ mfaError }}
        </n-alert>
        <n-spin :show="mfaLoading">
          <n-list bordered>
            <n-list-item>
              <template #suffix>
                <n-space align="center">
                  <n-tag
                    v-if="mfaStatus.totp.verified"
                    size="small"
                    :type="mfaStatus.totp.status ? 'success' : 'warning'"
                  >
                    {{ mfaStatus.totp.status ? t('mfaEnabled') : t('mfaDisabled') }}
                  </n-tag>
                  <n-button
                    v-if="!readOnly && !mfaStatus.totp.verified"
                    size="small"
                    type="primary"
                    @click="onBindTotp"
                  >
                    {{ t('mfaBind') }}
                  </n-button>
                  <template v-else-if="!readOnly">
                    <n-button
                      v-if="totpStatusControl.canToggle"
                      size="small"
                      :loading="togglingTotp"
                      :disabled="togglingTotp"
                      @click="onToggleTotp"
                    >
                      {{ totpStatusControl.isEnabled ? t('mfaDisable') : t('mfaEnable') }}
                    </n-button>
                    <n-button size="small" type="error" @click="onUnbindTotp">
                      {{ t('mfaUnbind') }}
                    </n-button>
                  </template>
                </n-space>
              </template>
              <n-thing :title="t('mfaTotp')" :description="t('mfaSetupHint')" />
            </n-list-item>
            <n-list-item>
              <template #suffix>
                <n-space align="center">
                  <n-tag v-if="mfaStatus.webauthn.verified" size="small" type="success">
                    {{ t('mfaBound') }}
                  </n-tag>
                  <n-button
                    v-if="!readOnly && !mfaStatus.webauthn.verified"
                    size="small"
                    type="primary"
                    @click="onBindWebauthn"
                  >
                    {{ t('mfaBind') }}
                  </n-button>
                </n-space>
              </template>
              <n-thing :title="t('mfaWebauthn')">
                <div
                  v-if="mfaStatus.webauthn.verified || webauthnCredentials.length > 0"
                  class="mt-2 flex flex-col gap-2"
                >
                  <n-text v-if="webauthnCredentials.length === 0" depth="3" class="text-xs">
                    {{ t('mfaCredentialEmpty') }}
                  </n-text>
                  <div
                    v-for="credential in webauthnCredentials"
                    :key="credential.id"
                    class="flex items-center justify-between gap-2 rounded px-2 py-1"
                    style="border: 1px solid rgba(128, 128, 128, 0.25)"
                  >
                    <span class="text-sm">{{ credential.name }}</span>
                    <n-button
                      v-if="!readOnly"
                      size="tiny"
                      type="error"
                      @click="onUnbindWebauthn(credential)"
                    >
                      {{ t('mfaCredentialUnbind') }}
                    </n-button>
                  </div>
                </div>
              </n-thing>
            </n-list-item>
          </n-list>
        </n-spin>
        <TotpModal ref="totpModalRef" @success="loadMfa" />
        <WebauthnModal ref="webauthnModalRef" @success="loadMfa" />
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

    <n-modal
      v-model:show="identityModalShow"
      preset="card"
      :title="
        t('identityDialogTitle', {
          type: identityModalType === 'emailAddress' ? t('identityEmail') : t('identityPhone'),
        })
      "
      :style="{ width: '480px' }"
      :mask-closable="false"
    >
      <n-form label-placement="left" label-width="100" :disabled="identityBinding">
        <n-form-item :label="t('identityIdentifier')">
          <n-input
            v-model:value="identityIdentifier"
            :disabled="identityStep === 'code' || identitySending || identityBinding"
          />
        </n-form-item>
        <n-form-item v-if="identityStep === 'code'" :label="t('identityCode')">
          <n-input
            v-model:value="identityCode"
            autocomplete="one-time-code"
            :disabled="identityBinding"
          />
        </n-form-item>
      </n-form>
      <n-alert
        v-if="identityStep === 'code'"
        type="info"
        :show-icon="false"
        class="mb-2"
        data-testid="identity-code-hint"
      >
        {{ identityCodeHintText }}
      </n-alert>
      <n-alert v-if="identityModalError" type="error" :show-icon="true" class="mb-2">
        {{ identityModalError }}
      </n-alert>
      <template #footer>
        <n-space justify="end">
          <n-button :disabled="identityBinding" @click="identityModalShow = false">
            {{ t('cancel') }}
          </n-button>
          <n-button
            v-if="identityStep === 'identifier'"
            type="primary"
            :loading="identitySending"
            :disabled="identityBinding"
            @click="onSendIdentityCode"
          >
            {{ t('identitySendCode') }}
          </n-button>
          <n-button v-else type="primary" :loading="identityBinding" @click="onConfirmIdentityBind">
            {{ t('identityBindSubmit') }}
          </n-button>
        </n-space>
      </template>
    </n-modal>
  </div>
</template>
