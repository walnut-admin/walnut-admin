# ADR-0038: 值转换下沉组件边界（WithValue 退役）

**Date:** 2026-12-03
**Status:** Accepted

## Context

`WithValue` 是 admin 时代的值转换 HOC：给 Select / Radio / Checkbox 包一层
`value` → `update:value` 的 `valueType` / `valueSeparator` 转换。2026-12-02 它随 HOC 拆包
迁入 `@walnut/hoc`（[hoc-package-plan](../plans/hoc-package-plan.md)），2026-12-03 复核发现
这条包装层在真实消费面上有三个结构性问题：

1. **生产路径绕过**：`Dict` 直接 import 原始 `../Select/index.vue` / `../Radio/index.vue` /
   `../Checkbox/index.vue`，`valueType` / `valueSeparator` 只是作为未声明 props 落到 attrs，
   HOC 从未在字典布尔模式下生效 —— 这是 `sys_shared_status` 回显丢失的直接原因。
2. **值只转一半**：HOC 只转 `value`（表单模型），不转 `options`。`sys_shared_status` 的
   字典 wire 值是字符串 `'true'` / `'false'`，而 boolean 模式下表单模型是 JS 布尔；
   `NSelect` 按选项值严格匹配，布尔 `true` 与字符串 `'true'` 永远不命中。
3. **跨文件 mapped type 让 SFC props 丢失**：`WithValueProp` 是
   `Partial<ExtractPropTypes<typeof WithValueProps>>`，SFC 编译器解析不出继承成员，
   原始组件的 `valueType` / `valueSeparator` 在运行时退化成 attrs 透传；`value` 也不是
   组件自己的 model，而是 HOC 的 `ref`。

另外 HOC 自身还有两个既有 bug：boolean 数组出向原样返回（`'true'` / `'false'` 没转成
JS 布尔），`valueSeparator` + 单选出向对标量调用 `.join()` 直接抛 `TypeError`。

## Decision 1: 值语义 codec 收成纯函数

`@walnut/hoc/valueCodec` 提供 `TypedValueType` / `TypedValueOptions` / `coerceScalar` /
`decodeTypedValue` / `encodeTypedValue`，**不依赖任何组件库**：

- `decodeTypedValue`：表单模型 → 控件期望值（空值归一 `null`、数组逐项转换、
  `multiple + valueSeparator` 的字符串先 split）；
- `encodeTypedValue`：控件值 → 表单模型（布尔标量按字典 wire 协议映射、数组逐项转换后
  按需 join）；
- `coerceScalar`：单值转换，string / number / boolean 三种语义。

codec 是值语义的唯一实现点；测试 `src/valueCodec.test.ts` 覆盖三种 valueType ×
标量 / 数组 × 分隔符 × multiple × 空值 / NaN，并锁住上面两个 HOC bug 的修复。

## Decision 2: 组件用 `defineModel` 在边界接 codec

Radio / Checkbox / Select 的 `value` 改为组件自己的 `defineModel('value', { get, set })`：
get 调 `decodeTypedValue`，set 调 `encodeTypedValue`。props 用**字面量键**声明
（`value` / `multiple` / `valueType` / `valueSeparator`），`valueType` 默认 `'string'`；
`Select` 必须显式把 `multiple` 绑到 `NSelect`（声明成 prop 后不再走 attrs fallthrough）。

公开 API 不变：`value` / `update:value` / `valueType` / `valueSeparator` / `multiple`；
`index.ts` 直接导出 SFC，不再包 `WithValue`。`ICompUI*Props` 同步改为字面量契约。

## Decision 3: 消费侧负责自己的值语义

- `Dict` 的 options computed 按 `componentProps.valueType` 用 `coerceScalar` 映射每个
  option 的 value（boolean 模式下 `'true'` / `'false'` → JS 布尔），三个 renderType
  都吃映射后的 options；三个子组件 import 改走公开入口（`../Radio/index` 等）。
- `ApiSelect` 与 admin 的 `RoleSelect` 去掉 `WithValueProps`，改显式 props 并把
  `valueType` 转发给 `WSelect`。
- `WithValue.tsx` 与 `./WithValue` export 删除；hoc 的 `@walnut/types` /
  `easy-fns-ts` / `lodash-es` 依赖随之清空。

## Decision 4: 布尔字典匹配与 valueSeparator 的边界

- `DictLabel` 与 `Descriptions` 的字典匹配改用 `coerceScalar(..., 'boolean')`：
  字符串 `'true'` / `'false'` 与 JS 布尔互认，非布尔值原样返回，严格相等语义不变。
  表格的布尔列（`WTablePresetStatusColumn` → `WDictLabel`）因此恢复标签渲染。
