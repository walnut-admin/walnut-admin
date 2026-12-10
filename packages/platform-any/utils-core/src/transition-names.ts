/**
 * 前端过渡名 —— **唯一真源**（2026-12-10 从 `@walnut/ui-motion` 上收到 platform-any）。
 *
 * 判据：这份清单是纯字符串枚举，零 DOM / 零 Vue 依赖，admin（platform-web）与
 * 小程序（platform-mini）都要按同一套名字做动画，各存一份必然漂移。web 侧
 * `@walnut/ui-motion/const/transition` 现在只是本模块的 re-export，admin 的 import
 * 路径与类型名保持不变；小程序端从 `@walnut/utils/transition-names` 取子集。
 *
 * 命名与 animate.css 对齐（`fade` / `fade-left` / `slide-left` …）；新增名字时
 * 两端要么都实现对应样式、要么消费方按「未知名字回退默认」处理。
 */
export const transitionNames = {
  FADE: 'fade',
  FADE_DOWN: 'fade-down',
  FADE_DOWN_BIG: 'fade-down-big',
  FADE_LEFT: 'fade-left',
  FADE_LEFT_BIG: 'fade-left-big',
  FADE_RIGHT: 'fade-right',
  FADE_RIGHT_BIG: 'fade-right-big',
  FADE_UP: 'fade-up',
  FADE_UP_BIG: 'fade-up-big',
  FADE_TOP_LEFT: 'fade-topLeft',
  FADE_TOP_RIGHT: 'fade-topRight',
  FADE_BOTTOM_LEFT: 'fade-bottomLeft',
  FADE_BOTTOM_RIGHT: 'fade-bottomRight',

  ZOOM: 'zoom',
  ZOOM_DOWN: 'zoom-down',
  ZOOM_LEFT: 'zoom-left',
  ZOOM_RIGHT: 'zoom-right',
  ZOOM_UP: 'zoom-up',

  BOUNCE: 'bounce',
  BOUNCE_DOWN: 'bounce-down',
  BOUNCE_LEFT: 'bounce-left',
  BOUNCE_RIGHT: 'bounce-right',
  BOUNCE_UP: 'bounce-up',

  ROTATE: 'rotate',
  ROTATE_DOWN_LEFT: 'rotate-downLeft',
  ROTATE_DOWN_RIGHT: 'rotate-downRight',
  ROTATE_UP_LEFT: 'rotate-upLeft',
  ROTATE_UP_RIGHT: 'rotate-upRight',

  SLIDE_DOWN: 'slide-down',
  SLIDE_LEFT: 'slide-left',
  SLIDE_RIGHT: 'slide-right',
  SLIDE_UP: 'slide-up',

  BACK_DOWN: 'back-down',
  BACK_LEFT: 'back-left',
  BACK_RIGHT: 'back-right',
  BACK_UP: 'back-up',

  FLIP_X: 'flip-x',
  FLIP_Y: 'flip-y',
} as const

/** 过渡名的联合类型（类型名与上收前等价，admin 侧只换 import 源） */
export type ValueOfAppConstTransitionName = (typeof transitionNames)[keyof typeof transitionNames]
