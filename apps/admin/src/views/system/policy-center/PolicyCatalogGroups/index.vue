<script lang="ts" setup>
import type { DataTableColumns } from 'naive-ui'
import type { PolicyCatalogGroup, PolicyCatalogGroupBy, PolicyCatalogRow } from '../policy-center'
import { NCollapse, NCollapseItem, NDataTable } from 'naive-ui'
import { computed } from 'vue'
import { buildCatalogGroupRenderKey } from '../policy-catalog-group-key'

defineOptions({
  name: 'PolicyCatalogGroups',
})

const props = withDefaults(
  defineProps<{
    groups: readonly PolicyCatalogGroup[]
    columns: DataTableColumns<PolicyCatalogRow>
    rowKey: (row: PolicyCatalogRow) => string
    groupTitle: (group: PolicyCatalogGroup) => string
    groupBy: PolicyCatalogGroupBy
    locale?: string | null
    canUpdate?: boolean
    catalogHash?: string | null
  }>(),
  {
    locale: null,
    canUpdate: false,
    catalogHash: null,
  },
)

const expandedNames = defineModel<string[]>('expandedNames', { required: true })

/**
 * Naive UI `n-collapse-item` 的默认插槽首次渲染后不会随父数据更新，因此把
 * 分组数据/列签名折叠进 `:key`，数据变化时重挂载插槽内的表格（见
 * `buildCatalogGroupRenderKey`）。
 */
const groupItems = computed(() => {
  const columnsSignature = props.columns
    .map((column) => ('title' in column ? String(column.title ?? '') : ''))
    .join('\u0001')

  return props.groups.map((group) => ({
    name: group.key,
    renderKey: buildCatalogGroupRenderKey(group, {
      groupBy: props.groupBy,
      locale: props.locale,
      canUpdate: props.canUpdate,
      catalogHash: props.catalogHash,
      columnsSignature,
    }),
    title: props.groupTitle(group),
    rows: group.rows,
  }))
})
</script>

<template>
  <NCollapse v-model:expanded-names="expandedNames">
    <NCollapseItem
      v-for="group in groupItems"
      :key="group.renderKey"
      :name="group.name"
      :title="group.title"
    >
      <NDataTable
        :columns="columns"
        :data="group.rows"
        :row-key="rowKey"
        :bordered="true"
        :striped="true"
        :single-line="false"
        :scroll-x="2000"
      />
    </NCollapseItem>
  </NCollapse>
</template>
