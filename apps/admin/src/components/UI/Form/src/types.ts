import type { IHooksUseProps } from '@walnut/client/hooks/core/useProps'
import type { DeepKeyOf } from '@walnut/client/types/vue-object-key'
import type { IDeepMaybeRef } from '@walnut/client/types/vue-ref'
import type { ShortEmits } from '@walnut/types/object-key'
import type { Fn, IActionType } from '@walnut/types/universal'
import type { ICompUIButtonConfirmProps } from '@walnut/ui-composite/components/ButtonConfirm/index'
import type { ICompUIButtonGroupProps } from '@walnut/ui-composite/components/ButtonGroup/index'
import type { ICompUICheckboxProps } from '@walnut/ui-composite/components/Checkbox/index'
import type { ICompUIRadioProps } from '@walnut/ui-composite/components/Radio/index'
import type { ICompUISelectProps } from '@walnut/ui-composite/components/Select/index'
import type { ICompUITreeSelectProps } from '@walnut/ui-composite/components/TreeSelect/index'
// ui types
import type { ICompUIButtonProps } from '@walnut/ui/components/Button/index'
import type { ICompUIDatePickerProps } from '@walnut/ui/components/DatePicker/index'
import type { ICompUIDynamicTagsProps } from '@walnut/ui/components/DynamicTags/index'
import type { ICompUIInputNumberProps } from '@walnut/ui/components/InputNumber/index'
import type { ICompUISwitchProps } from '@walnut/ui/components/Switch/index'
import type { ICompUITimePickerProps } from '@walnut/ui/components/TimePicker/index'
import type { BaseDataType, Recordable, StringOrNumber } from 'easy-fns-ts'
// raw
import type {
  DynamicInputProps,
  FormInst,
  FormItemProps,
  FormItemRule,
  FormRules,
  FormSize,
  InputOtpProps,
  SliderProps,
} from 'naive-ui'
import type { ComputedRef, CSSProperties, Ref, VNode } from 'vue'

import type { ICompUIButtonRetryProps } from '@walnut/ui-composite/components/ButtonRetry/index'

// business
import type { ICompUIAreaCascaderProps } from '@walnut/ui-composite/components/AreaCascader/index'
import type {
  ICompUIDescriptionProps,
  ICompUIDescriptionsItem,
} from '@walnut/ui-composite/components/Descriptions/index'
import type { ICompUIDrawerProps } from '@walnut/ui-composite/components/Drawer/index'
import type { ICompUIModalProps } from '@walnut/ui-composite/components/Modal/index'
import type { ICompUIColorPickerProps } from '@walnut/ui/components/ColorPicker/index'
import type { ICompUIInputProps } from '@walnut/ui/components/Input/index'
import type { ICompUITreeProps } from '../../Tree'
// extend
import type { ICompUIFormItemExtendDividerProps } from './components/Extend/Divider'
import type { ICompUIFormItemExtendQueryProps } from './components/Extend/Query'

// extra
import type { ICompExtraEmailInputProps } from '@walnut/ui-composite/components/EmailInput/index'
import type { ICompExtraVerifyCodeProps } from '@walnut/ui-composite/components/VerifyCode/index'
import type { ICompExtraTransitionProps } from '@walnut/ui-motion/components/Transition/index'
import type { ValueOfAppConstTransitionName } from '@walnut/ui-motion/const/transition'
import type { ICompVendorJSONEditorProps } from '@walnut/ui-plugin/components/JSONEditor/index'
import type { ICompExtraPasswordProps } from '@walnut/ui-plugin/components/Password/index'
import type { ICompExtraPhoneNumberInputProps } from '@walnut/ui-plugin/components/PhoneNumberInput/index'
import type { ICompVendorTinymceProps } from '@walnut/ui-plugin/components/Tinymce/index'
import type { ICompBusinessDictProps } from '@/components/Business/Dict'
import type { ICompExtraIconPickerProps } from '@/components/Extra/IconPicker'
import type { ICompExtraLocaleSelectProps } from '@/components/Extra/LocaleSelect'

