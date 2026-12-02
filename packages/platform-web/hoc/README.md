# `@walnut/hoc`

> Vue 3 高阶组件包：值转换（`WithValue`）与异步组件工厂（`createAsyncComponent`）。
> **peer 只有 `vue`，不依赖任何组件库** —— 这是它与 `@walnut/ui`（M1，尚未建立）的核心分野。

|               |                                                                                                                |
| ------------- | -------------------------------------------------------------------------------------------------------------- |
| 目录          | `packages/platform-web/hoc`                                                                                    |
| 平台 / 运行时 | `platform: web` · `type: hoc` · `runtime: vue`（`package.json` 的 `walnut` 块）                                |
| 消费方式      | 纯源码直消费：`exports` 指向 `src/**`，**没有构建步骤**（`build` 只是一句 `echo`，turbo 显式声明空 `outputs`） |
| 依赖          | 运行期仅 `@walnut/contract` / `@walnut/types` / `easy-fns-ts` / `lodash-es`；peer 仅 `vue`                     |

## 导出面

无桶入口（与 `client` / `http` 同口径：纯子路径消费）。说明符**不带扩展名**：

| 入口                         | 指向                    | 内容                                                      |
| ---------------------------- | ----------------------- | --------------------------------------------------------- |
| `@walnut/hoc/WithValue`      | `src/WithValue.tsx`     | `WithValue` HOC + `WithValueProps` / `WithValueProp` 类型 |
| `@walnut/hoc/asyncComponent` | `src/asyncComponent.ts` | `createAsyncComponent` 异步组件工厂 + options 类型        |

`./WithValue` 写成字面量而不是靠通配：它是包里唯一的 `.tsx`，`./*` → `./src/*.ts`
不含 `.tsx`，两条必须并存（`lint:exports` 会同时核对字面量目标存在与通配命中）。

## 约束

- **不依赖任何组件库**：loading / error 是纯 Vue `h` 自绘（内联 SVG 圆环 + 内联样式居中盒），
  旋转动画 `@keyframes hoc-spin` 在同包 `src/hoc.css`，由 `asyncComponent.ts` 直接导入 ——
  不依赖宿主已注册的 naive-ui / Element Plus 组件，也不依赖 UnoCSS 扫描。宿主需要别的视觉时
  传 `loadingComponent` / `errorComponent` 覆盖，不在包内做主题适配。
- **`@/` 别名禁入包**：tsconfig 自包含；包内只用相对导入。admin 侧也只能走上面的子路径，
  不得 import `@walnut/hoc/src/...` 深路径。
- **时序默认值保持 admin 现状**：`delay: 300`、`timeout: 10000`、fetch 类错误最多重试 3 次。
  不照抄参考仓的 50ms / 无超时 —— admin 的 24 处消费面在现状取值下已验证多年。

## 迁移史

2026-12-02 用户拍板：HOC 从 M1 的 UI 包拆出、单独成包并先行实施；本包第一批只收两个
有真实消费者的模块：

- `WithValue`：从 admin 的 `components/HOC/WithValue.tsx` **逐字迁入**，import 说明符零改写。
- `createAsyncComponent`：从 admin 的 `utils/factory/asyncComponent.ts` 迁入，并做**自绘提纯**
  （原实现把 naive-ui 的 `NSpin` / `NText` 焊进加载态）；API 是原 69 行实现的超集，零 options
  调用行为不变（仅 loading / error 的视觉从 naive 组件换成自绘）。

参考仓的 Deferred / Optimistic / DeferredOpener / loaderPreload 在 Walnut 目前零消费者，
按抽包判据列为触发项、不预建（见 `apps/docs/src/zh-CN/content/plans/hoc-package-plan.md` §6）。
