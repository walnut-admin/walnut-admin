# `@walnut/ui`（base 层）

> Walnut Admin 的纯净 UI 组件包：naive-ui 透传与零依赖展示原语，**源码直消费**。
> 本包是 [UI 目录组](../README.md) 的 **base 层**成员；组级六层模型、准入判据与依赖方向矩阵
> 见组容器 README，本文件只写 base 层自己的事实。
> 依赖方向单向：`admin → ui`；base 不依赖 composite / motion / plugin，也不依赖 `@walnut/hoc`
> （值转换组件已在 P2a 整体平移进 [`@walnut/ui-composite`](../composite/README.md)）。

|               |                                                                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 目录          | `packages/platform-web/ui/base`                                                                                         |
| 平台 / 运行时 | `platform: web` · `type: ui` · `runtime: dom` + `vue`（`package.json` 的 `walnut` 块）                                  |
| 消费方式      | 纯源码直消费（JIT）：`exports` 直接指向 `src/*.ts`，**没有构建步骤**（`build` 只是一句 `echo`，turbo 空 `outputs`）     |
| 依赖          | 运行期 `@walnut/client` / `@walnut/types` / `easy-fns-ts` / `@vueuse/core` / `@iconify/vue`；peer 仅 `vue` + `naive-ui` |

## 它是什么

`src/components/<Name>/` 下**多数组件三件**（`index.ts` 导出 + `index.vue` 实现 + `types.ts` 类型）；
无自有 props 类型时可省 `types.ts`，子组件放同目录或 `src/`。形态与它在 admin 里的原位置逐字一致
（迁移是整目录平移，不是文件重组）：

| 组件        | 形态                                                                   |
| ----------- | ---------------------------------------------------------------------- |
| DatePicker  | A 类纯透传                                                             |
| InputNumber | A 类纯透传（`suffix` 插槽）                                            |
| Switch      | A 类纯透传（`checked` / `unchecked` 文案）                             |
| DynamicTags | A 类纯透传                                                             |
| TimePicker  | A 类纯透传                                                             |
| Input       | A 类透传 + 值修饰 / `copiable`（自带剪贴板反馈，不依赖 admin 的 Copy） |
| ColorPicker | A 类透传 + 内联 eyedropper（`useEyeDropper`）                          |
| AbsImage    | A 类，`@walnut/client` 的 blob→base64 + `@vueuse/core` 的对象 URL      |
| Icon        | A 类，`@iconify/vue`；`size` prop（px）替代宿主的字号 store            |
| Message     | A 类静态展示原语（tooltip 文案 via `msg`）                             |
| Title       | A 类静态展示原语（帮助文案 via `helpMessage`）                         |
| Arrow       | A 类静态展示原语（展开方向 + 过渡样式）                                |
| Button      | A 类透传 + `auth` 走 inject 权限座位                                   |

表中 Input / ColorPicker / AbsImage / Button 的「+」都是**自包含增强**：剪贴板反馈、eyedropper、
blob→base64、权限座位都在组件内部完成，**不改变消费方的调用形态与 `v-model` 的值类型** ——
按组级 §3.1 的口径仍是透传。一旦调用形态或值语义变了（options / groups 数组、`valueType` / `valueSeparator`
值转换、跨渲染状态、composite+ 能力、i18n 文案座位），就落 composite。

## 已迁出：composite 层（P2a）

以下 M1 的 composite 类组件已整体平移到 [`@walnut/ui-composite`](../composite/README.md)，实现逐字未改：

| 组件       | 迁出原因                                                                         |
| ---------- | -------------------------------------------------------------------------------- |
| Radio      | 值语义（`valueType` / `valueSeparator`）走 `@walnut/hoc/valueCodec`（composite） |
| Checkbox   | 值语义（`valueType` / `valueSeparator`）走 `@walnut/hoc/valueCodec`（composite） |
| Select     | 值转换 + tooltip 化的 `renderOption`（composite）                                |
| TreeSelect | 值 / 路径 / 展开键派生（composite）                                              |
| Dropdown   | 命令式 hook + `useProps`（composite）                                            |

平移后 base 删除了 `@walnut/hoc` 依赖；`@walnut/client`（AbsImage 的 `blobToBase64`）与
`easy-fns-ts`（Input 的字符串工具）仍被剩余组件使用，按实际 import 保留。

## 导出面

只有一条子路径通配，**没有桶入口**（与 `client` / `http` 同口径）：

| 入口  | 指向       | 说明                                                                |
| ----- | ---------- | ------------------------------------------------------------------- |
| `./*` | `src/*.ts` | 逐文件子路径；组件入口必须写成 `@walnut/ui/components/<Name>/index` |

`./*` 通配**不补 `/index`**：说明符要带 `/index` 后缀，例如
`import WDatePicker from '@walnut/ui/components/DatePicker/index'`。包内相对 import 不受 exports 约束。

## i18n 座位

`src/i18n.ts` 是 **composite 起**的子包共享文案通道（`@walnut/ui/i18n` 可达）：

