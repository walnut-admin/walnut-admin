# 开发者设置（AppSettings）

默认布局右下角的浮动设置入口，由默认布局挂载，提供「退出全屏内容」与 `WDevSettings` 开发者设置抽屉。布局配置默认值来自 `apps/admin/src/settings-dev.json`，由 `useAppStoreSettingDev()` 维护。

:::info
无需引入，可直接使用
:::

## 路径

| 内容                          | 路径                                                                  |
| ----------------------------- | --------------------------------------------------------------------- |
| 浮动入口 `AppSettings`        | `apps/admin/src/components/App/AppSettings/index.vue`                 |
| 退出全屏内容按钮              | `apps/admin/src/components/App/AppSettings/component/fullContent.vue` |
| 开发者设置抽屉 `WDevSettings` | `apps/admin/src/components/Global/DevSettings/index.vue`              |
| 布局配置 store                | `apps/admin/src/store/modules/setting/setting-dev.ts`                 |
| 默认布局配置                  | `apps/admin/src/settings-dev.json`                                    |

## 用法与行为

- `AppSettings` 固定在右下角（`bottom: 120`、`right: 60`），hover 展开 `n-float-button` 菜单；主图标 `id="walnut-admin-settings"`。
- 所有布局区域都隐藏（`getIsLayoutHidden`）且路由不带 `full` 查询参数时，菜单显示退出全屏内容按钮；点击按钮或按 `Escape` 调用 `appStoreSettingDev.toggleLayout(true)` 恢复 `header` / `logo` / `menu` / `tabs` / `footer`。
- `WDevSettings` 抽屉可可视化调整 `themes`、`app`、`logo`、`header`、`tabs`、`breadcrumb`、`menu`、`footer`，支持复制当前配置 JSON 与刷新重置（`window.location.reload()`）。
- 组件无 props / emits；直接通过 `useAppStoreSettingDev()` 读写状态。

## 相关

- [组件文档总览](/component/)
- [前端 · 组件](/content/frontend/component/)
