<script lang="ts" setup>
import type { SystemDictData } from '@walnut/api-types'
import { SystemPermissions } from '@walnut/contract'
import { computed } from 'vue'
import { dictDataAPI } from '@/api/system/dict'
import { useCRUD } from '@/components/Advanced/CRUD'
import {
  WTablePresetCreatedAtColumn,
  WTablePresetOrderColumn,
  WTablePresetStatusColumn,
  WTablePresetUpdatedAtColumn,
} from '@/components/UI/Table/src/utils/presetColumns'
import { useRouterParam } from '@/hooks/web/useRouterParam'
import { useRouterQuery } from '@/hooks/web/useRouterQuery'
import { useAppI18n } from '@/locales/index'

import { useAppRouterPush } from '@/router/index'
import { withErrorBoundary } from '@/utils/error/withErrorBoundary'

defineOptions({
  name: 'DictDetail',
})

const { t } = useAppI18n()

const title = useRouterQuery('name')
const typeId = useRouterParam('id')

// locale unique key
const localeKey = 'dictData'
const keyField = 'id'

// n-page-header 把 onBack 直接交给内部 NButton 的 onClick prop（直接调用）⇒ 用错误边界接住 rejection
const onBack = withErrorBoundary('onBack', async () => {
  await useAppRouterPush({ name: 'Dict', replace: true })
})

const getLocalePrefix = computed(() => `dict.${title.value?.split('.').slice(-1)}.`)

const [register, { onOpenCreateForm, onReadAndOpenUpdateForm, onDeleteConfirm, onGetFormData }] =
  useCRUD<SystemDictData>({
    baseAPI: dictDataAPI,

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
        list: SystemPermissions.DICT.DATA.LIST,
        create: SystemPermissions.DICT.DATA.CREATE,
        read: SystemPermissions.DICT.DATA.READ,
        update: SystemPermissions.DICT.DATA.UPDATE,
        delete: SystemPermissions.DICT.DATA.DELETE,
        deleteMany: SystemPermissions.DICT.DATA.DELETE_MANY,
      },

      queryFormProps: {
        localeUniqueKey: localeKey,
        localeWithTable: true,
        span: 8,
        showFeedback: false,
        labelWidth: 120,
        // query form schemas
        schemas: [
          {
            type: 'Base:Input',
            formProp: {
              path: 'typeId',
            },
            componentProp: {
              defaultValue: typeId,
            },
            visibleProp: {
              vIf: false,
            },
          },

          {
            type: 'Base:Input',
            formProp: {
              path: 'value',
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
          key: 'label',
          width: 240,
          formatter: (row) => t(row.label!),
          ellipsis: {
            tooltip: true,
          },
        },

        {
          key: 'value',
          width: 120,
        },

        {
          ...WTablePresetOrderColumn,
          sorter: {
            multiple: 1,
            compare: 'default',
          },
        },

        {
          key: 'tagType',
          width: 140,
          extendType: 'dict',
          dictType: 'sys_type',
          filter: true,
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
          type: 'Base:Input',
          formProp: {
            path: 'typeId',
          },
          componentProp: {
            clearable: true,
            defaultValue: typeId,
          },
          visibleProp: {
            vShow: false,
          },
        },

        {
          type: 'Extra:LocaleSelect',
          formProp: {
            path: 'label',
          },
          componentProp: {
            prefix: getLocalePrefix,
            presetKey: computed((): string => {
              const formData = onGetFormData()

              const val = formData.value.value

              const key = title.value?.split('.')[2]

              if (val) return `dict.${key}.${val}`

              return `dict.${key}.`
            }),
          },
        },

        {
          type: 'Base:Input',
          formProp: {
            path: 'value',
          },
          componentProp: {
            clearable: true,
          },
        },

        {
          // TODO
          type: 'Base:Select',
          formProp: {
            path: 'tagType',
          },
          componentProp: {
            clearable: true,
            options: [
              {
                value: 'primary',
                label: 'primary',
              },
              {
                value: 'info',
                label: 'info',
              },
              {
                value: 'success',
                label: 'success',
              },
              {
                value: 'warning',
                label: 'warning',
              },
              {
                value: 'error',
                label: 'error',
              },
            ],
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
            dictType: 'sys_shared_status',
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
    <n-card>
      <n-page-header v-if="title" :title="$t(title)" @back="onBack" />
    </n-card>
    <!-- @vue-generic {SystemDictData} -->
    <WCRUD @hook="register" />
  </div>
</template>