- `UI_I18N_SEAT`：宿主 `provide` 的注入座位（`t(key, params?, fallback?)`）；`useUiT()` 取不到时
  返回 identity fallback `fallback ?? key`；
- **base 组件不消费它**：base 的用户可见文案一律走 props（默认值中性、可为空）；
- 这里的「不消费」只指**文案**座位：permission / message / accessibility / theme / locale 这类
  **非文案能力座位**不在此列（Button 的 `auth` 就在消费 permission 座位），它们不改变调用形态与
  值语义；
- 包内模板**一律禁止** `$t`；base 不 import `vue-i18n`（`vue-tsc` 会把 `$t` 报成 TS2339）。

## 权限座位

`src/permission.ts` 是 `Button.auth` 的宿主能力通道（`@walnut/ui/permission` 可达）：

- `UI_PERMISSION_SEAT`：宿主在 bootstrap 里 `app.provide` 的注入座位（admin 在
  `bootstrap.ts` 的 `ui-permission-seat` 步骤接入 user-permission store）；
- `useUiPermission()` 取不到时返回**全允许**的 fallback：座位没 provide 时组件照常渲染，
  真正的权限边界在服务端；
- base 不 import 宿主的 store / router / api，这条座位与 `i18n.ts` 同形。

## 消息座位

`src/message.ts` 是 UI 层的轻提示通道（`@walnut/ui/message` 可达）：

- `UI_MESSAGE_SEAT`：宿主在 bootstrap 里 `app.provide` 的注入座位（`success` / `error` /
  `warning` / `info` 四个方法**均可选**，按需实现）；
- `useUiMessage()` 取不到时返回**空座位**：调用方用可选链 `useUiMessage().info?.(msg)`，
  组件照常工作、只是不弹提示；
- 消费者是 `<WApiSelect>` 与 plugin 的 `OSSUpload`（上传失败提示）；这条座位是
  「将来第二个前端 app 可替换消息实现」的接缝；base 组件自己不消费它，admin 在
  `bootstrap.ts` 的 `ui-message-seat` 步骤把现有 `useAppMessage` 接进来。

## 无障碍偏好座位

`src/accessibility.ts` 是 UI 层的「减少动态效果」通道（`@walnut/ui/accessibility` 可达）：

- `UI_ACCESSIBILITY_SEAT`：宿主在 bootstrap 里 `app.provide` 的注入座位
  （`UiAccessibilitySeat { reducedMotion?: MaybeRefOrGetter<boolean> }`）；
- `useUiReducedMotion(): ComputedRef<boolean>` 取不到时回退到 `prefers-reduced-motion`
  媒体查询（`@walnut/client` 的共享 composable）—— 这是组件在第二个消费方 / 单测 / storybook
  里也能独立运行的最小保证；
- 消费者是 composite 的 `Scrollbar` 与 plugin 的 `ECharts`（动画时长）；
  admin 在 `bootstrap.ts` 的 `ui-accessibility-seat` 步骤把用户偏好的 getter 接进来。

## 主题座位

`src/theme.ts` 是 UI 层的暗色主题通道（`@walnut/ui/theme` 可达）：

- `UI_THEME_SEAT`：宿主在 bootstrap 里 `app.provide` 的注入座位
  （`UiThemeSeat { isDark?: MaybeRefOrGetter<boolean> }`，值 / ref / getter 均可）；
- `useUiDarkMode(): ComputedRef<boolean>` 取不到时**恒为 `false`**（亮色）：组件照常渲染，
  只是不跟进暗色 —— 暗色是宿主的展示偏好，组件不替宿主猜；
- 消费者是 plugin 的 Vendor 封装（`ECharts` / `Tinymce` / `CodeMirror` / `CodeMirrorMerge` /
  `Mindmap` / `JSONEditor`）；admin 在 `bootstrap.ts` 的 `ui-theme-seat` 步骤把 `useAppDark`
  的 `isDark` 接进来（传 getter，切换主题后组件立即响应）。

## 语言座位

`src/locale.ts` 是 UI 层的当前语言码通道（`@walnut/ui/locale` 可达）：

- `UI_LOCALE_SEAT`：宿主在 bootstrap 里 `app.provide` 的注入座位
  （`UiLocaleSeat { locale?: MaybeRefOrGetter<string> }`）；
- `useUiLocale(): ComputedRef<string>` 取不到时恒为 **`en_US`**（与 admin / `@walnut/contract`
  的默认语言一致）；
- 值是**宿主原值**（本仓 `zh_CN` / `en_US`，与 contract 的 `Locale` 同口径），不做 BCP-47
  归一化 —— 三方库按这个形态取语言包（ECharts 的 `split('_')`、Tinymce 的 `language`）；
- 消费者是 plugin 的 `CodeMirror` / `ECharts` / `Tinymce`；
- admin 在 `bootstrap.ts` 的 `ui-locale-seat` 步骤把 app-locale store 的 `getLocale`
  接进来（传 getter，切换语言后组件立即响应）。

## 表单校验座位

`src/form-item.ts` 是**per-field** 的校验能力通道（`@walnut/ui/form-item` 可达）：