// naive-ui 根入口不导出 LabelAlign / LabelPlacement（只在 form/src/interface 私有路径），
// 从公开的 FormItemProps 派生。
type LabelAlign = NonNullable<FormItemProps['labelAlign']>
type LabelPlacement = NonNullable<FormItemProps['labelPlacement']>

export declare type RuleType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'method'
  | 'regexp'
  | 'integer'
  | 'float'
  | 'array'
  | 'object'
  | 'enum'
  | 'date'
  | 'url'
  | 'hex'
  | 'email'
  | 'pattern'
  | 'any'

/**
 * 表单字段 codec：表单模型（model，wire 形态）与控件值之间的双向转换。
 *
 * - `decode`：**模型 → 控件**。FormItem 从 model 读出值后、交给控件之前调用；
 * - `encode`：**控件 → 模型**。控件回传值后、写回 model 之前调用。
 *
 * 为空的一侧原样透传（无 codec 的表单项行为零变化）。codec 只挂在 `formProp` 上、
 * 只服务 FormItem 的绑定层，不会透传给 `n-form-item` 或控件组件。
 */
export interface FieldCodec {
  decode?: (modelValue: any) => any
  encode?: (controlValue: any) => any
}

export declare namespace WForm {
  type FormDialogPreset = 'modal' | 'drawer'

  type LocaleType = 'origin' | 'helpMsg' | 'rule' | 'placeholder'

  type MaybeBooleanField = 'vIf' | 'vShow'

  type DictComponentType = 'select' | 'checkbox' | 'radio'

  type FormVisibleMode = 'no-move' | 'auto-forward'

  type FormScopeGlobalFields =
    | 'transitionProp.transitionName'
    | 'visibleProp.visibleMode'
    | 'gridProp.span'

  type DefaultValue = BaseDataType | BaseDataType[] | undefined | null

  type onFinishFormLoadingCallback = Fn<Params.Dialog.FinishLoading, void | Promise<void>>

  /**
   * @description callback function
   */
  type FormFnCallback<T = any, R = void> = ({
    formData,
    formProps,
  }: {
    formData: T
    formProps?: Schema.SchemaItemFormProps<T>
  }) => R

  /**
   * @description set table props
   */
  type SetFormProps<T> = IHooksUseProps<Props<T>>['setProps']

  /**
   * @description Inst
   */
  namespace Inst {
    type NFormInst = FormInst

    interface DialogInst {
      onOpen: (beforeHook?: (done: Fn) => void) => Promise<void> | void
      onClose: Fn
    }

    interface ExtendInst<T> {
      setProps: SetFormProps<T>
    }

    interface WFormInst<T> extends Omit<NFormInst, 'validate'>, DialogInst, ExtendInst<T> {
      // rewrite
      validate: (fields?: (keyof T)[]) => Promise<boolean>

      onYes?: (
        apiHandler: (apiFn: Fn, params: Recordable) => Promise<void>,
        done: (opts?: { closeModal?: boolean }) => void | Promise<void>,
      ) => void | Promise<void>
      onNo?: (close: Fn) => void | Promise<void>
    }
  }

  /**
   * @description Hooks
   */
  namespace Hooks {
    /**
     * `useFormItemId` 的返回值形态。
     *
     * 定义放在 types 侧（hook 反过来依赖 `WForm` 的类型，双向 import 会构成纯类型循环）；
     * hook 侧按本类型标注返回值得以保留「实现必须满足类型」的检查。
     */
    interface ItemId<T> {
      formIdMap: Ref<Map<string, boolean>>
      setFormItemId: (item: Schema.Item<T>, index: number, value: boolean) => void
      getFormItemId: (item: Schema.Item<T>, index: number) => boolean | undefined
      hasFormItemId: (item: Schema.Item<T>, index: number) => boolean
      toggleFormItemId: (item: Schema.Item<T>, index: number) => void
    }

