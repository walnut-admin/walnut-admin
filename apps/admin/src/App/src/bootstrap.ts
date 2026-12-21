import type { App } from 'vue'
import { getStorageKey } from '@walnut/client/persistent/shared'
import { UI_ACCESSIBILITY_SEAT } from '@walnut/ui/accessibility'
import { UI_I18N_SEAT } from '@walnut/ui/i18n'
import { UI_LOCALE_SEAT } from '@walnut/ui/locale'
import { UI_MESSAGE_SEAT } from '@walnut/ui/message'
import { UI_PERMISSION_SEAT } from '@walnut/ui/permission'
import { UI_THEME_SEAT } from '@walnut/ui/theme'
import { AppConstPersistKey } from '@/const/persistent'
import { isDark } from '@/hooks/app/useAppDark'
import { useAppMessage } from '@/hooks/component/useMessage'
import { AppI18n, installI18n } from '@/locales'
import { loadLocaleMessages } from '@/locales/load'
import { setupRouter } from '@/router'
import { createRouterGuard } from '@/router/guard'
import { useAppStoreGeoIP } from '@/store/modules/app/app-geo-ip'
import { useAppStoreLocale } from '@/store/modules/app/app-locale'
import { hydrateAppSecurityStorage, useAppStoreSecurity } from '@/store/modules/app/app-security'
import { isOldKeyProofUnavailableError } from '@/store/modules/app/device-pop-adapter'
import {
  resetDeviceIdentityForSignRecovery,
  shouldRecoverBootstrapDeviceIdentity,
  startSignRecovery,
  submitSignRecoveryMfa,
} from '@/store/modules/app/sign-recovery'
import { initSessionKeySync } from '@/store/modules/user/session-key-sync'
import { hydrateUserAuthStorage, useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserPreference } from '@/store/modules/user/user-preference'
import { setupStore } from '@/store/pinia'
import { isDev } from '@/utils/constant/vue'
import { installDesktopDeviceLogin } from '@/utils/desktop/device-login'
import { installDesktopQrDeepLink } from '@/utils/desktop/qr-deep-link-install'
import { setupAppAxios } from '@/utils/http'
import { getBootstrapFailureCopy } from './bootstrap-failure-copy'
import { reportRuntimeFatal } from './runtime-error'
import { setupAnalytics, setupDeviceId, setupFingerprint, setupSign } from './scripts'
import { setupGoogleSignIn } from './scripts/google-signin'
import { setupSentry } from './scripts/sentry'

/**
 * 组合根（composition root）：把「进页面之前要做的那些事」从 `main.ts` 里收进来，并且**逐步隔离**。
 *
 * ## 为什么必须逐步隔离（留档 V4）
 *
 * 原先 `main.ts` 是 `await setupApp(app)` 再 `app.mount('#app')`：整条链上**任何一步抛出**（后端没起、
 * 库是空的、某个请求 500…）都会让 `mount` 永不执行 —— 用户只看到 `index.html` 里那屏 loading，
 * 原因只在控制台。这正是 登记在 `architecture-todo.md` 的「前端启动序列没有容错」，
 * 也是「移除 auto-import」那次被误判成「插件不生效」的真凶。
 */

/** 单个网络类步骤的超时兜底；到点按「这一步失败」处理，绝不无限等 */
export const STEP_TIMEOUT_MS = 20_000

/**
 * 包层中性 i18n key → 宿主字典 key 的兼容映射。
 *
 * composite 的 `ButtonConfirm` / `IconButton` 默认确认文案已改成中性 key
 * `ui.confirm.message`（包层不再硬编码宿主 key），但 admin 的字典里没有这一条。
 * 把它映射回原有的 `app.base.confirm`，所有未显式传 `confirmMsg` 的确认框文案保持原样；
 * 第二个宿主可以按自己的字典给 `ui.confirm.message` 提供文案，不必跟随这个别名。
 */
const UI_I18N_SEAT_ALIASES: Record<string, string> = {
  'ui.confirm.message': 'app.base.confirm',
}

/** 步骤分级；缺省按 `degraded` 处理——忘了标也不会静默吞掉 */
export type BootstrapStepLevel = 'blocking' | 'degraded' | 'optional'

export interface BootstrapProblem {
  /** 步骤名（表里的 `name`），报错与提示都用它 */
  step: string
  /** 该步的分级；调用方据此决定「错误屏」还是「提示」 */
  level: BootstrapStepLevel
  error: unknown
}

