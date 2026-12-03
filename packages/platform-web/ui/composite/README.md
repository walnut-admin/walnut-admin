# `@walnut/ui-composite`（composite 层）

> Walnut Admin 的 UI **组合层**：在 naive-ui / base 之上**追加契约或能力**（值转换 / 请求 /
> 派生状态 / 文案座位 / 行为增强），产出新的字段或展示契约，**源码直消费**。本包是
> [UI 目录组](../README.md) 的 composite 层成员；六层模型、准入判据与
> 依赖方向矩阵以组容器 README 为真源，本文件只写 composite 层自己的事实。
> 依赖方向单向：`admin → ui-composite → { @walnut/ui, @walnut/ui-motion, @walnut/hoc, @walnut/client, @walnut/contract, @walnut/utils }`；
> 矩阵还允许本层依赖 `@walnut/ui-motion`（P3 已落地）。本包不依赖任何 app，也不反向依赖 admin 的目录层。

|               |                                                                                                                                                                                                    |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 目录          | `packages/platform-web/ui/composite`                                                                                                                                                               |
| 平台 / 运行时 | `platform: web` · `type: ui` · `runtime: dom` + `vue`（`package.json` 的 `walnut` 块）                                                                                                             |
| 消费方式      | 纯源码直消费（JIT）：`exports` 直接指向 `src/*.ts`，**没有构建步骤**（`build` 只是一句 `echo`，turbo 空 `outputs`）                                                                                |
| 依赖          | 运行期 `@walnut/ui` / `@walnut/ui-motion` / `@walnut/client` / `@walnut/contract` / `@walnut/hoc` / `@walnut/types` / `@walnut/utils` / `@vueuse/core` / `easy-fns-ts`；peer 仅 `vue` + `naive-ui` |

## 它是什么

`src/components/<Name>/` 下**多数组件三件**（`index.ts` 导出 + `index.vue` 实现 + `types.ts` 类型）；
无自有 props 类型时可省 `types.ts`，子组件放同目录或 `src/`（如 `TransitionSelect` 复用
`Select`、只留两件）。形态与它在 admin / base 里的原位置逐字一致（迁移是整目录平移，不是文件重组）：

