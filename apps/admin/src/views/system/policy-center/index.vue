<script lang="ts" setup>
import type { DataTableColumns } from 'naive-ui'
import type { VNode } from 'vue'
import type { PolicyCatalogRow, PolicyModeRow } from './policy-center'
import type {
  PolicyCenterCatalog,
  PolicyCenterEffectiveQuery,
  PolicyCenterEffectiveResponse,
  PolicyCenterExceptionItem,
  PolicyCenterExceptionsResponse,
  PolicyCenterFamilyUpdateRequest,
  PolicyCenterMode,
  PolicyCenterRevision,
  PolicyCenterRevisionListResponse,
} from '@/api/system/policy-center'
import {
  CLIENT_POLICY_REASON_MAX_LENGTH,
  CLIENT_POLICY_REASON_MIN_LENGTH,
  PolicyCenterMode as PolicyCenterModeConst,
  PolicyCenterRevisionKind,
  SystemPermissions,
} from '@walnut/contract'
import { NButton, NSpace, NTag } from 'naive-ui'
import { computed, h, onMounted, reactive, ref, watch } from 'vue'
import {
  getPolicyCenterCatalogAPI,
  getPolicyCenterEffectiveAPI,
  getPolicyCenterExceptionsAPI,
  getPolicyCenterRevisionAPI,
  listPolicyCenterRevisionsAPI,
  rollbackPolicyCenterAPI,
  updatePolicyCenterFamilyValueAPI,
  updatePolicyCenterModeAPI,
} from '@/api/system/policy-center'
import { useAppMsgSuccess } from '@/hooks/component/useMessage'
import { useVisitorReadonly } from '@/hooks/useVisitorReadonly'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import FamilyEditor from './FamilyEditor'
import {
  catalogKeyOptions as buildCatalogKeyOptions,
  buildCatalogRows,
  buildEffectiveQuery,
  buildModeRows,
  buildModeUpdateRequest,
  buildPolicyCenterRevisionQuery,
  buildPolicyCenterRollbackRequest,
  canonicalScopeKey,
  formatDateTime,
  formatPolicyExceptionDetails,
  formatPolicyValueCompact,
  formatPolicyValueJson,
  formatScope,
  getPolicyCenterErrorMessage,
  groupPolicyRows,
  isoToTimestamp,
  isPolicyCenterConflictError,
  normalizeRevisionDiff,
  POLICY_CLIENT_TYPE_OPTIONS,
  POLICY_REALM_OPTIONS,
  POLICY_REVISION_KIND_ORDER,
  resolveCurrentVersionForRevision,
  resolveLatestModeRevisionVersion,
  resolvePolicyCenterAccess,
  timestampToIso,
} from './policy-center'
import SimulatePanel from './SimulatePanel'
import { usePolicyCenterText } from './text'

defineOptions({
  name: 'PolicyCenter',
})

type PolicyCenterTab = 'catalog' | 'revisions' | 'modes' | 'exceptions' | 'simulate'
type PolicyCatalogGroupBy = 'boundary' | 'source'
type PolicyCenterNullableMode = PolicyCenterMode | null

const {
  tr,
  locale,
  boundaryLabel,
  sourceLabel,
  modeLabel,
  revisionKindLabel,
  readOnlyReasonLabel,
  exceptionStatusLabel,
} = usePolicyCenterText()

const userStorePermission = useAppStoreUserPermission()
const { visitorOnly } = useVisitorReadonly()

const access = computed(() =>
  resolvePolicyCenterAccess({
    visitorOnly: visitorOnly.value,
    hasList: userStorePermission.hasPermission(SystemPermissions.POLICY_CENTER.LIST),
    hasRead: userStorePermission.hasPermission(SystemPermissions.POLICY_CENTER.READ),
    hasUpdate: userStorePermission.hasPermission(SystemPermissions.POLICY_CENTER.UPDATE),
    hasSimulate: userStorePermission.hasPermission(SystemPermissions.POLICY_CENTER.SIMULATE),
    hasRollback: userStorePermission.hasPermission(SystemPermissions.POLICY_CENTER.ROLLBACK),
  }),
)

const activeTab = ref<PolicyCenterTab>('catalog')
const conflictNotice = ref('')

// ── 目录 + 有效值 ─────────────────────────────────────────────────────────────

interface EffectiveFilterState {
  key: string | null
  realm: string | null
  clientType: string | null
}

const catalog = ref<PolicyCenterCatalog | null>(null)
const catalogLoading = ref(false)
const catalogError = ref('')
const effective = ref<PolicyCenterEffectiveResponse | null>(null)
const effectiveLoading = ref(false)
const effectiveError = ref('')

const filterDraft = reactive<EffectiveFilterState>({ key: null, realm: null, clientType: null })
const appliedFilters = ref<EffectiveFilterState>({ key: null, realm: null, clientType: null })
const groupBy = ref<PolicyCatalogGroupBy>('boundary')
const expandedGroups = ref<string[]>([])

let catalogRequestId = 0
let effectiveRequestId = 0

async function loadCatalog() {
  if (!access.value.canFetchList) return

  const requestId = ++catalogRequestId
  catalogLoading.value = true
  catalogError.value = ''
  try {
    const response = await getPolicyCenterCatalogAPI()
    if (requestId !== catalogRequestId) return
    catalog.value = response
  } catch (error) {
    if (requestId !== catalogRequestId) return
    catalogError.value = getPolicyCenterErrorMessage(error, tr('loadError'))
  } finally {
    if (requestId === catalogRequestId) catalogLoading.value = false
  }
}

async function loadEffective(filters: EffectiveFilterState) {
  if (!access.value.canFetchList) return

  const requestId = ++effectiveRequestId
  effectiveLoading.value = true
  effectiveError.value = ''
  try {
    const response = await getPolicyCenterEffectiveAPI(buildEffectiveQuery(filters))
    if (requestId !== effectiveRequestId) return
    effective.value = response
  } catch (error) {
    if (requestId !== effectiveRequestId) return
    effectiveError.value = getPolicyCenterErrorMessage(error, tr('loadError'))
  } finally {
    if (requestId === effectiveRequestId) effectiveLoading.value = false
  }
}

async function refreshCatalogTab() {
  await Promise.all([loadCatalog(), loadEffective(appliedFilters.value)])
}

function applyCatalogFilters() {
  appliedFilters.value = {
    key: filterDraft.key,
    realm: filterDraft.realm,
    clientType: filterDraft.clientType,
  }
  void loadEffective(appliedFilters.value)
}

function resetCatalogFilters() {
  filterDraft.key = null
  filterDraft.realm = null
  filterDraft.clientType = null
  appliedFilters.value = { key: null, realm: null, clientType: null }
  void loadEffective(appliedFilters.value)
}

const catalogKeyOptions = computed(() => buildCatalogKeyOptions(catalog.value))

const catalogRows = computed<PolicyCatalogRow[]>(() => {
  const descriptors = catalog.value?.descriptors ?? []
  const keyFilter = appliedFilters.value.key
  const filteredDescriptors = keyFilter
    ? descriptors.filter((descriptor) => descriptor.key === keyFilter)
    : descriptors
  return buildCatalogRows(filteredDescriptors, effective.value?.items ?? [])
})

const catalogGroups = computed(() => groupPolicyRows(catalogRows.value, groupBy.value))

watch(
  () => catalogGroups.value.map((group) => group.key).join('|'),
  () => {
    expandedGroups.value = catalogGroups.value.map((group) => group.key)
  },
  { immediate: true },
)

const catalogTabLoading = computed(() => catalogLoading.value || effectiveLoading.value)

function groupLabel(key: string): string {
  if (key === 'unknown') return tr('unknown')
  return groupBy.value === 'source' ? sourceLabel(key) : boundaryLabel(key)
}

