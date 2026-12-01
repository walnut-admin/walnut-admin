<script lang="ts" setup>
import type { SystemLang } from '@walnut/api-types'
import { DictTypeNameConst, SystemPermissions } from '@walnut/contract'
import { langAPI } from '@/api/system/lang'
import { useCRUD } from '@/components/Advanced/CRUD'
import {
  WTablePresetCreatedAtColumn,
  WTablePresetOrderColumn,
  WTablePresetStatusColumn,
  WTablePresetUpdatedAtColumn,
} from '@/components/UI/Table/src/utils/presetColumns'

import { useAppRouterPush } from '@/router/index'

defineOptions({
  name: 'Lang',
})

// locale unique key
const key = 'lang'
const keyField = 'id'

const [register, { onOpenCreateForm, onReadAndOpenUpdateForm }] = useCRUD<SystemLang>({
  baseAPI: langAPI,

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
    ],

    // 服务端 lang 只有 create/read/update/list 四件（CRUD 不工厂化 delete / deleteMany），
    // 历史 auths 里的 `system:lang:delete` / `system:lang:deleteMany` 是无端点的死权限，
    // 随 C3 权限码上收一并移除（seed 的同名菜单行也一并删除）。
    auths: {
      list: SystemPermissions.LANG.LIST,
      create: SystemPermissions.LANG.CREATE,
      read: SystemPermissions.LANG.READ,
      update: SystemPermissions.LANG.UPDATE,
    },

    queryFormProps: {
      localeUniqueKey: key,
      localeWithTable: true,
      span: 6,
      showFeedback: false,
      labelWidth: 100,
      // query form schemas
      schemas: [
        {
          type: 'Base:Input',
          formProp: {
            path: 'lang',
          },
          componentProp: {
            clearable: true,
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
        key: 'lang',
        width: 200,
        fixed: 'left',
      },

      {
        key: 'description',
        width: 200,
      },

      {
        key: 'localePercentage',
        width: 100,
        extendType: 'link',
        formatter: (row) => `${row.process}%`,
        onClick: async (p) => {
          await useAppRouterPush({
            name: 'Locale',
            query: { langId: p.id },
          })
        },
      },

      {
        ...WTablePresetOrderColumn,
        defaultSortOrder: 'ascend',
        sorter: {
          multiple: 1,
          compare: 'default',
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
        width: 100,
        extendType: 'action',
        fixed: 'right',
        columnBuiltInActions: [
          {
            _builtInType: 'read',
            async onPresetClick(rowData) {
              await onReadAndOpenUpdateForm(rowData[keyField]!)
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
    labelWidth: 100,
    xGap: 0,
    dialogProps: {
      title: 'app.base.language',
    },
    // create/update form schemas
    schemas: [
      {
        type: 'Base:Input',
        formProp: {
          path: 'lang',
        },
        componentProp: {
          clearable: true,
        },
      },
      {
        type: 'Base:Input',
        formProp: {
          path: 'description',
        },
        componentProp: {
          clearable: true,
          type: 'textarea',
        },
      },
      {
        type: 'Base:InputNumber',
        formProp: {
          path: 'order',
        },
        componentProp: {
          clearable: true,
          defaultValue: 0,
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
    ],
  },
})
</script>

<template>
  <div>
    <!-- @vue-generic {SystemLang} -->
    <WCRUD @hook="register" />
  </div>
</template>