export interface BootstrapResult {
  /** `blocking` 步失败：没它就不能进页面（调用方**不要** mount） */
  fatal?: BootstrapProblem
  /** `degraded` / `optional` 步失败：照常进页面，但降级必须提示 */
  problems: BootstrapProblem[]
}

interface BootstrapStep {
  name: string
  /** 分级（见文件顶部说明）；缺省按 `degraded` */
  level?: BootstrapStepLevel
  /** 网络类步骤：加超时兜底 */
  timeout?: boolean
  run: () => void | Promise<void>
}

/** 给一步套上超时（到点抛错，由调用方记为「这一步失败」） */
async function withTimeout(name: string, run: () => void | Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.resolve().then(run),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `步骤「${name}」超过 ${STEP_TIMEOUT_MS}ms 未完成（已按失败处理，应用继续启动）`,
              ),
            ),
          STEP_TIMEOUT_MS,
        )
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * 按序跑启动步骤。**不抛异常** —— 失败都变成返回值，由调用方决定「显示错误屏」还是「降级启动」。
 *
 * 顺序是刻意保留的（与拆分前一致）：设备/指纹/签名要在 i18n 与 router 之前就绪，否则路由组件一
 * 挂载就会发出没有签名、没有设备标识的请求。想调整顺序请先想清楚这件事。
 */
