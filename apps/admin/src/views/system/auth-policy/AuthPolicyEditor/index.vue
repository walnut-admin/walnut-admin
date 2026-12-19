<script lang="ts" setup>
import type { PolicyEditorState } from '../policy'
import type { AuthClientPolicyUpdateRequest, AuthClientPolicyView } from '@/api/system/auth-policy'
import {
  CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_MAX_SESSIONS_MAX,
  CLIENT_POLICY_MAX_SESSIONS_MIN,
  CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS,
  CLIENT_POLICY_REASON_MAX_LENGTH,
  ClientPolicyOnNewLogin,
  ClientPolicyReplaceScope,
  LoginChannel,
} from '@walnut/contract'
import { computed, reactive, ref, watch } from 'vue'
import {
  buildPolicyUpdateRequest,
  collectPolicyChanges,
  formatPolicyUpdatedAt,
  formatTtlSeconds,
  sourceTagType,
  syncPolicyEditorState,
  validateReason,
} from '../policy'
import { usePolicyText } from '../text'

defineOptions({
  name: 'AuthPolicyEditor',
  defaultView: false,
})

const props = withDefaults(
  defineProps<{
    policy: AuthClientPolicyView | null
    editable?: boolean
    saving?: boolean
    conflictNotice?: string | null
    errorMessage?: string | null
  }>(),
  {
    editable: false,
    saving: false,
    conflictNotice: null,
    errorMessage: null,
  },
)

const emit = defineEmits<{
  submit: [payload: AuthClientPolicyUpdateRequest]
}>()

const show = defineModel<boolean>('show', { required: true, default: false })

const {
  tr,
  locale,
  sourceLabel,
  yesNo,
  statusLabel,
  realmLabel,
  clientTypeLabel,
  onNewLoginLabel,
  replaceScopeLabel,
  channelLabel,
  loginChannelsLabel,
} = usePolicyText()

const state = reactive<PolicyEditorState>({
  allowConcurrent: { override: false, value: true },
  shareToken: { override: false, value: false },
  maxSessions: { override: false, value: 5 },
  onNewLogin: { override: false, value: ClientPolicyOnNewLogin.REJECT },
  replaceScope: { override: false, value: ClientPolicyReplaceScope.SAME_CLIENT },
  absoluteTtlSeconds: { override: false, value: null },
  allowedLoginChannels: { override: false, value: [] },
  requireDevice: { override: false, value: true },
  requireSign: { override: false, value: true },
  requireCap: { override: false, value: false },
  requireMfa: { override: false, value: false },
  requireMfaSetup: { override: false, value: false },
})

const reason = ref('')
const reasonTouched = ref(false)
const formError = ref('')

const title = computed(() => (props.editable ? tr('editorTitleEdit') : tr('editorTitleRead')))
const disabled = computed(() => !props.editable || props.saving)
// F-05：启用端必须 requireDevice+requireSign（服务端 validation 拒写），UI 在启用态锁定
// 两个开关，避免展示「看起来能关、实际关不掉」的死开关。
const deviceSignLocked = computed(() => props.policy?.status === true)

const onNewLoginOptions = computed(() =>
  Object.values(ClientPolicyOnNewLogin).map((value) => ({
    value,
    label: onNewLoginLabel(value),
  })),
)

const replaceScopeOptions = computed(() =>
  Object.values(ClientPolicyReplaceScope).map((value) => ({
    value,
    label: replaceScopeLabel(value),
  })),
)

const loginChannelOptions = computed(() =>
  Object.values(LoginChannel).map((value) => ({
    value,
    label: channelLabel(value),
  })),
)

const reasonError = computed(() =>
  props.editable && reasonTouched.value ? validateReason(reason.value, tr) : null,
)

const hasChanges = computed(() => {
  if (!props.policy) return false

  return Object.keys(collectPolicyChanges(props.policy, state)).length > 0
})

const canSave = computed(() => props.editable && !props.saving && hasChanges.value)

function resetEditorFromPolicy(policy: AuthClientPolicyView | null) {
  if (!policy) return

  syncPolicyEditorState(state, policy)
  // 启用端锁定为 true：即使历史非法行里是 false，也按安全下限展示并在保存时纠正。
  if (policy.status) {
    state.requireDevice.value = true
    state.requireSign.value = true
  }
  formError.value = ''
}