function groupTitle(group: { key: string; rows: readonly PolicyCatalogRow[] }): string {
  return `${groupLabel(group.key)} (${group.rows.length})`
}

function sourceTagType(source: string | undefined) {
  switch (source) {
    case 'client-policy':
      return 'info'
    case 'policy-center':
      return 'success'
    case 'legacy-app-setting':
    case 'env':
      return 'warning'
    case 'invalid':
    case 'read-failed':
      return 'error'
    default:
      return 'default'
  }
}

function modeTagType(mode: PolicyCenterNullableMode) {
  return mode === PolicyCenterModeConst.OBSERVE ? 'warning' : 'success'
}

function getCatalogRowKey(row: PolicyCatalogRow): string {
  return `${row.key}:${row.scopeKey}`
}

function getRevisionRowKey(row: PolicyCenterRevision): string {
  return row.id
}

function renderValueCell(row: PolicyCatalogRow) {
  if (!row.effective) return h('span', { class: 'opacity-50' }, '-')
  const compact = formatPolicyValueCompact(row.effective.value)
  const full = formatPolicyValueJson(row.effective.value)
  return h(
    'span',
    {
      class: 'block max-w-72 truncate font-mono text-xs',
      title: full,
    },
    compact,
  )
}

function renderModeCell(row: PolicyCatalogRow) {
  if (!row.effective) return h('span', { class: 'opacity-50' }, '-')
  const item = row.effective
  const tags: VNode[] = [
    h(NTag, { size: 'tiny', bordered: false, type: modeTagType(item.mode) }, () =>
      modeLabel(item.mode),
    ),
  ]
  if (item.configuredMode === PolicyCenterModeConst.OBSERVE && item.modeExpired) {
    tags.push(h(NTag, { size: 'tiny', bordered: false, type: 'error' }, () => tr('modeExpired')))
  }
  if (item.modeExpiresAt) {
    tags.push(
      h(
        'span',
        { class: 'text-xs opacity-65' },
        `${tr('colExpiresAt')}: ${formatDateTime(item.modeExpiresAt, locale.value)}`,
      ),
    )
  }
  return h('div', { class: 'flex flex-col items-start gap-1' }, tags)
}

function renderStateCell(row: PolicyCatalogRow) {
  if (row.writable) {
    return access.value.canUpdate
      ? h(NTag, { size: 'tiny', bordered: false, type: 'success' }, () => tr('stateEditable'))
      : h(NTag, { size: 'tiny', bordered: false, type: 'default' }, () =>
          tr('stateReadOnlyNoPermission'),
        )
  }
  return h(
    NTag,
    {
      size: 'tiny',
      bordered: false,
      type: row.readOnlyReason === 'invariant' ? 'warning' : 'default',
      title: readOnlyReasonLabel(row.readOnlyReason),
    },
    () => readOnlyReasonLabel(row.readOnlyReason),
  )
}

function renderCatalogActions(row: PolicyCatalogRow) {
  const editDisabled = !access.value.canUpdate || !row.writable
  const editTitle = !row.writable
    ? readOnlyReasonLabel(row.readOnlyReason)
    : !access.value.canUpdate
      ? tr('noUpdatePermission')
      : undefined
  const buttons: VNode[] = [
    h(
      NButton,
      {
        size: 'small',
        tertiary: true,
        onClick: () => openFamilyEditor(row),
      },
      () => tr('actionView'),
    ),
    h(
      NButton,
      {
        size: 'small',
        tertiary: true,
        disabled: editDisabled,
        title: editTitle,
        onClick: () => openFamilyEditor(row),
      },
      () => tr('actionEdit'),
    ),
  ]
  return h(NSpace, { size: 4 }, () => buttons)
}

const catalogColumns = computed<DataTableColumns<PolicyCatalogRow>>(() => [
  {
    title: tr('colKey'),
    key: 'key',
    width: 260,
    fixed: 'left',
    render: (row) =>
      h('div', { class: 'flex flex-col gap-1' }, [
        h('span', { class: 'font-medium break-all' }, row.key),
        row.descriptor
          ? h(
              'span',
              {
                class: 'line-clamp-2 text-xs opacity-65',
                title: row.descriptor.description,
              },
              `${row.descriptor.group} · ${row.descriptor.description}`,
            )
          : null,
      ]),
  },
  {
    title: tr('colBoundary'),
    key: 'boundary',
    width: 150,
    render: (row) =>
      h(NTag, { size: 'tiny', bordered: false, type: 'default' }, () =>
        row.descriptor ? boundaryLabel(row.descriptor.boundaryClass) : tr('unknown'),
      ),
  },
  {
    title: tr('colValue'),
    key: 'value',
    width: 260,
    render: (row) => renderValueCell(row),
  },
  {
    title: tr('colSource'),
    key: 'source',
    width: 180,
    render: (row) => {
      const item = row.effective
      return h('div', { class: 'flex flex-wrap items-center gap-1' }, [
        item
          ? h(NTag, { size: 'tiny', bordered: false, type: sourceTagType(item.source) }, () =>
              sourceLabel(item.source),
            )
          : null,
        item?.readFailed
          ? h(NTag, { size: 'tiny', bordered: false, type: 'error' }, () => tr('sourceReadFailed'))
          : null,
      ])
    },
  },
  {
    title: tr('colVersion'),
    key: 'version',
    width: 90,
    render: (row) =>
      h('span', { class: 'text-xs' }, row.effective ? `v${row.effective.version}` : '-'),
  },
  {
    title: tr('colMode'),
    key: 'mode',
    width: 210,
    render: (row) => renderModeCell(row),
  },
  {
    title: tr('colUpdatedAt'),
    key: 'updatedAt',
    width: 170,
    render: (row) =>
      row.effective?.updatedAt ? formatDateTime(row.effective.updatedAt, locale.value) : '-',
  },
  {
    title: tr('colState'),
    key: 'state',
    width: 220,
    render: (row) => renderStateCell(row),
  },
  {
    title: tr('colNote'),
    key: 'note',
    width: 220,
    render: (row) =>
      row.effective?.note
        ? h(
            'span',
            { class: 'line-clamp-2 text-xs', title: row.effective.note },
            row.effective.note,
          )
        : '-',
  },
  {
    title: tr('colActions'),
    key: 'actions',
    width: 170,
    fixed: 'right',
    render: (row) => renderCatalogActions(row),
  },
])

// ── 策略族值编辑器 ────────────────────────────────────────────────────────────

const editorOpen = ref(false)
const editorRow = ref<PolicyCatalogRow | null>(null)
const editorSaving = ref(false)
const editorConflict = ref('')
const editorError = ref('')

function openFamilyEditor(row: PolicyCatalogRow) {
  if (!access.value.canFetchList) return

  editorConflict.value = ''
  editorError.value = ''
  editorRow.value = row
  editorOpen.value = true
}

const editorEditable = computed(() => access.value.canUpdate && editorRow.value?.writable === true)

async function onEditorSubmit(payload: PolicyCenterFamilyUpdateRequest) {
  if (!editorRow.value || editorSaving.value) return

  editorSaving.value = true
  editorConflict.value = ''
  editorError.value = ''
  conflictNotice.value = ''

  try {
    await updatePolicyCenterFamilyValueAPI(payload)
    editorOpen.value = false
    useAppMsgSuccess(tr('saveSuccess'))
    await refreshAfterMutation()
  } catch (error) {
    if (isPolicyCenterConflictError(error)) {
      editorOpen.value = false
      conflictNotice.value = tr('conflictMessage')
      await refreshAfterMutation()
    } else {
      editorError.value = getPolicyCenterErrorMessage(error, tr('requestError'))
    }
  } finally {
    editorSaving.value = false
  }
}

// ── 历史 / 回滚 ───────────────────────────────────────────────────────────────

