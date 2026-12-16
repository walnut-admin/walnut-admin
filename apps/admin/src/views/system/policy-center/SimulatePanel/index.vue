<script lang="ts" setup>
import type { DataTableColumns } from 'naive-ui'
import type { PolicyCenterSimulateFormState } from '../policy-center'
import type {
  PolicyCenterSimulationResponse,
  PolicyCenterSimulationSample,
} from '@/api/system/policy-center'
import { NTag } from 'naive-ui'
import { computed, h, reactive, ref, watch } from 'vue'
import { simulatePolicyCenterAPI } from '@/api/system/policy-center'
import {
  buildPolicyCenterSimulateRequest,
  buildSimulationSummaryCards,
  createEmptyPolicySimulateFormState,
  filterSimulateSamples,
  formatPolicyValueJson,
  getPolicyCenterErrorMessage,
  POLICY_SIMULATE_PLACEHOLDERS,
  POLICY_SIMULATE_SECTION_LABEL_KEYS,
  POLICY_SIMULATE_SECTIONS,
} from '../policy-center'
import { usePolicyCenterText } from '../text'

defineOptions({
  name: 'PolicyCenterSimulatePanel',
  defaultView: false,
})

const props = defineProps<{
  canSimulate: boolean
}>()

const { tr, modeLabel } = usePolicyCenterText()

const form = reactive<PolicyCenterSimulateFormState>(createEmptyPolicySimulateFormState())
const expandedSections = ref<string[]>(['clientPolicies', 'appSettings'])

const loading = ref(false)
const result = ref<PolicyCenterSimulationResponse | null>(null)
const formErrors = ref<string[]>([])
const requestError = ref('')

const changedOnly = ref(false)
const page = ref(1)
const pageSize = 20

const filteredSamples = computed(() =>
  filterSimulateSamples(result.value?.samples ?? [], changedOnly.value),
)
const pagedSamples = computed(() => {
  const start = (page.value - 1) * pageSize
  return filteredSamples.value.slice(start, start + pageSize)
})

watch([changedOnly, result], () => {
  page.value = 1
})

const summaryCards = computed(() => buildSimulationSummaryCards(result.value?.summary, tr))

function renderJsonCell(value: unknown) {
  return h(
    'pre',
    {
      class:
        'm-0 max-h-44 max-w-80 overflow-auto whitespace-pre-wrap break-all rounded border border-gray-3 border-solid bg-gray-1 p-1 text-xs',
    },
    formatPolicyValueJson(value),
  )
}

const columns = computed<DataTableColumns<PolicyCenterSimulationSample>>(() => [
  {
    title: tr('simulateColumnKind'),
    key: 'kind',
    width: 150,
    render: (row) => h(NTag, { size: 'small', bordered: false, type: 'info' }, () => row.kind),
  },
  {
    title: tr('simulateColumnId'),
    key: 'id',
    width: 250,
    render: (row) => h('span', { title: row.id, class: 'break-all text-xs' }, row.id),
  },
  {
    title: tr('simulateColumnInput'),
    key: 'input',
    width: 240,
    render: (row) => renderJsonCell(row.input),
  },
  {
    title: tr('simulateColumnBefore'),
    key: 'before',
    width: 260,
    render: (row) => renderJsonCell(row.before),
  },
  {
    title: tr('simulateColumnAfter'),
    key: 'after',
    width: 260,
    render: (row) => renderJsonCell(row.after),
  },
  {
    title: tr('simulateColumnChanged'),
    key: 'changed',
    width: 100,
    render: (row) =>
      h(NTag, { size: 'small', bordered: false, type: row.changed ? 'warning' : 'default' }, () =>
        row.changed ? tr('simulateChangedTag') : tr('simulateUnchangedTag'),
      ),
  },
  {
    title: tr('simulateColumnPolicy'),
    key: 'policy',
    width: 260,
    render: (row) =>
      h('div', { class: 'flex flex-col gap-1 items-start' }, [
        h('span', { class: 'text-xs break-all' }, row.policyKey ?? '-'),
        h(
          NTag,
          { size: 'tiny', bordered: false, type: 'default' },
          () =>
            [row.policyVersion, row.mode ? modeLabel(row.mode) : null]
              .filter((item) => item !== null && item !== '')
              .join(' · ') || '-',
        ),
      ]),
  },
])

function runSimulate() {
  if (!props.canSimulate || loading.value) return

  formErrors.value = []
  requestError.value = ''
  const built = buildPolicyCenterSimulateRequest(form, tr)
  if (!built.payload) {
    formErrors.value = built.errors
    return
  }

  loading.value = true
  void simulatePolicyCenterAPI(built.payload)
    .then((response) => {
      result.value = response
    })
    .catch((error: unknown) => {
      requestError.value = getPolicyCenterErrorMessage(error, tr('requestError'))
    })
    .finally(() => {
      loading.value = false
    })
}

