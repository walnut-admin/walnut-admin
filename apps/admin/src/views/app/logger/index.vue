<script lang="tsx" setup>
import type { AppLogger } from '@walnut/api-types'
import { AppPermissions } from '@walnut/contract'
import { AppLoggerLogType } from '@walnut/contract/audit'
import { computed } from 'vue'
import { appLoggerAPI } from '@/api/app/logger'
import { useCRUD } from '@/components/Advanced/CRUD'
import { useAppI18n } from '@/locales/index'

import AppLoggerLog from './log.vue'

defineOptions({
  name: 'AppLogger',
})

// locale unique key
const localeKey = 'appLogger'
const keyField = 'filePath'

const { t } = useAppI18n()

const [register, { onApiList, onReadAndOpenUpdateForm, onGetFormData }] = useCRUD<AppLogger>({
  baseAPI: appLoggerAPI,

  tableProps: {
    localeUniqueKey: localeKey,
    rowKey: (row) => row[keyField]!,
    striped: true,
    bordered: true,
    singleLine: false,

    auths: {
      list: AppPermissions.LOGGER.LIST,
      read: AppPermissions.LOGGER.READ,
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
            path: 'fileName',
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
        key: 'fileName',
        width: 160,
        extendType: 'link',
        onClick: async (rowData) => {
          await onReadAndOpenUpdateForm(rowData[keyField]!)
        },
      },

      {
        key: 'logType',
        width: 120,
        sorter: {
          multiple: 1,
          compare: 'default',
        },
        filter: true,
        filterMultiple: false,
        // C5：筛选项 = contract 的 AppLoggerLogType 值集（application / error），不再手写镜像
        filterOptions: Object.values(AppLoggerLogType).map((i) => ({
          value: i,
          label: i,
        })),
      },

      {
        key: 'filePath',
        width: 200,
      },

      {
        key: 'fileSize',
        width: 100,
        locale: false,
        title: computed(() => t('app.base.fileSizeKB')),
      },

      {
        key: 'fileMTime',
        width: 160,
      },
    ],
  },

  formProps: {
    dialogPreset: 'modal',
    labelWidth: 0,
    xGap: 0,

    dialogProps: {
      defaultButton: false,
      width: '80%',
      closable: true,
      autoFocus: false,
      fullscreen: false,
      displayDirective: 'if',
      title: computed((): string => {
        const formData = onGetFormData()
        return formData.value.fileName!
      }),
    },

    // create/update form schemas
    schemas: [
      {
        type: 'Base:Render',
        formProp: {
          path: 'fileContent',
        },
        componentProp: {
          render({ formData }) {
            return <AppLoggerLog keyField={keyField} formData={formData}></AppLoggerLog>
          },
        },
      },
    ],
  },
})
</script>

<template>
  <div>
    <!-- @vue-generic {AppLogger} -->
    <WCRUD @hook="register" />
  </div>
</template>
