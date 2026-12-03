import type { IHooksUseProps } from '@walnut/client/hooks/core/useProps'
import type { DropdownProps } from 'naive-ui'

export interface ICompUIDropdownProps {
  dropdownProps?: DropdownProps
}

export interface ICompUIDropdownInst {
  setProps: IHooksUseProps<ICompUIDropdownProps>['setProps']

  openDropdown: (e: MouseEvent) => void

  closeDropdown: () => void
}
