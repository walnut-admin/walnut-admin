# `@walnut/ui-motion`（motion 层）

> Walnut Admin 的 UI **动效层**：过渡、翻牌、滚动文本等**时间维度**的展示件，
> **源码直消费**。本包是 [UI 目录组](../README.md) 的 motion 层成员；六层模型、准入判据与
> 依赖方向矩阵以组容器 README 为真源，本文件只写 motion 层自己的事实。
> 依赖方向单向：`admin → ui-motion`，`ui-composite → ui-motion`；motion 自身**不依赖任何层包**。

|               |                                                                                                             |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| 目录          | `packages/platform-web/ui/motion`                                                                           |
| 平台 / 运行时 | `platform: web` · `type: ui` · `runtime: dom` + `vue`（`package.json` 的 `walnut` 块）                      |
| 消费方式      | 纯源码直消费（JIT）：`exports` 直接指向 `src/*.ts`，**没有构建步骤**（`build` 只是一句 `echo`）             |
| 依赖          | 运行期 `@vueuse/core` / `@walnut/client` / `animate.css` / `easy-fns-ts` / `lodash-es`；**peer 只有 `vue`** |

## 它是什么

`src/components/<Name>/` 下**多数组件三件**（`index.ts` 导出 + `index.vue` 实现 + `types.ts` 类型）；
无自有 props 类型时可省 `types.ts`，子组件放同目录或 `src/`（FlipClock 的 `item.vue`、
TextScroll 的 `src/*.vue` 就是这两种形态）。与它在 admin 的 `components/Extra/` 里的原位置逐字一致
（迁移是整目录平移，不是文件重组）：

| 组件       | 形态                                                                 | 实际依赖                                                                       |
| ---------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Transition | animate.css 类名拼装 + Vue 内建 `<Transition>` / `<TransitionGroup>` | `lodash-es` · `animate.css`（样式） · `@walnut/utils/transition-names`（类型） |
| Flipper    | 3D 翻牌（click / hover 触发）                                        | vue                                                                            |
| FlipClock  | 翻页时钟，`useNow` + `formatTime` 驱动 6 位数字                      | `@vueuse/core` · `easy-fns-ts`                                                 |
| TextScroll | 横向 / 纵向滚动文本，支持默认 slot                                   | `@vueuse/core` · `@walnut/client`                                              |

`src/const/transition.ts` 现在只是**兼容 re-export**：唯一真源是
`@walnut/utils/transition-names`（2026-12-10 从本包上收到 platform-any，web 与小程序共用）；
导出名 `transitionNames` / `ValueOfAppConstTransitionName` 与 import 路径保持不变。Transition
的类型、composite 的 TransitionSelect、admin 的 setting store / Form 都从本包继续取。

## 准入判据（组级 §3.2 的落点）

不 import Naive UI、且做过渡 / 动画 / 滚动等**时间维度**的展示 → motion。
**peer 只有 `vue`** 是这一层的硬约束：它保证动效件可以被任何 Vue 消费方复用，
不会被 Naive UI 的版本 / 主题绑死。

层内禁止面（由 `pnpm walnut lint:ui-layers` + 包边界共同守）：

- 禁止 `@/store` / `@/router` / `@/api` / `@/locales` / `vue-i18n` / 模板 `$t`；
- 禁止依赖 base / composite / plugin / hoc（矩阵 ✗）——motion 是四层包里的叶子；
- **禁止 import Naive UI**（含类型）：peer 只有 `vue`，`lint:ui-layers` 会机械拦；
- 禁止 `@walnut/ui/src/...` 深路径，一律走 exports 子路径。

## 导出面

只有一条子路径通配，**没有桶入口**（与 base / composite / client / http 同口径）：

| 入口  | 指向       | 说明                                                                       |
| ----- | ---------- | -------------------------------------------------------------------------- |
| `./*` | `src/*.ts` | 逐文件子路径；组件入口必须写成 `@walnut/ui-motion/components/<Name>/index` |

`./*` 通配**不补 `/index`**：说明符要带 `/index` 后缀，例如
`import WTransition from '@walnut/ui-motion/components/Transition/index'`。
常量入口是 `@walnut/ui-motion/const/transition`。包内相对 import 不受 exports 约束。

## i18n

本层**没有用户可见文案**：组件只收发 props / slot，不 import `vue-i18n`，模板也禁止 `$t`。

## 纯净度约束

- **只有轻三方**：`@vueuse/core` / `easy-fns-ts` / `lodash-es` / `animate.css`（Transition 的
  样式来源）与平台包 `@walnut/client` 是 `dependencies`；Naive UI 连 devDependency 都不放
  （放进来就会重新获得它的类型面）。
- **peer 只放 `vue`**：这是 motion 与其余三个层包最大的差异。
- **`@/` 别名禁入包**：包内只用相对导入，admin 侧只能走上面的 exports 说明符。
- **不产 dist、不进后端**：`platform-web` turbo tag 让 `backend` 结构上不可能依赖本包。

## admin 侧的三处发现机制

与 base / composite 相同，三处必须同时成立（漏一处的症状是**构建全绿、页面静默不渲染**）：

1. **vite resolver**：`apps/admin/vite.config.ts` 的 `UI_PACKAGE_COMPONENTS` 按 `W<组件名>`
   找到本包入口（模板标签用）；
2. **`components.d.ts`**：`apps/admin/types/generated/components.d.ts` 的条目来源同步改写；
3. **显式 import**：admin 内少数直接 import 的位置（`UI/Tree/index.vue`、
   `layout/iframe/wrapper.vue`、`Form/src/types.ts`）改成本包的 exports 说明符。

TransitionSelect 不是模板标签注册项（它走 Form 的 `componentMap`），那一处同步在 composite 侧。

## 迁移史

- 2026-12-02 P3：从 admin 的 `components/Extra/` 整目录平移 Transition / Flipper / FlipClock /
  TextScroll，实现逐字未改（只把 `@/const/transition` 改成包内相对路径）；同时把
  `@/const/transition` 上收为 `src/const/transition.ts`，admin 侧的相关 import 与
  `const/index.ts` barrel、`store/types.d.ts` 全部改源，旧文件删除。

## 相关

- [UI 目录组（组级规则真源）](../README.md)
- [base 子包](../base/README.md)（`@walnut/ui`）
- [composite 子包](../composite/README.md)（`@walnut/ui-composite`）
- [ADR 0034：UI 包分批重建](../../../../apps/docs/src/zh-CN/content/adr/0034-ui-package-phased-rebuild.md)
- [UI 层级架构计划](../../../../apps/docs/src/zh-CN/content/plans/ui-layer-architecture-plan.md)
