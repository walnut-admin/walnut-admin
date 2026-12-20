---
docType: reference
owner: frontend
---

# <WPageTitle></WPageTitle>

项目组件按**分层**组织：四个可复用层住在 workspace 包 `packages/platform-web/ui/` 下，复杂编排与
业务组件留在 `apps/admin/src/components/`。**准入判据与依赖方向以
[UI 目录组 README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/README.md)
为真源**，本页只做导航。

## 分层索引

| 层                | 包 / 位置                                 | 组件（现行归属）                                                                                                                                                                                                                                                                                                                                                                               | 事实来源                                                                                                                |
| ----------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| base              | `@walnut/ui`                              | DatePicker / InputNumber / Switch / DynamicTags / TimePicker / Input / ColorPicker / AbsImage / Icon / Message / Title / Arrow / Button                                                                                                                                                                                                                                                        | [base README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/base/README.md)           |
| composite         | `@walnut/ui-composite`                    | Select / TreeSelect / Dropdown / Radio / Checkbox / ButtonConfirm / ButtonGroup / ButtonRetry（纯展示件）/ IconButton / Card / Copy / VerifyCode / CapsLockTooltip / EmailInput / IconPicker / Scrollbar / QRCode / JSON / TransitionSelect / ApiSelect / AppFullScreen / AppNotAuthorized / Descriptions / Modal / Drawer / DemoCard / DictLabel / Dict / CountryCallingSelect / AreaCascader | [composite README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/composite/README.md) |
| motion            | `@walnut/ui-motion`                       | Transition / Flipper / FlipClock / TextScroll（+ 过渡名常量）                                                                                                                                                                                                                                                                                                                                  | [motion README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/motion/README.md)       |
| plugin            | `@walnut/ui-plugin`                       | Password / SignPad / PhoneNumberInput / CodeMirror / CodeMirrorMerge / Cropper / ECharts / Mindmap / Tinymce / JSONEditor / LocationPicker / OSSUpload（三方能力库走 optional peer）                                                                                                                                                                                                           | [plugin README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/plugin/README.md)       |
| advanced（admin） | `apps/admin/src/components/{UI,Advanced}` | Form / Table / Tree（`UI/`）、CRUD / RoleSelect（`Advanced/`）                                                                                                                                                                                                                                                                                                                                 | 留 admin，不建包（[ADR 0037](/content/adr/0037-component-sinking-criteria) Decision 2）                                 |
| business（admin） | `apps/admin/src/components/Business`      | Dict / DictLabel（只做字典取数与缓存的宿主薄壳，渲染契约在 composite）、AvatarUpload                                                                                                                                                                                                                                                                                                           | 留 admin，不建包（[ADR 0037](/content/adr/0037-component-sinking-criteria) Decision 2）                                 |
| 宿主扩展（admin） | `apps/admin/src/components/Extra`         | IconPicker（薄适配器，组件本体在 composite）/ LocaleSelect                                                                                                                                                                                                                                                                                                                                     | IconPicker 只注入 `virtual:icon/*`；LocaleSelect 留 admin（locale store + router）                                      |
| 宿主应用面        | `apps/admin/src/components/{App,Global}`  | AnimatedLogo / AppAuthorize / AppDarkMode / AppLocalePicker / AppLock / AppSearch / AppSettings；Global/AI / Cap / DevSettings / ForceQuit / VerifyAuth                                                                                                                                                                                                                                        | 不属于六层模型，见架构地图                                                                                              |

**包层座位**：base 提供 i18n / permission / message / accessibility / theme / locale 注入座位，
admin 在 `apps/admin/src/App/src/bootstrap.ts` 统一 provide；逐座位契约见
[base README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/base/README.md)。

**仍留 admin 的组件**：`Form` / `Table` / `Tree` / `CRUD` 编排壳，`RoleSelect` / `AvatarUpload`
（绑定具体 API / store 的业务薄壳），`Dict` / `DictLabel`（只保留字典取数与缓存的宿主薄壳），
`LocaleSelect`（locale store + router）。`IconPicker` 的组件本体已迁 composite，admin 只留注入
`virtual:icon/*` 的薄适配器（`apps/admin/src/components/Extra/IconPicker/`，ADR 0037 追记）。
`Eyedropper` 已删除（能力内联进 base 的 `ColorPicker`）。触发条件与解冻条件见
[架构待办：UI 分层遗留](/content/monorepo/architecture-todo#ui-分层遗留-2026-12-02)。

**`LocaleSelect` 与 `AppLocalePicker` 不是重复件**：`LocaleSelect` 是**表单内选择 locale 值的字段件**
（`Extra:LocaleSelect`，生产消费方 `apps/admin/src/views/system/menu/useMenuFormSchema.tsx` 与
`apps/admin/src/views/system/dict/`），值进出表单模型、选项来自当前 locale 的 messages；
`AppLocalePicker` 是**宿主壳的全局语言切换开关**（挂在 `layout/default/TheHeader` 与
`layout/mainout`），点选后走 locale store 的 action（`onLoadMessageCache`）切换应用语言。
[ADR 0037](/content/adr/0037-component-sinking-criteria) Consequences 里「功能重叠」的措辞
按 ADR 不回溯惯例保留原文，准确口径以本段为准。

## 旧组件页

`/component/<分类>/` 下的逐组件文档是 **legacy 快照**，不再同步新归属；需要组件细节时先看对应包的
README 与源码。四包的导出说明符、peer 策略，以及 admin 侧 resolver / `componentMap` /
`components.d.ts` 三处发现机制，都写在各包 README 里。

## 相关

- [UI 层级架构计划](/content/plans/ui-layer-architecture-plan)
- [ADR 0034：`@walnut/ui` 分批重建](/content/adr/0034-ui-package-phased-rebuild)
- [架构地图](/content/monorepo/architecture)
- [架构待办：UI 分层遗留](/content/monorepo/architecture-todo#ui-分层遗留-2026-12-02)