    /**
     * `useFormMethods` 的返回值形态（同上，types 侧持有）。
     */
    interface HookMethods<T> {
      validate: (fields?: (keyof T)[]) => Promise<boolean>
      restoreValidation: () => void
      invalidateLabelWidth: () => void
    }

    namespace UseForm {
      type Props<T> = WForm.Props<T> | ComputedRef<WForm.Props<T>> | IDeepMaybeRef<WForm.Props<T>>

      type Methods<T> = HookMethods<T> & Pick<Inst.WFormInst<T>, 'onOpen' | 'onClose'>

      type ReturnType<T> = [(instance: Inst.WFormInst<T>) => void, Methods<T>]
    }
  }

  interface Props<T> {
    // original
    inline?: boolean
    labelWidth?: StringOrNumber
    labelAlign?: LabelAlign
    labelPlacement?: LabelPlacement
    model?: T
    rules?: FormRules
    disabled?: boolean
    size?: FormSize
    showRequireMark?: boolean
    requireMarkPlacement?: 'left' | 'right' | 'right-hanging'
    showFeedback?: boolean
    showLabel?: boolean

    // custom
    schemas?: WForm.Schema.Item<T>[]
    cols?: number
    span?: number
    xGap?: number
    yGap?: number
    baseRules?: boolean

    /**
     * @description global v-if/v-show form item visible position mode
     */
    visibleMode?: FormVisibleMode

    /**
     * @description global transition name
     */
    transitionName?: ValueOfAppConstTransitionName

    /**
     * @description form item class, including the label and content
     */
    formItemClass?: string

    /**
     * @description class only for form item component
     */
    formItemComponentClass?: string

    /**
     * @description model/drawer form preset
     */
    dialogPreset?: FormDialogPreset

    /**
     * @description model/drawer props
     */
    dialogProps?: (ICompUIModalProps | ICompUIDrawerProps) &
      ICompUIModalProps &
      Partial<Pick<Inst.WFormInst<T>, 'onYes' | 'onNo'>> & {
        /**
         * @description  used to show different dialog title
         */
        actionType?: IActionType
        defaultButton?: boolean
        resizable?: boolean
        defaultWidth?: string
        defaultHeight?: string
        width?: string
        height?: string

        /**
         * @description confirm before dialog closed
         */
        closeConfirm?: boolean

        footerButtons?: ICompUIButtonProps[]
      }

    /**
     * @description locale middle unique key implement with back end messages
     * @example `form.${uniqueKey}.${path}` used for label locale
     * @example `form.${uniqueKey}.${path}.helpMsg` built in for label help message
     * So in this rule, all we need to do is provide a `localeUniqueKey` and config the messages in `Locale Manage`
     * No need to provide a label property in `schema item formProp`, the built in logic will handle the label properly.
     */
    localeUniqueKey?: string

    /**
     * @description Used for form related to a locale table
     */
    localeWithTable?: boolean

    /**
     * @description description props
     */
    descriptionProps?: Omit<ICompUIDescriptionProps, 'items'>
  }

  /**
   * @description Form context
   */
  interface Context<T> {
    formRef: Ref<Inst.NFormInst | null>
    formSchemas: Ref<Schema.Item<T>[]>
    formEvent: ShortEmits<Emits<T>>
    formItemIdCtx: Hooks.ItemId<T>
    formPropsCtx: IHooksUseProps<Props<T>>
  }

  /**
   * @description Form Emits
   */
  interface Emits<T> {
    hook: [inst: Omit<Inst.WFormInst<T>, 'onYes' | 'onNo'> & Inst.DialogInst]
    query: [params: Params.Dialog.FinishLoading]
    reset: [params: Params.Dialog.FinishLoading]
  }

  /**
   * @description Form Params
   */
  namespace Params {
    interface Callback<T = any> {
      formData: T
      formProps?: Schema.SchemaItemFormProps<T>
    }

