import type { ICompUICheckboxProps } from '@walnut/ui/components/Checkbox/index'
import type { ICompUIRadioProps } from '@walnut/ui/components/Radio/index'
import type { ICompUISelectProps } from '@walnut/ui/components/Select/index'

interface ICompBusinessDictSelectProps {
  dictType: string
  renderType?: 'select'
  componentProps?: ICompUISelectProps
}

interface ICompBusinessDictCheckboxProps {
  dictType: string
  renderType?: 'checkbox'
  componentProps?: ICompUICheckboxProps
}

interface ICompBusinessDictRadioProps {
  dictType: string
  renderType?: 'radio'
  componentProps?: ICompUIRadioProps
}

export type ICompBusinessDictProps =
  | ICompBusinessDictSelectProps
  | ICompBusinessDictCheckboxProps
  | ICompBusinessDictRadioProps