interface RevisionFilterDraft {
  policyKey: string | null
  kind: string | null
  scopeKey: string
  actorId: string
  from: number | null
  to: number | null
}

const revisionFilterDraft = reactive<RevisionFilterDraft>({
  policyKey: null,
  kind: null,
  scopeKey: '',
  actorId: '',
  from: null,
  to: null,
})
const revisionList = ref<PolicyCenterRevisionListResponse>({ data: [], total: 0 })
const revisionsLoading = ref(false)
const revisionsError = ref('')
const revisionsLoaded = ref(false)
const revisionPage = ref(1)
const revisionPageSize = ref(20)
const revisionPageSizeOptions = [10, 20, 50, 100].map((value) => ({
  value,
  label: String(value),
}))

let revisionsRequestId = 0

async function loadRevisions() {
  if (!access.value.canFetchList) return

  const requestId = ++revisionsRequestId
  revisionsLoading.value = true
  revisionsError.value = ''
  try {
    const response = await listPolicyCenterRevisionsAPI(
      buildPolicyCenterRevisionQuery({
        policyKey: revisionFilterDraft.policyKey,
        scopeKey: revisionFilterDraft.scopeKey,
        kind: revisionFilterDraft.kind,
        actorId: revisionFilterDraft.actorId,
        from: revisionFilterDraft.from,
        to: revisionFilterDraft.to,
        page: revisionPage.value,
        pageSize: revisionPageSize.value,
      }),
    )
    if (requestId !== revisionsRequestId) return
    revisionList.value = response
    revisionsLoaded.value = true
  } catch (error) {
    if (requestId !== revisionsRequestId) return
    revisionsError.value = getPolicyCenterErrorMessage(error, tr('loadError'))
  } finally {
    if (requestId === revisionsRequestId) revisionsLoading.value = false
  }
}

function applyRevisionFilters() {
  revisionPage.value = 1
  void loadRevisions()
}

function resetRevisionFilters() {
  revisionFilterDraft.policyKey = null
  revisionFilterDraft.kind = null
  revisionFilterDraft.scopeKey = ''
  revisionFilterDraft.actorId = ''
  revisionFilterDraft.from = null
  revisionFilterDraft.to = null
  revisionPage.value = 1
  void loadRevisions()
}

function onRevisionPageChange(page: number) {
  revisionPage.value = page
  void loadRevisions()
}

function onRevisionPageSizeChange(size: number) {
  revisionPageSize.value = size
  revisionPage.value = 1
  void loadRevisions()
}

const revisionKindOptions = computed(() =>
  POLICY_REVISION_KIND_ORDER.map((value) => ({
    value,
    label: revisionKindLabel(value),
  })),
)

function renderRevisionDiffSummary(row: PolicyCenterRevision) {
  const diff = normalizeRevisionDiff(row.diff, row.before, row.after)
  const tags: VNode[] = []
  if (diff.changedFields.length > 0) {
    tags.push(
      h(NTag, { size: 'tiny', bordered: false, type: 'warning' }, () =>
        tr('revDiffChanged', { count: diff.changedFields.length }),
      ),
    )
  }
  if (diff.addedFields.length > 0) {
    tags.push(
      h(NTag, { size: 'tiny', bordered: false, type: 'success' }, () =>
        tr('revDiffAdded', { count: diff.addedFields.length }),
      ),
    )
  }
  if (diff.removedFields.length > 0) {
    tags.push(
      h(NTag, { size: 'tiny', bordered: false, type: 'error' }, () =>
        tr('revDiffRemoved', { count: diff.removedFields.length }),
      ),
    )
  }
  if (tags.length === 0) {
    tags.push(h(NTag, { size: 'tiny', bordered: false, type: 'default' }, () => tr('revDiffNone')))
  }
  return h(NSpace, { size: 4, wrap: true }, () => tags)
}

function renderRevisionActions(row: PolicyCenterRevision) {
  return h(NSpace, { size: 4 }, () => [
    h(
      NButton,
      {
        size: 'small',
        tertiary: true,
        disabled: !access.value.canRead,
        title: access.value.canRead ? undefined : tr('noReadPermission'),
        onClick: () => void openRevisionDetail(row),
      },
      () => tr('actionView'),
    ),
    h(
      NButton,
      {
        size: 'small',
        tertiary: true,
        disabled: !access.value.canRollback,
        title: access.value.canRollback ? undefined : tr('noRollbackPermission'),
        onClick: () => void openRollbackModal(row),
      },
      () => tr('actionRollback'),
    ),
  ])
}

const revisionColumns = computed<DataTableColumns<PolicyCenterRevision>>(() => [
  {
    title: tr('revColumnId'),
    key: 'id',
    width: 150,
    render: (row) => h('span', { class: 'font-mono text-xs', title: row.id }, row.id.slice(0, 8)),
  },
  {
    title: tr('revColumnKind'),
    key: 'kind',
    width: 130,
    render: (row) =>
      h(NTag, { size: 'tiny', bordered: false, type: 'info' }, () => revisionKindLabel(row.kind)),
  },
  {
    title: tr('revColumnPolicy'),
    key: 'policyKey',
    width: 220,
    render: (row) => row.policyKey,
  },
  {
    title: tr('revColumnScope'),
    key: 'scope',
    width: 170,
    render: (row) => formatScope(row.scope, tr),
  },
  {
    title: tr('revColumnActor'),
    key: 'actor',
    width: 160,
    render: (row) => row.actorName || row.actorId || tr('revActorSystem'),
  },
  {
    title: tr('revColumnMode'),
    key: 'mode',
    width: 100,
    render: (row) =>
      h(NTag, { size: 'tiny', bordered: false, type: modeTagType(row.mode) }, () =>
        modeLabel(row.mode),
      ),
  },
  {
    title: tr('revColumnVersion'),
    key: 'version',
    width: 90,
    render: (row) => `v${row.version}`,
  },
  {
    title: tr('revColumnDiff'),
    key: 'diff',
    width: 240,
    render: (row) => renderRevisionDiffSummary(row),
  },
  {
    title: tr('revColumnReason'),
    key: 'reason',
    width: 240,
    render: (row) => h('span', { class: 'line-clamp-2 text-xs', title: row.reason }, row.reason),
  },
  {
    title: tr('revColumnCreatedAt'),
    key: 'createdAt',
    width: 170,
    render: (row) => formatDateTime(row.createdAt, locale.value),
  },
  {
    title: tr('revColumnActions'),
    key: 'actions',
    width: 170,
    fixed: 'right',
    render: (row) => renderRevisionActions(row),
  },
])

const revisionDetail = reactive<{
  show: boolean
  loading: boolean
  error: string
  revision: PolicyCenterRevision | null
}>({
  show: false,
  loading: false,
  error: '',
  revision: null,
})

async function openRevisionDetail(row: PolicyCenterRevision) {
  if (!access.value.canRead) return

  revisionDetail.show = true
  revisionDetail.loading = true
  revisionDetail.error = ''
  revisionDetail.revision = null
  try {
    const response = await getPolicyCenterRevisionAPI(row.id)
    revisionDetail.revision = response
  } catch (error) {
    revisionDetail.error = getPolicyCenterErrorMessage(error, tr('detailError'))
  } finally {
    revisionDetail.loading = false
  }
}

const revisionDetailDiff = computed(() => {
  const revision = revisionDetail.revision
  if (!revision) return null
  return normalizeRevisionDiff(revision.diff, revision.before, revision.after)
})

const revisionMergeData = computed(() => ({
  before: revisionDetail.revision ? formatPolicyValueJson(revisionDetail.revision.before) : '',
  after: revisionDetail.revision ? formatPolicyValueJson(revisionDetail.revision.after) : '',
}))

