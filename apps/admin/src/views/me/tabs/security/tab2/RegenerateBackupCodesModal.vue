<script lang="ts" setup>
import type { InputInst } from 'naive-ui'
import type { InputHTMLAttributes } from 'vue'
import { downloadByBlob } from '@walnut/client/browser/file/download'
import { BACKUP_CODE_MAX_LENGTH, VERIFY_CODE_LENGTH } from '@walnut/contract'
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import { authMfaTotpRegenerateBackupCodesAPI } from '@/api/auth/mfa'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppFallbackI18n } from '@/locales/fallback'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { isVisitorOnlyUser } from '@/utils/auth/visitor'
import ReauthModal from '@/views/error/MfaRequired/reauthModal.vue'
import BackupCodesView from './BackupCodesView.vue'
import { canSubmitBackupCodesProof, runRegenerateBackupCodesSubmit } from './mfa-actions'

defineOptions({
  name: 'WMeTabSecurityTab2RegenerateBackupCodes',
})

const emits = defineEmits<{ success: [] }>()

const { tr } = useAppFallbackI18n()
const userStoreProfile = useAppStoreUserProfile()
const userStorePermission = useAppStoreUserPermission()
const reauthModalRef = useTemplateRef<InstanceType<typeof ReauthModal>>('reauthModalRef')
const proofInputRef = useTemplateRef<InputInst>('proofInputRef')

const proofInputProps = {
  'data-testid': 'mfa-backup-codes-proof-input',
} as unknown as InputHTMLAttributes

const show = ref(false)
const step = ref<'proof' | 'done'>('proof')
const loading = ref(false)
const errorMessage = ref('')
const reauthExpired = ref(false)
const reauthToken = ref('')
const proofCode = ref('')
const backupCodes = ref<string[]>([])

const visitorOnly = computed(() =>
  isVisitorOnlyUser(userStoreProfile.profile, userStorePermission.permissions),
)

const canSubmit = computed(
  () =>
    !loading.value && reauthToken.value.trim() !== '' && canSubmitBackupCodesProof(proofCode.value),
)

function readErrorCode(error: unknown): number | undefined {
  const value = error as { code?: unknown; response?: { data?: { code?: unknown } } } | undefined
  const code = value?.code ?? value?.response?.data?.code
  return typeof code === 'number' ? code : undefined
}

function reset() {
  show.value = false
  step.value = 'proof'
  loading.value = false
  errorMessage.value = ''
  reauthExpired.value = false
  reauthToken.value = ''
  proofCode.value = ''
  backupCodes.value = []
}

async function onOpen() {
  if (visitorOnly.value) return

  try {
    // 取消再认证时 promise reject；吞掉，不打开弹窗
    const token = await reauthModalRef.value?.onOpen()
    if (!token) return

    reset()
    reauthToken.value = token
    show.value = true
    await nextTick()
    proofInputRef.value?.focus()
  } catch {
    // 用户取消再认证：不打开弹窗
  }
}

async function onSubmit() {
  if (!canSubmit.value) return

  loading.value = true
  errorMessage.value = ''
  reauthExpired.value = false

  try {
    const result = await runRegenerateBackupCodesSubmit({
      visitorOnly: visitorOnly.value,
      reauthToken: reauthToken.value,
      code: proofCode.value,
      regenerate: async (input) =>
        await authMfaTotpRegenerateBackupCodesAPI({
          reauthToken: input.reauthToken,
          code: input.code,
        }),
    })

    if (result.status === 'skipped') {
      reset()
      return
    }
    if (result.status === 'invalid') {
      errorMessage.value = tr(
        'mfa.totp.regenerate.proofInvalid',
        '请输入当前 6 位动态码或 12 位备用码。',
        'Enter the 6-digit authenticator code or a 12-character backup code.',
      )
      return
    }

    backupCodes.value = result.backupCodes
    proofCode.value = ''
    reauthToken.value = ''
    step.value = 'done'
    emits('success')
  } catch (error) {
    const code = readErrorCode(error)
    if (code === 40103 || code === 40119) {
      reauthExpired.value = true
      errorMessage.value = tr(
        'mfa.reauth.required',
        '需要重新验证当前身份。',
        'Please verify your identity again.',
      )
    } else {
      errorMessage.value =
        error instanceof Error && error.message !== ''
          ? error.message
          : tr('app.base.failure', '操作失败，请稍后重试', 'Operation failed. Please try again.')
    }
  } finally {
    loading.value = false
  }
}

async function onRestartReauth() {
  reset()
  await onOpen()
}

async function onCopyCodes() {
  const text = backupCodes.value.join('\n')
  try {
    await navigator.clipboard.writeText(text)
    useAppMsgSuccess()
  } catch {
    errorMessage.value = tr(
      'mfa.totp.regenerate.copyFailed',
      '复制失败，请手动选择备用码保存。',
      'Copy failed. Please select and save the codes manually.',
    )
  }
}

