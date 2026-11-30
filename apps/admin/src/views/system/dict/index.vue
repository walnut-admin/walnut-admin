<script lang="ts" setup>
import type { SystemDictType } from '@walnut/api-types'
import { DictTypeNameConst, SystemPermissions } from '@walnut/contract'
import { computed } from 'vue'
import { dictTypeAPI } from '@/api/system/dict'
import { useCRUD } from '@/components/Advanced/CRUD'
import {
  WTablePresetCreatedAtColumn,
  WTablePresetStatusColumn,
  WTablePresetUpdatedAtColumn,
} from '@/components/UI/Table/src/utils/presetColumns'
import { useAppI18n } from '@/locales/index'

import { useAppRouterPush } from '@/router/index'

defineOptions({
  name: 'Dict',
})

const { t } = useAppI18n()

// locale unique key
const localeKey = 'dictType'
const keyField = 'id'

const [
  register,
  { onOpenCreateForm, onReadAndOpenUpdateForm, onDeleteConfirm, onGetFormData, onApiList },
] = useCRUD<SystemDictType>({
  baseAPI: dictTypeAPI,

  safeForm: true,
  safeFormFeedback: true,
  safeFormKey: localeKey,
  safeFormUnwantedFields: ['status'],

  tableProps: {
    localeUniqueKey: localeKey,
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
    ],

    auths: {
      list: SystemPermissions.DICT.TYPE.LIST,
      create: SystemPermissions.DICT.TYPE.CREATE,
      read: SystemPermissions.DICT.TYPE.READ,
      update: SystemPermissions.DICT.TYPE.UPDATE,
    },

    queryFormProps: {
      localeUniqueKey: localeKey,
      localeWithTable: true,
      span: 6,
      showFeedback: false,
      labelWidth: 100,
      // query form schemas
      schemas: [
        {
          type: 'Base:Input',
          formProp: {
            path: 'name',
          },
          componentProp: {
            clearable: true,
            onKeyupEnter() {
              onApiList()
            },
          },
        },

        {
          type: 'Base:Input',
          formProp: {
            path: 'type',
          },
          componentProp: {
            clearable: true,
            onKeyupEnter() {
              onApiList()
            },
          },
        },

        {
          type: 'Base:Input',
          formProp: {
            path: 'description',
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
        key: 'index',
        extendType: 'index',
        fixed: 'left',
      },

      {
        key: 'name',
        width: 120,
        titleHelpMessage: true,
        formatter: (row) => t(row.name!),
      },

      {
        key: 'type',
        width: 140,
        extendType: 'link',
        onClick: async (p) => {
          await useAppRouterPush({
            name: 'DictDetail',
            params: { id: p[keyField] },
            query: { name: p.name },
          })
        },
        ellipsis: {
          tooltip: true,
        },
      },

      {
        key: 'dictDataCount',
        width: 100,
      },

      {
        key: 'description',
        width: 200,
        ellipsis: {
          tooltip: true,
        },
      },

      {
        ...WTablePresetStatusColumn,
        sorter: {
          multiple: 2,
          compare: 'default',
        },
      },

      {
        ...WTablePresetCreatedAtColumn,
        sorter: {
          multiple: 3,
          compare: 'default',
        },
      },

      {
        ...WTablePresetUpdatedAtColumn,
        sorter: {
          multiple: 4,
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
    localeUniqueKey: localeKey,
    localeWithTable: true,
    dialogPreset: 'modal',
    baseRules: true,
    labelWidth: 120,
    xGap: 0,
    // create/update form schemas
    schemas: [
      {
        type: 'Extra:LocaleSelect',
        formProp: {
          path: 'name',
        },
        componentProp: {
          prefix: 'dict.name.',
          presetKey: computed((): string => {
            const formData = onGetFormData()

            const type = formData.value.type

            if (type) return `dict.name.${type}`

            return 'dict.name.'
          }),
        },
      },

      {
        type: 'Base:Input',
        formProp: {
          path: 'type',
        },
        componentProp: {
          clearable: true,
        },
      },

      {
        type: 'Business:Dict',
        formProp: {
          path: 'status',
        },
        componentProp: {
          dictType: DictTypeNameConst.SYS_SHARED_STATUS,
          renderType: 'radio',
          defaultValue: true,
          componentProps: {
            button: true,
            valueType: 'boolean',
          },
        },
      },

      {
        type: 'Base:Input',
        formProp: {
          path: 'description',
          rule: false,
        },
        componentProp: {
          clearable: true,
          type: 'textarea',
        },
      },
    ],
  },
})
</script>

<template>
  <div>
    <!-- @vue-generic {SystemDictType} -->
    <WCRUD @hook="register" />
  </div>
</template>
