import type {
  CapPort,
  DeviceResetPort,
  EffectPorts,
  SessionExpiredEvent,
  StepUpPort,
} from '@walnut/request/types'
import { removeCurrentPageRequests } from '@walnut/http/adapters/cancel'
import { useAppMsgError } from '@/hooks/component/useMessage'
import { useAppNotiError } from '@/hooks/component/useNoti'
import { AppI18n } from '@/locales/index'
import { AppRouter, useAppRouterPush } from '@/router/index'
import { layoutConst } from '@/router/routes/builtin'
import {
  mainoutConst,
  mainoutLockRoute,
  mainoutMfaRequiredRoute,
  mainoutMfaVerifiedRoute,
} from '@/router/routes/mainout'
import { useAppStoreGeoIP } from '@/store/modules/app/app-geo-ip'
import { useAppStoreRoute } from '@/store/modules/app/app-route'
import {
  SingletonPromiseCapJSInteraction,
  SingletonPromiseCapJSRefresh,
} from '../interceptors/response/capJSToken'
import { SingletonPromiseDeviceReset } from '../interceptors/response/device'
import { SingletonPromiseSensitiveVerify } from '../interceptors/response/sensitiveVerify'
import { isDevicePagePath, showDevicePage } from './device-page'
import { maskDeviceId, rememberAccountLockState, rememberLoginNotice } from './error-flow-state'
import {
  errorCopyText,
  loginNoticeFromSessionEnd,
  resolveAdminError,
  resolveCapRefreshFailure,
  resolveForbiddenTarget,
  resolveSessionEndPresentation,
} from './error-presentation'
import { shouldReplaceMfaRoute } from './mfa-route-guard'

/** 全局 i18n `t` 的窄包装（resolver copy key → 文案；缺词条由 `errorCopyText` 回落 fallback）。 */
function translateErrorCopy(key: string): string {
  return AppI18n().global.t(key)
}

/**
 * CAP 端口：40116 → 交互弹窗；40117 先无感刷新，空 token / 抛错 → 按 resolver
 * `stage:'cap-refresh-failed'` 变体（Web `dialog+reopen-cap`）重弹交互 CAP，成功后 runtime 重放；
 * 交互仍失败 → false（cap 预算 1 次 → 只 notify 一次，不死循环）。
 * 40111 由 `ADMIN_CODE_OVERRIDES` 走 forbidden → `/not-allowed`，不进这里。
 */
export function createAdminCapPort(): CapPort {
  return {
    // 旧 admin 没有集中 token 读取点（弹窗/无感刷新由 comp-capjs 自持）；`usedToken` 仅遥测用。
    getToken: () => null,
    async solve({ code }) {
      if (code === 40116) {
        try {
          await SingletonPromiseCapJSInteraction()
          return true
        } catch {
          return false
        }
      }
      if (code === 40117) {
        try {
          const capToken = await SingletonPromiseCapJSRefresh()
          if (capToken) return true
        } catch {
          // 无感刷新失败（WASM 被 CSP 拦 / cap.js 不可用 / 网络）→ 走下面的交互回退
        }

        const fallback = resolveCapRefreshFailure()
        if (fallback.ui === 'modal' && fallback.actions.includes('reopen-cap')) {
          try {
            await SingletonPromiseCapJSInteraction()
            return true
          } catch {
            return false
          }
        }
        return false
      }
      return false
    },
  }
}

/** 40119 敏感操作二次验证：复用现有 VerifyAuth 弹窗单飞（解析/描述符校验留在 admin）。 */
export function createAdminStepUpPort(): StepUpPort {
  return {
    verify: ({ meta }) => SingletonPromiseSensitiveVerify(meta),
  }
}

/** 40605 设备重置：清本地 device 缓存 → 重走 `/system/device/initial`。失败回落 not-allowed('device')。 */
export function createAdminDeviceResetPort(): DeviceResetPort {
  return {
    async reset() {
      try {
        await SingletonPromiseDeviceReset()
      } catch (error) {
        console.warn('[device] reset failed, falling back to not-allowed page', error)
        throw error
      }
    },
  }
}

/**
 * 终态表现落点（`onSessionExpired` 与迟到的 `onStaleSessionEnd` 共用）：
 * 40102 + revokeReason:'deviceBanned' → 设备封禁页；其余登录页 once 终态 → 一次性原因 banner。
 * 不 toast、不调 signout API（是否清态由调用路径决定）。
 */
async function applySessionEndPresentation(
  { code, meta }: SessionExpiredEvent,
  options: { stale?: boolean } = {},
): Promise<void> {
  const presentation = resolveSessionEndPresentation(code, meta)
  if (presentation.kind === 'none') return

  if (presentation.kind === 'device') {
    // 40102 + revokeReason:'deviceBanned'（refresh 先于 DeviceGuard 命中）→ 设备封禁页。
    await showDevicePage({
      page: presentation.page,
      code: presentation.code,
      deviceIdMasked: maskDeviceId(useAppStoreGeoIP().getDeviceId),
    })
    return
  }

  // 迟到路径只保留「具体原因」：40102 无 revokeReason（手动登出 / 自然过期）映射 generic，
  // 不能在登录页凭空多出「会话已结束」，更不能把 FORCE_QUIT 的通用强制下线提示换成 generic。
  // 具体原因（userKickOther / credentialChanged / duplicateAuth…）仍覆盖通用 forceQuit 提示。
  if (options.stale === true && presentation.notice.reason === 'generic') return

  // 登录页一次性原因 banner：40102 各 revokeReason / 40109 / 40121 / 40123 / 40124 / 40127。
  // 旧 duplicate-auth / session-key-revoked warning toast 由 banner 取代（不重复提示）。
  rememberLoginNotice(loginNoticeFromSessionEnd(presentation.notice))
}