| 组件                 | 形态                                                                                                           | 实际依赖                                                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| ApiSelect            | 请求驱动的远程 Select：分页 / 搜索 / 已选值回填，值走 `valueCodec`                                             | naive-ui · `@walnut/contract` · `@walnut/client` · `@walnut/hoc/valueCodec` · `@walnut/ui/message` · `@walnut/utils` · `@vueuse/core` |
| AppFullScreen        | 全屏切换图标 + tooltip（文案走 `useUiT()` 座位），`index.ts` 走 hoc 异步壳                                     | naive-ui · `@walnut/ui` · `@walnut/hoc`                                                                                               |
| AppNotAuthorized     | 403 结果页（标题 / 描述走 `useUiT()` 座位）                                                                    | naive-ui · `@walnut/ui`                                                                                                               |
| Radio                | options → `n-radio-group` / `n-space` / `n-radio`，值走 `valueCodec`                                           | naive-ui · `@walnut/hoc/valueCodec`                                                                                                   |
| Checkbox             | options → `n-checkbox-group` / `n-space` / `n-checkbox`，值走 `valueCodec`                                     | naive-ui · `@walnut/hoc/valueCodec`                                                                                                   |
| Select               | tooltip 化的 `renderOption` + 透传 attrs，值走 `valueCodec`                                                    | naive-ui · easy-fns-ts · `@walnut/hoc/valueCodec`                                                                                     |
| TreeSelect           | 值 / 路径 / 展开键派生，indeterminate 处理                                                                     | naive-ui · easy-fns-ts                                                                                                                |
| Dropdown             | 右键定位 + `useProps` + 命令式 hook                                                                            | naive-ui · `@walnut/client`                                                                                                           |
| ButtonConfirm        | `n-popconfirm` + base Button；确认文案走 `useUiT()` 座位                                                       | naive-ui · `@walnut/ui`                                                                                                               |
| ButtonGroup          | `n-button-group` + base Button 列表                                                                            | naive-ui · `@walnut/ui`                                                                                                               |
| ButtonRetry          | 倒计时包装（`retryKey` / 持久化恢复）+ 纯展示件（`presentational.vue`）                                        | `@walnut/ui` · `@walnut/types` · `@walnut/client`                                                                                     |
| IconButton           | base Button + base Icon；tooltip / confirm 两种叠加态                                                          | naive-ui · `@walnut/ui` · `@vueuse/core`                                                                                              |
| Card                 | `n-card` + base Arrow / composite IconButton 的 header 预设                                                    | naive-ui · `@walnut/ui`                                                                                                               |
| DemoCard             | demo 页卡片外壳：`WCard`(collapse) + `WTitle`                                                                  | `@walnut/ui`                                                                                                                          |
| DictLabel            | 字典值展示：`options` 由调用方传入，文案走 `useUiT()` 座位；tagType 决定 tag / 文本                            | naive-ui · `@walnut/ui` · easy-fns-ts                                                                                                 |
| Dict                 | 字典字段渲染：select / checkbox / radio 三形态，`options` 由调用方传入                                         | naive-ui · `@walnut/ui`                                                                                                               |
| Descriptions         | 描述列表：tag / link / json / dict 四类渲染 + 复制按钮；字典候选走 `dictOptions` prop                          | naive-ui · `@walnut/client` · `@walnut/ui` · `@walnut/ui-motion` · lodash-es                                                          |
| Copy                 | 剪贴板按钮（文字 / 图标两种形态），带错误边界                                                                  | naive-ui · `@walnut/utils` · `@vueuse/core`                                                                                           |
| CountryCallingSelect | 国家码下拉：国旗 / 首选分组 / 白黑名单；默认国家码由 `defaultCountry` prop 注入                                | naive-ui · `@walnut/client` · `@walnut/ui`                                                                                            |
| AreaCascader         | 区域级联：`loadRoot` / `loadChildren` / `loadFeedback` 三个 loader props 由调用方注入                          | naive-ui                                                                                                                              |
| VerifyCode           | `n-input-otp` + ButtonRetry + 持久化倒计时；输完触发校验走 `@walnut/ui/form-item` 座位                         | naive-ui · `@walnut/ui/form-item` · `@walnut/utils` · `@vueuse/core`                                                                  |
| CapsLockTooltip      | CapsLock 状态提示；文案由 `tooltipText` prop 传入                                                              | naive-ui · `@vueuse/core`                                                                                                             |
| EmailInput           | 邮箱后缀自动补全；占位文案由 `placeholderText` prop 传入                                                       | naive-ui · `@walnut/client`                                                                                                           |
| IconPicker           | 图标选择器：扁平图标清单 + tab 分组 + 本地分页；清单由 `icons` / `sets` props 注入，文案走 `useUiT()` 座位     | naive-ui · `@walnut/ui` · `@vueuse/core` · 同包 Modal                                                                                 |
| Scrollbar            | naive Scrollbar 封装 + 横向滚轮劫持；reducedMotion 走 `useUiReducedMotion()` 座位（未 provide 时回落媒体查询） | naive-ui · `@walnut/ui` · `@vueuse/core`                                                                                              |
| QRCode               | `n-qr-code` + 过期倒计时浮层；三处文案由 props 传入                                                            | naive-ui · `@walnut/ui-motion` · `@vueuse/core` · `@walnut/types`                                                                     |
| JSON                 | `n-code` + Scrollbar + Copy 悬停按钮，带 JSON 格式化                                                           | naive-ui · `@walnut/ui-motion` · `@vueuse/core`                                                                                       |
| Modal                | 卡片式弹窗：标题 / 全屏切换 / 滚动内容 / 默认按钮；文案走 `useUiT()` 座位                                      | naive-ui · `@walnut/ui` · `@walnut/utils` · easy-fns-ts                                                                               |
| Drawer               | 抽屉：标题 / 滚动内容 / 默认按钮；文案走 `useUiT()` 座位                                                       | naive-ui · `@walnut/ui` · `@walnut/utils`                                                                                             |
| TransitionSelect     | 过渡名分组下拉（值来自 `@walnut/ui-motion/const/transition`）                                                  | naive-ui · `@walnut/ui-motion`                                                                                                        |

**依赖是逐组件 grep 出来的，不是预抄的**，每个组件的实际 import 列在上表；这里只解释几类
容易误读的命中：`@walnut/ui` 的命中分两类 —— 直接 import base 子件（ButtonConfirm / ButtonGroup /
ButtonRetry / IconButton / Card / DemoCard / AppFullScreen / Modal / Drawer / IconPicker）与
`useUiT()` 文案座位（Dict / DictLabel / Descriptions / Copy / VerifyCode / CountryCallingSelect /
AppNotAuthorized / IconPicker 等；其中 ButtonConfirm / AppFullScreen / IconButton / Modal / Drawer
两类都用）；此外 Scrollbar 用
`useUiReducedMotion()` 无障碍座位（未 provide 时回落媒体查询）。`@walnut/client` 命中 Dropdown
（`useProps` / `isInSetup`）、EmailInput / CountryCallingSelect（共享 navigator language /
network）与倒计时 hook 的持久化存储；
`@walnut/ui-motion` 命中 QRCode / JSON（过渡浮层）与 TransitionSelect（过渡名常量）。

