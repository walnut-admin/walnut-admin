<script lang="ts" setup>
import type { IWalnutAdminClientPolicySource } from '@walnut/contract'
import type { DataTableColumns } from 'naive-ui'
import type { VNode } from 'vue'
import type { AuthClientPolicyUpdateRequest, AuthClientPolicyView } from '@/api/system/auth-policy'
import { CLIENT_POLICY_REASON_MAX_LENGTH, SystemPermissions } from '@walnut/contract'
import { NButton, NSpace, NTag } from 'naive-ui'
import { computed, h, onMounted, reactive, ref, watch } from 'vue'
import {
  getAuthPolicyAPI,
  listAuthPoliciesAPI,
  updateAuthPolicyAPI,
  updateAuthPolicyStatusAPI,
} from '@/api/system/auth-policy'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { isVisitorOnlyUser } from '@/utils/auth/visitor'
import AuthPolicyEditor from './AuthPolicyEditor'
import {
  buildPolicyStatusRequest,
  findPolicyInList,
  formatPolicyUpdatedAt,
  formatTtlSeconds,
  getPolicyErrorMessage,
  isPolicyConflictError,
  resolvePolicyAccess,
  sortPolicyRows,
  sourceTagType,
  upsertPolicyInList,
} from './policy'
import { usePolicyText } from './text'

defineOptions({
  name: 'AuthPolicy',
})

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
  loginChannelsLabel,
} = usePolicyText()

const userStorePermission = useAppStoreUserPermission()
const userStoreProfile = useAppStoreUserProfile()

const access = computed(() =>
  resolvePolicyAccess({
    visitorOnly: isVisitorOnlyUser(userStoreProfile.profile, userStorePermission.permissions),
    hasList: userStorePermission.hasPermission(SystemPermissions.AUTH.POLICY.LIST),
    hasRead: userStorePermission.hasPermission(SystemPermissions.AUTH.POLICY.READ),
    hasUpdate: userStorePermission.hasPermission(SystemPermissions.AUTH.POLICY.UPDATE),
  }),
)

const rows = ref<AuthClientPolicyView[]>([])
const loading = ref(false)
const loadError = ref('')
const conflictNotice = ref('')
const actionError = ref('')

let listRequestId = 0

async function loadList() {
  if (!access.value.canFetchList) return

  const requestId = ++listRequestId
  loading.value = true
  loadError.value = ''

  try {
    const res = await listAuthPoliciesAPI()
    if (requestId !== listRequestId) return

    rows.value = sortPolicyRows(res.data)
  } catch (error) {
    if (requestId !== listRequestId) return

    loadError.value = getPolicyErrorMessage(error, tr('loadError'))
  } finally {
    if (requestId === listRequestId) loading.value = false
  }
}

onMounted(() => {
  if (access.value.canFetchList) void loadList()
})

// 权限/画像可能在首屏恢复后才就绪：从不可拉取变为可拉取时补一次加载
watch(
  () => access.value.canFetchList,
  (canFetch) => {
    if (!canFetch || rows.value.length > 0 || loading.value || loadError.value) return
    void loadList()
  },
)

const editorOpen = ref(false)
const editorView = ref<AuthClientPolicyView | null>(null)
const editorEditable = ref(false)
const editorSaving = ref(false)
const editorConflict = ref('')
const editorError = ref('')

async function openEditor(row: AuthClientPolicyView) {
  if (!access.value.canRead && !access.value.canUpdate) return

  actionError.value = ''
  editorConflict.value = ''
  editorError.value = ''
  editorEditable.value = access.value.canUpdate

  try {
    const view = access.value.canRead ? await getAuthPolicyAPI(row.realm, row.clientType) : row

    editorView.value = view
    editorOpen.value = true
  } catch (error) {
    actionError.value = getPolicyErrorMessage(error, tr('detailError'))
  }
}

async function refreshAfterConflict(
  realm: AuthClientPolicyView['realm'],
  clientType: AuthClientPolicyView['clientType'],
  target: 'editor' | 'status',
) {
  await loadList()

  if (target !== 'editor' || !editorOpen.value) return

  if (access.value.canRead) {
    try {
      editorView.value = await getAuthPolicyAPI(realm, clientType)
      return
    } catch {
      // 单条读取失败时退回流刷新后的行，至少保证 version 尽量新
    }
  }

  const refreshedRow = findPolicyInList(rows.value, realm, clientType)
  if (refreshedRow) editorView.value = refreshedRow
}

