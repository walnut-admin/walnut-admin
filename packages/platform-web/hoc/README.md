# `@walnut/hoc`

> Vue 3 高阶组件包：值转换（`WithValue`）与统一乐观壳异步组件
> （`createOptimisticAsyncComponent`）。**peer 只有 `vue`，不依赖任何组件库** ——
> 这是它与 [`@walnut/ui`](../ui/README.md) 的核心分野。

|               |                                                                                                                |
| ------------- | -------------------------------------------------------------------------------------------------------------- |
| 目录          | `packages/platform-web/hoc`                                                                                    |
| 平台 / 运行时 | `platform: web` · `type: hoc` · `runtime: vue`（`package.json` 的 `walnut` 块）                                |
| 消费方式      | 纯源码直消费：`exports` 指向 `src/**`，**没有构建步骤**（`build` 只是一句 `echo`，turbo 显式声明空 `outputs`） |
| 依赖          | 运行期仅 `@walnut/contract` / `@walnut/types` / `easy-fns-ts` / `lodash-es`；peer 仅 `vue`                     |

## 导出面

无桶入口（与 `client` / `http` 同口径：纯子路径消费）。说明符**不带扩展名**：

| 入口                                   | 指向                              | 内容                                                                                                      |
| -------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `@walnut/hoc/WithValue`                | `src/WithValue.tsx`               | `WithValue` HOC + `WithValueProps` / `WithValueProp` 类型                                                 |
| `@walnut/hoc/valueCodec`               | `src/valueCodec.ts`               | `valueType` / `valueSeparator` 的纯函数 codec（`decodeTypedValue` / `encodeTypedValue` / `coerceScalar`） |
| `@walnut/hoc/optimisticAsyncComponent` | `src/optimisticAsyncComponent.ts` | `createOptimisticAsyncComponent` 工厂 + options / shell props / 组件类型                                  |

`./WithValue` 写成字面量而不是靠通配：它是包里唯一的 `.tsx`，`./*` → `./src/*.ts`
不含 `.tsx`，两条必须并存（`lint:exports` 会同时核对字面量目标存在与通配命中）。
`./valueCodec` 也按字面量登记：它是 UI 组件直接消费的稳定入口，别让它只靠通配命中。

## `createOptimisticAsyncComponent`：一个函数两种模式

```ts
import { createOptimisticAsyncComponent } from '@walnut/hoc/optimisticAsyncComponent'

// 即时模式：挂载即加载（旧 createAsyncComponent 的 24 处用法就是这一形态）
const AppSearch = createOptimisticAsyncComponent(() => import('./index.vue'))

// 延迟模式：首次 triggerProp 为真才 import，壳守到内容就绪
const HeavyViewer = createOptimisticAsyncComponent(() => import('./HeavyViewer.vue'), {
  triggerProp: 'visible',
  probeSelector: '[data-ready]',
  destroyAfter: 30_000,
})

// 预取：与真实 import 共用同一个 promise
await AppSearch.preload()
```

| 模式                       | 何时 `import()`         | 加载期 UI                    | 撤壳条件                                                                   |
| -------------------------- | ----------------------- | ---------------------------- | -------------------------------------------------------------------------- |
| 即时（不传 `triggerProp`） | 挂载即加载              | 默认壳 / 自定义 `shell`      | loader resolve + `minVisibleMs` + 双 rAF + 淡出                            |
| 延迟（传 `triggerProp`）   | 首次 trigger 为真才加载 | 壳**当拍**上屏（无延迟空窗） | `readyEvent` / `probeSelector` 命中 / `maxHoldMs` 硬上限 + 最短展示 + 淡出 |

其它保证：

