import type { InputProps } from 'naive-ui'

export interface ICompIconPickerProps extends /* @vue-ignore */ InputProps {
  /**
   * 扁平图标清单（形如 `ant-design:home-outlined`），由宿主注入。
   *
   * 宿主构建期虚拟模块（`virtual:*` 图标清单）的读取收口在薄适配器里；
   * 组件本体只把它当普通数组读，不做模块级缓存 —— 宿主 HMR / 重建自然生效。
   */
  icons: string[]

  /**
   * tab 分组前缀（形如 `ant-design`）。省略时从 `icons` 的 `prefix:` 去重派生。
   *
   * `sets` 里没有任何图标的前缀不渲染 tab；模型值的前缀不在生效分组里时
   * tab 回落 `All`，不会出现「空列表且无激活 tab」的状态。
   */
  sets?: string[]

  /** 每页图标数 */
  pageSize?: number

  preset?: 'input' | 'icon'

  /**
   * 显式声明这三个字段：`@vue-ignore` 让 SFC 编译器忽略 `InputProps`，只有接口字面量里的
   * 成员才会生成运行期 props。默认 undefined ⇒ naive 回落表单项的继承上下文，显式传值优先。
   */
  status?: 'success' | 'warning' | 'error'
  disabled?: boolean
  size?: 'small' | 'medium' | 'large'
}
