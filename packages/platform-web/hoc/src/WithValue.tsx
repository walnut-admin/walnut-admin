import type { Fn } from '@walnut/types/universal'
import type { BaseDataType, StringOrNumber } from 'easy-fns-ts'
import type { ExtractPropTypes, PropType } from 'vue'
import { DictBooleanValueConst } from '@walnut/contract'
import { omit } from 'lodash-es'
import { defineComponent, ref, watch } from 'vue'

export const WithValueProps = {
  value: [String, Number, Boolean, Array] as PropType<
    string | number | boolean | string[] | number[] | boolean[] | BaseDataType[]
  >,

  multiple: Boolean as PropType<boolean>,

  valueType: {
    type: String as PropType<'string' | 'number' | 'boolean'>,
    default: 'string',
  },

  valueSeparator: String as PropType<string>,
} as const

export type WithValueProp = Partial<ExtractPropTypes<typeof WithValueProps>>

export function WithValue<T>(WrappedComponent: ReturnType<typeof defineComponent>) {
  return defineComponent<WithValueProp & T>({
    name: 'WithValue',

    props: WithValueProps,

    emits: ['update:value'],

    setup(p, { emit, slots }) {
      const v = ref()

      const props = p as unknown as WithValueProp

      const formateDefaultValue = (fn: Fn) => {
        !props.valueSeparator
          ? (v.value = (props.value as string[]).map((ov) => fn(ov)))
          : (v.value =
              props.value &&
              (props.value as string).split(props.valueSeparator).map((ov) => fn(ov)))
      }

      // 字典布尔值协议（`sys_shared_status` 的 seed 值是字符串 'true' / 'false'），
      // 字面量真源在 @walnut/contract/dict —— 别在这里手抄。
      const transformBoolean = (val: any) => {
        if (props.valueType === 'string') {
          if (val === true) return DictBooleanValueConst.TRUE
          if (val === false) return DictBooleanValueConst.FALSE
        }

        if (props.valueType === 'boolean') {
          if (val === DictBooleanValueConst.TRUE) return true
          if (val === DictBooleanValueConst.FALSE) return false
          return val
        }
      }

      watch(
        () => props.value,
        (newV) => {
          if ([null, undefined, '', Number.NaN].includes(newV as any)) {
            v.value = null
            return
          }

          if (props.multiple === true) {
            if (props.valueType === 'string') formateDefaultValue((ov) => ov.toString())
            else if (props.valueType === 'number') formateDefaultValue((ov) => +ov)
            else if (props.valueType === 'boolean')
              formateDefaultValue((ov) => transformBoolean(ov))
          } else {
            if (props.valueType === 'string') v.value = `${newV}`
            else if (props.valueType === 'number') v.value = +newV!
            else if (props.valueType === 'boolean') v.value = transformBoolean(newV)
          }
        },
        {
          deep: true,
          immediate: true,
        },
      )

      const onUpdateValue = (val: StringOrNumber[]) => {
        v.value = val
        emit(
          'update:value',
          props.valueType === 'boolean'
            ? transformBoolean(val)
            : !props.valueSeparator
              ? val
              : val.join(props.valueSeparator),
        )
      }

      return () => (
        <WrappedComponent
          {...omit(props, ['valueType', 'valueSeparator'])}
          value={v.value}
          onUpdateValue={onUpdateValue}
        >
          {slots}
        </WrappedComponent>
      )
    },
  })
}