export async function bootstrapApp(app: App): Promise<BootstrapResult> {
  const problems: BootstrapProblem[] = []
  let router: ReturnType<typeof setupRouter> | undefined

  const steps: BootstrapStep[] = [
    // 先构造/注册 axios 单例：改造后 `api/**` 只在**调用时**向 `utils/http/instance` 取实例
    // （模块级 import 实例会让 api → axios → 拦截器 → store → api 成环），
    // 所以「实例已就绪」必须由启动序列显式保证，而不是靠某处 import 的副作用。
    { name: 'axios', level: 'blocking', run: setupAppAxios },
    { name: 'store', level: 'blocking', run: () => setupStore(app) },
    // UI 包的权限座位（`@walnut/ui/permission`）：base 的 Button 不再直接 import 本仓的
    // user-permission store，改由宿主 provide。必须在 mount 之前完成 —— 未 provide 时组件
    // 的 fallback 是「全允许」，带 `auth` 的按钮会照常出现（只是 UI 层可见性，服务端仍兜底）。
    {
      name: 'ui-permission-seat',
      level: 'blocking',
      run: () => {
        const permission = useAppStoreUserPermission()
        app.provide(UI_PERMISSION_SEAT, {
          hasPermission: (code: string) => permission.hasPermission(code),
        })
      },
    },
    // UI 包的无障碍偏好座位（`@walnut/ui/accessibility`）：composite 的 Scrollbar 不再直接读
    // `prefers-reduced-motion` 媒体查询，改由宿主 provide 应用内偏好（与 tabs / ECharts / CSS
    // 同一口径）。`reducedMotion` 传 getter 而不是当前值 —— Pinia getter 在计算属性里读取，
    {
      name: 'ui-accessibility-seat',
      level: 'blocking',
      run: () => {
        const preference = useAppStoreUserPreference()
        app.provide(UI_ACCESSIBILITY_SEAT, {
          reducedMotion: () => preference.getReducedMotion,
        })
      },
    },
    // UI 包的主题座位（`@walnut/ui/theme`）：plugin 的 Vendor 封装（ECharts / Tinymce /
    // CodeMirror / Mindmap …）不再直接 import `@/hooks/app/useAppDark`，改从 `useUiDarkMode()`
    // 取。`isDark` 是模块级共享单例（`createSharedComposable`），传进座位的是 getter ——
    {
      name: 'ui-theme-seat',
      level: 'blocking',
      run: () => {
        app.provide(UI_THEME_SEAT, {
          isDark: () => isDark.value,
        })
      },
    },
    // UI 包的语言座位（`@walnut/ui/locale`）：Vendor 封装不再读 `@/store/modules/app/app-locale`
    // 或 `@/const/app`，改从 `useUiLocale()` 取当前语言码（`zh_CN` / `en_US` 原值，与 contract 同口径）。
    {
      name: 'ui-locale-seat',
      level: 'blocking',
      run: () => {
        const locale = useAppStoreLocale()
        app.provide(UI_LOCALE_SEAT, {
          locale: () => locale.getLocale,
        })
      },
    },
    // 持久化登录态（access token / remember me / 客户端 RSA 密钥对 / session key）。
    // 改造前这些是 store 模块顶层的 `await useAppStorageAsync(...)`：整张 import 图被挂住，
    // 才「顺带」保证了第一次读取时已就绪。现在由这一步显式保证 —— 必须早于 `sign`
    {
      name: 'store-hydration',
      level: 'blocking',
      run: async () => {
        await Promise.all([hydrateUserAuthStorage(), hydrateAppSecurityStorage()])
      },
    },
    // 3A：AT 只存内存后，同源多标签页靠 BroadcastChannel 同步 sessionKey。
    // 必须在 store hydrate 之后（要读 sessionKey）、router 之前（新标签页首次导航就要能请求）。
    {
      name: 'session-key-sync',
      level: 'blocking',
      run: () => {
        initSessionKeySync({
          getSessionKey: () => useAppStoreSecurity().getSessionKey ?? '',
          applySessionKey: (sessionKey) => {
            const security = useAppStoreSecurity()
            const current = security.getSessionKey

            // 同一标签页已持有另一个会话的 key（其它标签页重新登录 / 换账号）：
            // 先同步清掉本标签页的旧 sessionKey（不能等防抖 watcher），再整页重载；
            // restore 会向对端请求新 key 并重新换 AT，避免「旧 key + 新 RT」的 40112 循环。
            if (current !== '' && current !== sessionKey) {
              try {
                sessionStorage.removeItem(getStorageKey(AppConstPersistKey.AUTH_SESSION_KEY))
              } catch {
                // 隐私模式：重载后 sessionStorage 本来也不可用，restore 会走内存降级。
              }
              location.reload()
              return
            }

            security.setSessionKey(sessionKey)
          },
          onSignedOut: () => {
            void useAppStoreUserAuth().SignoutFromPeer()
          },
        })
      },
    },
    { name: 'google-signin', level: 'optional', run: () => setupGoogleSignIn(app) },
    { name: 'analytics', level: 'optional', timeout: true, run: setupAnalytics },
    { name: 'fingerprint', level: 'degraded', timeout: true, run: setupFingerprint },
    { name: 'device-id', level: 'degraded', timeout: true, run: setupDeviceId },
    { name: 'sign', level: 'blocking', timeout: true, run: setupSign },
    // 桌面壳内的设备登录确认端（preload 桥）：订阅 intent、注册设备密钥、请求主进程签名。
    // 浏览器里是 no-op；注册失败只影响一键登录，不阻塞壳启动。
    {
      name: 'desktop-device-login',
      level: 'optional',
      run: () =>
        installDesktopDeviceLogin({
          getAccessToken: () => useAppStoreUserAuth().getAccessToken ?? '',
        }),
    },
    { name: 'i18n', level: 'blocking', run: () => installI18n(app) },
    // UI 包的 i18n 座位（`@walnut/ui/i18n`）：composite 起的子包不再写模板 `$t`，包内共享文案
    // 一律从 `useUiT()` 取。宿主必须在 mount 之前 provide —— 未 provide 时 fallback 返回 key，
    // 不会崩，但会显示原始 key。`te` 在**调用时**求值，因此放在 locale-messages 之前也没问题。
    {
      name: 'ui-i18n-seat',
      level: 'blocking',
      run: () => {
        const i18n = AppI18n()
        app.provide(UI_I18N_SEAT, {
          t: (key, params, fallback) => {
            const resolvedKey = UI_I18N_SEAT_ALIASES[key] ?? key
            if (!i18n.global.te(resolvedKey)) return fallback ?? key
            return String(i18n.global.t(resolvedKey, params ?? {}))
          },
        })
      },
    },
    { name: 'locale-messages', level: 'degraded', timeout: true, run: loadLocaleMessages },
    // UI 包的消息座位（`@walnut/ui/message`）：`@walnut/ui-composite` 的 `ApiSelect` 不再直接
    // import 宿主的 `useAppMessage`，改从 `useUiMessage()` 取。`window.$message` 在 naive 的 provider
    // 挂载前是 undefined，所以座位方法**调用时**才取（未就绪时静默跳过，与 `useAppMessage`
    {
      name: 'ui-message-seat',
      level: 'blocking',
      run: () => {
        app.provide(UI_MESSAGE_SEAT, {
          success: (msg) => useAppMessage().success?.(msg),
          error: (msg) => useAppMessage().error?.(msg),
          warning: (msg) => useAppMessage().warning?.(msg),
          info: (msg) => useAppMessage().info?.(msg),
        })
      },
    },
    {
      name: 'router',
      level: 'blocking',
      run: () => {
        router = setupRouter(app)
        // 守卫接线挪到组合根：`router/index.ts` 不再 import 守卫（守卫要用 store，
        // 放在一起就是 router → guard → store → router 的模块级循环）。
        // 守卫之间的注册顺序仍由 `createRouterGuard` 内部决定，与改造前逐字一致。
        createRouterGuard(router)
        // turbo-console-disable-next-line
        console.info('Router', 'Router Initializing...')
        // 懒加载 chunk 拉不到时 vue-router 会走到这里（典型场景：发版后浏览器还持有旧页面，
        // 旧 HTML 去要已被替换掉的 chunk 名）。它发生在**导航时**、也就是挂载之后，
        // 所以交给运行时覆盖层，而不是启动错误屏（那时 mount 早就完成了）。
        router.onError((error) => {
          reportRuntimeFatal(error, 'router.onError（页面资源加载失败；多半是刚发版、刷新即可）')
        })
      },
    },
    // 桌面壳 QR 深链（auth/qr / qr/confirm）：订阅 preload 桥，把内存 ticket 交给确认页；
    // 必须在 router 之后（导航要等 AppRouter ready），浏览器里是 no-op。
    {
      name: 'desktop-qr-deep-link',
      level: 'optional',
      run: () => {
        installDesktopQrDeepLink()
      },
    },
    { name: 'sentry', level: 'optional', run: () => setupSentry(app, router!) },
  ]

  for (const step of steps) {
    try {
      await (step.timeout === true ? withTimeout(step.name, step.run) : step.run())
    } catch (error) {
      let failure: unknown = error
      // 0.3.1：旧 deviceId 在 localStorage、但 HttpOnly DEVICE_ID cookie 失效 → sign 40667。
      // 仅此时重建设备身份并重试一次；其它错误或重试仍失败按原逻辑处理（不掩盖真风控故障）。
      if (step.name === 'sign') {
        const deviceIdStepFailed = problems.some((problem) => problem.step === 'device-id')
        const hasStoredDeviceId = Boolean(useAppStoreGeoIP().getDeviceId)
        if (
          shouldRecoverBootstrapDeviceIdentity(failure, hasStoredDeviceId || deviceIdStepFailed)
        ) {
          try {
            console.warn(
              '[bootstrap] sign 启动失败（stale device identity）→ 重建设备身份后重试一次',
            )
            await useAppStoreGeoIP().resetDeviceId()
            await (step.timeout === true ? withTimeout(step.name, step.run) : step.run())
            console.info('[bootstrap] 设备身份已自愈，sign 步骤重试成功')
            continue
          } catch (recoveryError) {
            failure = recoveryError
          }
        }
      }
      const level = step.level ?? 'degraded'
      const problem: BootstrapProblem = { step: step.name, level, error: failure }
      if (level === 'blocking') return { fatal: problem, problems }
      problems.push(problem)
    }
  }

  if (isDev()) app.config.performance = true

  // 这行是「启动序列跑完了」的判据（排障时先看它在不在控制台）
  console.info('setupApp', 'App Initializing...')

  return { problems }
}