- `UI_FORM_ITEM_SEAT`：由**宿主的 FormItem 包装层逐项 `provide`**（admin 的 `WFormItem`），
  把 `triggerValidate(trigger?)` / `restoreValidation()` 接到该表单项对应的 naive `FormItemInst`；
  它不是全局 bootstrap 座位；
- `useUiFormItem()` 取不到时返回 `null`：组件照常工作，只是程序化改值后不主动触发校验
  （单测 / storybook / 第二个消费方的最小保证）；
- 消费者是 admin 的 `IconPicker` 与 composite 的 `VerifyCode`：它们需要在赋值后按 `input`
  触发当前表单项校验，但不能用 naive 的 `useFormItem` —— 那个 mixin 会 `provide(null)`
  **截断继承**，disabled / status / size 的上下文随之丢失；
- 这是第七个座位；与 i18n / permission / message 等的区别是**逐表单项 provide**，
  而不是宿主 bootstrap 全局 provide。

## 纯净度约束

- **本包不 import 任何能力库**：echarts / codemirror / tinymce / `@zxcvbn-ts` 一类三方能力库
  一律不进 `dependencies`；plugin 层以 **optional peer** 封装（ADR 0037 Decision 3 取代
  ADR 0034 的「重三方留 admin」）。新增组件时按实际 import 重新枚举依赖，不预抄。
- **peer 只放必须单例的两个**：`vue`（组件实例 / reactivity 单例）与 `naive-ui`（组件库本体 /
  provide-inject 上下文）。`easy-fns-ts` 这类工具库是 `dependencies`。
- **`@/` 别名禁入包**：本包 tsconfig 自包含，没有 admin 的 `@` alias；包内只用相对导入，
  admin 侧也只能走上面的 exports 说明符，不得 import `@walnut/ui/src/...`。
- **不产 dist、不进后端**：`platform-web` turbo tag 让 `backend` 结构上不可能依赖本包；
  `verify-deploy-stage` 的产物清单与本包无关。
- **本包不设独立测试 runner**：验收靠 admin 的 `types:check` 与生产构建 / 页面冒烟。2026-12-02
  决定**暂不补**包级 `test` 任务（迁移代码逐行平移、无新增纯函数），判据与解冻条件见
  [架构待办「UI 分层遗留」](../../../../apps/docs/src/zh-CN/content/monorepo/architecture-todo.md#ui-分层遗留2026-12-02)。

## admin 侧的三处发现机制

组件迁出 admin 后仍要能被三套彼此不认识的机制找到，三处必须同时成立（漏一处的症状是
**构建全绿、页面静默不渲染**）：

1. **componentMap**：`apps/admin/src/components/UI/Form/src/components/FormItem/componentMap.ts`
   的懒加载说明符改成本包子路径（字面量 import，缺文件当场红）；
2. **vite resolver**：`apps/admin/vite.config.ts` 的 `UI_PACKAGE_COMPONENTS` 静态映射表按
   `W<组件名>` 找到本包入口（模板标签用）；
3. **`components.d.ts`**：`apps/admin/types/generated/components.d.ts` 的条目来源同步改写，
   否则 vue-tsc 会报旧路径模块不存在。

## 迁移史

- 2026-12-02 M1 S1：建包 + 迁入 DatePicker / InputNumber / Switch（A 类纯透传，实现逐字未改）。
- 2026-12-02 M1 S2–S3：迁入 TreeSelect / Dropdown、Select / Radio / Checkbox。
- 2026-12-02 M1 补迁（`61a98681`）：S1–S3 分组漏列的 DynamicTags / TimePicker 补齐 —— 至此 M1
  批次 1 的组件全部在包内（A 类 + C 类）。详见
  [`ui-package-m1-plan.md`](../../../../apps/docs/src/zh-CN/content/plans/ui-package-m1-plan.md)。
- 2026-12-02 P0：目录组容器化，本包整体下沉到 `base/`，包名与 exports 不变（消费方零改动）。
- 2026-12-02 P1：base 扩建 + 自包含化。M1 迁入的组件改为显式 import naive 组件（不再依赖宿主
  resolver）；迁入 Icon / Message / Title / Arrow / Input / ColorPicker / AbsImage / Button
  （Icon 的字号改 `size` prop、Button 的 `auth` 改 inject 权限座位、Input 的 `copiable`
  自带剪贴板反馈）；ButtonRetry 的纯展示件在 P2b 进 composite，持久化包装留 admin。
- 2026-12-02 P2a：M1 的 composite 类组件（Radio / Checkbox / Select / TreeSelect / Dropdown）
  整体平移到 `@walnut/ui-composite`；base 删除 `@walnut/hoc` 依赖，矩阵 `ui ✗ hoc` 生效。

## 相关

- [UI 目录组（组级规则真源）](../README.md)
- [ADR 0034：UI 包分批重建](../../../../apps/docs/src/zh-CN/content/adr/0034-ui-package-phased-rebuild.md)
- [UI 层级架构计划](../../../../apps/docs/src/zh-CN/content/plans/ui-layer-architecture-plan.md)
- [HOC 包](../../hoc/README.md)（值语义 codec 与异步组件工厂）
