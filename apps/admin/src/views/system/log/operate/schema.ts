import type { SystemLogOperate } from '@walnut/api-types'

import type { WForm } from '@/components/UI/Form'
import { DictTypeNameConst } from '@walnut/contract'

export const logOperateFormSchema: WForm.Schema.Item<SystemLogOperate>[] = [
  {
    type: 'Base:Input',
    formProp: {
      path: 'title',
    },
    descriptionProp: {
      span: 1,
    },
  },

  {
    type: 'Business:Dict',
    formProp: {
      path: 'actionType',
    },
    descriptionProp: {
      span: 1,
      type: 'dict',
      typeProps: {
        // actionType 列对应字典 sys_action_type（与 index.vue 的列定义一致）；
        // 原先错用 sys_operate_type，标签取不到值。
        dictType: DictTypeNameConst.SYS_ACTION_TYPE,
      },
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'method',
    },
    descriptionProp: {
      span: 1,
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'userName',
    },
    descriptionProp: {
      span: 1,
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'success',
    },
    descriptionProp: {
      span: 1,
      type: 'dict',
      typeProps: {
        dictType: DictTypeNameConst.SYS_SHARED_SUCCESS,
      },
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'statusCode',
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'url',
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'os',
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'ip',
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'location',
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'browser',
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'invokingMethod',
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'durationMs',
    },
    descriptionProp: { formatter: (ms) => `${ms} ms` },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'requestData',
    },
    descriptionProp: {
      type: 'json',
      typeProps: {
        height: '200px',
      },
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'responseData',
    },
    descriptionProp: {
      type: 'json',
      typeProps: {
        height: '200px',
      },
    },
  },

  {
    type: 'Base:Input',
    formProp: {
      path: 'operatedAt',
    },
  },
]