function clearSimulate() {
  Object.assign(form, createEmptyPolicySimulateFormState())
  result.value = null
  formErrors.value = []
  requestError.value = ''
  changedOnly.value = false
  page.value = 1
}

function setPage(value: number) {
  page.value = value
}

function getSampleRowKey(row: PolicyCenterSimulationSample) {
  return row.id
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="flex flex-col gap-1">
      <div class="text-base font-semibold">{{ tr('simulateTitle') }}</div>
      <n-text depth="3" class="text-sm">{{ tr('simulateDescription') }}</n-text>
    </div>

    <n-alert v-if="!canSimulate" type="warning" :title="tr('simulateNoPermission')" />
    <n-alert v-else type="info" :show-icon="false">
      {{ tr('simulateNoWrite') }}
    </n-alert>

    <template v-if="canSimulate">
      <n-alert v-if="formErrors.length > 0" type="error" :show-icon="true">
        <div v-for="(error, index) in formErrors" :key="index">{{ error }}</div>
      </n-alert>
      <n-alert v-if="requestError" type="error" closable @close="requestError = ''">
        {{ requestError }}
      </n-alert>

      <div
        class="flex flex-wrap items-center gap-4 border border-gray-3 rounded-md border-solid p-3"
      >
        <n-space align="center">
          <n-switch v-model:value="form.matrix" :disabled="loading" />
          <span>{{ tr('simulateMatrix') }}</span>
        </n-space>
        <n-space align="center">
          <n-switch v-model:value="form.capabilities" :disabled="loading" />
          <span>{{ tr('simulateCapabilities') }}</span>
        </n-space>
      </div>

      <n-text depth="3" class="text-xs">{{ tr('simulateSectionHint') }}</n-text>

      <n-collapse v-model:expanded-names="expandedSections">
        <n-collapse-item
          v-for="section in POLICY_SIMULATE_SECTIONS"
          :key="section"
          :name="section"
          :title="tr(POLICY_SIMULATE_SECTION_LABEL_KEYS[section])"
        >
          <n-input
            v-model:value="form.sections[section]"
            type="textarea"
            class="font-mono"
            :placeholder="POLICY_SIMULATE_PLACEHOLDERS[section]"
            :autosize="{ minRows: 3, maxRows: 10 }"
            :disabled="loading"
          />
          <n-text depth="3" class="mt-1 block text-xs">
            {{ tr('simulateSectionArrayHint') }}
          </n-text>
        </n-collapse-item>
      </n-collapse>

      <n-space>
        <n-button type="primary" :loading="loading" @click="runSimulate">
          {{ loading ? tr('simulateRunning') : tr('simulateRun') }}
        </n-button>
        <n-button :disabled="loading" @click="clearSimulate">
          {{ tr('simulateClear') }}
        </n-button>
      </n-space>

      <div class="flex flex-col gap-3 border-t border-gray-3 border-solid pt-4">
        <div class="text-base font-semibold">{{ tr('simulateResultTitle') }}</div>

        <n-empty v-if="!result" :description="tr('simulateResultEmpty')" class="py-8" />

        <template v-else>
          <div class="grid grid-cols-2 gap-3 md:grid-cols-5">
            <div
              v-for="card in summaryCards"
              :key="card.label"
              class="border border-gray-3 rounded-md border-solid p-3"
            >
              <n-text depth="3" class="text-xs">{{ card.label }}</n-text>
              <div class="mt-1 text-xl font-semibold">{{ card.value }}</div>
            </div>
          </div>

          <n-alert
            v-if="result.validationErrors.length > 0"
            type="warning"
            :title="tr('simulateValidationErrors')"
          >
            <div v-for="(error, index) in result.validationErrors" :key="index">
              {{ error }}
            </div>
          </n-alert>

          <div class="flex flex-wrap items-center justify-between gap-2">
            <n-checkbox v-model:checked="changedOnly">
              {{ tr('simulateChangedOnly') }}
            </n-checkbox>
            <n-text depth="3" class="text-xs">
              {{ tr('total', { total: filteredSamples.length }) }}
            </n-text>
          </div>

          <n-empty
            v-if="filteredSamples.length === 0"
            :description="tr('simulateSamplesEmpty')"
            class="py-8"
          />

          <template v-else>
            <n-data-table
              :columns="columns"
              :data="pagedSamples"
              :row-key="getSampleRowKey"
              :bordered="true"
              :striped="true"
              :single-line="false"
              :scroll-x="1620"
            />
            <div class="flex justify-end">
              <n-pagination
                :page="page"
                :page-size="pageSize"
                :item-count="filteredSamples.length"
                @update:page="setPage"
              />
            </div>
          </template>
        </template>
      </div>
    </template>
  </div>
</template>
