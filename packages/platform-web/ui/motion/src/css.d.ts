/**
 * 最小 CSS 环境声明。
 *
 * `components/Transition/index.vue` 有 `import 'animate.css'`（动画类名由组件输出，样式必须随包走）。
 * motion 的 `tsconfig.json` 不引入 `vite/client`（不把宿主假设带进包边界），因此补一份最小声明；
 * 跨包消费时这份声明不会进入消费方的 TS program，消费方（composite / admin）各自补同样的一份。
 */
declare module '*.css'
