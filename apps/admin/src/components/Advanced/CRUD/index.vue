<script lang="ts" setup generic="T extends object">
import type { IActionType } from '@walnut/types/universal'
import type { StringOrNumber } from 'easy-fns-ts'
import type { WCrud } from './types'
import type { WForm } from '@/components/UI/Form'
import type { WTable } from '@/components/UI/Table'
import { useProps } from '@walnut/client/hooks/core/useProps'
import { useState } from '@walnut/client/hooks/core/useState'
import { isEmpty, pick } from 'lodash-es'
import { computed, nextTick, ref } from 'vue'
import { useForm } from '@/components/UI/Form'
import { extractDefaultFormDataFromSchemas } from '@/components/UI/Form/src/utils'
import { useTable } from '@/components/UI/Table'
import { useAppStoreSettingDev } from '@/store/modules/setting/setting-dev'
import { useSafeForm } from './useSafeForm'
import { isCrudSubmittableAction, resolveCrudDefaultButton } from './utils'

const props = withDefaults(defineProps<WCrud.Props<T>>(), {
  strictFormData: false,
})

const emit = defineEmits<WCrud.Emits<T>>()

const crudPropsCtx = useProps<WCrud.Props<T>>(props)

const { setProps, getProps } = crudPropsCtx

// ref
const actionType = ref<IActionType>('create')

// create/update form data
const {
  stateRef: formData,
  resetState: resetFormData,
  commit: commitFormData,
} = useState<T>({} as T)

// safe form logic
const { getIsFormModified, onClearStorage, onInitStorage } = useSafeForm(
  formData,
  getProps,
  actionType,
)

const defaultFormDataGenerated = ref(false)
// this is necessary, otherwise reset won't work
function onInitFormData() {
  if (defaultFormDataGenerated.value) return
  const initialFormData = extractDefaultFormDataFromSchemas(getProps.value.formProps!.schemas!)
  formData.value = Object.assign(formData.value!, initialFormData)
  // make this as default form data
  commitFormData()
  defaultFormDataGenerated.value = true
  console.log('[CRUD] Default form data generated', formData.value)
}

// api
const getBaseApi = computed(() => getProps.value.baseAPI!)

// get create/update form data
const getFormData = computed(() =>
  getProps.value.strictFormData
    ? pick(formData.value, [
        // DeepKeyOf<T> 是模板字面量并集（含 a.b 路径），泛型上下文里无法直接断言成 keyof T；
        // 这里只取 schema 声明的顶层 path，运行期过滤完即键名（既有行为，不变）
        ...(getProps.value.formProps?.schemas
          ?.filter((i) => i.formProp?.path)
          .map((i) => i.formProp?.path) as unknown as (keyof T)[]),
        // 有主键的模块把 id 一并带上；无主键行（locale 的 list 行）没有这个键，
        // 运行期 pick 不到即忽略 —— 不能借类型断言把它变回必填
        'id' as keyof T,
      ])
    : formData.value,
)

// get table props
const getTableProps = computed((): WTable.Props<T> => ({
  ...getProps.value.tableProps,

  apiProps: {
    // onBeforeRequest: isFunction(getProps.value.onBeforeRequest)
    //   ? (query) => {
    //       return getProps.value.onBeforeRequest!(query)!

    listApi: getBaseApi.value?.list.bind(getBaseApi.value),

    deleteApi: getBaseApi.value?.delete.bind(getBaseApi.value),

    deleteManyApi: getBaseApi.value?.deleteMany.bind(getBaseApi.value),
  },
}))

// table
const [
  registerTable,
  { onApiList, onApiDelete, onApiDeleteMany, onGetApiListParams, onSetDefaultQueryFormData },
] = useTable<T>(getTableProps)

// get form props
const getFormProps = computed((): WForm.Props<T> => ({
  ...getProps.value.formProps,

  dialogProps: {
    ...getProps.value.formProps?.dialogProps,
    width: getProps.value.formProps?.dialogProps?.width ?? '500px',
    actionType: actionType.value,
    // detail 模式强制隐藏默认 Yes/No：descriptionProps 只读视图不可能提交
    defaultButton: resolveCrudDefaultButton(
      actionType.value,
      getProps.value.formProps?.dialogProps?.defaultButton,
    ),
    closeConfirm: getIsFormModified.value,

    // create/update confirm
    onYes: async (apiHandler, done) => {
      // 兜底：detail 永远不触发接口（只有 create/update 有对应 baseAPI 方法）
      if (!isCrudSubmittableAction(actionType.value)) {
        done()
        return
      }

      // 提交前钩子（如角色表单的 CUSTOM 非叶子部门确认）：返回 false 中止本次提交，
      // 只复位 loading、不关抽屉 —— 用户取消确认后仍可继续修改表单。
      const beforeSubmit = getProps.value.onBeforeFormSubmit
      if (beforeSubmit) {
        let canSubmit = false
        try {
          canSubmit = await beforeSubmit({
            formData: getFormData.value,
            actionType: actionType.value,
          })
        } catch (error) {
          done({ closeModal: false })
          throw error
        }

        if (!canSubmit) {
          done({ closeModal: false })
          return
        }
      }

      await apiHandler(
        // Form API Solution 1
        getBaseApi.value[actionType.value].bind(getBaseApi.value),
        // Form API Solution 2
        // (data) => AppAxios.put({ url: '/system/locale', data }),
        getFormData.value,
      )
      resetFormData()
      onClearStorage()
      await onApiList()
    },
    onNo: (done) => {
      if (
        (getProps.value.safeForm && !getProps.value.safeFormFeedback) ||
        actionType.value !== 'create'
      ) {
        resetFormData()
      }
      done()
    },
  },
}))

// form
const [registerForm, { onOpen }] = useForm(getFormProps)

// open create form
function onOpenCreateForm(generateDefaultFormData = true) {
  if (generateDefaultFormData) {
    // only generate default form data when open create dialog
    onInitFormData()
  }

  actionType.value = 'create'

  // feedback form
  nextTick(() => {
    onInitStorage()
  })

  onOpen()
}

// open and read form
async function onReadAndOpenUpdateForm(id: StringOrNumber) {
  actionType.value = 'update'

  const isDetail = !isEmpty(getFormProps.value.descriptionProps)
  if (isDetail) {
    actionType.value = 'detail'
  }

  onOpen(async (done) => {
    try {
      const res = await getBaseApi.value.read(id)
      formData.value = Object.assign(formData.value, res)

      if (!isDetail) {
        // feedback form
        nextTick(() => {
          onInitStorage()
        })
      }
    } finally {
      done()
    }
  })
}

// emit
emit('hook', {
  setProps,

  onOpenCreateForm,
  onReadAndOpenUpdateForm,
  onDeleteConfirm: onApiDelete,
  onDeleteManyConfirm: onApiDeleteMany,

  onGetFormData: () => formData,
  onGetActionType: () => actionType,

  onApiList,
  onGetApiListParams: () => onGetApiListParams(),
  onSetDefaultQueryFormData,
})

const appStoreSettingDev = useAppStoreSettingDev()
</script>

<template>
  <div :style="{ width: appStoreSettingDev.getCalcContentWidthWithPadding }">
    <!-- @vue-generic {T} -->
    <WTable @hook="registerTable" />

    <!-- @vue-generic {T} -->
    <WForm v-if="getProps.formProps" :model="formData" @hook="registerForm" />
  </div>
</template>