`src/hooks/useCountdown.ts` 是 ButtonRetry / VerifyCode 共用的倒计时实现（持久化 Map + `useUiT()`
文案）。它从 admin 的 `hooks/component/useCountdown` 迁入，admin 侧保留 re-export 供 ForceQuit
与 ButtonRetry 包装继续使用。

### Dict 的 `valueType` 使用指引

`Dict` 的 `componentProps.valueType` 默认是 `'string'`，`options` 的 value 会按它做标量转换
（`src/components/Dict/index.vue` 的 `getTOptions`）。**字典选项值是 number（如性别 0/1/2）
且表单模型也是 number 时，宿主 Form schema 必须在 `componentProp.componentProps` 里显式
`valueType: 'number'`** —— 默认 `'string'` 下 options 映射会把选项转成字符串，点击后模型
回写字符串（服务端 transformer 兜底，但不属于前端契约）。**布尔字典必须显式
`valueType: 'boolean'`** —— options 与 model 双向映射才能回显（`sys_shared_status` 的
`'true'` / `'false'` 就是这一形态）。

## 准入判据（组级 §3.2 的落点）

在 naive / base 之上追加契约或能力、产出新的 options / 字段 / 弹层 / 值转换契约 → composite。
**判据轴是「追加了什么」，不是「组合了几个组件」**：组级 §3.1 的任一「不再透传」触发面都落本层。
2026-12-03 复核时本层 30 个组件中只有 10 个直接 import base 组件、另 20 个在 naive 之上追加契约
（口径：`src/components/` 逐组件 grep 运行期 `@walnut/ui/components/*` import；只消费
`@walnut/ui/i18n` 等座位不计）—— **这是本层的正常形态，不是「漏组合」**。

典型样本（每个都能在下面的组件表里找到同形）：

- **调用形态变了**：ButtonGroup（`groups` 数组替代子件）、Dropdown（命令式 hook）、Scrollbar（命令式 inst）；
- **值语义变了**：Checkbox / Radio / Select（`@walnut/hoc/valueCodec` 的 `valueType` / `multiple`）、
  TreeSelect（indeterminate 回填）；
- **跨渲染状态**：ApiSelect（请求）、ButtonRetry / VerifyCode（倒计时 + 持久化）、TreeSelect（展开键派生）；
- **composite+ 能力**：JSON / QRCode / TransitionSelect（`@walnut/ui-motion`）、Card（composite 的 IconButton）；
- **i18n 文案座位**：Dict / DictLabel / Modal / Drawer / Copy（`useUiT()`；base 的文案一律 props）。

**base 组件之间互相组合不算越层**，仍留在 base；本层的触发点是上面的契约 / 能力，不是「组合了 base」。

层内禁止面（由 `pnpm walnut lint:ui-layers` + 包边界共同守）：

- 禁止 `@/store` / `@/router` / `@/api` / `@/locales` / `vue-i18n` / 模板 `$t`；
- 禁止反向依赖 `@walnut/ui-plugin`（矩阵 ✗）；允许依赖 base / motion / hoc；
- 禁止 `@walnut/ui/src/...` 深路径，一律走 exports 子路径；
- 禁止 `naive-ui/(es|lib)/...` 私有路径，类型与组件从 naive 根入口取。

## 导出面

只有一条子路径通配，**没有桶入口**（与 base / client / http 同口径）：

| 入口  | 指向       | 说明                                                                          |
| ----- | ---------- | ----------------------------------------------------------------------------- |
| `./*` | `src/*.ts` | 逐文件子路径；组件入口必须写成 `@walnut/ui-composite/components/<Name>/index` |

`./*` 通配**不补 `/index`**：说明符要带 `/index` 后缀，例如
`import WRadio from '@walnut/ui-composite/components/Radio/index'`。包内相对 import 不受 exports 约束。

## i18n

公开文案走 props（`EmailInput.placeholderText` / `CapsLockTooltip.tooltipText` /
`QRCode.expiredText` / `QRCode.refreshText` / `QRCode.successText`）；包内共享文案走
base 包 `@walnut/ui/i18n` 的 `useUiT()` 座位（`t(key, params?, fallback?)`，identity fallback）。
本包**不 import `vue-i18n`**，模板也禁止 `$t`。宿主在 `apps/admin/src/App/src/bootstrap.ts` 的
`ui-i18n-seat` 步骤 provide 座位。

## 表单校验座位

