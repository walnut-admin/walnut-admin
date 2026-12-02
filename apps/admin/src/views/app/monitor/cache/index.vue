<script lang="tsx" setup>
import type { AppMonitorCache } from '@walnut/api-types'
import { AppPermissions, DictTypeNameConst, WalnutAdminConstAppCacheType } from '@walnut/contract'
import WJSON from '@walnut/ui-composite/components/JSON/index'
import { monitorCacheAPI } from '@/api/app/monitor/cache'
import { useCRUD } from '@/components/Advanced/CRUD'
import { useAppConfirm } from '@/hooks/component/useConfirm'

import { useAppMsgSuccess } from '@/hooks/component/useMessage'

import { useAppI18n } from '@/locales/index'

defineOptions({
  name: 'AppMonitorCache',
})

// locale unique key
const localeKey = 'appCache'
const keyField = 'key'

/**
 * 单条删除在 UI 侧禁用的缓存分类 —— 与 server `cache.service.clear()` 的保护集同口径：
 * `built-in` / `auth` / `system` 属于运行时状态（换掉会踢人 / 丢权限），
 * `controller` / `shared` 是读穿缓存，可安全回收。
 */
const UNDELETABLE_CACHE_TYPES: readonly string[] = [
  WalnutAdminConstAppCacheType.BUILT_IN,
  WalnutAdminConstAppCacheType.AUTH,
  WalnutAdminConstAppCacheType.SYSTEM,
]

const { t } = useAppI18n()

const [register, { onReadAndOpenUpdateForm, onDeleteConfirm, onApiList }] =
  useCRUD<AppMonitorCache>({
    baseAPI: monitorCacheAPI,

    tableProps: {
      localeUniqueKey: localeKey,
      rowKey: (row) => row[keyField]!,
      striped: true,
      bordered: true,
      singleLine: false,

      polling: 10000,

      // clear default built in actions
      headerLeftBuiltInActions: [],

      headerLeftExtraActions: [
        {
          textProp: () => t('app.cache.clear'),
          type: 'error',
          icon: 'ant-design:delete-outlined',
          // 清空端点要 AppPermissions.MONITOR.CACHE.CLEAR（cache.controller.ts），补门禁防 40105
          auth: AppPermissions.MONITOR.CACHE.CLEAR,
          onClick: async () => {
            const { confirmed } = await useAppConfirm(t('app.cache.clear.confirm'))

            if (confirmed) {
              await monitorCacheAPI.clear()
              useAppMsgSuccess()
              await onApiList()
            }
          },
        },
      ],

      auths: {
        list: AppPermissions.MONITOR.CACHE.LIST,
        read: AppPermissions.MONITOR.CACHE.READ,
        delete: AppPermissions.MONITOR.CACHE.DELETE,
      },

      queryFormProps: {
        localeUniqueKey: localeKey,
        localeWithTable: true,
        span: 6,
        showFeedback: false,
        labelWidth: 100,
        schemas: [
          {
            type: 'Base:Input',
            formProp: {
              path: 'key',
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
          key: 'key',
          minWidth: 250,
          sorter: {
            multiple: 1,
            compare: 'default',
          },
          ellipsis: {
            tooltip: {
              contentStyle: {
                maxWidth: '800px',
                maxHeight: '70vh',
              },
            },
          },
        },

        {
          key: 'type',
          width: 250,
          extendType: 'dict',
          dictType: DictTypeNameConst.APP_CACHE_TYPE,
          filter: true,
          useDictNameAsTitle: true,
        },

        {
          key: 'valueBytes',
          width: 140,
          sorter: {
            multiple: 2,
            compare: 'default',
          },
        },

        {
          key: 'expire',
          width: 120,
          sorter: {
            multiple: 3,
            compare: 'default',
          },
        },

        {
          key: 'startTime',
          width: 200,
          sorter: {
            multiple: 4,
            compare: 'default',
          },
        },

        {
          key: 'expireTime',
          width: 200,
          sorter: {
            multiple: 5,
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
              _builtInType: 'detail',
              async onPresetClick(rowData) {
                await onReadAndOpenUpdateForm(rowData[keyField]!)
              },
            },
            {
              _builtInType: 'delete',
              _disabled(rowData) {
                return UNDELETABLE_CACHE_TYPES.includes(rowData.type!)
              },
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
      dialogPreset: 'drawer',
      labelWidth: 0,
      xGap: 0,

      dialogProps: {
        defaultButton: false,
        width: '40%',
        closable: true,
        autoFocus: false,
        actionType: 'detail',
      },

      schemas: [
        {
          type: 'Base:Render',
          formProp: {
            path: 'data',
            showLabel: false,
          },
          componentProp: {
            render({ formData }) {
              // read 端点（/app/monitor/cache/{key}）返回 { value }，与 list 行（AppMonitorCache）不同形
              // （server 无独立 schema，见 DESIGN-ISSUES）；CRUD 把 read 响应装进 formData，按事实取 value
              return (
                <WJSON
                  height="100%"
                  value={(formData as unknown as { value: string }).value}
                ></WJSON>
              )
            },
          },
        },
      ],
    },
  })
</script>

<template>
  <div>
    <!-- @vue-generic {AppMonitorCache} -->
    <WCRUD @hook="register" />
  </div>
</template>
