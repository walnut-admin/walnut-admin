<script lang="ts" setup>
import type { SystemDeptTree, SystemMenu, SystemRole } from '@walnut/api-types'
import type { IActionType } from '@walnut/types/universal'
import { DataScope, DictTypeNameConst, SystemPermissions } from '@walnut/contract'
import { computed } from 'vue'
import { roleAPI } from '@/api/system/role'
import { useCRUD } from '@/components/Advanced/CRUD'
import {
  WTablePresetCreatedAtColumn,
  WTablePresetOrderColumn,
  WTablePresetStatusColumn,
  WTablePresetUpdatedAtColumn,
} from '@/components/UI/Table/src/utils/presetColumns'
import { AppConstRoles } from '@/const/app'
import { AppConstMenuType } from '@/const/menu'
import { useAppConfirm } from '@/hooks/component/useConfirm'
import { useDeptTree } from '@/hooks/core/useDeptTree'
import { useAppI18n } from '@/locales'

import { useMenuTree } from './useMenuTree'

defineOptions({
  name: 'Role',
})

const { t } = useAppI18n()

// locale unique key
const key = 'role'
const keyField = 'id'

const { getLeftMenu } = useMenuTree()
// 数据权限二期批 2：CUSTOM(2) 档位的部门勾选树
const { getDeptTree } = useDeptTree()

/**
 * 有子部门的部门 id 集合（批 7 / L6 的叶子判定）。useDeptTree 的树数据由后端按
 * parentId 聚合而来，children 非空即非叶子 —— 不另查 `dept/children`，避免多打请求。
 */
function collectNonLeafDeptIds(tree: SystemDeptTree[]): Set<string> {
  const nonLeaf = new Set<string>()

  const walk = (nodes: SystemDeptTree[]): void => {
    for (const node of nodes) {
      const children = node.children ?? []

      if (children.length > 0 && node.id !== undefined) {
        nonLeaf.add(node.id)
      }

      walk(children)
    }
  }

  walk(tree)
  return nonLeaf
}

/**
 * CUSTOM 档位提交前的防呆确认（批 7 / L6）：勾选清单里**存在非叶子部门**时，明示
 * 「CUSTOM 不含子部门、仅勾选的部门本身」。语义不变（不递归），只防「勾父部门以为
 * 含子部门」的误解；取消则中止提交、表单保持打开。
 */
async function onBeforeFormSubmit({
  formData,
  actionType,
}: {
  formData: SystemRole
  actionType: IActionType
}) {
  if (actionType !== 'create' && actionType !== 'update') {
    return true
  }

  if (formData.dataScope !== DataScope.CUSTOM) {
    return true
  }

  const deptIds = formData.deptIds ?? []
  if (deptIds.length === 0) {
    return true
  }

  const nonLeaf = collectNonLeafDeptIds(getDeptTree.value)
  const count = deptIds.filter((id) => nonLeaf.has(id)).length
  if (count === 0) {
    return true
  }

  const { confirmed } = await useAppConfirm(t('table.role.deptIds.nonLeafConfirm', { count }))
  return confirmed
}