- `valueSeparator` 描述的是**表单模型的序列化形态**（`'1,2'` ⇄ `['1','2']`），
  不是控件能力；本批仍留在组件 props（API 兼容），迁到 Form codec 登记为
  [架构待办](../monorepo/architecture-todo.md) 的 UI 分层遗留项。

## Alternatives considered

- **保留 `WithValue` 做兼容、只修 Dict**：HOC 唯一的生产入口本来就是被绕过的 Dict，
  保留它只会让两套值语义并存；SFC 的 mapped-type props 丢失问题也不会消失。
- **只删 HOC、不修 boolean options**：布尔模式仍然“只转 model 不转 options”，
  字典回显继续不命中；这不是可接受的中间态。
- **在组件里同时支持 HOC 包装与 `defineModel`**：同一个 `value` 会被转换两次、事件被
  emit 两次，边界无法判定；两者必须二选一。
- **出向对标量也做 `coerce`（严格按 valueType 重写模型类型）**：role 表单的
  `dataScope` 是 number 模型、数值选项、默认 `string` valueType；`String()` 会把模型
  写成 `'1'`，服务端 `IsIn([1..6])` 严格比较会拒收。因此 codec 的出向只对 boolean
  与数组做转换，string / number 标量保持控件回传原值（与旧 HOC 的 emit 一致）。
- **把 valueSeparator 一并迁 Form / 删掉**：属于表单序列化层，不在本批的组件边界内；
  现在删会破坏三个组件的公开 API，登记待办更合适。

## Consequences

- 正面：字典布尔回显恢复（Dict / DictLabel / Descriptions / 表格 status 列）；
  boolean 数组出向与 separator 单选的崩溃修复；`@walnut/hoc` 依赖面缩到
  `@walnut/contract` + `vue` peer；组件入口即 SFC，值语义不再有旁路。
- 中性：默认 `'string'` 下 19 个 `Base:Select` schema、switchRole 的 Radio、gbt_sex
  的 number 模型 + string 选项渲染与改造前一致（改造前逐项核对）。
- 负面：Dict 的 options 现在按 valueType 映射，自定义 number 选项的 Dict 回写类型
  会跟随 valueType（默认 string 时模型会变字符串）；`valueSeparator` 仍是组件 props，
  Form 层的序列化职责尚未收口。
- 约束：新增值语义组件必须走 `valueCodec` + `defineModel`，不得再引入 HOC 包装层；
  `@/` 别名与 `@walnut/ui` 反向依赖的红线不变。

## 2026-12-03 追记：valueSeparator 收口到 Form 层 codec

> 按 ADR 不回溯惯例，正文 Decision / Alternatives 不改写；本追记只声明取代关系与后续事实。

- **Decision 4 中「`valueSeparator` 仍留在组件 props（API 兼容）」已被本批取代**：三个 UI
  包均为 `private: true`、无外部消费者，生产 schema **0 处显式设置**，因此直接删除、不设
  弃用期。Radio / Checkbox / Select / ApiSelect / RoleSelect 不再声明或转发 `valueSeparator`；
  组件的 `value` 只按 `valueType` / `multiple` 转换（`defineModel` 仍接 `valueCodec`）。
- **序列化职责改由 Form 层承担**：`@walnut/hoc/valueCodec` 新增
  `createSeparatorCodec(separator)` —— 只做 string ⇄ array 的 split / join、空值归一 `null`、
  不做 `valueType` 强转。admin Form 的 `formProp.codec`（`FieldCodec`）在 FormItem 绑定层
  decode（模型 → 控件）/ encode（控件 → 模型）model，`extractDefaultFormDataFromSchemas`
  的默认值也先走 encode。规则校验仍读 model 的 wire 值，语义不变。
- **Alternatives 中「把 valueSeparator 一并迁 Form / 删掉」的取舍结论同步失效**：当时保留
  组件 API 的兼容顾虑不成立（见上）；`TypedValueOptions.valueSeparator` 仍留在 `valueCodec`
  内部作为实现基础，但它不再出现在任何组件的公开 props 上。

## Related

- [ADR 0034](./0034-ui-package-phased-rebuild.md) — UI 四包重建与源码直消费
- [ADR 0037](./0037-component-sinking-criteria.md) — composite 组件的准入与下沉判据
- [`packages/platform-web/hoc/README.md`](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/hoc/README.md) —
  `valueCodec` 导出面与异步组件工厂
- [hoc-package-plan](../plans/hoc-package-plan.md) — HOC 建包与 WithValue 迁入的历史计划
- [架构待办](../monorepo/architecture-todo.md) — UI 分层遗留项（`valueSeparator` 迁 Form codec
  已关闭并留证据）
