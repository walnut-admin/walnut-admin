import type { CapPort, DeviceResetPort, EffectPorts, StepUpPort } from '@walnut/request/types'
import { removeCurrentPageRequests } from '@walnut/http/adapters/cancel'
import { useAppMsgError, useAppMsgWarning } from '@/hooks/component/useMessage'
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
import { useAppStoreRoute } from '@/store/modules/app/app-route'
import {
  SingletonPromiseCapJSInteraction,
  SingletonPromiseCapJSRefresh,
} from '../interceptors/response/capJSToken'
import { SingletonPromiseDeviceReset } from '../interceptors/response/device'
import { DUPLICATE_AUTH_HEALED_MESSAGE } from '../interceptors/response/duplicateAuth'
import { SingletonPromiseSensitiveVerify } from '../interceptors/response/sensitiveVerify'
import { shouldReplaceMfaRoute } from './mfa-route-guard'
import { ADMIN_NOT_ALLOWED_ROUTE_MAP, ADMIN_SESSION_KEY_REVOKED_MESSAGE } from './overrides'

/**
 * CAP 求解端口（admin）：40116 → 交互弹窗；40117 → 无感刷新（空 token = false，不重放不跳转）。
 * 40111 首版由 `ADMIN_CODE_OVERRIDES` 走 forbidden('capjsTokenInvalid')，不进这里；
 * 求解失败保留会话、抛原错误（runtime 兜底 notify）。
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
          if (!capToken) {
            // 空串 = 无感刷新失败（WASM 被 CSP 拦 / cap.js 不可用）。不重放、不跳 /not-allowed。
            console.warn('[cap] silent refresh failed, original request is not replayed')
            return false
          }
          return true
        } catch {
          return false
        }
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
 * admin 的 typed effects：通知 / 会话结束 / MFA / 锁定 / forbidden 路由 / 网络错误。
 * 文案与路由名全部留在 admin（共享层只给 code/kind/reason）。effect 抛错由 runtime 吞掉，
 * 不改变原 `BusinessRequestError` 的 reject 结论。
 */
export function createAdminEffectPorts(): EffectPorts {
  return {
    notify: ({ message }) => {
      // 旧兜底：useAppMsgError(wire msg)；错误提示文案仍由 i18n/服务端 msg 决定。
      useAppMsgError(message)
    },

    onSessionExpired: ({ reason }) => {
      // 其余终态：`clearSession` = Signout(false) 已经完成清态 + 跳登录页，不重复提示。
      // 40109 自愈成功：保留旧 warning 文案（「已结束本设备旧会话，请重新登录」）。
      if (reason === 'duplicate-auth') useAppMsgWarning(DUPLICATE_AUTH_HEALED_MESSAGE)
      // 40127 Sign v3 会话 key revoked / 不可恢复：清会话回登录前提示一次原因。
      if (reason === 'session-key-revoked') useAppMsgWarning(ADMIN_SESSION_KEY_REVOKED_MESSAGE)
    },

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

    onAccountLocked: async () => {
      useAppStoreRoute().addDynamicAuthRoute(mainoutLockRoute)
      await AppRouter.replace({ name: mainoutConst.lock.name, force: true })
    },

    /**
     * 返回 true（已路由）→ runtime 不再自动 toast；返回 false → 按普通 forbidden 错误提示。
     * 旧行为：40105/40106/40300/40609/40610/40667/42901 不在 map → toast；其余 406xx/40111/42900 走 not-allowed。
     */
    onForbidden: async ({ code }) => {
      const type = ADMIN_NOT_ALLOWED_ROUTE_MAP[code]
      if (type === undefined) return false
      await AppRouter.replace({
        name: mainoutConst.notAllowed.name,
        force: true,
        query: { type },
      })
      removeCurrentPageRequests(AppRouter.currentRoute.value.path)
      return true
    },

    /**
     * 40122（能力拒绝）：只拒绝本次请求，**保留登录态**（不清本地会话、不撤 RT、
     * 不跳登录页，与 miniapp / mobile-app 一致）。runtime 对 capability 不自动 notify，
     * 这里用服务端文案做一次错误提示，保证「业务失败可读」。
     */
    onCapabilityDenied: ({ msg }) => {
      useAppMsgError(msg || 'Not Allowed')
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
