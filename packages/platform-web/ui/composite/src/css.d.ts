/**
 * 最小 CSS 环境声明。
 *
 * composite 的 `JSON` / `QRCode` 静态 import `@walnut/ui-motion` 的 `Transition`，其源码里有
 * `import 'animate.css'` —— 依赖包自己的 `css.d.ts` 不会进入本包的 TS program，`vue-tsc` 会报
 * TS2882。与 `@walnut/ui-plugin` 的 `src/css.d.ts` 同一个原因，补一份最小声明即可，
 * 不引入 `vite/client` 的整套环境类型。
 */
declare module '*.css'