function onDownloadCodes() {
  const content = [
    `Walnut Admin - ${tr('mfa.totp.regenerate.newCodesTitle', '新的备用码（仅展示一次）', 'New backup codes (shown once)')}`,
    `${tr('app.base.createdAt', '创建时间', 'Created at')}: ${new Date().toLocaleString()}`,
    '',
    ...backupCodes.value,
    '',
    tr(
      'mfa.totp.regenerate.newCodesHint',
      '请立即保存这些备用码；关闭窗口后将无法再次查看。',
      'Save these backup codes now; they cannot be viewed again after closing.',
    ),
  ].join('\n')
  downloadByBlob(
    new Blob([content], { type: 'text/plain;charset=utf-8' }),
    `totp-backup-codes-${Date.now()}.txt`,
  )
}

async function onRestartReauthClick() {
  await onRestartReauth()
}

function onClose() {
  if (loading.value) return
  reset()
}

defineExpose({ onOpen })
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    :title="tr('mfa.totp.regenerate.title', '重新生成备用码', 'Regenerate Backup Codes')"
    :style="{ width: '600px' }"
    :closable="!loading"
    :mask-closable="false"
    @close="onClose"
  >
    <template v-if="step === 'proof'">
      <NAlert type="info" class="mb-4">
        <div class="text-sm">
          {{
            tr(
              'mfa.totp.regenerate.tip',
              '验证当前动态码或一枚未使用的备用码后，将生成一组新的备用码；旧备用码会立即失效。系统不会再次显示旧密钥或二维码。',
              'Verify your current authenticator code or an unused backup code to generate a new set. All old backup codes will be invalidated immediately; old secrets and QR codes are never shown again.',
            )
          }}
        </div>
      </NAlert>

      <NAlert v-if="reauthExpired" type="error" class="mb-4">
        <div class="flex items-center justify-between gap-3">
          <span>
            {{
              tr(
                'mfa.reauth.required',
                '需要重新验证当前身份。',
                'Please verify your identity again.',
              )
            }}
          </span>
          <NButton size="small" type="primary" :loading="loading" @click="onRestartReauthClick">
            {{ tr('app.base.verify', '验证', 'Verify') }}
          </NButton>
        </div>
      </NAlert>

      <div class="mb-2 text-sm">
        {{
          tr(
            'mfa.totp.regenerate.proofLabel',
            '当前动态码或备用码',
            'Current authenticator code or backup code',
          )
        }}
      </div>
      <NInput
        ref="proofInputRef"
        v-model:value="proofCode"
        :placeholder="
          tr(
            'mfa.totp.regenerate.proofPlaceholder',
            '000000 或 XXXX-XXXX-XXXX',
            '000000 or XXXX-XXXX-XXXX',
          )
        "
        :maxlength="BACKUP_CODE_MAX_LENGTH"
        :minlength="VERIFY_CODE_LENGTH"
        :allow-input="(value: string) => /^[A-Za-z0-9-]*$/.test(value)"
        :input-props="proofInputProps"
        :disabled="loading"
        class="font-mono"
        @keyup.enter="onSubmit"
      />
      <p class="mt-2 text-xs" style="color: rgba(128, 128, 128, 0.9)">
        {{
          tr(
            'mfa.totp.regenerate.proofHint',
            '支持 6 位动态码或 12 位备用码（可带分隔符）。',
            'Enter the 6-digit code or a 12-character backup code.',
          )
        }}
      </p>

      <NAlert v-if="errorMessage" type="error" class="mt-4">
        {{ errorMessage }}
      </NAlert>
    </template>

    <template v-else>
      <NAlert v-if="errorMessage" type="error" class="mb-4">
        {{ errorMessage }}
      </NAlert>
      <BackupCodesView
        :codes="backupCodes"
        :title="
          tr(
            'mfa.totp.regenerate.newCodesTitle',
            '新的备用码（仅展示一次）',
            'New backup codes (shown once)',
          )
        "
        :hint="
          tr(
            'mfa.totp.regenerate.newCodesHint',
            '请立即保存这些备用码；关闭窗口后将无法再次查看。',
            'Save these backup codes now; they cannot be viewed again after closing.',
          )
        "
        :recovery-hint="
          tr(
            'mfa.totp.recovery.hint',
            '身份验证器丢失？请通过“换绑”重新绑定（解绑 + 再认证 + 绑定）；系统不会再次显示旧密钥或二维码。',
            'Lost your authenticator? Use Rebind (unbind + reauth + bind); the old secret and QR code are never shown again.',
          )
        "
        :copy-label="tr('app.base.copy', '复制', 'Copy')"
        :download-label="tr('app.base.download', '下载', 'Download')"
        :done-label="tr('mfa.totp.regenerate.done', '我已知悉', 'Done')"
        @copy="onCopyCodes"
        @download="onDownloadCodes"
        @done="onClose"
      />
    </template>

    <template #footer>
      <NSpace v-if="step === 'proof'" justify="end">
        <NButton :disabled="loading" @click="onClose">
          {{ tr('app.base.cancel', '取消', 'Cancel') }}
        </NButton>
        <NButton
          type="primary"
          :loading="loading"
          :disabled="!canSubmit"
          data-testid="mfa-backup-codes-submit"
          @click="onSubmit"
        >
          {{ tr('mfa.totp.regenerate.submit', '生成新备用码', 'Generate New Codes') }}
        </NButton>
      </NSpace>
    </template>
  </NModal>

  <ReauthModal ref="reauthModalRef" />
</template>