    namespace Dialog {
      interface FinishLoading {
        done: Fn
      }
    }
  }

  /**
   * @description Form Schema
   */
  namespace Schema {
    interface DomProps {
      style?: CSSProperties
      class?: string
    }

    interface ComponentPropPool<D> {
      // base
      'Base:Render': {
        render: FormFnCallback<D, VNode | VNode[] | string>
      }
      'Base:Slot': Record<string, never>

      // @walnut/ui 已迁 9 类；其余为 admin 留守类型
      'Base:Button': ICompUIButtonProps
      'Base:ButtonConfirm': ICompUIButtonConfirmProps
      'Base:ButtonGroup': ICompUIButtonGroupProps
      'Base:ButtonRetry': ICompUIButtonRetryProps
      'Base:Checkbox': ICompUICheckboxProps
      'Base:ColorPicker': ICompUIColorPickerProps
      'Base:DatePicker': ICompUIDatePickerProps
      'Base:DynamicTags': ICompUIDynamicTagsProps
      'Base:Input': ICompUIInputProps
      'Base:InputNumber': ICompUIInputNumberProps
      'Base:Radio': ICompUIRadioProps
      'Base:Select': ICompUISelectProps
      'Base:Switch': ICompUISwitchProps
      'Base:TimePicker': ICompUITimePickerProps
      'Base:Tree': ICompUITreeProps<D>
      'Base:TreeSelect': ICompUITreeSelectProps

      // @/components/Extra
      'Extra:EmailInput': ICompExtraEmailInputProps
      'Extra:IconPicker': ICompExtraIconPickerProps
      'Extra:LocaleSelect': ICompExtraLocaleSelectProps
      'Extra:Password': ICompExtraPasswordProps
      'Extra:PhoneNumberInput': ICompExtraPhoneNumberInputProps
      'Extra:VerifyCode': ICompExtraVerifyCodeProps
      'Extra:TransitionSelect': ICompUISelectProps

      // raw
      'Raw:DynamicInput': DynamicInputProps
      'Raw:Slider': SliderProps
      'Raw:InputOtp': InputOtpProps

      // business
      'Business:AreaCascader': ICompUIAreaCascaderProps
      'Business:Dict': ICompBusinessDictProps

      // extend
      'Extend:Query': ICompUIFormItemExtendQueryProps
      'Extend:Divider': ICompUIFormItemExtendDividerProps

      'Extend:RoleSelect': {
        multiple?: boolean
        valueSeparator?: string
        valueType?: 'string' | 'number' | 'boolean'
      }

      'Vendor:Tinymce': ICompVendorTinymceProps
      'Vendor:JSONEditor': ICompVendorJSONEditorProps
    }

    type SchemaItemFormProps<T> = Omit<FormItemProps, 'rule' | 'label' | 'path'> & {
      /**
       * @override
       * @description add boolean type to rule
       * Set `rule` false when set `baseRules` true but this form item uses no rule
       */
      rule?: FormItemRule | FormItemRule[] | undefined | boolean

      /**
       * @override
       * @description add boolean type to label
       * Used for dict form item label, set true to use dict type name as form label
       */
      label?: string | boolean

      /**
       * @override
       * @description path typescript support
       */
      path?: DeepKeyOf<T>

      /**
       * @description when using `base-rules`, you can provide a `ruleType` to specific the value type, default would ba a `any`
       * Need to mention that array value must specific a `ruleType: 'array'` to make default rules work
       */
      ruleType?: RuleType

      /**
       * @description normally is string or string array.
       * But with locale implement, need to specify show help message, which means a boolean.
       */
      labelHelpMessage?: string | string[] | boolean

      /**
       * @description Used for locale form item which do not need to locale with the whole form
       * TRUE when localeUniqueKey has value, specify FALSE when no need to locale the label or labelHelpMessage.
       */
      locale?: boolean

      /**
       * @description Used for form related to a locale table
       */
      localeWithTable?: boolean

      /**
       * @description Used for render/slot typed item, whether apply the default base rules
       * @deprecated
       */
      baseRuleApplied?: boolean

      /**
       * @description 模型 ⇄ 控件值的双向 codec（如分隔符字符串 ⇄ 数组）。
       * 见 {@link FieldCodec}；不传时绑定层原样读写 model。
       */
      codec?: FieldCodec
    }

