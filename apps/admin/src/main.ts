// LINK https://utc.yuy1n.io/features/highlight.html#options-1
// TODO build error, did not figure out which plugin conflict
// import '~console/theme-detect'

import { createApp } from 'vue'

import { isBusinessRequestError } from '@walnut/request/errors'
import { setupStorageMigrations } from '@/utils/persistent/migrate'
import { App, bootstrapApp, renderBootstrapFailure, reportBootstrapProblems } from './App'
import { reportRuntimeFatal } from './App/src/runtime-error'
// unocss
import 'virtual:uno.css'
// iconify
import 'virtual:icon/bundle'
// LINK https://github.com/unocss/unocss/issues/2127
import '@unocss/reset/tailwind-compat.css'
// 自托管 DM Mono（400 / 500）：构建期不再访问 Google Fonts，woff2 随包产物打包
import '@fontsource/dm-mono/latin-400.css'
import '@fontsource/dm-mono/latin-500.css'
// animate
import 'animate.css'
// custom css
import './assets/styles/main.css'

/**
 * 请求被路由切换取消（`_cancelOnRouteChange`）不是运行时致命错误。
 *
 * 锁屏 `logicAfterLock` 会 push `/lock`，取消当前页在途请求；axios 的 CanceledError
 * 从 adapter promise 冒到 `unhandledrejection`，旧实现直接弹「页面遇到无法恢复的错误」
 */
function isRequestCanceled(reason: unknown): boolean {
  if (typeof reason !== 'object' || reason === null) {
    return false
  }
  const value = reason as { name?: unknown; code?: unknown }
  return value.name === 'CanceledError' || value.code === 'ERR_CANCELED'
}

/**
 * 认证流程控制信号不是运行时致命错误。
 *
 * 响应拦截器对 40114 / 40115 / 40118 / not-allowed 的处理是「切路由 + reject 一个
 * 固定文案的 Error」—— 该 rejection 是给**当前调用方**的流程信号（路由已经切走），
 * 但同一时刻页面上往往还有别的后台调用（profile / state / read…）在 await 同类请求，
 * 它们没全被 catch ⇒ 冒到 `unhandledrejection`，把「本来已经优雅切走的流程」糊成
 * 「页面遇到无法恢复的错误」全屏遮罩（刷新落在 `/mfa-required` 时
 * `Error('MFA Required')` 实测复现，挡住整个绑定表单）。
 */
const AUTH_FLOW_SIGNAL_MESSAGES = new Set([
  'MFA Required',
  'MFA Verified',
  'User Locked',
  'Not Allowed',
])

/**
 * 业务层流程 kind（`BusinessRequestError.kind`）：即使未来文案调整，流程信号也不触发全屏遮罩。
 * 保留上面的 message 集合做过渡兼容（旧拦截器回滚路径抛的是纯 `Error('MFA Required')`）。
 */
const AUTH_FLOW_SIGNAL_KINDS = new Set([
  'mfa-required',
  'mfa-verify-failed',
  'account-locked',
  'forbidden',
])

function isAuthFlowSignal(reason: unknown): boolean {
  if (reason instanceof Error && AUTH_FLOW_SIGNAL_MESSAGES.has(reason.message)) return true
  return isBusinessRequestError(reason) && AUTH_FLOW_SIGNAL_KINDS.has(reason.kind)
}

;(async () => {
  const app = createApp(App)

  // ---- 运行时未捕获错误 ⇒ 全局覆盖层----
  //
  // 为什么需要它：启动序列早有容错（bootstrap 三档 + renderBootstrapFailure），但**挂载之后**的
  app.config.errorHandler = (err, _instance, info) => reportRuntimeFatal(err, `vue:${info}`)

  window.addEventListener('unhandledrejection', (event) => {
    if (isRequestCanceled(event.reason) || isAuthFlowSignal(event.reason)) {
      event.preventDefault()
      return
    }
    reportRuntimeFatal(event.reason, 'unhandledrejection')
  })

  window.addEventListener('error', (event) => {
    if (event.error !== undefined && event.error !== null)
      reportRuntimeFatal(event.error, 'window.onerror')
  })

  setupStorageMigrations()

  // 这一步**不抛异常**：失败都变成返回值。关键步挂了就显示错误屏（不 mount），可降级步挂了照常
  // 进页面并提示 —— 原先这里是一句 `await setupApp(app)`，任何一步抛出都会让 mount 永不执行，
  // 用户只看到一屏 loading、原因只在控制台（留档 V4 / architecture-todo 的「前端启动序列没有容错」）。
  const result = await bootstrapApp(app)

  if (result.fatal !== undefined) {
    renderBootstrapFailure(result.fatal)
    return
  }

  app.mount('#app')

  // 提示必须在 mount 之后 —— naive-ui 的 provider 在 App.vue 里（`window.$message` 那时才存在）
  reportBootstrapProblems(result.problems)
})()