const rollbackModal = reactive<{
  show: boolean
  revision: PolicyCenterRevision | null
  target: 'before' | 'after'
  expectedVersion: number
  reason: string
  loading: boolean
  loadingVersion: boolean
  error: string
}>({
  show: false,
  revision: null,
  target: 'before',
  expectedVersion: 0,
  reason: '',
  loading: false,
  loadingVersion: false,
  error: '',
})

async function resolveRollbackExpectedVersion(revision: PolicyCenterRevision): Promise<number> {
  if (revision.kind === PolicyCenterRevisionKind.MODE) {
    const response = await listPolicyCenterRevisionsAPI({
      policyKey: revision.policyKey,
      scopeKey: canonicalScopeKey(revision.scope),
      kind: PolicyCenterRevisionKind.MODE,
      page: 1,
      pageSize: 1,
    })
    return response.data.length > 0
      ? resolveLatestModeRevisionVersion(response.data)
      : revision.version
  }

  const scope = (revision.scope ?? {}) as Record<string, unknown>
  const query: PolicyCenterEffectiveQuery = { key: revision.policyKey }
  if (typeof scope.realm === 'string') query.realm = scope.realm
  if (typeof scope.clientType === 'string') query.clientType = scope.clientType
  const response = await getPolicyCenterEffectiveAPI(query)
  return resolveCurrentVersionForRevision(revision, response.items) ?? revision.version
}

async function openRollbackModal(row: PolicyCenterRevision) {
  if (!access.value.canRollback) return

  rollbackModal.revision = row
  rollbackModal.target = 'before'
  rollbackModal.expectedVersion = row.version
  rollbackModal.reason = ''
  rollbackModal.error = ''
  rollbackModal.loading = false
  rollbackModal.loadingVersion = true
  rollbackModal.show = true

  const revisionId = row.id
  try {
    const expectedVersion = await resolveRollbackExpectedVersion(row)
    if (rollbackModal.revision?.id === revisionId) {
      rollbackModal.expectedVersion = expectedVersion
    }
  } catch (error) {
    if (rollbackModal.revision?.id === revisionId) {
      rollbackModal.error = getPolicyCenterErrorMessage(error, tr('detailError'))
    }
  } finally {
    if (rollbackModal.revision?.id === revisionId) rollbackModal.loadingVersion = false
  }
}

function setRollbackTarget(value: string | number | boolean) {
  rollbackModal.target = value === 'after' ? 'after' : 'before'
  rollbackModal.error = ''
}

function setRollbackExpectedVersion(value: number | null) {
  rollbackModal.expectedVersion = value ?? 0
  rollbackModal.error = ''
}

async function confirmRollback() {
  const revision = rollbackModal.revision
  if (!revision || rollbackModal.loading || rollbackModal.loadingVersion) return

  rollbackModal.error = ''
  const built = buildPolicyCenterRollbackRequest(
    revision.id,
    {
      target: rollbackModal.target,
      expectedVersion: rollbackModal.expectedVersion,
      reason: rollbackModal.reason,
    },
    tr,
  )
  if (!built.payload) {
    rollbackModal.error = built.errors.join('; ')
    return
  }

  rollbackModal.loading = true
  conflictNotice.value = ''
  try {
    await rollbackPolicyCenterAPI(built.payload)
    rollbackModal.show = false
    useAppMsgSuccess(tr('revRollbackSuccess'))
    await refreshAfterMutation()
  } catch (error) {
    if (isPolicyCenterConflictError(error)) {
      rollbackModal.show = false
      conflictNotice.value = tr('conflictMessage')
      await refreshAfterMutation()
    } else {
      rollbackModal.error = getPolicyCenterErrorMessage(error, tr('requestError'))
    }
  } finally {
    rollbackModal.loading = false
  }
}

// ── 模式 ──────────────────────────────────────────────────────────────────────

const modeEffective = ref<PolicyCenterEffectiveResponse | null>(null)
const modesLoading = ref(false)
const modesError = ref('')
const modesLoaded = ref(false)

let modesRequestId = 0

async function loadModes() {
  if (!access.value.canFetchList) return

  const requestId = ++modesRequestId
  modesLoading.value = true
  modesError.value = ''
  try {
    if (!catalog.value) await loadCatalog()
    const response = await getPolicyCenterEffectiveAPI()
    if (requestId !== modesRequestId) return
    modeEffective.value = response
    modesLoaded.value = true
  } catch (error) {
    if (requestId !== modesRequestId) return
    modesError.value = getPolicyCenterErrorMessage(error, tr('loadError'))
  } finally {
    if (requestId === modesRequestId) modesLoading.value = false
  }
}

const modeRows = computed<PolicyModeRow[]>(() =>
  buildModeRows(catalog.value?.descriptors ?? [], modeEffective.value?.items ?? []),
)

const modeModal = reactive<{
  show: boolean
  row: PolicyModeRow | null
  mode: PolicyCenterMode
  expiresAt: number | null
  expectedVersion: number
  reason: string
  loading: boolean
  loadingVersion: boolean
  error: string
}>({
  show: false,
  row: null,
  mode: PolicyCenterModeConst.ENFORCE,
  expiresAt: null,
  expectedVersion: 0,
  reason: '',
  loading: false,
  loadingVersion: false,
  error: '',
})

async function loadModeExpectedVersion(row: PolicyModeRow): Promise<number> {
  const response = await listPolicyCenterRevisionsAPI({
    policyKey: row.key,
    scopeKey: row.scopeKey,
    kind: PolicyCenterRevisionKind.MODE,
    page: 1,
    pageSize: 1,
  })
  return response.data.length > 0 ? resolveLatestModeRevisionVersion(response.data) : 0
}

async function openModeModal(row: PolicyModeRow) {
  if (!access.value.canUpdate || !row.descriptor?.observeAllowed) return

  modeModal.row = row
  modeModal.mode = row.effective?.configuredMode ?? PolicyCenterModeConst.ENFORCE
  modeModal.expiresAt = isoToTimestamp(row.effective?.modeExpiresAt ?? null)
  modeModal.expectedVersion = row.effective?.version ?? 0
  modeModal.reason = ''
  modeModal.error = ''
  modeModal.loading = false
  modeModal.loadingVersion = true
  modeModal.show = true

  const rowId = `${row.key}:${row.scopeKey}`
  try {
    const expectedVersion = await loadModeExpectedVersion(row)
    if (modeModal.row && `${modeModal.row.key}:${modeModal.row.scopeKey}` === rowId) {
      modeModal.expectedVersion = expectedVersion
    }
  } catch (error) {
    if (modeModal.row && `${modeModal.row.key}:${modeModal.row.scopeKey}` === rowId) {
      modeModal.error = getPolicyCenterErrorMessage(error, tr('detailError'))
    }
  } finally {
    if (modeModal.row && `${modeModal.row.key}:${modeModal.row.scopeKey}` === rowId) {
      modeModal.loadingVersion = false
    }
  }
}

function setModeModalMode(value: string | number | boolean) {
  if (value !== PolicyCenterModeConst.ENFORCE && value !== PolicyCenterModeConst.OBSERVE) return
  modeModal.mode = value
  modeModal.error = ''
  if (value === PolicyCenterModeConst.OBSERVE && modeModal.expiresAt === null) {
    modeModal.expiresAt = Date.now() + 24 * 60 * 60 * 1000
  }
}

function setModeExpiresAt(value: number | null) {
  modeModal.expiresAt = value
  modeModal.error = ''
}

function setModeExpectedVersion(value: number | null) {
  modeModal.expectedVersion = value ?? 0
  modeModal.error = ''
}

function modeTagForRow(row: PolicyModeRow): PolicyCenterMode {
  return row.effective?.mode ?? PolicyCenterModeConst.ENFORCE
}