/**
 * 关键步失败：**不 mount**，把 splash 换成一屏能读懂的错误。
 *
 * 刻意只用纯 DOM（不碰 Vue）：走到这里说明 app 处于半初始化状态，再指望组件渲染是不可靠的。
 * 也刻意不用 `innerHTML` —— 错误消息来自运行时，字符串拼 HTML 就是给自己开一个注入口子。
 */
export function renderBootstrapFailure(problem: BootstrapProblem): void {
  console.error('[bootstrap] 启动失败（不会 mount，避免半初始化状态）', problem)

  const host = document.getElementById('app')
  if (host === null) return
  const failureCode =
    problem.error !== null &&
    typeof problem.error === 'object' &&
    typeof (problem.error as { code?: unknown }).code === 'number'
      ? (problem.error as { code: number }).code
      : undefined
  const copy = getBootstrapFailureCopy({
    step: problem.step,
    message: problem.error instanceof Error ? problem.error.message : String(problem.error),
    code: failureCode,
  })

  const wrap = document.createElement('div')
  // 稳定标记：给冒烟/端到端断言用（`pnpm smoke:dist` 的负对照要判「错误屏出现了、页面不是空白」）。
  // 值就是失败的步骤名，排障时从 DOM 上直接能读出来是哪一步挂的。
  wrap.setAttribute('data-walnut-error-screen', problem.step)
  wrap.setAttribute(
    'style',
    'position:fixed;inset:0;display:flex;flex-direction:column;gap:12px;align-items:center;' +
      'justify-content:center;padding:32px;background:#161616;color:#f0f0f0;' +
      'font:14px/1.6 system-ui,-apple-system,sans-serif;text-align:center;',
  )

  const title = document.createElement('div')
  title.textContent = copy.title
  title.setAttribute('style', 'font-size:22px;font-weight:600;')

  const where = document.createElement('div')
  where.textContent = copy.stepLabel

  const detail = document.createElement('pre')
  detail.textContent = copy.detail
  detail.setAttribute(
    'style',
    'max-width:min(760px,90vw);max-height:40vh;overflow:auto;margin:0;padding:12px;border-radius:8px;' +
      'background:#232323;color:#ffb4b4;text-align:left;white-space:pre-wrap;word-break:break-word;',
  )

  const hint = document.createElement('div')
  hint.setAttribute('style', 'max-width:min(760px,90vw);opacity:.75;')
  hint.textContent = copy.hint

  const retry = document.createElement('button')
  retry.textContent = '重新加载'
  retry.setAttribute(
    'style',
    'padding:8px 20px;border:0;border-radius:6px;background:#0065cc;color:#fff;cursor:pointer;',
  )
  retry.addEventListener('click', () => location.reload())

  wrap.append(title, where, detail, hint, retry)

  // sign 是 blocking 步骤。服务端丢了「客户端 RSA 公钥」时 40012 自愈会重发当前公钥；
  // 但本机 v2 槽位损坏 / 与登记材料不一致时，提供显式的「重置本机密钥」出口：
  // 只删 IDB `rsa-key-pair-v2`（不存在旧 PEM 字段 / 迁移路径），下次启动重新生成并登记。
  if (problem.step === 'sign' && failureCode !== 40608) {
    if (isOldKeyProofUnavailableError(problem.error)) {
      // R2-B：旧私钥已丢失。不能再给「删本机密钥重试」——服务端旧公钥还在，删了重试只会
      // 无限回到同一错误屏。给两条安全出口（见 appendSignOldKeyLostRecovery）。
      appendSignOldKeyLostRecovery(wrap)
    } else {
      const resetKeys = document.createElement('button')
      resetKeys.textContent = '重置本机密钥并重试'
      resetKeys.setAttribute('data-walnut-error-action', 'reset-rsa-keys')
      resetKeys.setAttribute(
        'style',
        'padding:8px 20px;border:1px solid #4a4a4a;border-radius:6px;background:transparent;color:#f0f0f0;cursor:pointer;',
      )
      resetKeys.addEventListener('click', async () => {
        try {
          await useAppStoreSecurity().resetDeviceRsaKeyPair()
          console.info('[bootstrap] 已清除本机设备 RSA 密钥对，下一次启动会重新生成并登记')
        } catch {
          console.warn('[bootstrap] 清除本机设备 RSA 密钥对失败；请清除本站点数据后重试')
        }
        location.reload()
      })

      const resetHint = document.createElement('div')
      resetHint.setAttribute('style', 'max-width:min(760px,90vw);opacity:.6;font-size:12px;')
      resetHint.textContent =
        '「重置本机密钥」只清本机 IDB 里的设备 RSA 密钥对（不动其它数据）。' +
        '服务端公钥丢失通常由 40012 自愈重发；重置用于本机密钥损坏或与登记材料不一致。'

      wrap.append(resetKeys, resetHint)
    }
  }

  host.replaceChildren(wrap)
}

