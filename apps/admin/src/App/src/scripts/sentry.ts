import type { App } from 'vue'
import type { Router } from 'vue-router'
import * as Sentry from '@sentry/vue'
import { useAppEnvSentry } from '@/hooks/app/useAppEnv'

/**
 * C15：Session Replay 从 `Sentry.init` 的静态集成改为首屏后惰性加载。
 *
 * 形态取 @sentry/vue 11.20.0 的官方「Lazy Loading Integrations」里不会放大首屏的那条：
 * `Sentry.lazyLoadIntegration('replayIntegration')` —— init 只带 browserTracing，
 * replay（@sentry/replay 的会话回放实现）在被调用时才从 Sentry CDN 拉取并挂到
 * init 建立的 client 上。
 *
 * 为什么不写 `import('@sentry/replay')`：本仓 `.npmrc` 是 `hoist: false`，@sentry/replay
 * 不是 `@walnut/admin` 的直接依赖，源码里的裸导入解析不到（@sentry/browser 自己能解析
 * 是因为它的 .pnpm 目录里有兄弟依赖）。官方文档里的 `import('@sentry/vue')` 在本仓同样
 * 拆不出 chunk：本文件已静态 import @sentry/vue 用于 init，动态 import 同一模块只会复用
 * 入口 chunk，replay 依旧留在入口闭包里。
 *
 * 采样率（`replaysSessionSampleRate` / `replaysOnErrorSampleRate`）仍留在 init 里 ——
 * replay 集成在 `addIntegration` 时才读 client options，延迟添加不改变采样语义。
 * LINK https://docs.sentry.io/platforms/javascript/guides/vue/configuration/integrations/
 * LINK https://docs.sentry.io/platforms/javascript/guides/vue/session-replay/
 */
function setupReplayLazyLoad() {
  const loadReplay = () => {
    Sentry.lazyLoadIntegration('replayIntegration')
      .then((replayIntegration) => {
        Sentry.addIntegration(replayIntegration())
      })
      .catch((error: unknown) => {
        // replay 是可选观测能力：广告拦截器 / 网络故障都会让 CDN 请求失败，静默降级。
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