function renderModeActions(row: PolicyModeRow) {
  const disabled = !access.value.canUpdate
  return h(
    NButton,
    {
      size: 'small',
      tertiary: true,
      disabled,
      title: disabled ? tr('noUpdatePermission') : undefined,
      onClick: () => void openModeModal(row),
    },
    () => tr('actionChangeMode'),
  )
}

const modeColumns = computed<DataTableColumns<PolicyModeRow>>(() => [
  {
    title: tr('modesColumnPolicy'),
    key: 'policy',
    width: 280,
    render: (row) =>
      h('div', { class: 'flex flex-col gap-1' }, [
        h('span', { class: 'font-medium break-all' }, row.key),
        row.descriptor
          ? h(
              'span',
              { class: 'line-clamp-2 text-xs opacity-65', title: row.descriptor.description },
              row.descriptor.description,
            )
          : null,
      ]),
  },
  {
    title: tr('modesColumnScope'),
    key: 'scope',
    width: 160,
    render: (row) => formatScope(row.scope, tr),
  },
  {
    title: tr('modesColumnConfigured'),
    key: 'configured',
    width: 150,
    render: (row) => {
      const configured = row.effective?.configuredMode ?? PolicyCenterModeConst.ENFORCE
      return h(
        NTag,
        {
          size: 'small',
          bordered: false,
          type: modeTagType(configured),
        },
        () => modeLabel(configured),
      )
    },
  },
  {
    title: tr('modesColumnEffective'),
    key: 'effective',
    width: 150,
    render: (row) =>
      h(NTag, { size: 'small', bordered: false, type: modeTagType(modeTagForRow(row)) }, () =>
        modeLabel(modeTagForRow(row)),
      ),
  },
  {
    title: tr('modesColumnExpiresAt'),
    key: 'expiresAt',
    width: 190,
    render: (row) =>
      row.effective?.modeExpiresAt
        ? formatDateTime(row.effective.modeExpiresAt, locale.value)
        : '-',
  },
  {
    title: tr('modesColumnExpired'),
    key: 'expired',
    width: 150,
    render: (row) =>
      row.effective?.modeExpired
        ? h(NTag, { size: 'tiny', bordered: false, type: 'error' }, () => tr('modesExpiredTag'))
        : h('span', { class: 'opacity-50' }, '-'),
  },
  {
    title: tr('modesColumnActions'),
    key: 'actions',
    width: 140,
    fixed: 'right',
    render: (row) => renderModeActions(row),
  },
])

async function confirmMode() {
  const row = modeModal.row
  if (!row || modeModal.loading || modeModal.loadingVersion) return

  modeModal.error = ''
  const built = buildModeUpdateRequest(
    {
      policyKey: row.key,
      scope: row.scope,
      mode: modeModal.mode,
      expiresAt: timestampToIso(modeModal.expiresAt),
      expectedVersion: modeModal.expectedVersion,
      reason: modeModal.reason,
    },
    tr,
  )
  if (!built.payload) {
    modeModal.error = built.errors.join('; ')
    return
  }

  modeModal.loading = true
  conflictNotice.value = ''
  try {
    await updatePolicyCenterModeAPI(built.payload)
    modeModal.show = false
    useAppMsgSuccess(tr('modesSuccess'))
    await refreshAfterMutation()
  } catch (error) {
    if (isPolicyCenterConflictError(error)) {
      modeModal.show = false
      conflictNotice.value = tr('conflictMessage')
      await refreshAfterMutation()
    } else {
      modeModal.error = getPolicyCenterErrorMessage(error, tr('requestError'))
    }
  } finally {
    modeModal.loading = false
  }
}

// ── 限时例外 ──────────────────────────────────────────────────────────────────

const exceptions = ref<PolicyCenterExceptionsResponse | null>(null)
const exceptionsLoading = ref(false)
const exceptionsError = ref('')
const exceptionsLoaded = ref(false)

let exceptionsRequestId = 0

async function loadExceptions() {
  if (!access.value.canFetchList) return

  const requestId = ++exceptionsRequestId
  exceptionsLoading.value = true
  exceptionsError.value = ''
  try {
    const response = await getPolicyCenterExceptionsAPI()
    if (requestId !== exceptionsRequestId) return
    exceptions.value = response
    exceptionsLoaded.value = true
  } catch (error) {
    if (requestId !== exceptionsRequestId) return
    exceptionsError.value = getPolicyCenterErrorMessage(error, tr('loadError'))
  } finally {
    if (requestId === exceptionsRequestId) exceptionsLoading.value = false
  }
}

function getModeRowKey(row: PolicyModeRow): string {
  return `${row.key}:${row.scopeKey}`
}

function getExceptionRowKey(row: PolicyCenterExceptionItem): string {
  return `${row.kind}:${row.id}`
}

const exceptionColumns = computed<DataTableColumns<PolicyCenterExceptionItem>>(() => [
  {
    title: tr('exceptionsColumnKind'),
    key: 'kind',
    width: 190,
    render: (row) => h(NTag, { size: 'tiny', bordered: false, type: 'info' }, () => row.kind),
  },
  {
    title: tr('exceptionsColumnId'),
    key: 'id',
    width: 280,
    render: (row) => h('span', { class: 'break-all text-xs' }, row.id),
  },
  {
    title: tr('exceptionsColumnOwner'),
    key: 'owner',
    width: 160,
    render: (row) => row.owner,
  },
  {
    title: tr('exceptionsColumnReason'),
    key: 'reason',
    width: 240,
    render: (row) => h('span', { class: 'line-clamp-2 text-xs', title: row.reason }, row.reason),
  },
  {
    title: tr('exceptionsColumnExpiresAt'),
    key: 'expiresAt',
    width: 160,
    render: (row) => formatDateTime(row.expiresAt, locale.value),
  },
  {
    title: tr('exceptionsColumnStatus'),
    key: 'status',
    width: 120,
    render: (row) =>
      h(
        NTag,
        {
          size: 'tiny',
          bordered: false,
          type: row.active && !row.expired ? 'success' : 'error',
        },
        () => exceptionStatusLabel(row.active, row.expired),
      ),
  },
  {
    title: tr('exceptionsColumnDetails'),
    key: 'details',
    width: 320,
    render: (row) =>
      h(
        'pre',
        {
          class:
            'm-0 max-h-36 max-w-80 overflow-auto whitespace-pre-wrap break-all rounded border border-gray-3 border-solid bg-gray-1 p-1 text-xs',
        },
        formatPolicyExceptionDetails(row.details),
      ),
  },
])

// ── Tab / 生命周期 ────────────────────────────────────────────────────────────

const activeTabLoading = computed(() => {
  switch (activeTab.value) {
    case 'catalog':
      return catalogTabLoading.value
    case 'revisions':
      return revisionsLoading.value
    case 'modes':
      return modesLoading.value
    case 'exceptions':
      return exceptionsLoading.value
    default:
      return false
  }
})

function ensureTabData(tab: PolicyCenterTab) {
  if (!access.value.canFetchList) return

  if (tab === 'catalog') {
    if (!catalog.value && !catalogLoading.value) void loadCatalog()
    if (!effective.value && !effectiveLoading.value) void loadEffective(appliedFilters.value)
    return
  }
  if (tab === 'revisions') {
    if (!revisionsLoaded.value && !revisionsLoading.value) {
      void (async () => {
        if (!catalog.value) await loadCatalog()
        await loadRevisions()
      })()
    }
    return
  }
  if (tab === 'modes') {
    if (!modesLoaded.value && !modesLoading.value) void loadModes()
    return
  }
  if (tab === 'exceptions') {
    if (!exceptionsLoaded.value && !exceptionsLoading.value) void loadExceptions()
  }
}

async function refreshActiveTab() {
  if (!access.value.canFetchList) return

  if (activeTab.value === 'catalog') await refreshCatalogTab()
  else if (activeTab.value === 'revisions') await loadRevisions()
  else if (activeTab.value === 'modes') await loadModes()
  else if (activeTab.value === 'exceptions') await loadExceptions()
}

