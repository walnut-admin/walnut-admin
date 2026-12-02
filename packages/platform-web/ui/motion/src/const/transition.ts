/**
 * 全部过渡名 —— 与 admin 原先的 `@/const/transition` 逐字一致（P3 上收）。
 *
 * 这里是**唯一真源**：motion 组件（Transition 的类型）与 composite（TransitionSelect）
 * 都从这里取；admin 侧不再保留同名常量文件。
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

/** 过渡名的联合类型（类型名保持与上收前等价，admin 侧只换 import 源） */
export type ValueOfAppConstTransitionName = (typeof transitionNames)[keyof typeof transitionNames]