/**
 * R2-B：旧签名私钥丢失（`old-key-proof-unavailable`）的恢复区。有登录会话（AT / refresh）→
 * 高敏验证 reset（已有授权 / 刚登录直接成，否则 40119 提示 TOTP）→ 首次登记；登录前丢钥 →
 * 换新设备身份（新 deviceId + 签名 cookie → 首次登记）后重新登录。两条路都不清其它本地数据 /
 * 服务端会话、不降级/跳过旧 proof。
 */
function appendSignOldKeyLostRecovery(wrap: HTMLElement): void {
  const deps = {
    getAccessToken: () => useAppStoreUserAuth().getAccessToken ?? '',
    refreshAccessToken: async () => await useAppStoreUserAuth().GetNewATWithRT(),
    resetSignKey: async (input?: { method?: 'mfa' | 'sms' | 'email'; credential?: string }) => {
      await useAppStoreSecurity().resetSignKey(input ?? {})
    },
    resetDeviceIdentity: async () => {
      await useAppStoreGeoIP().resetDeviceId()
    },
    resetLocalKeyPair: async () => {
      await useAppStoreSecurity().resetDeviceRsaKeyPair()
    },
  }

  const box = document.createElement('div')
  box.setAttribute('data-walnut-error-recovery', 'sign-old-key-lost')
  box.setAttribute(
    'style',
    'display:flex;flex-direction:column;gap:10px;align-items:center;max-width:min(680px,92vw);',
  )

  const title = document.createElement('div')
  title.textContent = '本机签名密钥已丢失'
  title.setAttribute('style', 'font-size:16px;font-weight:600;')

  const explain = document.createElement('div')
  explain.setAttribute('style', 'font-size:13px;line-height:1.7;opacity:.85;')
  explain.textContent =
    '服务端仍登记着这台设备的旧签名公钥：换新密钥必须证明持有旧私钥，而本机已经没有了（浏览器数据被清 / 换了密钥）。' +
    '为避免任何降级，换钥不会只凭签名 cookie 放行。请选择一种恢复方式：'

  const status = document.createElement('div')
  status.setAttribute('data-walnut-error-recovery-status', '')
  status.setAttribute('style', 'min-height:22px;font-size:13px;opacity:.9;text-align:center;')

  const buttonStyle =
    'padding:8px 18px;border-radius:6px;cursor:pointer;font-size:13px;border:1px solid #4a4a4a;background:transparent;color:#f0f0f0;'

  const mfaButton = document.createElement('button')
  mfaButton.textContent = '已登录？用安全验证重置本机签名密钥'
  mfaButton.setAttribute('data-walnut-error-action', 'reset-sign-key-with-step-up')
  mfaButton.setAttribute('style', buttonStyle)

  const newDeviceButton = document.createElement('button')
  newDeviceButton.textContent = '重置本机设备身份并重新登录'
  newDeviceButton.setAttribute('data-walnut-error-action', 'reset-device-identity')
  newDeviceButton.setAttribute('style', buttonStyle)

  const mfaRow = document.createElement('div')
  mfaRow.setAttribute('data-walnut-error-recovery-mfa', '')
  mfaRow.setAttribute(
    'style',
    'display:none;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap;',
  )

  const mfaInput = document.createElement('input')
  mfaInput.setAttribute('inputmode', 'numeric')
  mfaInput.setAttribute('autocomplete', 'one-time-code')
  mfaInput.setAttribute('placeholder', 'TOTP 验证码 / 备用码')
  mfaInput.setAttribute('aria-label', 'TOTP 验证码 / 备用码')
  mfaInput.setAttribute(
    'style',
    'width:220px;padding:8px 10px;border-radius:6px;border:1px solid #4a4a4a;background:#1b1b1b;color:#f0f0f0;',
  )

  const mfaSubmit = document.createElement('button')
  mfaSubmit.textContent = '验证并重置'
  mfaSubmit.setAttribute('data-walnut-error-action', 'submit-sign-recovery-mfa')
  mfaSubmit.setAttribute('style', buttonStyle)
  mfaRow.append(mfaInput, mfaSubmit)

  const buttons = document.createElement('div')
  buttons.setAttribute('style', 'display:flex;gap:10px;flex-wrap:wrap;justify-content:center;')
  buttons.append(mfaButton, newDeviceButton)

  const hint = document.createElement('div')
  hint.setAttribute('style', 'max-width:640px;opacity:.6;font-size:12px;line-height:1.6;')
  hint.textContent =
    '「安全验证重置」需要当前仍处于登录态（或浏览器还留着有效刷新凭据），由服务端校验有效 AT + 设备绑定 + 高敏验证' +
    '（已有敏感操作授权 / 刚重新登录 / TOTP）。登录前丢钥时服务端无法匿名重置，请用「重置本机设备身份」：' +
    '换一台新设备身份重新登录（旧设备记录保留但不再使用）。两者都不清登录密码、其它本地数据或服务端会话。'

  box.append(title, explain, buttons, mfaRow, status, hint)
  wrap.append(box)

  let busy = false
  const setBusy = (next: boolean) => {
    busy = next
    mfaButton.disabled = next
    newDeviceButton.disabled = next
    mfaSubmit.disabled = next
    mfaInput.disabled = next
  }

  const showMfa = (availableMethods: string[]) => {
    if (!availableMethods.includes('mfa')) {
      status.textContent =
        '当前账号没有可用的 TOTP 二次验证方式（服务端未返回 mfa）。请改用「重置本机设备身份并重新登录」。'
      return
    }
    mfaRow.style.display = 'flex'
    status.textContent = '请输入当前账号的 TOTP 验证码（6 位）或备用码后提交。'
    mfaInput.focus()
  }

  const applyResult = (result: Awaited<ReturnType<typeof startSignRecovery>>): void => {
    if (result.kind === 'reset-done') {
      status.textContent = '签名密钥已重置并重新登记，正在重新加载…'
      location.reload()
      return
    }
    if (result.kind === 'mfa-required') {
      showMfa(result.availableMethods)
      return
    }
    if (result.kind === 'relogin-required') {
      status.textContent =
        '当前没有可用的登录会话（无法取得有效 AT）：reset 需要登录态，请点击「重置本机设备身份并重新登录」。'
      return
    }
    status.textContent = `重置失败：${result.message}`
  }

  mfaButton.addEventListener('click', async () => {
    if (busy) return
    setBusy(true)
    status.textContent = '正在检查登录会话并尝试安全重置…'
    try {
      applyResult(await startSignRecovery(deps))
    } catch (error) {
      status.textContent = `重置失败：${error instanceof Error ? error.message : String(error)}`
    } finally {
      setBusy(false)
    }
  })

  mfaSubmit.addEventListener('click', async () => {
    if (busy) return
    setBusy(true)
    try {
      applyResult(await submitSignRecoveryMfa(deps, mfaInput.value))
    } catch (error) {
      status.textContent = `验证失败：${error instanceof Error ? error.message : String(error)}`
    } finally {
      setBusy(false)
    }
  })

  newDeviceButton.addEventListener('click', async () => {
    if (busy) return
    setBusy(true)
    status.textContent = '正在重置本机设备身份…'
    try {
      await resetDeviceIdentityForSignRecovery(deps)
      status.textContent = '设备身份已重置，正在重新加载并进入登录…'
      location.reload()
    } catch (error) {
      status.textContent = `重置设备身份失败：${error instanceof Error ? error.message : String(error)}；可尝试清除本站点数据后重试。`
      setBusy(false)
    }
  })
}