/**
 * admin typed effects：表现策略不写在 admin —— `onForbidden` / `onSessionExpired` /
 * `onAccountLocked` / CAP 回退都经 `./error-presentation.ts` 消费集中表（actions/page/
 * notAllowedType/tags/copy/severity/once）；文案与路由名仍留在 admin。
 */
export function createAdminEffectPorts(): EffectPorts {
  return {
    notify: ({ message, code, meta }) => {
      // 业务错误兜底：沿用服务端 msg/service message；空串时才用 resolver 的 copy fallback。
      const text =
        message ||
        errorCopyText(
          resolveAdminError(code, meta === undefined ? {} : { meta }).copy,
          'message',
          translateErrorCopy,
        )
      useAppMsgError(text)
    },

    onSessionExpired: applySessionEndPresentation,

    // F5：迟到的终态响应（40102 + revokeReason 在 FORCE_QUIT 清 AT 之后才到 → stale 守卫跳过
    // endSession/onSessionExpired）。只保留具体原因（或设备页），不再清态/不 toast。
    onStaleSessionEnd: (input) => applySessionEndPresentation(input, { stale: true }),

    onMfaRequired: async () => {
      useAppStoreRoute().addDynamicAuthRoute(mainoutMfaRequiredRoute)
      // 幂等：已在该路由不再 replace(force)，防重复 40114 取消 mfa 页在途请求。
      if (
        !shouldReplaceMfaRoute(AppRouter.currentRoute.value.name, mainoutConst.mfaRequired.name)
      ) {
        return
      }
      await AppRouter.replace({ name: mainoutConst.mfaRequired.name, force: true })
    },

    onMfaVerifyFailed: async () => {
      useAppStoreRoute().addDynamicAuthRoute(mainoutMfaVerifiedRoute)
      if (
        !shouldReplaceMfaRoute(AppRouter.currentRoute.value.name, mainoutConst.mfaVerified.name)
      ) {
        return
      }
      await AppRouter.replace({ name: mainoutConst.mfaVerified.name, force: true })
    },

    onAccountLocked: async ({ code }) => {
      // 40118：复用 `/lock` 锁屏页（解锁口令 / 登录口令兜底路径不变）+ 专属「账号已锁定」文案。
      rememberAccountLockState({ code })
      useAppStoreRoute().addDynamicAuthRoute(mainoutLockRoute)
      if (AppRouter.currentRoute.value.name === mainoutConst.lock.name) return
      await AppRouter.replace({ name: mainoutConst.lock.name, force: true })
    },

    /**
     * 返回 true（已路由）→ runtime 不再自动 toast；返回 false → 按普通 forbidden 错误提示。
     * 落点完全来自 resolver：`not-allowed` 用 `notAllowedType` 做 `?type=`（替代旧手写 map）；
     * 40606 / 40607 → 专用设备页；log-only（40666 死码）只记 console 不产生 UI。
     */
    onForbidden: async ({ code, msg, meta }) => {
      const target = resolveForbiddenTarget(code, meta)

      if (target === null) {
        // `log-only` → ui `console`（40666 死码）：按集中表只记 console、不产生 UI 提示。
        if (resolveAdminError(code, meta === undefined ? {} : { meta }).ui === 'console') {
          console.info('[error-presentation] log-only error code (no UI):', code)
          return true
        }
        return false
      }

      if (target.page === 'not-allowed') {
        if (target.notAllowedType === undefined) return false
        // 已在 /not-allowed：不再 replace（防并发 406xx 反复跳转 / 取消同页请求）。
        if (AppRouter.currentRoute.value.name === mainoutConst.notAllowed.name) return true
        const fromPath = AppRouter.currentRoute.value.path
        await AppRouter.replace({
          name: mainoutConst.notAllowed.name,
          force: true,
          query: { type: target.notAllowedType },
        })
        if (fromPath !== '' && !isDevicePagePath(fromPath)) removeCurrentPageRequests(fromPath)
        return true
      }

      await showDevicePage({
        page: target.page,
        code,
        msg,
        deviceIdMasked: maskDeviceId(useAppStoreGeoIP().getDeviceId),
      })
      return true
    },

    /**
     * 40122（能力拒绝）：只拒绝本次请求，**保留登录态**（不清本地会话、不撤 RT、
     * 不跳登录页，与 miniapp / mobile-app 一致）。runtime 对 capability 不自动 notify，
     * 这里用服务端文案做一次错误提示（缺省用 resolver copy fallback）。
     */
    onCapabilityDenied: ({ code, msg, meta }) => {
      const resolution = resolveAdminError(code, meta === undefined ? {} : { meta })
      useAppMsgError(
        msg || errorCopyText(resolution.copy, 'message', translateErrorCopy) || 'Not Allowed',
      )
    },

    onTransportError: async ({ kind }) => {
      // 旧 catch.ts：Network Error → /500；超时 / 其它 → 502 通知。
      if (kind === 'network') {
        await useAppRouterPush({ name: layoutConst.serverError.name })
        return
      }
      useAppNotiError(AppI18n().global?.t('app.ajax.502'))
    },
  }
}
