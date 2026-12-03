import type { InputProps } from 'naive-ui'

export interface ICompExtraIconPickerProps extends /* @vue-ignore */ InputProps {
  preset?: 'input' | 'icon'

  /**
   * 显式声明这三个字段：`@vue-ignore` 让 SFC 编译器忽略 `InputProps`，只有接口字面量里的
   * 成员才会生成运行期 props。默认 undefined ⇒ naive 回落表单项的继承上下文，显式传值优先。
   */
  status?: 'success' | 'warning' | 'error'
  disabled?: boolean
  size?: 'small' | 'medium' | 'large'
}