`VerifyCode` 输完 OTP 后要触发当前表单项校验，走 base 包的 `@walnut/ui/form-item` 座位
（`useUiFormItem()`）：宿主 FormItem 逐项 provide，组件不 import naive 的 `useFormItem`
（那个 mixin 会 `provide(null)` 截断 disabled / status / size 的继承）。座位契约见
[base README](../base/README.md#表单校验座位)。

## 纯净度约束

- **组件库只有 naive-ui**：重三方一律不进 `dependencies`；新增组件时按实际 import 重新枚举依赖。
- **peer 只放必须单例的两个**：`vue` 与 `naive-ui`；`easy-fns-ts` / `@vueuse/core` 这类工具库是 `dependencies`。
- **`@/` 别名禁入包**：包内只用相对导入，admin 侧只能走上面的 exports 说明符。
- **不产 dist、不进后端**：`platform-web` turbo tag 让 `backend` 结构上不可能依赖本包。

## admin 侧的三处发现机制

与 base 相同，三处必须同时成立（漏一处的症状是**构建全绿、页面静默不渲染**）：

1. **componentMap**：`apps/admin/src/components/UI/Form/src/components/FormItem/componentMap.ts`
   的懒加载说明符指向本包（现行条目以 `BUILT_IN_UI` / `BUILT_IN_EXTRA` / `BUILT_IN_BUSINESS`
   三个清单为准，本节不抄清单）；
2. **vite resolver**：`apps/admin/vite.config.ts` 的 `UI_PACKAGE_COMPONENTS` 按 `W<组件名>`
   找到本包入口（模板标签用）；
3. **`components.d.ts`**：`apps/admin/types/generated/components.d.ts` 的条目来源同步改写。

## 迁移史

- 2026-12-02 P2a：从 `@walnut/ui`（base）整目录平移 Radio / Checkbox / Select / TreeSelect /
  Dropdown，实现逐字未改；base 同时删除 `@walnut/hoc` 依赖（矩阵要求 base ✗ hoc）。
- 2026-12-02 P2b：从 admin 迁入 ButtonConfirm / ButtonGroup / ButtonRetry（纯展示件）/
  IconButton / Card / Copy / VerifyCode / CapsLockTooltip / EmailInput / Scrollbar；
  `EmailInput` / `CapsLockTooltip` 的 `$t` 改 props，其余文案走 `useUiT()` 座位；Scrollbar 的
  reducedMotion 改读 `@walnut/client` 的共享媒体查询。IconPicker 当时因宿主虚拟图标清单、
  本地分页 mock 与 admin `WModal` 依赖未迁（留 admin）。
- 2026-12-02 P3（顺延项）：从 admin 迁入 QRCode / JSON / TransitionSelect；QRCode 的 `$t`
  改 `expiredText` / `refreshText` / `successText` props；三者的 `<WTransition>` / `<WCopy>` /
  `<WScrollbar>` / `<WSelect>` 与 naive 组件都改为显式 import，`@/const/transition` 换成本包的
  motion 依赖（`@walnut/ui-motion/const/transition`）。
- 2026-12-03 B2：从 admin 迁入 DictLabel / Dict（generic 化：收 `options`，字典取数留在 admin
  薄壳）、Modal / Drawer / Descriptions（Descriptions 的字典候选改 `dictOptions` prop，外链
  打开内联；Drawer 删除无人使用的 `showInContent`）。composite 由此获得首个非空 `<style>`
  （Modal 的 `.modal-fullscreen`），`sideEffects` 从 `false` 改为白名单。
- 2026-12-03 B3：从 admin 迁入 CountryCallingSelect 与 AreaCascader。CountryCallingSelect 的
  geo store 读取改为 `defaultCountry` prop（在线时宿主注入；离线仍按 `navigator.language`
  推断），`$t` 改 `useUiT()` 带 fallback；国旗样式 `icon.css` 随组件进入本包（`sideEffects`
  白名单已覆盖 `**/*.css`）。AreaCascader 把 3 个 area API 改为 `loadRoot` / `loadChildren` /
  `loadFeedback` loader props，admin 侧无生产消费、不留薄壳（demo 与 baseForm 直接绑定 API）。
- 2026-12-03 R5：IconPicker 迁入本包。宿主虚拟图标清单（`virtual:*`）的读取收口在
  `apps/admin/src/components/Extra/IconPicker/index.vue` 薄适配器，组件本体收 `icons` /
  `sets` props；4 处 `$t` 改 `useUiT()`（带英文 fallback），模板 naive 组件全部显式 import，
  分页改组件内 slice（`@walnut/client/browser/shared` 的分页 mock 随之删除）。`sets` 缺省时
  从 icons 前缀派生；没有图标的前缀不生成 tab，模型前缀不在生效分组时回落 `All`。admin 的
  componentMap / resolver / `components.d.ts` 三处零改动（适配器仍在原路径）。

## 相关

- [UI 目录组（组级规则真源）](../README.md)
- [base 子包](../base/README.md)（`@walnut/ui`）
- [ADR 0034：UI 包分批重建](../../../../apps/docs/src/zh-CN/content/adr/0034-ui-package-phased-rebuild.md)
- [UI 层级架构计划](../../../../apps/docs/src/zh-CN/content/plans/ui-layer-architecture-plan.md)