    interface DynamicSchemaItemProps<T extends keyof ComponentPropPool<D>, D, EP = any> {
      /**
       * @description internal flag to control show
       */
      _internalShow?: boolean

      type: T

      componentProp?: ComponentPropPool<D>[T] &
        DomProps & {
          /**
           * @description Even though most naive-ui component already has `defaultValue` prop, some custom components do not have one, so we manually add it to support ts better
           */
          defaultValue?: DefaultValue

          placeholder?: string
        }

      formProp?: SchemaItemFormProps<D>

      /**
       * @description grid prop
       * @link https://www.naiveui.com/zh-CN/os-theme/components/grid#GridItem-Props
       */
      gridProp?: {
        span?: number
        offset?: number
        suffix?: boolean
        class?: string
        style?: CSSProperties
      }

      /**
       * @description Customize form item transition
       */
      transitionProp?: Omit<Partial<ICompExtraTransitionProps>, 'group'>

      /**
       * @description v-if/v-show control
       * Also scoped `visibleMode` supported, override the same global prop on form
       */
      visibleProp?: {
        /**
         * @description v-if control visible
         */
        vIf?: boolean | FormFnCallback<D, boolean>

        /**
         * @description v-show control visible
         */
        vShow?: boolean | FormFnCallback<D, boolean>

        /**
         * @description v-if/v-show form item visible position mode
         */
        visibleMode?: FormVisibleMode
      }

      /**
       * @description Extra Prop placeholder for component
       */
      extraProp?: Partial<EP>

      descriptionProp?: Partial<ICompUIDescriptionsItem<D>>
    }

    namespace SchemaItem {
      type RoleSelectSchema<D> = DynamicSchemaItemProps<'Extend:RoleSelect', D>

      type TinymceSchema<D> = DynamicSchemaItemProps<'Vendor:Tinymce', D>
      type JSONEditorSchema<D> = DynamicSchemaItemProps<'Vendor:JSONEditor', D>

      // base
      type RenderSchema<D> = DynamicSchemaItemProps<'Base:Render', D>
      type SlotSchema<D> = DynamicSchemaItemProps<'Base:Slot', D>

      // ui
      type ButtonSchema<D> = DynamicSchemaItemProps<'Base:Button', D>
      type ButtonConfirmSchema<D> = DynamicSchemaItemProps<'Base:ButtonConfirm', D>
      type ButtonGroupSchema<D> = DynamicSchemaItemProps<'Base:ButtonGroup', D>
      type ButtonRetry<D> = DynamicSchemaItemProps<'Base:ButtonRetry', D>
      type CheckboxSchema<D> = DynamicSchemaItemProps<'Base:Checkbox', D>
      type ColorPickerSchema<D> = DynamicSchemaItemProps<'Base:ColorPicker', D>
      type DatePickerSchema<D> = DynamicSchemaItemProps<'Base:DatePicker', D>
      type DynamicTagsSchema<D> = DynamicSchemaItemProps<'Base:DynamicTags', D>
      type InputSchema<D> = DynamicSchemaItemProps<'Base:Input', D>
      type InputNumberSchema<D> = DynamicSchemaItemProps<'Base:InputNumber', D>
      type RadioSchema<D> = DynamicSchemaItemProps<'Base:Radio', D>
      type SelectSchema<D> = DynamicSchemaItemProps<'Base:Select', D>
      type SwitchSchema<D> = DynamicSchemaItemProps<'Base:Switch', D>
      type TimePickerSchema<D> = DynamicSchemaItemProps<'Base:TimePicker', D>
      type TreeSchema<D> = DynamicSchemaItemProps<'Base:Tree', D>
      type TreeSelectSchema<D> = DynamicSchemaItemProps<'Base:TreeSelect', D>

