import type { CascaderOption } from 'naive-ui'

/**
 * 区域节点：在 naive `CascaderOption` 之上补 `code` / `name` 两个业务字段。
 * 其余字段（pcode / depth / createdAt …）由宿主数据原样透传；包层不依赖 `@walnut/api-types`。
 */
export interface ICompUIAreaCascaderNode extends CascaderOption {
  code: string
  name: string
}

export interface ICompUIAreaCascaderProps {
  depth?: number
  showPath?: boolean
  multiple?: boolean
  /**
   * 加载根层节点（顶层树）。宿主负责绑定自己的根标识
   * （admin 的 area service 顶层 pcode 是 `'0'`）。
   */
  loadRoot: () => Promise<ICompUIAreaCascaderNode[]>
  /** 按父级 `code` 加载子节点 */
  loadChildren: (code: string) => Promise<ICompUIAreaCascaderNode[]>
  /** 按已选 `code` 列表回显完整路径（单选 / 多选共用同一入口） */
  loadFeedback: (codes: string[]) => Promise<ICompUIAreaCascaderNode[]>
}
