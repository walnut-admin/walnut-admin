import type { App } from 'vue'
import type { Router } from 'vue-router'
import * as Sentry from '@sentry/vue'
import { useAppEnvSentry } from '@/hooks/app/useAppEnv'

/**
 * Session Replay 从 `Sentry.init` 的静态集成改为首屏后惰性加载（C15），
 * 且**从本地按需 chunk 加载**而不是第三方 CDN（本批）。
 *
 * 形态：init 只带 browserTracing；`@sentry/replay` 的 `replayIntegration` 在首屏空闲后由
 * 本地动态 `import()` 拉取，代码进自己的按需 chunk。上一版用
 * `Sentry.lazyLoadIntegration('replayIntegration')` 从 browser.sentry-cdn.com 拉脚本 ——
 * 行为相同，但运行时要依赖第三方 CDN，所有者已拍板去掉。
 *
 * `@sentry/replay` 必须声明为 `@walnut/admin` 的直接依赖：本仓 pnpm 是 `hoist: false`，
 * 源码里的裸导入只认 package.json 里写过的包（@sentry/browser 自己能 import 它，是因为
 * 它的 .pnpm 目录里有兄弟依赖）。
 *
 * 采样率（`replaysSessionSampleRate` / `replaysOnErrorSampleRate`）仍留在 init 里 ——
 * replay 集成在 `addIntegration` 时才读 client options，延迟添加不改变采样语义。
 * LINK https://docs.sentry.io/platforms/javascript/guides/vue/configuration/integrations/
 * LINK https://docs.sentry.io/platforms/javascript/guides/vue/session-replay/
 */
function setupReplayLazyLoad() {
  const loadReplay = () => {
    import('@sentry/replay')
      .then(({ replayIntegration }) => {
        Sentry.addIntegration(replayIntegration())
      })
      .catch((error: unknown) => {
        // replay 是可选观测能力：chunk 加载失败（发版换 hash、断网、缓存陈旧）不影响主流程，静默降级。
        // 必须 catch —— 未处理的 rejection 会被 runtime-fatal 当成应用级故障弹全屏遮罩。
        console.warn('[sentry] Session Replay 惰性加载失败，本次会话不录制回放', error)
      })
  }

  // 首屏之后再下载：空闲回调让出关键路径，timeout 保证长任务页面也会在 3s 内触发。
  // Safari 18.1 之前没有 requestIdleCallback，用 setTimeout 兜底。
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(loadReplay, { timeout: 3000 })
  } else {
    window.setTimeout(loadReplay, 2000)
  }
}

export function setupSentry(app: App, router: Router) {
  const { sentry, dsn } = useAppEnvSentry()

  if (!sentry) {
    return
  }

  Sentry.init({
    app,
    dsn,
    environment: import.meta.env.MODE,
    // LINK https://docs.sentry.io/platforms/javascript/migration/v10-to-v11/
    // v11 移除了 `sendDefaultPii`：PII 采集改由 `dataCollection` 分项控制，其默认值
    // （userInfo / cookies / httpHeaders / urlQueryParams / httpBodies 全开）恰好等于旧的
    // `sendDefaultPii: true`，删掉即保持原意；反过来若旧代码靠 v10 的「默认不采集」兜底，
    // 升到 v11 就必须显式收窄 `dataCollection`（本仓刻意保持全开，与旧配置一致）。
    integrations: [Sentry.browserTracingIntegration({ router })],
    // Tracing
    tracesSampleRate: 1.0, // Capture 100% of the transactions
    // Set 'tracePropagationTargets' to control for which URLs distributed tracing should be enabled
    tracePropagationTargets: ['localhost', /^\/api/],
    // Session Replay
    replaysSessionSampleRate: 0.1, // This sets the sample rate at 10%. You may want to change it to 100% while in development and then sample at a lower rate in production.
    replaysOnErrorSampleRate: 1.0, // If you're not already sampling the entire session, change the sample rate to 100% when sampling sessions where errors occur.,
  })

  setupReplayLazyLoad()
}