      // extra
      type EmailInputSchema<D> = DynamicSchemaItemProps<'Extra:EmailInput', D>
      type IconPickerSchema<D> = DynamicSchemaItemProps<'Extra:IconPicker', D>
      type LocaleSchema<D> = DynamicSchemaItemProps<'Extra:LocaleSelect', D>
      type PasswordSchema<D> = DynamicSchemaItemProps<'Extra:Password', D>
      type PhoneNumberInputSchema<D> = DynamicSchemaItemProps<'Extra:PhoneNumberInput', D>
      type VerifyCodeSchema<D> = DynamicSchemaItemProps<'Extra:VerifyCode', D>
      type TransitionSelectSchema<D> = DynamicSchemaItemProps<'Extra:TransitionSelect', D>

      // raw
      type DynamicInputSchema<D> = DynamicSchemaItemProps<'Raw:DynamicInput', D>
      type SliderSchema<D> = DynamicSchemaItemProps<'Raw:Slider', D>
      type InputOtpSchema<D> = DynamicSchemaItemProps<'Raw:InputOtp', D>

      // business
      type AreaCacaderSchema<D> = DynamicSchemaItemProps<'Business:AreaCascader', D>
      type DictSchema<D> = DynamicSchemaItemProps<'Business:Dict', D>

      // extend
      type QuerySchema<D> = DynamicSchemaItemProps<'Extend:Query', D>
      type DividerSchema<D> = DynamicSchemaItemProps<
        'Extend:Divider',
        D,
        {
          // since sticky element will got a transparent background, so we need to provide a bgColor
          sticky: boolean
          bgColor: string
        }
      >
    }

    type Item<D> =
      | SchemaItem.DividerSchema<D>
      | SchemaItem.RoleSelectSchema<D>
      | SchemaItem.TinymceSchema<D>
      | SchemaItem.JSONEditorSchema<D>

      // base
      | SchemaItem.RenderSchema<D>
      | SchemaItem.SlotSchema<D>

      // ui
      | SchemaItem.ButtonSchema<D>
      | SchemaItem.ButtonConfirmSchema<D>
      | SchemaItem.ButtonGroupSchema<D>
      | SchemaItem.ButtonRetry<D>
      | SchemaItem.CheckboxSchema<D>
      | SchemaItem.ColorPickerSchema<D>
      | SchemaItem.DatePickerSchema<D>
      | SchemaItem.DynamicTagsSchema<D>
      | SchemaItem.InputSchema<D>
      | SchemaItem.InputNumberSchema<D>
      | SchemaItem.RadioSchema<D>
      | SchemaItem.SelectSchema<D>
      | SchemaItem.SwitchSchema<D>
      | SchemaItem.TimePickerSchema<D>
      | SchemaItem.TreeSchema<D>
      | SchemaItem.TreeSelectSchema<D>

      // extra
      | SchemaItem.EmailInputSchema<D>
      | SchemaItem.IconPickerSchema<D>
      | SchemaItem.LocaleSchema<D>
      | SchemaItem.PasswordSchema<D>
      | SchemaItem.PhoneNumberInputSchema<D>
      | SchemaItem.VerifyCodeSchema<D>
      | SchemaItem.TransitionSelectSchema<D>

      // raw
      | SchemaItem.DynamicInputSchema<D>
      | SchemaItem.SliderSchema<D>
      | SchemaItem.InputOtpSchema<D>

      // business
      | SchemaItem.AreaCacaderSchema<D>
      | SchemaItem.DictSchema<D>

      // extend
      | SchemaItem.QuerySchema<D>
  }
}
