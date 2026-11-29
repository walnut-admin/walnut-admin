import type { MetricWithAttribution } from 'web-vitals'
import { useScriptTag } from '@vueuse/core'

/**
 * 展开 web-vitals attribution 的调试字段。
 *
 * 入参用整条 metric（而不是 `name` + `attribution` 两个参数）：`name` 是字面量判别式，
 * `switch (metric.name)` 才能把 `attribution` 收窄到对应指标的形状。字段名按 web-vitals
 * 5.x 的 attribution 构建（下面加载的就是 `web-vitals.attribution.iife.js`）：5.x 把
 * `element` 改成 `target`、`resourceLoadTime` 改成 `resourceLoadDuration`，旧写法取到的
 * 一直是 undefined。
 */
function getDebugInfo(metric: MetricWithAttribution) {
  switch (metric.name) {
    case 'LCP': {
      const { attribution } = metric
      return {
        debug_url: attribution.url,
        debug_time_to_first_byte: attribution.timeToFirstByte,
        debug_resource_load_delay: attribution.resourceLoadDelay,
        debug_resource_load_time: attribution.resourceLoadDuration,
        debug_element_render_delay: attribution.elementRenderDelay,
        debug_target: attribution.target || '(not set)',
      }
    }
    case 'INP': {
      const { attribution } = metric
      return {
        debug_event: attribution.interactionType,
        // web-vitals 6 把 interactionTime / interactionTarget 改成可选（事件时长低于浏览器上报阈值
        // 时不会派发 entry），缺失时按 0 上报，避免 GA 侧收到 NaN。
        debug_time: Math.round(attribution.interactionTime ?? 0),
        debug_load_state: attribution.loadState,
        debug_target: attribution.interactionTarget || '(not set)',
        debug_interaction_delay: Math.round(attribution.inputDelay),
        debug_processing_duration: Math.round(attribution.processingDuration),
        debug_presentation_delay: Math.round(attribution.presentationDelay),
      }
    }
    case 'CLS': {
      const { attribution } = metric
      return {
        debug_time: attribution.largestShiftTime,
        debug_load_state: attribution.loadState,
        debug_target: attribution.largestShiftTarget || '(not set)',
      }
    }
    default:
      return { debug_target: '(not set)' }
  }
}

function sendToGoogleAnalytics(metric: MetricWithAttribution) {
  const { name, delta, value, id } = metric
  window.gtag('event', name, {
    value: delta,
    metric_id: id,
    metric_value: value,
    metric_delta: delta,
    ...getDebugInfo(metric),
  })
}

export async function setupGoogleAnalytics() {
  if (!import.meta.env.VITE_GA_ID) return

  const WV_URL =
    'https://cdn.jsdmirror.com/npm/web-vitals@5.1.0/dist/web-vitals.attribution.iife.js'
  useScriptTag(
    WV_URL,
    () => {
      const { onCLS, onINP, onLCP } = window.webVitals
      onCLS(sendToGoogleAnalytics)
      onINP(sendToGoogleAnalytics)
      onLCP(sendToGoogleAnalytics)
    },
    { async: true },
  )
}
