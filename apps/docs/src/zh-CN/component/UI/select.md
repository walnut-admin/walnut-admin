# 下拉框

基于 naive-ui 的[select](https://www.naiveui.com/zh-CN/os-theme/components/select)二次封装。

:::info
naive 本身的 select 已经很强大了，所以对于 select 的封装会变得十分抽象。
:::

## Props

| 名称 | 类型 | 默认值 | 说明 |
| ---- | ---- | ------ | ---- |

## Type

值语义 props（`valueType` / `multiple`）是本组件的公开契约；其余 props 继续透传 naive 的
`SelectProps`。分隔符序列化（`'1,2'` ⇄ 数组）由 Form 层的 `formProp.codec` 负责，
组件不收 separator。

```ts
import type { SelectProps, TooltipProps } from 'naive-ui'

export interface ICompUISelectProps extends SelectProps {
  value?: any
  multiple?: boolean
  valueType?: 'string' | 'number' | 'boolean'
  tooltip?: boolean
  tooltipThreshold?: number
  tooltipProps?: TooltipProps
}
```

## Export

组件直接导出 SFC（`index.ts` → `index.vue`）；`value` 是组件自己的 `defineModel`，
值转换由 `@walnut/hoc/valueCodec` 的 `decodeTypedValue` / `encodeTypedValue` 完成。

```ts
export { default } from './index.vue'
```