const [register, { onOpenCreateForm, onReadAndOpenUpdateForm, onGetActionType, onApiList }] =
  useCRUD<SystemRole>({
    baseAPI: roleAPI,

    strictFormData: true,

    // 批 7 / L6：CUSTOM 勾选含非叶子部门时先确认「不含子部门，仅勾选的部门本身」
    onBeforeFormSubmit,

    safeForm: true,
    safeFormFeedback: true,
    safeFormKey: key,
    safeFormUnwantedFields: ['status'],

    tableProps: {
      // E2E：`role-list-table` 供「只有 list 权限的角色」验证列表可读；`role-create-btn` 验证无 create 权限时隐藏
      testId: 'role-list-table',
      localeUniqueKey: key,
      rowKey: (row) => row[keyField]!,
      striped: true,
      bordered: true,
      singleLine: false,

      headerLeftBuiltInActions: [
        {
          _builtInType: 'create',
          testId: 'role-create-btn',
          onPresetClick() {
            onOpenCreateForm()
          },
        },
      ],

      auths: {
        list: SystemPermissions.ROLE.LIST,
        create: SystemPermissions.ROLE.CREATE,
        read: SystemPermissions.ROLE.READ,
        update: SystemPermissions.ROLE.UPDATE,
      },

      queryFormProps: {
        localeUniqueKey: key,
        localeWithTable: true,
        span: 6,
        showFeedback: false,
        labelWidth: 120,
        // query form schemas
        schemas: [
          {
            type: 'Base:Input',
            formProp: {
              path: 'roleName',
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
          key: 'roleName',
          width: 200,
          sorter: {
            multiple: 5,
            compare: 'default',
          },
        },

        {
          key: 'description',
          width: 200,
          ellipsis: {
            tooltip: true,
          },
        },

        {
          key: 'requireMfa',
          width: 120,
          extendType: 'tag',
          tagProps: (row) => ({
            type: row.requireMfa === true ? 'warning' : 'default',
            size: 'small',
            bordered: false,
          }),
          formatter: (row) => (row.requireMfa === true ? t('table.role.requireMfa') : '-'),
        },

        {
          key: 'isSuper',
          width: 120,
          extendType: 'tag',
          tagProps: (row) => ({
            type: row.isSuper === true ? 'error' : 'default',
            size: 'small',
            bordered: false,
          }),
          formatter: (row) => (row.isSuper === true ? t('table.role.isSuper') : '-'),
        },

        {
          key: 'isReadOnly',
          width: 120,
          extendType: 'tag',
          tagProps: (row) => ({
            type: row.isReadOnly === true ? 'info' : 'default',
            size: 'small',
            bordered: false,
          }),
          formatter: (row) => (row.isReadOnly === true ? t('table.role.isReadOnly') : '-'),
        },

        {
          key: 'isProtected',
          width: 130,
          extendType: 'tag',
          tagProps: (row) => ({
            type: row.isProtected === true ? 'warning' : 'default',
            size: 'small',
            bordered: false,
          }),
          formatter: (row) => (row.isProtected === true ? t('table.role.isProtected') : '-'),
        },

        {
          key: 'usersCount',
          width: 120,
        },

        {
          ...WTablePresetOrderColumn,
          defaultSortOrder: 'ascend',
          sorter: {
            multiple: 4,
            compare: 'default',
          },
        },

        {
          ...WTablePresetStatusColumn,
          sorter: {
            multiple: 3,
            compare: 'default',
          },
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
          sorter: {
            multiple: 1,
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
              _show: (row) => row.roleName !== AppConstRoles.ROOT,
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
      dialogPreset: 'drawer',
      baseRules: true,
      labelWidth: 140,
      xGap: 0,
      // create/update form schemas
      schemas: [
        {
          type: 'Base:Input',
          formProp: {
            path: 'roleName',
            labelHelpMessage: true,
          },
          componentProp: {
            clearable: true,
            disabled: computed((): boolean => onGetActionType().value === 'update'),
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
          // 数据权限二期六档：数值与语义真源在 @walnut/contract 的 DataScope
          // （1=ALL 2=CUSTOM 3=DEPT 4=DEPT_AND_CHILD 5=SELF 6=DEPT_OR_SELF）。
          // CUSTOM 的部门清单即下方 deptIds；CUSTOM 不递归子树、DEPT_AND_CHILD 含自身。
          type: 'Base:Select',
          formProp: {
            path: 'dataScope',
            labelHelpMessage: true,
          },
          componentProp: {
            defaultValue: DataScope.ALL,
            options: [
              { label: t('table.role.dataScope.all'), value: DataScope.ALL },
              { label: t('table.role.dataScope.custom'), value: DataScope.CUSTOM },
              { label: t('table.role.dataScope.dept'), value: DataScope.DEPT },
              { label: t('table.role.dataScope.deptAndChild'), value: DataScope.DEPT_AND_CHILD },
              { label: t('table.role.dataScope.self'), value: DataScope.SELF },
              { label: t('table.role.dataScope.deptOrSelf'), value: DataScope.DEPT_OR_SELF },
            ],
          },
        },
        {
          // CUSTOM 档位的部门清单：只在选中 CUSTOM 时显示（visibleProp.vIf 读 formData）。
          // 提交到角色 create/update 的 deptIds，后端整组替换 sys_role_dept junction。
          // 非 CUSTOM 时该 schema 仍参与 strictFormData 的字段收集，但值保持上次勾选
          type: 'Base:TreeSelect',
          formProp: {
            path: 'deptIds',
            labelHelpMessage: true,
          },
          visibleProp: {
            vIf: ({ formData }) =>
              (formData as { dataScope?: number }).dataScope === DataScope.CUSTOM,
          },
          componentProp: {
            multiple: true,
            defaultValue: [],
            treeSelectProps: {
              options: getDeptTree as unknown as any[],
              keyField: 'id',
              labelField: 'deptName',
              placeholder: t('table.role.deptIds.placeholder'),
            },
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
          type: 'Base:Switch',
          formProp: {
            path: 'requireMfa',
          },
          componentProp: {
            defaultValue: true,
          },
        },
        {
          type: 'Base:Tree',
          formProp: {
            path: 'menus',
            rule: false,
            labelHelpMessage: true,
          },
          componentProp: {
            presetPrefixIcon: true,
            toolbar: true,
            multiple: true,
            maxHeight: '600px',
            defaultValue: [],

            treeProps: {
              data: getLeftMenu as unknown as any[],
              blockLine: true,
              blockNode: true,
              keyField,
              labelField: 'title',
              renderLabel: ({ option }) =>
                option.type === AppConstMenuType.ELEMENT
                  ? ((option as unknown as SystemMenu).meta.permission as string)
                  : (option.title as string),
            },
          },
        },
      ],
    },
  })
</script>

<template>
  <div>
    <!-- @vue-generic {SystemRole} -->
    <WCRUD @hook="register" />
  </div>
</template>