async function onEditorSubmit(payload: AuthClientPolicyUpdateRequest) {
  const target = editorView.value
  if (!target || editorSaving.value) return

  editorSaving.value = true
  editorConflict.value = ''
  editorError.value = ''

  try {
    const updated = await updateAuthPolicyAPI(target.realm, target.clientType, payload)
    rows.value = upsertPolicyInList(rows.value, updated)
    editorView.value = updated
    editorOpen.value = false
    conflictNotice.value = ''
    useAppMsgSuccess(tr('saveSuccess'))
  } catch (error) {
    if (isPolicyConflictError(error)) {
      editorConflict.value = tr('conflictMessage')
      await refreshAfterConflict(target.realm, target.clientType, 'editor')
    } else {
      editorError.value = getPolicyErrorMessage(error, tr('requestError'))
    }
  } finally {
    editorSaving.value = false
  }
}

interface StatusModalState {
  show: boolean
  target: AuthClientPolicyView | null
  nextStatus: boolean
  reason: string
  loading: boolean
  error: string
}

const statusModal = reactive<StatusModalState>({
  show: false,
  target: null,
  nextStatus: false,
  reason: '',
  loading: false,
  error: '',
})

const statusModalTitle = computed(() =>
  statusModal.nextStatus ? tr('statusModalTitleEnable') : tr('statusModalTitleDisable'),
)

const statusModalHint = computed(() =>
  statusModal.nextStatus ? tr('statusModalHintEnable') : tr('statusModalHintDisable'),
)

function openStatusModal(row: AuthClientPolicyView) {
  if (!access.value.canUpdate) return

  actionError.value = ''
  statusModal.target = row
  statusModal.nextStatus = !row.status
  statusModal.reason = ''
  statusModal.error = ''
  statusModal.loading = false
  statusModal.show = true
}

async function confirmStatus() {
  const target = statusModal.target
  if (!target || statusModal.loading) return

  const result = buildPolicyStatusRequest(target, statusModal.nextStatus, statusModal.reason, tr)
  if (!result.payload) {
    statusModal.error = result.errors.join('; ')
    return
  }

  statusModal.loading = true
  statusModal.error = ''
  conflictNotice.value = ''

  try {
    const updated = await updateAuthPolicyStatusAPI(target.realm, target.clientType, result.payload)
    rows.value = upsertPolicyInList(rows.value, updated)
    statusModal.show = false
    useAppMsgSuccess(tr('statusSuccess'))
  } catch (error) {
    if (isPolicyConflictError(error)) {
      conflictNotice.value = tr('conflictMessage')
      statusModal.show = false
      await refreshAfterConflict(target.realm, target.clientType, 'status')
    } else {
      statusModal.error = getPolicyErrorMessage(error, tr('requestError'))
    }
  } finally {
    statusModal.loading = false
  }
}

function getRowKey(row: AuthClientPolicyView) {
  return `${row.realm}:${row.clientType}`
}

function renderSourceTag(source: IWalnutAdminClientPolicySource) {
  return h(NTag, { size: 'tiny', bordered: false, type: sourceTagType(source) }, () =>
    sourceLabel(source),
  )
}

function renderValueWithSource(text: string, source: IWalnutAdminClientPolicySource) {
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '4px' } },
    [h('span', text), renderSourceTag(source)],
  )
}

function renderStatusCell(row: AuthClientPolicyView) {
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '4px' } },
    [
      h(NTag, { size: 'small', bordered: false, type: row.status ? 'success' : 'error' }, () =>
        statusLabel(row.status),
      ),
      renderSourceTag(row.sources.status),
    ],
  )
}

function renderSecurityCell(row: AuthClientPolicyView) {
  const flags = [
    { label: tr('securityDevice'), value: row.requireDevice },
    { label: tr('securitySign'), value: row.requireSign },
    { label: tr('securityCap'), value: row.requireCap },
    { label: tr('securityMfa'), value: row.requireMfa },
  ]

  return h(NSpace, { size: 4, wrap: true }, () =>
    flags.map((flag) =>
      h(
        NTag,
        { size: 'tiny', bordered: false, type: flag.value ? 'success' : 'default' },
        () => `${flag.label}:${yesNo(flag.value)}`,
      ),
    ),
  )
}

