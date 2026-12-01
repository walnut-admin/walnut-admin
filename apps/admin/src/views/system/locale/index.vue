<script lang="tsx" setup>
import type { SystemLocale } from '@walnut/api-types'
import type { OptionDataItem } from 'easy-fns-ts'
import type { WForm } from '@/components/UI/Form'
import { SystemPermissions } from '@walnut/contract'
import { computed, onActivated, onBeforeMount, onMounted, ref, watch } from 'vue'
import { localeAPI } from '@/api/system/locale'
import { useCRUD } from '@/components/Advanced/CRUD'
import {
  WTablePresetCreatedAtColumn,
  WTablePresetUpdatedAtColumn,
} from '@/components/UI/Table/src/utils/presetColumns'
import { useRouterQuery } from '@/hooks/web/useRouterQuery'

import { useAppStoreLocale } from '@/store/modules/app/app-locale'

defineOptions({
  name: 'Locale',
})

const appStoreLocale = useAppStoreLocale()
const localeKey = useRouterQuery('localeKey')
const langId = useRouterQuery('langId')

// locale unique key
const key = 'locale'
// D16②：列表行是按 i18n key 分组的聚合行，分组键叫 groupKey（不是主键 id）；
// 行 key 与 read/delete 的路径参数都用它（locale 的 CRUD 本来就按 key 操作）
const keyField = 'groupKey'

/**
 * list 的**查询面**比行多两个文档级过滤字段：`value` / `langId` 由 server 从 filters
 * 里摘出来单独下传（locale.service.list），不落在行上。WTable 的 query 模型复用 T，
 * 这里把查询面并进 CRUD 泛型（行字段一个不少，两个过滤键可选）。
 */
type SystemLocaleQuery = SystemLocale & {
  value?: string | null
  langId?: string | null
}

const langList = ref<OptionDataItem[]>([])
onBeforeMount(async () => {
  langList.value = await appStoreLocale.onGetLangList()
})

const [
  register,
  {
    onOpenCreateForm,
    onReadAndOpenUpdateForm,
    onDeleteConfirm,
    onDeleteManyConfirm,
    onGetFormData,
    onApiList,
    onSetDefaultQueryFormData,
  },
] = useCRUD<SystemLocaleQuery>({
  baseAPI: localeAPI,

  safeForm: true,
  safeFormFeedback: true,
  safeFormKey: key,
  safeFormUnwantedFields: ['status'],

  tableProps: {
    localeUniqueKey: key,
    rowKey: (row) => row[keyField]!,
    striped: true,
    bordered: true,
    singleLine: false,

    headerLeftBuiltInActions: [
      {
        _builtInType: 'create',
        onPresetClick() {
          onOpenCreateForm()
        },
      },
      {
        _builtInType: 'delete',
        onPresetClick() {
          onDeleteManyConfirm()
        },
      },
    ],

    auths: {
      list: SystemPermissions.LOCALE.LIST,
      create: SystemPermissions.LOCALE.CREATE,
      read: SystemPermissions.LOCALE.READ,
      update: SystemPermissions.LOCALE.UPDATE,
      delete: SystemPermissions.LOCALE.DELETE,
      deleteMany: SystemPermissions.LOCALE.DELETE_MANY,
    },

    queryFormProps: {
      localeUniqueKey: key,
      localeWithTable: true,
      span: 6,
      showFeedback: false,
      labelWidth: 90,
      // query form schemas
      schemas: [
        {
          type: 'Base:Select',
          formProp: {
            path: 'langId',
          },
          componentProp: {
            defaultValue: langId,
            options: langList as unknown as any[],
            clearable: true,
            onUpdateValue(v: string) {
              v && onApiList()
            },
            onClear() {
              if (langId.value) {
                langId.value = undefined
              } else {
                onSetDefaultQueryFormData({ langId: null })
                onApiList()
              }
            },
          },
        },

        {
          type: 'Base:Select',
          formProp: {
            path: 'key',
          },
          componentProp: {
            clearable: true,
            tag: true,
            filterable: true,
            options: ['app.', 'sys.', 'form.', 'table.', 'dict.'].map((i) => ({
              value: i,
              label: i,
            })),
            onUpdateValue() {
              onApiList()
            },
          },
        },

        {
          type: 'Base:Input',
          formProp: {
            path: 'value',
          },
          componentProp: {
            clearable: true,
            onKeyupEnter() {
              onApiList()
            },
          },
        },

        {
          type: 'Extend:Query',
        },
      ],
    },

    // table columns
    columns: [
      {
        key: 'selection',
        type: 'selection',
        fixed: 'left',
      },

      {
        key: 'index',
        extendType: 'index',
        fixed: 'left',
      },

      {
        key: 'key',
        width: 300,
        sorter: {
          multiple: 1,
          compare: 'default',
        },
        fixed: 'left',
      },

      {
        key: 'process',
        width: 100,
        formatter: (row) => `${(row.process! * 100).toFixed(2)}%`,
      },

      {
        ...WTablePresetCreatedAtColumn,
        sorter: {
          multiple: 2,
          compare: 'default',
        },
      },

      {
        ...WTablePresetUpdatedAtColumn,
        defaultSortOrder: 'descend',
        sorter: {
          multiple: 3,
          compare: 'default',
        },
      },

      {
        key: 'action',
        width: 160,
        extendType: 'action',
        fixed: 'right',
        columnBuiltInActions: [
          {
            _builtInType: 'read',
            async onPresetClick(rowData) {
              const formData = onGetFormData()
              formData.value = Object.assign(formData.value, { oldKey: rowData.key })
              await onReadAndOpenUpdateForm(rowData[keyField]!)
            },
          },
          {
            _builtInType: 'delete',
            async onPresetClick(rowData) {
              await onDeleteConfirm(rowData[keyField]!)
            },
          },
        ],
      },
    ],
  },

  formProps: {
    localeUniqueKey: key,
    localeWithTable: true,
    dialogPreset: 'modal',
    baseRules: true,
    labelWidth: 120,
    xGap: 0,
    // @ts-expect-error create/update form schemas
    schemas: computed<WForm.Schema.Item<SystemLocaleQuery>[]>(() => [
      {
        type: 'Base:Input',
        formProp: {
          path: 'key',
        },
        componentProp: {
          clearable: true,
          defaultValue: localeKey.value,
        },
      },

      ...langList.value.map<WForm.Schema.Item<SystemLocaleQuery>>((i) => ({
        type: 'Base:Input',
        formProp: {
          path: i.value as keyof SystemLocaleQuery,
          label: i.label,
          locale: false,
          rule: false,
        },
        componentProp: {
          clearable: true,
          type: 'textarea',
        },
      })),
    ]),
  },
})

watch(langId, (v) => {
  onSetDefaultQueryFormData({ langId: v ?? null })
  onApiList()
})

onMounted(() => {
  const id = setTimeout(() => {
    if (localeKey.value) {
      onOpenCreateForm(false)
    }
    clearTimeout(id)
  }, 1000)
})

onActivated(() => {
  if (localeKey.value) {
    onOpenCreateForm(false)
  }
})
</script>

<template>
  <div>
    <!-- @vue-generic {SystemLocaleQuery} -->
    <WCRUD @hook="register" />
  </div>
</template>
