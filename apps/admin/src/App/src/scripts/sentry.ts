import type { App } from 'vue'
import type { Router } from 'vue-router'
import * as Sentry from '@sentry/vue'
import { useAppEnvSentry } from '@/hooks/app/useAppEnv'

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
    integrations: [Sentry.browserTracingIntegration({ router }), Sentry.replayIntegration()],
    // Tracing
    tracesSampleRate: 1.0, // Capture 100% of the transactions
    // Set 'tracePropagationTargets' to control for which URLs distributed tracing should be enabled
    tracePropagationTargets: ['localhost', /^\/api/],
    // Session Replay
    replaysSessionSampleRate: 0.1, // This sets the sample rate at 10%. You may want to change it to 100% while in development and then sample at a lower rate in production.
    replaysOnErrorSampleRate: 1.0, // If you're not already sampling the entire session, change the sample rate to 100% when sampling sessions where errors occur.,
  })
}