/**
 * 启动问题上报。**按档位呈现**（起）：
 *
 * - `degraded`：影响用户能感知到的完整度（语言包、设备标识…）⇒ 除控制台外**再弹一条提示**，
 *   让人知道「应用起来了但少了东西」，而不是自己犯嘀咕「怎么有点不对」。
 */
export function reportBootstrapProblems(problems: readonly BootstrapProblem[]): void {
  if (problems.length === 0) return

  for (const problem of problems)
    console.error(`[bootstrap] 启动步骤失败（${problem.level}）：${problem.step}`, problem.error)

  const degraded = problems.filter((p) => p.level === 'degraded')
  const optional = problems.filter((p) => p.level === 'optional')
  const names = problems.map((p) => p.step).join('、')
  console.warn(
    `[bootstrap] ${problems.length} 个步骤失败（degraded ${degraded.length} / optional ${optional.length}），` +
      `应用继续启动：${names}`,
  )

  // 只有 degraded 才弹提示：它影响用户能感知到的完整度；optional 失败用户本就无感，弹了只是噪音。
  if (degraded.length === 0) return

  // naive-ui 的 provider 在 App.vue 里 ⇒ mount 之后才有 window.$message（见 types/window.d.ts）
  window.$message?.warning(
    `启动时有 ${degraded.length} 个步骤失败（${degraded.map((p) => p.step).join('、')}），详情见控制台`,
    { duration: 8000 },
  )
}
