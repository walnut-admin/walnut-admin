# `@walnut/ui-composite`（composite 层）

> Walnut Admin 的 UI **组合层**：组合 naive-ui / base 组件，产出新的字段或展示契约，
> **源码直消费**。本包是 [UI 目录组](../README.md) 的 composite 层成员；六层模型、准入判据与
> 依赖方向矩阵以组容器 README 为真源，本文件只写 composite 层自己的事实。
> 依赖方向单向：`admin → ui-composite → { @walnut/hoc, @walnut/client, easy-fns-ts }`；
> 矩阵还允许本层依赖 `@walnut/ui` / `@walnut/ui-motion`，当前 5 个组件尚未使用（P2b 迁入
> 真正组合 base 组件的成员时再按实际 import 登记）。本包不依赖任何 app，也不反向依赖 admin 的目录层。

|               |                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------- |
| 目录          | `packages/platform-web/ui/composite`                                                                                |
| 平台 / 运行时 | `platform: web` · `type: ui` · `runtime: dom` + `vue`（`package.json` 的 `walnut` 块）                              |
| 消费方式      | 纯源码直消费（JIT）：`exports` 直接指向 `src/*.ts`，**没有构建步骤**（`build` 只是一句 `echo`，turbo 空 `outputs`） |
| 依赖          | 运行期 `@walnut/client` / `@walnut/hoc` / `easy-fns-ts`；peer 仅 `vue` + `naive-ui`                                 |

## 它是什么

`src/components/<Name>/` 下每个组件固定三件（`index.ts` 导出 + `index.vue` 实现 + `types.ts` 类型），
与它在 base 里的原位置逐字一致（P2a 是整目录平移，不是文件重组）：

| 组件       | 形态                                                                 | 实际依赖                                     |
| ---------- | -------------------------------------------------------------------- | -------------------------------------------- |
| Radio      | options → `n-radio-group` / `n-space` / `n-radio`，值走 `WithValue`  | naive-ui · `@walnut/hoc/WithValue`           |
| Checkbox   | options → `n-checkbox-group` / `n-space` / `n-checkbox`，值走 `WithValue` | naive-ui · `@walnut/hoc/WithValue`       |
| Select     | tooltip 化的 `renderOption` + 透传 attrs，值走 `WithValue`           | naive-ui · easy-fns-ts · `@walnut/hoc`       |
| TreeSelect | 值 / 路径 / 展开键派生，indeterminate 处理                           | naive-ui · easy-fns-ts                       |
| Dropdown   | 右键定位 + `useProps` + 命令式 hook                                  | naive-ui · `@walnut/client`                  |

**依赖是逐组件 grep 出来的，不是预抄的**：P2a 平移时这 5 个组件都不 import `@walnut/ui`，
所以本包当前**没有** `@walnut/ui` 依赖；P2b 迁入真正组合 base 组件的成员时再按实际 import 添加。
`@walnut/client` 只被 Dropdown 的 `useProps` / `isInSetup` 命中（平台包不算三方，按实际 import 登记）。

## 准入判据（组级 §3.2 的落点）

组合 base 或 naive、产出新的 options / 字段 / 弹层 / 值转换契约 → composite。
典型触发：import `@walnut/hoc/WithValue`、import `@walnut/ui` 中已属于 composite 及以上的组件，
或把 base 组件组合成新的契约。**base 组件之间互相组合不算越层**，仍留在 base。

层内禁止面（由 `pnpm walnut lint:ui-layers` + 包边界共同守）：

- 禁止 `@/store` / `@/router` / `@/api` / `@/locales` / `vue-i18n` / 模板 `$t`；
- 禁止反向依赖 `@walnut/ui-plugin`（矩阵 ✗）；允许依赖 base / motion / hoc；
- 禁止 `@walnut/ui/src/...` 深路径，一律走 exports 子路径。

## 导出面

只有一条子路径通配，**没有桶入口**（与 base / client / http 同口径）：

| 入口  | 指向       | 说明                                                                       |
| ----- | ---------- | -------------------------------------------------------------------------- |
| `./*` | `src/*.ts` | 逐文件子路径；组件入口必须写成 `@walnut/ui-composite/components/<Name>/index` |

`./*` 通配**不补 `/index`**：说明符要带 `/index` 后缀，例如
`import WRadio from '@walnut/ui-composite/components/Radio/index'`。包内相对 import 不受 exports 约束。

## i18n

公开文案走 props；包内共享文案走 base 包 `@walnut/ui/i18n` 的 `useUiT()` 座位
（identity fallback）。本包**不 import `vue-i18n`**，模板也禁止 `$t`。

## 纯净度约束

- **组件库只有 naive-ui**：重三方一律不进 `dependencies`；新增组件时按实际 import 重新枚举依赖。
- **peer 只放必须单例的两个**：`vue` 与 `naive-ui`；`easy-fns-ts` 这类工具库是 `dependencies`。
- **`@/` 别名禁入包**：包内只用相对导入，admin 侧只能走上面的 exports 说明符。
- **不产 dist、不进后端**：`platform-web` turbo tag 让 `backend` 结构上不可能依赖本包。

## admin 侧的三处发现机制

与 base 相同，三处必须同时成立（漏一处的症状是**构建全绿、页面静默不渲染**）：

1. **componentMap**：`apps/admin/src/components/UI/Form/src/components/FormItem/componentMap.ts`
   的懒加载说明符指向本包（Checkbox / Radio / Select / TreeSelect）；
2. **vite resolver**：`apps/admin/vite.config.ts` 的 `UI_PACKAGE_COMPONENTS` 按 `W<组件名>`
   找到本包入口（模板标签用，含 Dropdown）；
3. **`components.d.ts`**：`apps/admin/types/generated/components.d.ts` 的条目来源同步改写。

## 迁移史

- 2026-12-02 P2a：从 `@walnut/ui`（base）整目录平移 Radio / Checkbox / Select / TreeSelect /
  Dropdown，实现逐字未改；base 同时删除 `@walnut/hoc` 依赖（矩阵要求 base ✗ hoc）。

## 相关

- [UI 目录组（组级规则真源）](../README.md)
- [base 子包](../base/README.md)（`@walnut/ui`）
- [ADR 0034：UI 包分批重建](../../../../apps/docs/src/zh-CN/content/adr/0034-ui-package-phased-rebuild.md)
- [UI 层级架构计划](../../../../apps/docs/src/zh-CN/content/plans/ui-layer-architecture-plan.md)