- **热路径零壳闪烁**：模块级 `resolvedLoaderCache`（**loader 函数身份** → 已 resolve 组件）命中时
  同步挂载真实组件，壳不进入渲染；`destroyAfter` 销毁后重开同样命中。
  > 键必须是 **loader 函数引用**，不能用 `loader.toString()` 源码串：`componentMap` 等场景在循环里
  > 创建 loader，多个 loader 的源码文本完全相同，用文本作键会让它们共享同一缓存槽（表单字段
  > 渲染成同一个组件）。实现用 `WeakMap<Function, number>` + 递增 id；同一 loader 闭包跨多次
  > 调用命中同一 id，不同闭包即使文本相同也各占一槽。
- **`preload()`**：按同一身份键记忆化 promise，`pointerenter` / `focus` 预取与真实加载
  共用同一 promise；失败不记账。
- **壳持有期隔离**（延迟模式）：内容容器标 `inert` + `aria-hidden`，撤壳同拍摘除。
- **错误面**：默认自绘红字「加载失败」（`var(--walnut-hoc-error-color, #e88080)` 可被宿主覆盖）；
  默认只对 fetch 类错误重试 3 次，`timeoutMs` 默认 10000、传 0 关闭。
- **测试隔离钩子**：`resetLoaderCaches()` 清空两个模块级缓存（生产零调用）。

## 约束

- **不依赖任何组件库**：默认壳 / 错误面是纯 Vue `h` 自绘（内联 SVG 圆环 + 内联样式居中盒，
  不用 UnoCSS —— 包不在消费方扫描范围内）。旋转动画 `@keyframes walnut-hoc-spin`、
  内容淡入 `walnut-hoc-fade-enter-*`、延迟模式 stage（`walnut-hoc-stage`）的叠放规则
  在同包 `src/hoc.css`，由 `optimisticAsyncComponent.ts` 直接导入，
  不隐式依赖宿主或其它模块携带 css。宿主需要别的视觉时传 `shell` / `errorComponent` 覆盖，
  不在包内做主题适配。
- **`@/` 别名禁入包**：tsconfig 自包含；包内只用相对导入。admin 侧也只能走上面的子路径，
  不得 import `@walnut/hoc/src/...` 深路径。
- **时序保持 admin 现状**：`timeoutMs: 10000`、fetch 类错误最多重试 3 次；即时模式**不再有**
  旧实现的 300ms 无反馈期（壳立即上屏，这是刻意的体验改进）。
- **状态机必须有测试**：`src/optimisticAsyncComponent.test.ts` 用 jsdom + `@vue/test-utils`
  覆盖即时 / 延迟 / 热路径 / 销毁 / 错误面；模块级缓存每例 `beforeEach` 复位。

## 与 [`@walnut/ui`](../ui/README.md) 的依赖方向

单向：**admin → ui → hoc**。[`@walnut/ui-composite`](../ui/composite/README.md) 的 Select / Radio /
Checkbox 现在直接消费 `@walnut/hoc/valueCodec`（`defineModel` 的 get / set 接 codec），
`WithValue` 包装层只剩公开 API 兼容（Batch 2 删除）；UI 包的 `dependencies` 里因此声明了
`"@walnut/hoc": "workspace:*"`。本包**不**依赖 `@walnut/ui`（HOC 与组件库无关是设计前提）。

## 迁移史

2026-12-02 用户拍板：HOC 从 M1 的 UI 包拆出、单独成包并先行实施。

- `WithValue`：从 admin 的 `components/HOC/WithValue.tsx` **逐字迁入**，import 说明符零改写。
- 旧 `createAsyncComponent`（admin 的 `utils/factory/asyncComponent.ts`）**退役并删除**：
  它的加载态把 naive-ui `NSpin` / `NText` 焊进实现，且纯转圈在重组件上体验差。
  admin 侧 24 处调用机械替换为 `createOptimisticAsyncComponent(...)`（零 options = 即时模式 +
  默认壳），函数名与 import 来源统一改到本包。延迟 / 预取 / 骨架壳是本次新增的能力面，
  组件级骨架屏按需渐进增强（见 `apps/docs/src/zh-CN/content/plans/hoc-package-plan.md` §6）。
