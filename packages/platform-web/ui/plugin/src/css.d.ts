/**
 * 最小 CSS 环境声明。
 *
 * `@walnut/hoc/optimisticAsyncComponent` 内部有 `import './hoc.css'`（自绘 spinner 的动画随模块走）。
 * hoc 自己的 `tsconfig.json` include 了它的 `src/css.d.ts`，但**跨包消费时**那份声明不会进入
 * 本包的 TS program —— `vue-tsc` 会对该 side-effect import 报 TS2882。本包补一份最小声明，
 * 不引入 `vite/client` 的整套环境类型（那会把宿主假设带进包边界）。
 */
declare module '*.css'
