# <WPageTitle></WPageTitle>

项目组件按**分层**组织：四个可复用层住在 workspace 包 `packages/platform-web/ui/` 下，复杂编排与
业务组件留在 `apps/admin/src/components/`。**准入判据与依赖方向以
[UI 目录组 README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/README.md)
为真源**，本页只做导航。

## 分层索引

| 层                  | 包 / 位置                                          | 组件（现行归属）                                                                                                                                                                                                                                                                                                                                                                  | 事实来源                                                                                                                |
| ------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| base                | `@walnut/ui`                                       | DatePicker / InputNumber / Switch / DynamicTags / TimePicker / Input / ColorPicker / AbsImage / Icon / Message / Title / Arrow / Button                                                                                                                                                                                                                                           | [base README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/base/README.md)           |
| composite           | `@walnut/ui-composite`                             | Select / TreeSelect / Dropdown / Radio / Checkbox / ButtonConfirm / ButtonGroup / ButtonRetry（纯展示件）/ IconButton / Card / Copy / VerifyCode / CapsLockTooltip / EmailInput / Scrollbar / QRCode / JSON / TransitionSelect / ApiSelect / AppFullScreen / AppNotAuthorized / Descriptions / Modal / Drawer / DemoCard / DictLabel / Dict / CountryCallingSelect / AreaCascader | [composite README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/composite/README.md) |
| motion              | `@walnut/ui-motion`                                | Transition / Flipper / FlipClock / TextScroll（+ 过渡名常量）                                                                                                                                                                                                                                                                                                                     | [motion README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/motion/README.md)       |
| plugin              | `@walnut/ui-plugin`                                | Password / SignPad / PhoneNumberInput / CodeMirror / CodeMirrorMerge / Cropper / ECharts / Mindmap / Tinymce / JSONEditor / LocationPicker / OSSUpload（三方能力库走 optional peer）                                                                                                                                                                                              | [plugin README](https://github.com/walnut-admin/walnut-admin/blob/main/packages/platform-web/ui/plugin/README.md)       |
| advanced / business | `apps/admin/src/components/{UI,Advanced,Business}` | Form / Table / Tree / CRUD、RoleSelect / AvatarUpload / LocaleSelect                                                                                                                                                                                                                                                                                                              | 留 admin，不建包（[UI 层级架构计划](/content/plans/ui-layer-architecture-plan)）                                        |
| 宿主应用面          | `apps/admin/src/components/{App,Global}`           | AppLock / AppSearch / AppSettings / Global/AI 等                                                                                                                                                                                                                                                                                                                                  | 不属于六层模型，见架构地图                                                                                              |

**仍留 admin 的组件**：`IconPicker`（`virtual:icon/*`）、`LocaleSelect`（locale store + router）、
`RoleSelect` / `AvatarUpload`（绑定具体 API / store 的业务薄壳），以及 `Form` / `Table` / `Tree` /
`CRUD` 编排壳。`Eyedropper` 已删除（能力内联进 base 的 `ColorPicker`）。触发条件与解冻条件见
[架构待办：UI 分层遗留](/content/monorepo/architecture-todo#ui-分层遗留2026-12-02)。

## 旧组件页

`/component/<分类>/` 下的逐组件文档是 **legacy 快照**，不再同步新归属；需要组件细节时先看对应包的
README 与源码。四包的导出说明符、peer 策略，以及 admin 侧 resolver / `componentMap` /
`components.d.ts` 三处发现机制，都写在各包 README 里。

## 相关

- [UI 层级架构计划](/content/plans/ui-layer-architecture-plan)
- [ADR 0034：`@walnut/ui` 分批重建](/content/adr/0034-ui-package-phased-rebuild)
- [架构地图](/content/monorepo/architecture)
- [架构待办：UI 分层遗留](/content/monorepo/architecture-todo#ui-分层遗留2026-12-02)