watch(show, (open) => {
  if (!open) return

  reason.value = ''
  reasonTouched.value = false
  formError.value = ''
  // 同一 row 对象重复打开（canRead=false 直接回传列表行）时 props.policy 引用不变，
  // 必须在这里也按当前策略重建编辑态，避免上一次未保存的修改残留。
  resetEditorFromPolicy(props.policy)
})

watch(
  () => props.policy,
  (policy) => {
    resetEditorFromPolicy(policy)
  },
  { immediate: true },
)

function close() {
  show.value = false
}

function onSave() {
  if (!props.policy || !props.editable || props.saving) return

  formError.value = ''
  reasonTouched.value = true

  const result = buildPolicyUpdateRequest(props.policy, state, reason.value, tr)
  if (!result.payload) {
    formError.value = result.errors[0] ?? tr('editorNoChanges')
    return
  }

  emit('submit', result.payload)
}
</script>

<template>
  <WDrawer
    v-model:show="show"
    :title="title"
    :width="760"
    placement="right"
    :closable="true"
    :loading="saving"
    :default-button="false"
    @no="close"
  >
    <div v-if="policy" class="flex flex-col gap-3">
      <n-alert v-if="conflictNotice" type="warning" :show-icon="true">
        {{ conflictNotice }}
      </n-alert>
      <n-alert v-if="errorMessage" type="error" :show-icon="true">
        {{ errorMessage }}
      </n-alert>
      <n-alert v-if="!editable" type="info" :show-icon="false">
        {{ tr('editorReadOnlyHint') }}
      </n-alert>
      <n-alert type="info" :show-icon="false">
        {{ tr('editorConstraintsHint') }}
      </n-alert>

      <div class="flex flex-wrap items-center gap-2">
        <n-tag size="small" :bordered="false" type="info">
          {{ realmLabel(policy.realm) }}
        </n-tag>
        <n-tag size="small" :bordered="false" type="default">
          {{ clientTypeLabel(policy.clientType) }}（{{ policy.clientType }}）
        </n-tag>
        <n-tag size="small" :bordered="false" :type="policy.status ? 'success' : 'error'">
          {{ statusLabel(policy.status) }}
        </n-tag>
        <n-tag size="small" :bordered="false" type="default">
          {{ tr('versionValue', { version: policy.version }) }}
        </n-tag>
        <n-text depth="3" class="text-xs">
          {{ tr('editorUpdatedAt', { time: formatPolicyUpdatedAt(policy.updatedAt, locale) }) }}
        </n-text>
      </div>

      <n-alert v-if="formError" type="error" :show-icon="true">
        {{ formError }}
      </n-alert>

      <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div class="border border-gray-3 rounded-md border-solid p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldAllowConcurrent') }}</span>
              <n-tag
                size="tiny"
                :bordered="false"
                :type="sourceTagType(policy.sources.allowConcurrent)"
              >
                {{ sourceLabel(policy.sources.allowConcurrent) }}
              </n-tag>
            </div>
            <n-switch
              v-model:value="state.allowConcurrent.override"
              size="small"
              :disabled="disabled"
            />
          </div>
          <div class="mt-2 flex items-center gap-3">
            <n-switch
              v-model:value="state.allowConcurrent.value"
              :disabled="disabled || !state.allowConcurrent.override"
            />
            <n-text depth="3" class="text-xs">
              {{
                state.allowConcurrent.override
                  ? tr('editorExplicit')
                  : tr('editorInheritValue', { value: yesNo(policy.allowConcurrent) })
              }}
            </n-text>
          </div>
        </div>

        <div class="border border-gray-3 rounded-md border-solid p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldShareToken') }}</span>
              <n-tag size="tiny" :bordered="false" :type="sourceTagType(policy.sources.shareToken)">
                {{ sourceLabel(policy.sources.shareToken) }}
              </n-tag>
            </div>
            <n-switch v-model:value="state.shareToken.override" size="small" :disabled="disabled" />
          </div>
          <div class="mt-2 flex items-center gap-3">
            <n-switch
              v-model:value="state.shareToken.value"
              :disabled="disabled || !state.shareToken.override"
            />
            <n-text depth="3" class="text-xs">
              {{
                state.shareToken.override
                  ? tr('editorExplicit')
                  : tr('editorInheritValue', { value: yesNo(policy.shareToken) })
              }}
            </n-text>
          </div>
        </div>

        <div class="border border-gray-3 rounded-md border-solid p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldMaxSessions') }}</span>
              <n-tag
                size="tiny"
                :bordered="false"
                :type="sourceTagType(policy.sources.maxSessions)"
              >
                {{ sourceLabel(policy.sources.maxSessions) }}
              </n-tag>
            </div>
            <n-switch
              v-model:value="state.maxSessions.override"
              size="small"
              :disabled="disabled"
            />
          </div>
          <div class="mt-2 flex items-center gap-3">
            <n-input-number
              v-model:value="state.maxSessions.value"
              class="w-40"
              :min="CLIENT_POLICY_MAX_SESSIONS_MIN"
              :max="CLIENT_POLICY_MAX_SESSIONS_MAX"
              :step="1"
              :disabled="disabled || !state.maxSessions.override"
            />
            <n-text depth="3" class="text-xs">
              {{
                state.maxSessions.override
                  ? tr('editorExplicitValue', { value: state.maxSessions.value ?? '-' })
                  : tr('editorInheritValue', { value: policy.maxSessions })
              }}
            </n-text>
          </div>
        </div>

        <div class="border border-gray-3 rounded-md border-solid p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldOnNewLogin') }}</span>
              <n-tag size="tiny" :bordered="false" :type="sourceTagType(policy.sources.onNewLogin)">
                {{ sourceLabel(policy.sources.onNewLogin) }}
              </n-tag>
            </div>
            <n-switch v-model:value="state.onNewLogin.override" size="small" :disabled="disabled" />
          </div>
          <div class="mt-2 flex items-center gap-3">
            <n-select
              v-model:value="state.onNewLogin.value"
              class="w-44"
              :options="onNewLoginOptions"
              :disabled="disabled || !state.onNewLogin.override"
            />
            <n-text depth="3" class="text-xs">
              {{
                state.onNewLogin.override
                  ? tr('editorExplicitValue', { value: onNewLoginLabel(state.onNewLogin.value) })
                  : tr('editorInheritValue', { value: onNewLoginLabel(policy.onNewLogin) })
              }}
            </n-text>
          </div>
        </div>

        <div class="border border-gray-3 rounded-md border-solid p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldReplaceScope') }}</span>
              <n-tag
                size="tiny"
                :bordered="false"
                :type="sourceTagType(policy.sources.replaceScope)"
              >
                {{ sourceLabel(policy.sources.replaceScope) }}
              </n-tag>
            </div>
            <n-switch
              v-model:value="state.replaceScope.override"
              size="small"
              :disabled="disabled"
            />
          </div>
          <div class="mt-2 flex items-center gap-3">
            <n-select
              v-model:value="state.replaceScope.value"
              class="w-44"
              :options="replaceScopeOptions"
              :disabled="disabled || !state.replaceScope.override"
            />
            <n-text depth="3" class="text-xs">
              {{
                state.replaceScope.override
                  ? tr('editorExplicitValue', {
                      value: replaceScopeLabel(state.replaceScope.value),
                    })
                  : tr('editorInheritValue', { value: replaceScopeLabel(policy.replaceScope) })
              }}
            </n-text>
          </div>
        </div>

        <div class="border border-gray-3 rounded-md border-solid p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldAbsoluteTtlSeconds') }}</span>
              <n-tag
                size="tiny"
                :bordered="false"
                :type="sourceTagType(policy.sources.absoluteTtlSeconds)"
              >
                {{ sourceLabel(policy.sources.absoluteTtlSeconds) }}
              </n-tag>
            </div>
            <n-switch
              v-model:value="state.absoluteTtlSeconds.override"
              size="small"
              :disabled="disabled"
            />
          </div>
          <div class="mt-2 flex items-center gap-3">
            <n-input-number
              v-model:value="state.absoluteTtlSeconds.value"
              class="w-44"
              :min="CLIENT_POLICY_MIN_ABSOLUTE_TTL_SECONDS"
              :max="CLIENT_POLICY_MAX_ABSOLUTE_TTL_SECONDS"
              :step="60"
              :disabled="disabled || !state.absoluteTtlSeconds.override"
            />
            <n-text depth="3" class="text-xs">
              {{
                state.absoluteTtlSeconds.override
                  ? tr('editorExplicitValue', {
                      value: state.absoluteTtlSeconds.value ?? '-',
                    })
                  : tr('editorInheritValue', {
                      value: `${formatTtlSeconds(policy.absoluteTtlSeconds, tr)} (${tr('ttlRawSeconds', { seconds: policy.absoluteTtlSeconds })})`,
                    })
              }}
            </n-text>
          </div>
        </div>

        <div class="border border-gray-3 rounded-md border-solid p-3 lg:col-span-2">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldAllowedLoginChannels') }}</span>
              <n-tag
                size="tiny"
                :bordered="false"
                :type="sourceTagType(policy.sources.allowedLoginChannels)"
              >
                {{ sourceLabel(policy.sources.allowedLoginChannels) }}
              </n-tag>
            </div>
            <n-switch
              v-model:value="state.allowedLoginChannels.override"
              size="small"
              :disabled="disabled"
            />
          </div>
          <div class="mt-2 flex flex-col gap-2">
            <n-checkbox-group
              v-model:value="state.allowedLoginChannels.value"
              :disabled="disabled || !state.allowedLoginChannels.override"
            >
              <n-space>
                <n-checkbox
                  v-for="option in loginChannelOptions"
                  :key="option.value"
                  :value="option.value"
                  :label="option.label"
                />
              </n-space>
            </n-checkbox-group>
            <n-text depth="3" class="text-xs">
              {{
                state.allowedLoginChannels.override
                  ? tr('editorExplicitValue', {
                      value: loginChannelsLabel(state.allowedLoginChannels.value),
                    })
                  : tr('editorInheritValue', {
                      value: loginChannelsLabel(policy.allowedLoginChannels),
                    })
              }}
            </n-text>
            <n-text depth="3" class="text-xs">{{ tr('channelsHint') }}</n-text>
          </div>
        </div>

        <div class="border border-gray-3 rounded-md border-solid p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldRequireDevice') }}</span>
              <n-tag
                size="tiny"
                :bordered="false"
                :type="sourceTagType(policy.sources.requireDevice)"
              >
                {{ sourceLabel(policy.sources.requireDevice) }}
              </n-tag>
            </div>
            <n-switch
              v-model:value="state.requireDevice.override"
              size="small"
              :disabled="disabled || deviceSignLocked"
            />
          </div>
          <div class="mt-2 flex items-center gap-3">
            <n-switch
              v-model:value="state.requireDevice.value"
              :disabled="disabled || !state.requireDevice.override || deviceSignLocked"
            />
            <n-text depth="3" class="text-xs">
              {{
                state.requireDevice.override
                  ? tr('editorExplicit')
                  : tr('editorInheritValue', { value: yesNo(policy.requireDevice) })
              }}
            </n-text>
          </div>
          <n-text v-if="deviceSignLocked" depth="3" class="mt-1 block text-xs">
            {{ tr('validationRequireDeviceSignLocked') }}
          </n-text>
        </div>

        <div class="border border-gray-3 rounded-md border-solid p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldRequireSign') }}</span>
              <n-tag
                size="tiny"
                :bordered="false"
                :type="sourceTagType(policy.sources.requireSign)"
              >
                {{ sourceLabel(policy.sources.requireSign) }}
              </n-tag>
            </div>
            <n-switch
              v-model:value="state.requireSign.override"
              size="small"
              :disabled="disabled || deviceSignLocked"
            />
          </div>
          <div class="mt-2 flex items-center gap-3">
            <n-switch
              v-model:value="state.requireSign.value"
              :disabled="disabled || !state.requireSign.override || deviceSignLocked"
            />
            <n-text depth="3" class="text-xs">
              {{
                state.requireSign.override
                  ? tr('editorExplicit')
                  : tr('editorInheritValue', { value: yesNo(policy.requireSign) })
              }}
            </n-text>
          </div>
          <n-text v-if="deviceSignLocked" depth="3" class="mt-1 block text-xs">
            {{ tr('validationRequireDeviceSignLocked') }}
          </n-text>
        </div>

        <div class="border border-gray-3 rounded-md border-solid p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldRequireCap') }}</span>
              <n-tag size="tiny" :bordered="false" :type="sourceTagType(policy.sources.requireCap)">
                {{ sourceLabel(policy.sources.requireCap) }}
              </n-tag>
            </div>
            <n-switch v-model:value="state.requireCap.override" size="small" :disabled="disabled" />
          </div>
          <div class="mt-2 flex items-center gap-3">
            <n-switch
              v-model:value="state.requireCap.value"
              :disabled="disabled || !state.requireCap.override"
            />
            <n-text depth="3" class="text-xs">
              {{
                state.requireCap.override
                  ? tr('editorExplicit')
                  : tr('editorInheritValue', { value: yesNo(policy.requireCap) })
              }}
            </n-text>
          </div>
        </div>

        <div class="border border-gray-3 rounded-md border-solid p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldRequireMfa') }}</span>
              <n-tag size="tiny" :bordered="false" :type="sourceTagType(policy.sources.requireMfa)">
                {{ sourceLabel(policy.sources.requireMfa) }}
              </n-tag>
            </div>
            <n-switch v-model:value="state.requireMfa.override" size="small" :disabled="disabled" />
          </div>
          <div class="mt-2 flex items-center gap-3">
            <n-switch
              v-model:value="state.requireMfa.value"
              :disabled="disabled || !state.requireMfa.override"
            />
            <n-text depth="3" class="text-xs">
              {{
                state.requireMfa.override
                  ? tr('editorExplicit')
                  : tr('editorInheritValue', { value: yesNo(policy.requireMfa) })
              }}
            </n-text>
          </div>
        </div>

        <div class="border border-gray-3 rounded-md border-solid p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span class="font-medium">{{ tr('fieldRequireMfaSetup') }}</span>
              <n-tag
                size="tiny"
                :bordered="false"
                :type="sourceTagType(policy.sources.requireMfaSetup)"
              >
                {{ sourceLabel(policy.sources.requireMfaSetup) }}
              </n-tag>
            </div>
            <n-switch
              v-model:value="state.requireMfaSetup.override"
              size="small"
              :disabled="disabled"
            />
          </div>
          <div class="mt-2 flex items-center gap-3">
            <n-switch
              v-model:value="state.requireMfaSetup.value"
              :disabled="disabled || !state.requireMfaSetup.override"
            />
            <n-text depth="3" class="text-xs">
              {{
                state.requireMfaSetup.override
                  ? tr('editorExplicit')
                  : tr('editorInheritValue', { value: yesNo(policy.requireMfaSetup) })
              }}
            </n-text>
          </div>
        </div>
      </div>

      <div v-if="editable" class="mt-2">
        <div class="mb-1 font-medium">{{ tr('editorReason') }}</div>
        <n-input
          v-model:value="reason"
          type="textarea"
          :placeholder="tr('editorReasonPlaceholder')"
          :maxlength="CLIENT_POLICY_REASON_MAX_LENGTH"
          show-count
          :autosize="{ minRows: 3, maxRows: 5 }"
          @blur="reasonTouched = true"
        />
        <n-text v-if="reasonError" type="error" class="mt-1 block text-xs">
          {{ reasonError }}
        </n-text>
        <n-text v-else-if="policy && !hasChanges" depth="3" class="mt-1 block text-xs">
          {{ tr('editorNoChanges') }}
        </n-text>
      </div>
    </div>

    <template #footer>
      <n-space justify="end">
        <n-button :disabled="saving" @click="close">
          {{ editable ? tr('actionCancel') : tr('actionClose') }}
        </n-button>
        <n-button
          v-if="editable"
          type="primary"
          :loading="saving"
          :disabled="!canSave"
          @click="onSave"
        >
          {{ tr('actionSave') }}
        </n-button>
      </n-space>
    </template>
  </WDrawer>
</template>
