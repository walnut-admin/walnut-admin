<script lang="ts" setup>
import type { PolicyCatalogRow, PolicyFamilyFormModel, PolicyFieldSpec } from '../policy-center'
import type { PolicyCenterFamilyUpdateRequest, PolicyCenterMode } from '@/api/system/policy-center'
import { CLIENT_POLICY_REASON_MAX_LENGTH, CLIENT_POLICY_REASON_MIN_LENGTH } from '@walnut/contract'
import { computed, ref, watch } from 'vue'
import {
  buildFamilyUpdateRequest,
  buildValueFromFormModel,
  createFamilyFormModel,
  fieldSpecHints,
  formatDateTime,
  formatPolicyValueJson,
  getInitialFamilyValue,
  getPolicySchema,
  getPolicySchemaFields,
  parseJsonValue,
  stableStringify,
  validateReason,
} from '../policy-center'
import { usePolicyCenterText } from '../text'

defineOptions({
  name: 'PolicyCenterFamilyEditor',
  defaultView: false,
})

const props = withDefaults(
  defineProps<{
    row: PolicyCatalogRow | null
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
  submit: [payload: PolicyCenterFamilyUpdateRequest]
}>()

const show = defineModel<boolean>('show', { required: true, default: false })

const { tr, locale, boundaryLabel, sourceLabel, modeLabel, readOnlyReasonLabel } =
  usePolicyCenterText()

const descriptor = computed(() => props.row?.descriptor ?? null)
const effective = computed(() => props.row?.effective ?? null)
const schema = computed(() => (descriptor.value ? getPolicySchema(descriptor.value) : {}))
const schemaFields = computed(() => getPolicySchemaFields(schema.value))
const schemaKind = computed(() => schema.value.kind ?? '')

const isStructuredFormAvailable = computed(() => {
  if (schemaKind.value === 'object') {
    return Object.keys(schemaFields.value).length > 0
  }
  return ['number', 'boolean', 'array', 'string', 'enum'].includes(schemaKind.value)
})

const schemaFieldEntries = computed(() => {
  const required = new Set(Array.isArray(schema.value.required) ? schema.value.required : [])
  return Object.entries(schemaFields.value).map(([key, spec]) => ({
    key,
    spec,
    hints: fieldSpecHints(spec, required.has(key), tr),
  }))
})

const title = computed(() => (props.editable ? tr('editorTitleEdit') : tr('editorTitleRead')))

const formMode = ref<'form' | 'json'>('form')
const formKind = ref<PolicyFamilyFormModel['kind']>('scalar')
const formFields = ref<Record<string, string | number | boolean | null>>({})
const scalarValue = ref<string | number | boolean | null>(null)
const jsonText = ref('')
const reason = ref('')
const reasonTouched = ref(false)
const formError = ref('')
const modeError = ref('')

const readOnlyMessage = computed(() => {
  if (!props.row) return ''
  if (props.row.readOnlyReason) return readOnlyReasonLabel(props.row.readOnlyReason)
  return tr('noUpdatePermission')
})

const currentValueText = computed(() => formatPolicyValueJson(effective.value?.value ?? null))
const descriptorConstraintsText = computed(() =>
  formatPolicyValueJson(descriptor.value?.constraints ?? {}),
)
const descriptorSchemaText = computed(() => formatPolicyValueJson(descriptor.value?.schema ?? {}))

function toControlValue(value: unknown): string | number | boolean | null {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (value === null || value === undefined) return null
  return JSON.stringify(value)
}

function applyFormModel(model: PolicyFamilyFormModel) {
  formKind.value = model.kind
  if (model.kind === 'object') {
    const fields: Record<string, string | number | boolean | null> = {}
    for (const [key, value] of Object.entries(model.fields)) {
      fields[key] = toControlValue(value)
    }
    formFields.value = fields
    scalarValue.value = null
    return
  }
  formFields.value = {}
  scalarValue.value = toControlValue(model.value)
}

function resetFromRow() {
  const row = props.row
  formError.value = ''
  modeError.value = ''
  reason.value = ''
  reasonTouched.value = false
  if (!row?.descriptor) {
    jsonText.value = ''
    formFields.value = {}
    scalarValue.value = null
    formMode.value = 'json'
    return
  }

  const initial = getInitialFamilyValue(row.descriptor, row.effective)
  applyFormModel(createFamilyFormModel(row.descriptor, initial))
  jsonText.value = formatPolicyValueJson(initial)
  formMode.value = isStructuredFormAvailable.value ? 'form' : 'json'
}

watch(show, (open) => {
  if (open) resetFromRow()
})

watch(
  () => props.row,
  () => {
    if (show.value) resetFromRow()
  },
)

const draftState = computed<{ ok: true; value: unknown } | { ok: false; error: string }>(() => {
  if (!descriptor.value) {
    return { ok: false, error: tr('stateReadOnlyMissingDescriptor') }
  }
  if (formMode.value === 'json') {
    const parsed = parseJsonValue(jsonText.value, tr)
    return parsed.ok
      ? { ok: true, value: parsed.value }
      : { ok: false, error: parsed.error ?? tr('editorDraftInvalid') }
  }

  const model: PolicyFamilyFormModel =
    formKind.value === 'object'
      ? { kind: 'object', fields: formFields.value }
      : { kind: 'scalar', value: scalarValue.value }
  return { ok: true, value: buildValueFromFormModel(descriptor.value, model) }
})

const hasChanges = computed(() => {
  if (!descriptor.value || !draftState.value.ok) return false
  const current =
    effective.value?.value !== undefined ? effective.value.value : descriptor.value.defaultValue
  return stableStringify(draftState.value.value) !== stableStringify(current)
})

const draftError = computed(() =>
  formMode.value === 'json' && !draftState.value.ok ? draftState.value.error : '',
)

const reasonError = computed(() =>
  props.editable && reasonTouched.value ? validateReason(reason.value, tr) : null,
)

const canSave = computed(
  () => props.editable && !props.saving && draftState.value.ok && hasChanges.value,
)

function setFormMode(next: string) {
  if (next !== 'form' && next !== 'json') return
  if (next === formMode.value || !descriptor.value) return
  modeError.value = ''

  if (next === 'form') {
    const parsed = parseJsonValue(jsonText.value, tr)
    if (!parsed.ok) {
      modeError.value = parsed.error ?? tr('editorDraftInvalid')
      return
    }
    applyFormModel(createFamilyFormModel(descriptor.value, parsed.value))
    formMode.value = 'form'
    return
  }

  if (draftState.value.ok) {
    jsonText.value = formatPolicyValueJson(draftState.value.value)
  }
  formMode.value = 'json'
}

function getFieldString(key: string): string {
  const value = formFields.value[key]
  return typeof value === 'string'
    ? value
    : value === null || value === undefined
      ? ''
      : String(value)
}

function getFieldNumber(key: string): number | null {
  const value = formFields.value[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function getFieldBoolean(key: string): boolean {
  return formFields.value[key] === true
}

function setField(key: string, value: unknown) {
  formFields.value[key] = toControlValue(value)
  formError.value = ''
}

function enumOptions(spec: PolicyFieldSpec) {
  return (spec.enumValues ?? []).map((value) => ({ value, label: value }))
}

function scalarEnumOptions() {
  return (schema.value.enumValues ?? []).map((value) => ({ value, label: value }))
}

function getScalarString(): string {
  return typeof scalarValue.value === 'string'
    ? scalarValue.value
    : scalarValue.value === null
      ? ''
      : String(scalarValue.value)
}

function getScalarNumber(): number | null {
  return typeof scalarValue.value === 'number' && Number.isFinite(scalarValue.value)
    ? scalarValue.value
    : null
}

function getScalarBoolean(): boolean {
  return scalarValue.value === true
}

function setScalar(value: unknown) {
  scalarValue.value = toControlValue(value)
  formError.value = ''
}

function modeTagType(mode: PolicyCenterMode | null | undefined) {
  return mode === 'observe' ? 'warning' : 'success'
}

function close() {
  show.value = false
}

function onSave() {
  if (!descriptor.value || !props.editable || props.saving) return

  formError.value = ''
  reasonTouched.value = true

  if (!draftState.value.ok) {
    formError.value = draftState.value.error
    return
  }

  const result = buildFamilyUpdateRequest(
    {
      descriptor: descriptor.value,
      effective: effective.value,
      value: draftState.value.value,
      reason: reason.value,
    },
    tr,
  )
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
    :width="860"
    placement="right"
    :closable="true"
    :loading="saving"
    :default-button="false"
    @no="close"
  >
    <div v-if="row" class="flex flex-col gap-3">
      <n-alert v-if="conflictNotice" type="warning" :show-icon="true">
        {{ conflictNotice }}
      </n-alert>
      <n-alert v-if="errorMessage" type="error" :show-icon="true">
        {{ errorMessage }}
      </n-alert>
      <n-alert v-if="!editable" type="info" :show-icon="false">
        {{ readOnlyMessage || tr('editorReadOnlyNotice') }}
      </n-alert>
      <n-alert v-else type="info" :show-icon="false">
        {{ tr('editorSaveHint', { version: effective?.version ?? 0 }) }}
      </n-alert>

      <div class="flex flex-wrap items-center gap-2">
        <n-tag size="small" :bordered="false" type="info">{{ row.key }}</n-tag>
        <n-tag v-if="descriptor" size="small" :bordered="false" type="default">
          {{ boundaryLabel(descriptor.boundaryClass) }}
        </n-tag>
        <n-tag v-if="effective" size="small" :bordered="false" type="default">
          {{ sourceLabel(effective.source) }}
        </n-tag>
        <n-tag v-if="effective" size="small" :bordered="false" type="default">
          {{ tr('colVersion') }} v{{ effective.version }}
        </n-tag>
        <n-tag v-if="effective" size="small" :bordered="false" :type="modeTagType(effective.mode)">
          {{ modeLabel(effective.mode) }}
        </n-tag>
        <n-tag v-if="effective?.readFailed" size="small" :bordered="false" type="error">
          {{ tr('sourceReadFailed') }}
        </n-tag>
      </div>

      <div v-if="descriptor" class="flex flex-col gap-1">
        <div class="font-medium">{{ tr('editorDescription') }}</div>
        <n-text depth="3" class="text-sm">{{ descriptor.description }}</n-text>
      </div>

      <n-alert v-if="effective?.note" type="warning" :show-icon="false">
        {{ tr('editorNote') }}：{{ effective.note }}
      </n-alert>

      <div v-if="effective" class="flex flex-col gap-1">
        <div class="font-medium">{{ tr('editorCurrentValue') }}</div>
        <pre
          class="max-h-52 overflow-auto whitespace-pre-wrap break-all border border-gray-3 rounded-md border-solid bg-gray-1 p-3 text-xs"
          >{{ currentValueText }}</pre>
        <div class="flex flex-wrap gap-2">
          <n-tag v-if="effective.updatedAt" size="tiny" :bordered="false">
            {{ tr('editorUpdatedAt') }}:
            {{ formatDateTime(effective.updatedAt, locale) }}
          </n-tag>
          <n-tag v-if="effective.valueHash" size="tiny" :bordered="false">
            {{ tr('editorValueHash') }}: {{ effective.valueHash.slice(0, 12) }}…
          </n-tag>
          <n-tag
            v-if="effective.modeExpiresAt"
            size="tiny"
            :bordered="false"
            :type="effective.modeExpired ? 'error' : 'warning'"
          >
            {{ tr('colExpiresAt') }}: {{ formatDateTime(effective.modeExpiresAt, locale) }}
            {{ effective.modeExpired ? `(${tr('modeExpired')})` : '' }}
          </n-tag>
        </div>
      </div>

      <template v-if="descriptor">
        <div v-if="row.readOnlyReason" class="flex flex-col gap-1">
          <div class="font-medium">{{ tr('editorSchema') }}</div>
          <pre
            class="max-h-44 overflow-auto whitespace-pre-wrap break-all border border-gray-3 rounded-md border-solid bg-gray-1 p-3 text-xs"
            >{{ descriptorSchemaText }}</pre>
        </div>

        <div v-if="editable" class="flex flex-col gap-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="font-medium">{{ tr('editorDraft') }}</div>
            <n-radio-group
              :value="formMode"
              size="small"
              :disabled="saving"
              @update:value="setFormMode"
            >
              <n-radio-button value="form" :disabled="!isStructuredFormAvailable">
                {{ tr('editorModeForm') }}
              </n-radio-button>
              <n-radio-button value="json">{{ tr('editorModeJson') }}</n-radio-button>
            </n-radio-group>
          </div>

          <n-alert v-if="modeError" type="error" :show-icon="true">
            {{ modeError }}
          </n-alert>
          <n-alert v-if="formError" type="error" :show-icon="true">
            {{ formError }}
          </n-alert>

          <template v-if="formMode === 'json'">
            <div class="flex flex-col gap-1">
              <div class="text-sm font-medium">{{ tr('editorJsonLabel') }}</div>
              <n-input
                v-model:value="jsonText"
                type="textarea"
                class="font-mono"
                :placeholder="tr('editorJsonPlaceholder')"
                :autosize="{ minRows: 8, maxRows: 18 }"
                :disabled="saving"
              />
              <n-text v-if="draftError" type="error" class="text-xs">
                {{ draftError }}
              </n-text>
            </div>
          </template>

          <template v-else-if="formKind === 'object'">
            <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div
                v-for="field in schemaFieldEntries"
                :key="field.key"
                class="border border-gray-3 rounded-md border-solid p-3"
              >
                <div class="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <span class="font-medium">{{ field.key }}</span>
                  <n-text depth="3" class="text-xs">{{ field.hints.join(' · ') }}</n-text>
                </div>

                <template v-if="field.spec.type === 'boolean'">
                  <n-switch
                    :value="getFieldBoolean(field.key)"
                    :disabled="saving"
                    @update:value="(value: boolean) => setField(field.key, value)"
                  />
                </template>
                <template v-else-if="field.spec.type === 'number'">
                  <n-input-number
                    :value="getFieldNumber(field.key)"
                    class="w-full"
                    :min="field.spec.min"
                    :max="field.spec.max"
                    :step="field.spec.integer === true ? 1 : 0.01"
                    :disabled="saving"
                    @update:value="(value: number | null) => setField(field.key, value)"
                  />
                </template>
                <template v-else-if="field.spec.type === 'enum'">
                  <n-select
                    :value="getFieldString(field.key)"
                    :options="enumOptions(field.spec)"
                    :disabled="saving"
                    @update:value="(value: string | null) => setField(field.key, value)"
                  />
                </template>
                <template v-else-if="field.spec.type === 'array'">
                  <n-input
                    :value="getFieldString(field.key)"
                    type="textarea"
                    :autosize="{ minRows: 2, maxRows: 6 }"
                    :disabled="saving"
                    @update:value="(value: string) => setField(field.key, value)"
                  />
                  <n-text depth="3" class="mt-1 block text-xs">
                    {{ tr('editorArrayLinesHint') }}
                  </n-text>
                </template>
                <template v-else>
                  <n-input
                    :value="getFieldString(field.key)"
                    :disabled="saving"
                    @update:value="(value: string) => setField(field.key, value)"
                  />
                </template>
              </div>
            </div>
          </template>

          <template v-else>
            <div class="border border-gray-3 rounded-md border-solid p-3">
              <div class="mb-1 font-medium">{{ tr('editorScalarLabel') }}</div>
              <template v-if="schemaKind === 'boolean'">
                <n-switch
                  :value="getScalarBoolean()"
                  :disabled="saving"
                  @update:value="(value: boolean) => setScalar(value)"
                />
              </template>
              <template v-else-if="schemaKind === 'number'">
                <n-input-number
                  :value="getScalarNumber()"
                  class="w-60"
                  :min="schema.min"
                  :max="schema.max"
                  :step="schema.integer === true ? 1 : 0.01"
                  :disabled="saving"
                  @update:value="(value: number | null) => setScalar(value)"
                />
              </template>
              <template v-else-if="schemaKind === 'enum'">
                <n-select
                  :value="getScalarString()"
                  :options="scalarEnumOptions()"
                  :disabled="saving"
                  @update:value="(value: string | null) => setScalar(value)"
                />
              </template>
              <template v-else-if="schemaKind === 'array'">
                <n-input
                  :value="getScalarString()"
                  type="textarea"
                  :autosize="{ minRows: 3, maxRows: 10 }"
                  :disabled="saving"
                  @update:value="(value: string) => setScalar(value)"
                />
                <n-text depth="3" class="mt-1 block text-xs">
                  {{ tr('editorArrayLinesHint') }}
                </n-text>
              </template>
              <template v-else>
                <n-input
                  :value="getScalarString()"
                  :disabled="saving"
                  @update:value="(value: string) => setScalar(value)"
                />
              </template>
            </div>
          </template>

          <div>
            <div class="mb-1 font-medium">{{ tr('editorReason') }}</div>
            <n-input
              v-model:value="reason"
              type="textarea"
              :placeholder="
                tr('editorReasonPlaceholder', {
                  min: CLIENT_POLICY_REASON_MIN_LENGTH,
                  max: CLIENT_POLICY_REASON_MAX_LENGTH,
                })
              "
              :maxlength="CLIENT_POLICY_REASON_MAX_LENGTH"
              show-count
              :autosize="{ minRows: 3, maxRows: 5 }"
              :disabled="saving"
              @blur="reasonTouched = true"
            />
            <n-text v-if="reasonError" type="error" class="mt-1 block text-xs">
              {{ reasonError }}
            </n-text>
            <n-text v-else-if="!hasChanges" depth="3" class="mt-1 block text-xs">
              {{ tr('editorNoChanges') }}
            </n-text>
          </div>
        </div>

        <n-collapse>
          <n-collapse-item :title="tr('editorConstraints')" name="constraints">
            <pre
              class="max-h-44 overflow-auto whitespace-pre-wrap break-all border border-gray-3 rounded-md border-solid bg-gray-1 p-3 text-xs"
              >{{ descriptorConstraintsText }}</pre>
          </n-collapse-item>
          <n-collapse-item :title="tr('editorMetadata')" name="metadata">
            <div class="flex flex-col gap-1 text-sm">
              <div>
                <n-text depth="3">{{ tr('colGroup') }}：</n-text>
                {{ descriptor.group }}
              </div>
              <div>
                <n-text depth="3">{{ tr('editorOwner') }}：</n-text>
                {{ descriptor.owner }}
              </div>
              <div>
                <n-text depth="3">{{ tr('editorConsumers') }}：</n-text>
                {{ descriptor.consumers.join(', ') }}
              </div>
              <div>
                <n-text depth="3">{{ tr('editorPriority') }}：</n-text>
                {{ descriptor.priority.join(' → ') }}
              </div>
              <div>
                <n-text depth="3">{{ tr('editorSource') }}：</n-text>
                {{ descriptor.source }}
              </div>
              <div>
                <n-text depth="3">{{ tr('colMode') }}：</n-text>
                {{ descriptor.observeAllowed ? tr('modeObserve') : tr('modeAlwaysEnforce') }}
              </div>
            </div>
          </n-collapse-item>
        </n-collapse>
      </template>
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