function renderVersionCell(row: AuthClientPolicyView) {
  return h(
    'div',
    { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '4px' } },
    [
      h('span', tr('versionValue', { version: row.version })),
      h(NTag, { size: 'tiny', bordered: false, type: row.version === 0 ? 'default' : 'info' }, () =>
        row.version === 0 ? tr('inherited') : tr('configured'),
      ),
    ],
  )
}

function renderActionsCell(row: AuthClientPolicyView) {
  const buttons: VNode[] = []

  if (access.value.canRead || access.value.canUpdate) {
    buttons.push(
      h(
        NButton,
        {
          size: 'small',
          tertiary: true,
          onClick: () => void openEditor(row),
        },
        () => (access.value.canUpdate ? tr('actionEdit') : tr('actionView')),
      ),
    )
  }

  if (access.value.canUpdate) {
    buttons.push(
      h(
        NButton,
        {
          size: 'small',
          tertiary: true,
          type: row.status ? 'error' : 'success',
          onClick: () => openStatusModal(row),
        },
        () => (row.status ? tr('actionDisable') : tr('actionEnable')),
      ),
    )
  }

  return h(NSpace, { size: 4 }, () => buttons)
}

const columns = computed<DataTableColumns<AuthClientPolicyView>>(() => [
  {
    title: tr('colRealm'),
    key: 'realm',
    width: 140,
    fixed: 'left',
    render: (row) =>
      h(NTag, { size: 'small', bordered: false, type: 'info' }, () => realmLabel(row.realm)),
  },
  {
    title: tr('colClientType'),
    key: 'clientType',
    width: 190,
    render: (row) =>
      h('div', { style: { display: 'flex', flexDirection: 'column' } }, [
        h('span', clientTypeLabel(row.clientType)),
        h('span', { style: { fontSize: '12px', opacity: 0.65 } }, row.clientType),
      ]),
  },
  {
    title: tr('colStatus'),
    key: 'status',
    width: 110,
    render: (row) => renderStatusCell(row),
  },
  {
    title: tr('colAllowConcurrent'),
    key: 'allowConcurrent',
    width: 130,
    render: (row) => renderValueWithSource(yesNo(row.allowConcurrent), row.sources.allowConcurrent),
  },
  {
    title: tr('colShareToken'),
    key: 'shareToken',
    width: 130,
    render: (row) => renderValueWithSource(yesNo(row.shareToken), row.sources.shareToken),
  },
  {
    title: tr('colMaxSessions'),
    key: 'maxSessions',
    width: 130,
    render: (row) => renderValueWithSource(String(row.maxSessions), row.sources.maxSessions),
  },
  {
    title: tr('colOnNewLogin'),
    key: 'onNewLogin',
    width: 160,
    render: (row) => renderValueWithSource(onNewLoginLabel(row.onNewLogin), row.sources.onNewLogin),
  },
  {
    title: tr('colReplaceScope'),
    key: 'replaceScope',
    width: 150,
    render: (row) =>
      renderValueWithSource(replaceScopeLabel(row.replaceScope), row.sources.replaceScope),
  },
  {
    title: tr('colAbsoluteTtlSeconds'),
    key: 'absoluteTtlSeconds',
    width: 190,
    render: (row) =>
      renderValueWithSource(
        `${formatTtlSeconds(row.absoluteTtlSeconds, tr)} (${tr('ttlRawSeconds', { seconds: row.absoluteTtlSeconds })})`,
        row.sources.absoluteTtlSeconds,
      ),
  },
  {
    title: tr('colAllowedLoginChannels'),
    key: 'allowedLoginChannels',
    width: 240,
    render: (row) =>
      renderValueWithSource(
        loginChannelsLabel(row.allowedLoginChannels),
        row.sources.allowedLoginChannels,
      ),
  },
  {
    title: tr('colSecurity'),
    key: 'security',
    width: 240,
    render: (row) => renderSecurityCell(row),
  },
  {
    title: tr('colRequireMfaSetup'),
    key: 'requireMfaSetup',
    width: 160,
    render: (row) => renderValueWithSource(yesNo(row.requireMfaSetup), row.sources.requireMfaSetup),
  },
  {
    title: tr('colVersion'),
    key: 'version',
    width: 100,
    render: (row) => renderVersionCell(row),
  },
  {
    title: tr('colUpdatedAt'),
    key: 'updatedAt',
    width: 180,
    render: (row) => formatPolicyUpdatedAt(row.updatedAt, locale.value),
  },
  {
    title: tr('colActions'),
    key: 'actions',
    width: 170,
    fixed: 'right',
    render: (row) => renderActionsCell(row),
  },
])
</script>