async function refreshAfterMutation() {
  const tasks: Promise<void>[] = [loadCatalog(), loadEffective(appliedFilters.value)]
  if (revisionsLoaded.value) tasks.push(loadRevisions())
  if (modesLoaded.value) tasks.push(loadModes())
  await Promise.all(tasks)
}

onMounted(() => {
  if (access.value.canFetchList) {
    void loadCatalog()
    void loadEffective(appliedFilters.value)
    ensureTabData(activeTab.value)
  }
})

watch(
  () => access.value.canFetchList,
  (canFetch) => {
    if (!canFetch) return
    if (!catalog.value && !catalogLoading.value) void loadCatalog()
    if (!effective.value && !effectiveLoading.value) void loadEffective(appliedFilters.value)
    ensureTabData(activeTab.value)
  },
)

watch(activeTab, (tab) => {
  ensureTabData(tab)
})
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
        <NTag v-if="catalog" size="small" :bordered="false" type="info">
          {{ tr('catalogVersion', { version: catalog.version }) }}
        </NTag>
        <NTag v-if="catalog" size="small" :bordered="false" type="default" :title="catalog.hash">
          {{ tr('catalogHash') }}: {{ catalog.hash.slice(0, 12) }}…
        </NTag>
        <NButton
          v-if="activeTab !== 'simulate'"
          :loading="activeTabLoading"
          @click="refreshActiveTab"
        >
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

      <n-tabs v-model:value="activeTab" type="line" animated>
        <n-tab-pane name="catalog" :tab="tr('tabCatalog')">
          <div class="flex flex-col gap-3">
            <div class="flex flex-wrap items-end gap-2">
              <div class="flex flex-col gap-1">
                <n-text depth="3" class="text-xs">{{ tr('filterKey') }}</n-text>
                <n-select
                  v-model:value="filterDraft.key"
                  class="w-64"
                  :options="catalogKeyOptions"
                  clearable
                  filterable
                  :placeholder="tr('filterAll')"
                />
              </div>
              <div class="flex flex-col gap-1">
                <n-text depth="3" class="text-xs">{{ tr('filterRealm') }}</n-text>
                <n-select
                  v-model:value="filterDraft.realm"
                  class="w-36"
                  :options="POLICY_REALM_OPTIONS"
                  clearable
                  :placeholder="tr('filterAll')"
                />
              </div>
              <div class="flex flex-col gap-1">
                <n-text depth="3" class="text-xs">{{ tr('filterClientType') }}</n-text>
                <n-select
                  v-model:value="filterDraft.clientType"
                  class="w-44"
                  :options="POLICY_CLIENT_TYPE_OPTIONS"
                  clearable
                  :placeholder="tr('filterAll')"
                />
              </div>
              <div class="flex flex-col gap-1">
                <n-text depth="3" class="text-xs">{{ tr('filterGroupBy') }}</n-text>
                <n-radio-group v-model:value="groupBy" size="small">
                  <n-radio-button value="boundary">
                    {{ tr('filterGroupByBoundary') }}
                  </n-radio-button>
                  <n-radio-button value="source">{{ tr('filterGroupBySource') }}</n-radio-button>
                </n-radio-group>
              </div>
              <NSpace align="center">
                <NButton type="primary" :loading="catalogTabLoading" @click="applyCatalogFilters">
                  {{ tr('actionApply') }}
                </NButton>
                <NButton :disabled="catalogTabLoading" @click="resetCatalogFilters">
                  {{ tr('actionReset') }}
                </NButton>
              </NSpace>
            </div>

            <n-alert v-if="effective?.readFailed" type="error" :title="tr('readFailedAlert')" />

            <n-alert v-if="catalogError || effectiveError" type="error">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span>{{ catalogError || effectiveError }}</span>
                <NButton size="small" @click="refreshCatalogTab">{{ tr('retry') }}</NButton>
              </div>
            </n-alert>

            <div
              v-if="catalogTabLoading && catalogGroups.length === 0"
              class="flex justify-center py-12"
            >
              <n-spin size="large" />
            </div>

            <n-empty
              v-else-if="catalogGroups.length === 0"
              :description="tr('empty')"
              class="py-12"
            />

            <n-collapse v-else v-model:expanded-names="expandedGroups">
              <n-collapse-item
                v-for="group in catalogGroups"
                :key="group.key"
                :name="group.key"
                :title="groupTitle(group)"
              >
                <n-data-table
                  :columns="catalogColumns"
                  :data="group.rows"
                  :row-key="getCatalogRowKey"
                  :bordered="true"
                  :striped="true"
                  :single-line="false"
                  :scroll-x="2000"
                />
              </n-collapse-item>
            </n-collapse>
          </div>
        </n-tab-pane>

        <n-tab-pane name="revisions" :tab="tr('tabRevisions')">
          <div class="flex flex-col gap-3">
            <div class="flex flex-wrap items-end gap-2">
              <div class="flex flex-col gap-1">
                <n-text depth="3" class="text-xs">{{ tr('revFiltersPolicyKey') }}</n-text>
                <n-select
                  v-model:value="revisionFilterDraft.policyKey"
                  class="w-60"
                  :options="catalogKeyOptions"
                  clearable
                  filterable
                  :placeholder="tr('filterAll')"
                />
              </div>
              <div class="flex flex-col gap-1">
                <n-text depth="3" class="text-xs">{{ tr('revFiltersKind') }}</n-text>
                <n-select
                  v-model:value="revisionFilterDraft.kind"
                  class="w-40"
                  :options="revisionKindOptions"
                  clearable
                  :placeholder="tr('revFilterAllKinds')"
                />
              </div>
              <div class="flex flex-col gap-1">
                <n-text depth="3" class="text-xs">{{ tr('revFiltersScopeKey') }}</n-text>
                <n-input
                  v-model:value="revisionFilterDraft.scopeKey"
                  class="w-52"
                  clearable
                  :placeholder="tr('revFiltersScopeKey')"
                />
              </div>
              <div class="flex flex-col gap-1">
                <n-text depth="3" class="text-xs">{{ tr('revFiltersActorId') }}</n-text>
                <n-input
                  v-model:value="revisionFilterDraft.actorId"
                  class="w-48"
                  clearable
                  :placeholder="tr('revFiltersActorId')"
                />
              </div>
              <div class="flex flex-col gap-1">
                <n-text depth="3" class="text-xs">{{ tr('revFiltersFrom') }}</n-text>
                <n-date-picker
                  v-model:value="revisionFilterDraft.from"
                  type="datetime"
                  clearable
                  class="w-52"
                />
              </div>
              <div class="flex flex-col gap-1">
                <n-text depth="3" class="text-xs">{{ tr('revFiltersTo') }}</n-text>
                <n-date-picker
                  v-model:value="revisionFilterDraft.to"
                  type="datetime"
                  clearable
                  class="w-52"
                />
              </div>
              <NSpace align="center">
                <NButton type="primary" :loading="revisionsLoading" @click="applyRevisionFilters">
                  {{ tr('actionApply') }}
                </NButton>
                <NButton :disabled="revisionsLoading" @click="resetRevisionFilters">
                  {{ tr('actionReset') }}
                </NButton>
              </NSpace>
            </div>

            <n-alert v-if="revisionsError" type="error">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span>{{ revisionsError }}</span>
                <NButton size="small" @click="loadRevisions">{{ tr('retry') }}</NButton>
              </div>
            </n-alert>

            <div
              v-if="revisionsLoading && revisionList.data.length === 0"
              class="flex justify-center py-12"
            >
              <n-spin size="large" />
            </div>

            <n-empty
              v-else-if="revisionList.data.length === 0"
              :description="tr('empty')"
              class="py-12"
            />

            <template v-else>
              <n-data-table
                :columns="revisionColumns"
                :data="revisionList.data"
                :row-key="getRevisionRowKey"
                :bordered="true"
                :striped="true"
                :single-line="false"
                :scroll-x="1900"
              />
              <div class="flex flex-wrap items-center justify-end gap-3">
                <n-text depth="3" class="text-xs">
                  {{ tr('total', { total: revisionList.total }) }}
                </n-text>
                <n-select
                  :value="revisionPageSize"
                  :options="revisionPageSizeOptions"
                  class="w-28"
                  @update:value="onRevisionPageSizeChange"
                />
                <n-pagination
                  :page="revisionPage"
                  :page-size="revisionPageSize"
                  :item-count="revisionList.total"
                  @update:page="onRevisionPageChange"
                />
              </div>
            </template>
          </div>
        </n-tab-pane>

        <n-tab-pane name="modes" :tab="tr('tabModes')">
          <div class="flex flex-col gap-3">
            <div class="flex flex-col gap-1">
              <div class="text-base font-semibold">{{ tr('modesTitle') }}</div>
              <n-text depth="3" class="text-sm">{{ tr('modesDescription') }}</n-text>
            </div>
            <n-alert type="info" :show-icon="false">{{ tr('modesAlwaysEnforceHint') }}</n-alert>

            <n-alert v-if="modesError" type="error">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span>{{ modesError }}</span>
                <NButton size="small" @click="loadModes">{{ tr('retry') }}</NButton>
              </div>
            </n-alert>

            <div v-if="modesLoading && modeRows.length === 0" class="flex justify-center py-12">
              <n-spin size="large" />
            </div>

            <n-empty
              v-else-if="modeRows.length === 0"
              :description="tr('modesEmpty')"
              class="py-12"
            />

            <n-data-table
              v-else
              :columns="modeColumns"
              :data="modeRows"
              :row-key="getModeRowKey"
              :bordered="true"
              :striped="true"
              :single-line="false"
              :scroll-x="1200"
            />
          </div>
        </n-tab-pane>

        <n-tab-pane name="exceptions" :tab="tr('tabExceptions')">
          <div class="flex flex-col gap-3">
            <div class="flex flex-col gap-1">
              <div class="text-base font-semibold">{{ tr('exceptionsTitle') }}</div>
              <n-text depth="3" class="text-sm">{{ tr('exceptionsDescription') }}</n-text>
            </div>
            <n-alert type="info" :show-icon="false">{{ tr('exceptionsReadonlyHint') }}</n-alert>

            <n-alert v-if="exceptionsError" type="error">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span>{{ exceptionsError }}</span>
                <NButton size="small" @click="loadExceptions">{{ tr('retry') }}</NButton>
              </div>
            </n-alert>

            <div v-if="exceptionsLoading && !exceptions" class="flex justify-center py-12">
              <n-spin size="large" />
            </div>

            <template v-else-if="exceptions">
              <div class="flex flex-wrap gap-3">
                <NTag size="large" :bordered="false" type="success">
                  {{ tr('exceptionsActiveCount') }}: {{ exceptions.activeCount }}
                </NTag>
                <NTag size="large" :bordered="false" type="default">
                  {{ tr('exceptionsExpiredCount') }}: {{ exceptions.expiredCount }}
                </NTag>
              </div>

              <n-empty
                v-if="exceptions.items.length === 0"
                :description="tr('exceptionsEmpty')"
                class="py-12"
              />

              <n-data-table
                v-else
                :columns="exceptionColumns"
                :data="exceptions.items"
                :row-key="getExceptionRowKey"
                :bordered="true"
                :striped="true"
                :single-line="false"
                :scroll-x="1500"
              />
            </template>
          </div>
        </n-tab-pane>

        <n-tab-pane name="simulate" :tab="tr('tabSimulate')" display-directive="show:lazy">
          <SimulatePanel :can-simulate="access.canSimulate" />
        </n-tab-pane>
      </n-tabs>
    </template>

    <FamilyEditor
      v-model:show="editorOpen"
      :row="editorRow"
      :editable="editorEditable"
      :saving="editorSaving"
      :conflict-notice="editorConflict"
      :error-message="editorError"
      @submit="onEditorSubmit"
    />

    <WModal
      v-model:show="revisionDetail.show"
      :title="tr('revDetailTitle')"
      width="82%"
      :fullscreen="false"
      :default-button="false"
    >
      <div class="flex flex-col gap-3">
        <n-alert v-if="revisionDetail.error" type="error" :show-icon="true">
          {{ revisionDetail.error }}
        </n-alert>

        <div v-if="revisionDetail.loading" class="flex justify-center py-12">
          <n-spin size="large" />
        </div>

        <template v-else-if="revisionDetail.revision">
          <div class="grid grid-cols-1 gap-2 text-sm md:grid-cols-2">
            <div class="break-all">
              <n-text depth="3">{{ tr('revColumnId') }}：</n-text>
              {{ revisionDetail.revision.id }}
            </div>
            <div>
              <n-text depth="3">{{ tr('revColumnKind') }}：</n-text>
              {{ revisionKindLabel(revisionDetail.revision.kind) }}
            </div>
            <div class="break-all">
              <n-text depth="3">{{ tr('revColumnPolicy') }}：</n-text>
              {{ revisionDetail.revision.policyKey }}
            </div>
            <div>
              <n-text depth="3">{{ tr('revColumnScope') }}：</n-text>
              {{ formatScope(revisionDetail.revision.scope, tr) }}
            </div>
            <div>
              <n-text depth="3">{{ tr('revColumnActor') }}：</n-text>
              {{
                revisionDetail.revision.actorName ||
                revisionDetail.revision.actorId ||
                tr('revActorSystem')
              }}
            </div>
            <div>
              <n-text depth="3">{{ tr('revColumnMode') }}：</n-text>
              {{ modeLabel(revisionDetail.revision.mode) }}
            </div>
            <div>
              <n-text depth="3">{{ tr('revColumnVersion') }}：</n-text>
              v{{ revisionDetail.revision.version }}
            </div>
            <div>
              <n-text depth="3">{{ tr('revColumnCreatedAt') }}：</n-text>
              {{ formatDateTime(revisionDetail.revision.createdAt, locale) }}
            </div>
            <div>
              <n-text depth="3">{{ tr('revEffectiveAt') }}：</n-text>
              {{ formatDateTime(revisionDetail.revision.effectiveAt, locale) }}
            </div>
            <div>
              <n-text depth="3">{{ tr('revExpiresAt') }}：</n-text>
              {{ formatDateTime(revisionDetail.revision.expiresAt, locale) }}
            </div>
            <div class="md:col-span-2">
              <n-text depth="3">{{ tr('revColumnReason') }}：</n-text>
              {{ revisionDetail.revision.reason }}
            </div>
          </div>

          <div v-if="revisionDetailDiff" class="flex flex-col gap-1">
            <div class="font-medium">{{ tr('revDetailDiff') }}</div>
            <div class="flex flex-wrap items-center gap-2">
              <NTag
                v-if="revisionDetailDiff.changedFields.length > 0"
                size="small"
                :bordered="false"
                type="warning"
              >
                {{ tr('revDiffChanged', { count: revisionDetailDiff.changedFields.length }) }}:
                {{ revisionDetailDiff.changedFields.join(', ') }}
              </NTag>
              <NTag
                v-if="revisionDetailDiff.addedFields.length > 0"
                size="small"
                :bordered="false"
                type="success"
              >
                {{ tr('revDiffAdded', { count: revisionDetailDiff.addedFields.length }) }}:
                {{ revisionDetailDiff.addedFields.join(', ') }}
              </NTag>
              <NTag
                v-if="revisionDetailDiff.removedFields.length > 0"
                size="small"
                :bordered="false"
                type="error"
              >
                {{ tr('revDiffRemoved', { count: revisionDetailDiff.removedFields.length }) }}:
                {{ revisionDetailDiff.removedFields.join(', ') }}
              </NTag>
              <NTag
                v-if="
                  revisionDetailDiff.changedFields.length === 0 &&
                  revisionDetailDiff.addedFields.length === 0 &&
                  revisionDetailDiff.removedFields.length === 0
                "
                size="small"
                :bordered="false"
              >
                {{ tr('revDetailNoDiff') }}
              </NTag>
            </div>
          </div>

          <WCodeMirrorMerge
            :before="revisionMergeData.before"
            :after="revisionMergeData.after"
            :height="360"
          />
        </template>
      </div>

      <template #action>
        <NSpace justify="end">
          <NButton @click="revisionDetail.show = false">{{ tr('actionClose') }}</NButton>
        </NSpace>
      </template>
    </WModal>

    <WModal
      v-model:show="rollbackModal.show"
      :title="tr('revRollbackTitle')"
      width="600px"
      :fullscreen="false"
      :default-button="false"
    >
      <div v-if="rollbackModal.revision" class="flex flex-col gap-3">
        <n-alert type="warning" :show-icon="false">{{ tr('revRollbackHint') }}</n-alert>
        <n-alert v-if="rollbackModal.error" type="error" :show-icon="true">
          {{ rollbackModal.error }}
        </n-alert>

        <div class="flex flex-wrap gap-2">
          <NTag size="small" :bordered="false" type="info">
            {{ revisionKindLabel(rollbackModal.revision.kind) }}
          </NTag>
          <NTag size="small" :bordered="false" type="default">
            {{ rollbackModal.revision.policyKey }}
          </NTag>
          <NTag size="small" :bordered="false" type="default">
            {{ formatScope(rollbackModal.revision.scope, tr) }}
          </NTag>
          <NTag size="small" :bordered="false" type="default">
            v{{ rollbackModal.revision.version }}
          </NTag>
        </div>

        <div>
          <div class="mb-1 font-medium">{{ tr('revRollbackTarget') }}</div>
          <n-radio-group
            :value="rollbackModal.target"
            :disabled="rollbackModal.loading"
            @update:value="setRollbackTarget"
          >
            <n-radio-button value="before">{{ tr('revRollbackTargetBefore') }}</n-radio-button>
            <n-radio-button value="after">{{ tr('revRollbackTargetAfter') }}</n-radio-button>
          </n-radio-group>
        </div>

        <div>
          <div class="mb-1 font-medium">{{ tr('revRollbackExpectedVersion') }}</div>
          <n-input-number
            :value="rollbackModal.expectedVersion"
            :min="0"
            :step="1"
            :disabled="rollbackModal.loading || rollbackModal.loadingVersion"
            @update:value="setRollbackExpectedVersion"
          />
          <n-text depth="3" class="mt-1 block text-xs">
            {{
              rollbackModal.loadingVersion
                ? tr('revRollbackLoadingVersion')
                : tr('revRollbackExpectedVersionHint')
            }}
          </n-text>
        </div>

        <div>
          <div class="mb-1 font-medium">{{ tr('revRollbackReason') }}</div>
          <n-input
            v-model:value="rollbackModal.reason"
            type="textarea"
            :placeholder="
              tr('revRollbackReasonPlaceholder', {
                min: CLIENT_POLICY_REASON_MIN_LENGTH,
                max: CLIENT_POLICY_REASON_MAX_LENGTH,
              })
            "
            :maxlength="CLIENT_POLICY_REASON_MAX_LENGTH"
            show-count
            :autosize="{ minRows: 3, maxRows: 5 }"
            :disabled="rollbackModal.loading"
          />
        </div>
      </div>

      <template #action>
        <NSpace justify="end">
          <NButton :disabled="rollbackModal.loading" @click="rollbackModal.show = false">
            {{ tr('actionCancel') }}
          </NButton>
          <NButton
            type="primary"
            :loading="rollbackModal.loading"
            :disabled="rollbackModal.loading || rollbackModal.loadingVersion"
            @click="confirmRollback"
          >
            {{ tr('revRollbackConfirm') }}
          </NButton>
        </NSpace>
      </template>
    </WModal>

    <WModal
      v-model:show="modeModal.show"
      :title="tr('modesEditorTitle')"
      width="620px"
      :fullscreen="false"
      :default-button="false"
    >
      <div v-if="modeModal.row" class="flex flex-col gap-3">
        <n-alert v-if="modeModal.error" type="error" :show-icon="true">
          {{ modeModal.error }}
        </n-alert>

        <div class="flex flex-wrap gap-2">
          <NTag size="small" :bordered="false" type="info">{{ modeModal.row.key }}</NTag>
          <NTag size="small" :bordered="false" type="default">
            {{ formatScope(modeModal.row.scope, tr) }}
          </NTag>
          <NTag size="small" :bordered="false" type="default">
            {{ tr('colVersion') }} v{{ modeModal.row.effective?.version ?? 0 }}
          </NTag>
        </div>

        <div>
          <div class="mb-1 font-medium">{{ tr('modesEditorMode') }}</div>
          <n-radio-group
            :value="modeModal.mode"
            :disabled="modeModal.loading"
            @update:value="setModeModalMode"
          >
            <n-radio-button :value="PolicyCenterModeConst.ENFORCE">
              {{ tr('modeEnforce') }}
            </n-radio-button>
            <n-radio-button :value="PolicyCenterModeConst.OBSERVE">
              {{ tr('modeObserve') }}
            </n-radio-button>
          </n-radio-group>
        </div>

        <div v-if="modeModal.mode === PolicyCenterModeConst.OBSERVE">
          <div class="mb-1 font-medium">{{ tr('modesEditorExpiresAt') }}</div>
          <n-date-picker
            :value="modeModal.expiresAt"
            type="datetime"
            clearable
            class="w-full"
            :disabled="modeModal.loading"
            @update:value="setModeExpiresAt"
          />
          <n-text depth="3" class="mt-1 block text-xs">
            {{ tr('modesEditorExpiresHint') }}
          </n-text>
        </div>

        <div>
          <div class="mb-1 font-medium">{{ tr('modesEditorExpectedVersion') }}</div>
          <n-input-number
            :value="modeModal.expectedVersion"
            :min="0"
            :step="1"
            :disabled="modeModal.loading || modeModal.loadingVersion"
            @update:value="setModeExpectedVersion"
          />
          <n-text depth="3" class="mt-1 block text-xs">
            {{
              modeModal.loadingVersion
                ? tr('revRollbackLoadingVersion')
                : tr('modesEditorExpectedVersionHint')
            }}
          </n-text>
        </div>

        <div>
          <div class="mb-1 font-medium">{{ tr('modesEditorReason') }}</div>
          <n-input
            v-model:value="modeModal.reason"
            type="textarea"
            :placeholder="
              tr('modesEditorReasonPlaceholder', {
                min: CLIENT_POLICY_REASON_MIN_LENGTH,
                max: CLIENT_POLICY_REASON_MAX_LENGTH,
              })
            "
            :maxlength="CLIENT_POLICY_REASON_MAX_LENGTH"
            show-count
            :autosize="{ minRows: 3, maxRows: 5 }"
            :disabled="modeModal.loading"
          />
        </div>
      </div>

      <template #action>
        <NSpace justify="end">
          <NButton :disabled="modeModal.loading" @click="modeModal.show = false">
            {{ tr('actionCancel') }}
          </NButton>
          <NButton
            type="primary"
            :loading="modeModal.loading"
            :disabled="modeModal.loading || modeModal.loadingVersion"
            @click="confirmMode"
          >
            {{ tr('actionSave') }}
          </NButton>
        </NSpace>
      </template>
    </WModal>
  </div>
</template>
