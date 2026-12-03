// 值语义（valueType / valueSeparator，实现见 @walnut/hoc/valueCodec）是本组件落 composite 的
// 触发点；值转换已在 SFC 内用 defineModel 接好，不再需要 HOC 包装层。
export { default } from './index.vue'

export type { ICompUICheckboxProps } from './types'