<template>
  <div class="p-4">
    <div class="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div class="flex flex-col gap-1">
        <h2 class="m-0 text-lg font-semibold">{{ tr('title') }}</h2>
        <n-text depth="3" class="text-sm">{{ tr('description') }}</n-text>
      </div>

      <NSpace v-if="access.canFetchList" align="center">
        <NTag v-if="!access.canUpdate" size="small" :bordered="false">
          {{ tr('readOnly') }}
        </NTag>
        <NButton :loading="loading" @click="loadList">
          {{ tr('refresh') }}
        </NButton>
      </NSpace>
    </div>

    <n-alert
      v-if="access.blockedReason === 'visitor'"
      type="info"
      :title="tr('visitorReadonly')"
      class="mb-3"
    />
    <n-alert
      v-else-if="access.blockedReason === 'list'"
      type="warning"
      :title="tr('noListPermission')"
      class="mb-3"
    />

    <template v-else>
      <n-alert
        v-if="conflictNotice"
        type="warning"
        closable
        class="mb-3"
        @close="conflictNotice = ''"
      >
        {{ conflictNotice }}
      </n-alert>
      <n-alert v-if="actionError" type="error" closable class="mb-3" @close="actionError = ''">
        {{ actionError }}
      </n-alert>

      <div v-if="loading && rows.length === 0" class="flex justify-center py-12">
        <n-spin size="large" />
      </div>

      <n-alert v-else-if="loadError" type="error" class="mb-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span>{{ loadError }}</span>
          <NButton size="small" @click="loadList">
            {{ tr('retry') }}
          </NButton>
        </div>
      </n-alert>

      <n-empty v-else-if="rows.length === 0" :description="tr('empty')" class="py-12" />

      <n-data-table
        v-else
        :columns="columns"
        :data="rows"
        :row-key="getRowKey"
        :bordered="true"
        :striped="true"
        :single-line="false"
        :scroll-x="2300"
      />
    </template>

    <AuthPolicyEditor
      v-model:show="editorOpen"
      :policy="editorView"
      :editable="editorEditable"
      :saving="editorSaving"
      :conflict-notice="editorConflict"
      :error-message="editorError"
      @submit="onEditorSubmit"
    />

    <WModal
      v-model:show="statusModal.show"
      :title="statusModalTitle"
      width="560px"
      :fullscreen="false"
      :default-button="false"
      :loading="statusModal.loading"
    >
      <div v-if="statusModal.target" class="flex flex-col gap-3">
        <n-alert type="warning" :show-icon="false">
          {{ statusModalHint }}
        </n-alert>

        <div class="flex flex-wrap items-center gap-2">
          <NTag size="small" :bordered="false" type="info">
            {{ realmLabel(statusModal.target.realm) }}
          </NTag>
          <NTag size="small" :bordered="false" type="default">
            {{ clientTypeLabel(statusModal.target.clientType) }}（
            {{ statusModal.target.clientType }}）
          </NTag>
          <NTag
            size="small"
            :bordered="false"
            :type="statusModal.target.status ? 'success' : 'error'"
          >
            {{ statusLabel(statusModal.target.status) }}
          </NTag>
          <NTag size="small" :bordered="false" type="default">
            {{ tr('versionValue', { version: statusModal.target.version }) }}
          </NTag>
        </div>

        <n-alert v-if="statusModal.error" type="error" :show-icon="true">
          {{ statusModal.error }}
        </n-alert>

        <div>
          <div class="mb-1 font-medium">{{ tr('statusModalReason') }}</div>
          <n-input
            v-model:value="statusModal.reason"
            type="textarea"
            :placeholder="tr('editorReasonPlaceholder')"
            :maxlength="CLIENT_POLICY_REASON_MAX_LENGTH"
            show-count
            :autosize="{ minRows: 3, maxRows: 5 }"
            @update:value="statusModal.error = ''"
          />
        </div>
      </div>

      <template #action>
        <NSpace justify="end">
          <NButton :disabled="statusModal.loading" @click="statusModal.show = false">
            {{ tr('actionCancel') }}
          </NButton>
          <NButton type="primary" :loading="statusModal.loading" @click="confirmStatus">
            {{ statusModal.nextStatus ? tr('actionEnable') : tr('actionDisable') }}
          </NButton>
        </NSpace>
      </template>
    </WModal>
  </div>
</template>
