import { transitionNames } from '@walnut/utils/transition-names'
import { afterEach, describe, expect, it } from 'vitest'
import {
  configurePageTransition,
  getPageTransitionConfig,
  isPageTransitionName,
  PAGE_TRANSITION_SUBSET,
  resetPageTransitionConfig,
  resolvePageTransitionName,
  toPageTransitionName,
} from './page-transition'

afterEach(() => {
  resetPageTransitionConfig()
})

describe('页面过渡名（复用 @walnut/utils/transition-names 子集）', () => {
  it('子集值来自共享清单（web 端同名）', () => {
    expect(PAGE_TRANSITION_SUBSET.FADE).toBe(transitionNames.FADE)
    expect(PAGE_TRANSITION_SUBSET.SLIDE_LEFT).toBe(transitionNames.SLIDE_LEFT)
    expect(PAGE_TRANSITION_SUBSET.SLIDE_RIGHT).toBe(transitionNames.SLIDE_RIGHT)
  })

  it('默认启用、默认 fade', () => {
    expect(resolvePageTransitionName(undefined)).toBe('fade')
    expect(resolvePageTransitionName('pages/home/index')).toBe('fade')
  })

  it('routeNames 可按页面覆盖，前导 `/` 会归一化', () => {
    configurePageTransition({ routeNames: { 'pages/components/index': 'slide-left' } })

    expect(resolvePageTransitionName('pages/components/index')).toBe('slide-left')
    expect(resolvePageTransitionName('/pages/components/index')).toBe('slide-left')
    expect(resolvePageTransitionName('pages/home/index')).toBe('fade')
  })

  it('非法路由值 / 非法 defaultName 回退到默认 fade', () => {
    configurePageTransition({
      routeNames: { 'pages/home/index': 'bounce' },
      defaultName: 'zoom' as never,
    })

    expect(resolvePageTransitionName('pages/home/index')).toBe('fade')
    expect(resolvePageTransitionName('pages/profile/index')).toBe('fade')
  })

  it('总开关关闭时返回空串（PageShell 不挂过渡类）', () => {
    configurePageTransition({ enabled: false })

    expect(resolvePageTransitionName('pages/home/index')).toBe('')
    expect(getPageTransitionConfig().enabled).toBe(false)
  })

  it('配置是增量合并的：后一次只改传入字段', () => {
    configurePageTransition({ routeNames: { 'pages/home/index': 'slide-right' } })
    configurePageTransition({ defaultName: 'slide-left' })

    expect(getPageTransitionConfig().defaultName).toBe('slide-left')
    expect(getPageTransitionConfig().routeNames['pages/home/index']).toBe('slide-right')
    expect(resolvePageTransitionName('pages/profile/index')).toBe('slide-left')
  })

  it('类型收窄只放行本端子集', () => {
    expect(isPageTransitionName('fade')).toBe(true)
    expect(isPageTransitionName('bounce')).toBe(false)
    expect(toPageTransitionName('slide-right')).toBe('slide-right')
    expect(toPageTransitionName('zoom')).toBeUndefined()
  })
})
