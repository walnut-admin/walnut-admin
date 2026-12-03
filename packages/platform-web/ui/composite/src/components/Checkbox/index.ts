// 值语义（valueType / multiple，实现见 @walnut/hoc/valueCodec）是本组件落 composite 的
// 触发点；值转换已在 SFC 内用 defineModel 接好，不再需要 HOC 包装层。分隔符序列化归
// Form 层 codec（createSeparatorCodec），组件不收 separator。
export { default } from './index.vue'

export type { ICompUICheckboxProps } from './types'
