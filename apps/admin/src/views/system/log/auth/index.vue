<script lang="ts" setup>
import type { SystemLogAuth } from '@walnut/api-types'
import { DictTypeNameConst, SystemPermissions } from '@walnut/contract'
import { logAuthAPI } from '@/api/system/log'

import { useCRUD } from '@/components/Advanced/CRUD'
import VisitorReadonlyNotice from '@/components/Business/VisitorReadonlyNotice'
import { useVisitorReadonly } from '@/hooks/useVisitorReadonly'

defineOptions({
  name: 'LogAuth',
})

// locale unique key
const localeKey = 'log.auth'
const keyField = 'id'

const { visitorOnly } = useVisitorReadonly()

const [register, { onDeleteManyConfirm, onDeleteConfirm, onApiList, onGetApiListParams }] =
  useCRUD<SystemLogAuth>({
    baseAPI: logAuthAPI,

    tableProps: {
      localeUniqueKey: localeKey,
      rowKey: (row) => row[keyField]!,
      striped: true,
      bordered: true,
      singleLine: false,

      headerLeftBuiltInActions: [
        {
          _builtInType: 'delete',
          onPresetClick() {
            onDeleteManyConfirm()
          },
        },
      ],

      auths: {
        list: SystemPermissions.LOG.AUTH.LIST,
        delete: SystemPermissions.LOG.AUTH.DELETE,
        deleteMany: SystemPermissions.LOG.AUTH.DELETE_MANY,
      },

      queryFormProps: {
        localeUniqueKey: localeKey,
        localeWithTable: true,
        span: 6,
        showFeedback: false,
        labelWidth: 100,
        yGap: 10,
        // query form schemas
        schemas: [
          {
            type: 'Base:Input',
            formProp: {
              path: 'userName',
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
              path: 'location',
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
              path: 'ip',
            },
            componentProp: {
              clearable: true,
              onKeyupEnter() {
                onApiList()
              },
            },
          },

          {
            type: 'Base:DatePicker',
            formProp: {
              path: 'authenticatedAt',
            },
            componentProp: {
              type: 'daterange',
              clearable: true,
              format: 'yyyy-MM-dd',
              valueFormat: 'yyyy-MM-dd',
              // -A 修正：过滤字段是**登录时间** authenticatedAt（daterange ⇒ wire 上是
              // `{ op: 'range', value: [start, end] }`）。旧实现写的是 `authenticated` ——
              // 那是布尔列，日期区间打上去必炸（旧路径实测 50000：boolean ~~* unknown）。
              onUpdateFormattedValue(v: [string, string] | null) {
                const queryFormData = onGetApiListParams()
                queryFormData.value.query = Object.assign(queryFormData.value.query!, {
                  authenticatedAt: v,
                })
              },
            },
          },

          {
            type: 'Extend:Query',
            componentProp: {
              foldable: true,
              defaultFold: true,
              countToFold: 2,
            },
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
          key: 'userName',
          width: 120,
          sorter: {
            multiple: 2,
            compare: 'default',
          },
        },

        {
          key: 'success',
          width: 140,
          sorter: {
            multiple: 3,
            compare: 'default',
          },
          extendType: 'dict',
          dictType: DictTypeNameConst.SYS_SHARED_SUCCESS,
          filter: true,
          filterMultiple: false,
        },

        {
          key: 'type',
          width: 160,
          sorter: {
            multiple: 4,
            compare: 'default',
          },
          extendType: 'dict',
          dictType: DictTypeNameConst.SYS_AUTH_TYPE,
          filter: true,

          // use dict name as column title
          useDictNameAsTitle: true,
        },

        {
          key: 'ip',
          width: 160,
        },

        {
          key: 'location',
          width: 160,
          formatter: (row) => row.location || '-',
          ellipsis: {
            tooltip: true,
          },
        },

        {
          key: 'browser',
          width: 160,
          ellipsis: {
            tooltip: true,
          },
        },

        {
          key: 'os',
          width: 160,
          ellipsis: {
            tooltip: true,
          },
        },

        {
          key: 'msg',
          width: 200,
          ellipsis: {
            tooltip: true,
          },
        },

        {
          key: 'authenticatedAt',
          width: 200,
          sorter: {
            multiple: 1,
            compare: 'default',
          },
          defaultSortOrder: 'descend',
        },

        {
          key: 'action',
          width: 160,
          extendType: 'action',
          fixed: 'right',
          columnBuiltInActions: [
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
  })
</script>

<template>
  <div>
    <VisitorReadonlyNotice v-if="visitorOnly" />
    <template v-else>
      <!-- @vue-generic {SystemLogAuth} -->
      <WCRUD @hook="register" />
    </template>
  </div>
</template>
