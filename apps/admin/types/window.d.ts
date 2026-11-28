// `@types/gtag.js` 是**全局类型包**（`declare var gtag` + `declare namespace Gtag`），没有模块导出；
// 而本工程的 `compilerOptions.types` 是空数组 ⇒ 它不会被自动加载 ⇒ 原来那行
// `import type * as Gtag from 'gtag.js'` 从来就没生效过（`Gtag.DataLayer` 一直静默是 any）。
/// <reference types="gtag.js" />
import type { DialogApiInjection } from 'naive-ui/lib/dialog/src/DialogProvider'
import type { LoadingBarApiInjection } from 'naive-ui/lib/loading-bar/src/LoadingBarProvider'
import type { MessageApiInjection } from 'naive-ui/lib/message/src/MessageProvider'
import type { NotificationApiInjection } from 'naive-ui/lib/notification/src/NotificationProvider'
import type { App } from 'vue'
import type {
  CLSMetricWithAttribution,
  INPMetricWithAttribution,
  LCPMetricWithAttribution,
  TTFBMetricWithAttribution,
} from 'web-vitals'

/**
 * 页面加载的是 `web-vitals.attribution.iife.js`（见 `src/App/src/scripts/analytics.ts`），
 * 回调拿到的是带 `attribution` 的 metric —— 声明必须用 `*MetricWithAttribution`，
 * 否则调用方读 attribution 字段时会被当成 `CLSMetric` 而类型报错。
 */
interface WebVitalsAPI {
  onCLS: (handler: (metric: CLSMetricWithAttribution) => void) => void
  onINP: (handler: (metric: INPMetricWithAttribution) => void) => void
  onLCP: (handler: (metric: LCPMetricWithAttribution) => void) => void
  onTTFB: (handler: (metric: TTFBMetricWithAttribution) => void) => void
}

declare global {
  interface Window {
    // Global vue app instance
    __APP__: App<Element>

    // capjs
    Cap: ICapInst
    // cap-widget 在 blob: worker 里 import() 这个地址 ⇒ 必须是**绝对 URL**（同源即可）。
    // 由 comp-capjs 的 loadCap() 指向自托管的 `/vendor/cap/cap_wasm.js`（文件说明见
    // apps/admin/public/vendor/cap/README.md）。
    CAP_CUSTOM_WASM_URL: string

    // naive relative
    $loadingBar: LoadingBarApiInjection
    $message: MessageApiInjection
    $notification: NotificationApiInjection
    $dialog: DialogApiInjection

    // 这里**不再**声明 `echarts`（2026-09-29）：它原先按 `echarts/core`（ESM）声明，而 echarts
    // 自己用 **UMD 全局**声明了同一个 `Window.echarts` ⇒ 接口合并成一个**交集**，两边各有一套私有
    // `_setting`、互不兼容，赋值点只能靠断言糊过去。现在改成消费方直接 `import echarts from
    // './on-demand'`（见那个文件），全局没了、交集没了、断言也没了。

    // google analytics
    // 这里没有 `dataLayer`：`@types/gtag.js` 只声明了 `Gtag.Gtag` 与若干参数类型、**没有**
    // `DataLayer`；而仓里也**零处**读 `window.dataLayer` ⇒ 原来那条声明既解析不了、也没人用，
    // 于是被 `skipLibCheck` 藏成了一行静默 any（2026-09-29 由 `pnpm lint:dts` 抓出）。
    // 哪天真要用，按 GA4 的实际形状自己声明，别再从 `Gtag` 命名空间里找一个不存在的成员。
    gtag: Gtag.Gtag
    webVitals: WebVitalsAPI

    // baidu map
    BMapGL: any
    __onBMapLoaded?: () => void
    BMAP_ANCHOR_TOP_LEFT: number
  }
}
