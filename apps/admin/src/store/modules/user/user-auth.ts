import type { AuthOtpVerifyRequest } from '@walnut/api-types'
import type { IOtpType } from '@walnut/contract/identity'
import type { RoleModeType } from '@walnut/contract/role'
import type { Ref } from 'vue'
import type { IRequestPayload, LoginFormModel } from '@/api/request'
import type { IStoreUser } from '@/store/types'
import { enhancedAesGcmLocalStorage } from '@walnut/client/persistent/enhance/index'
import { OpaqueClientError } from '@walnut/contract/identity'

import { useAppStorageAsync } from '@walnut/client/persistent/storage/async'
import { defineStore } from 'pinia'
import { getCurrentInstance, ref } from 'vue'
import { refreshTokenAPI, signoutAPI } from '@/api/auth'
import { authWithGoogleAPI } from '@/api/auth/google'
import {
  opaqueChangePasswordFinishAPI,
  opaqueChangePasswordStartAPI,
  opaqueLoginClientErrorAPI,
  opaqueLoginFinishAPI,
  opaqueLoginStartAPI,
  opaqueReauthFinishAPI,
  opaqueReauthStartAPI,
} from '@/api/auth/opaque'
import { verifyWithOTPAPI } from '@/api/auth/otp'
import { passwordForgetFinishAPI, passwordForgetStartAPI } from '@/api/auth/password'
import { updatePasswordFinishAPI, updatePasswordStartAPI } from '@/api/system/user'
import { switchRoleAPI, switchRoleModeAPI } from '@/api/system/user_me'
import { AppConstPersistKey } from '@/const/persistent'
import { AppCoreFn1 } from '@/core'
import { useAppMsgError } from '@/hooks/component/useMessage'
import { sendUserMonitorBeacon } from '@/hooks/web/useMonitor'
import { AppI18n } from '@/locales/index'
import { appDynamicRoutes, useAppRouterPush } from '@/router/index'
import { mainoutConst } from '@/router/routes/mainout'
import { destroySocket } from '@/socket/instance'
import { useAppStoreCachedViews } from '@/store/modules/app/app-cached-views'
import { useAppStoreLock } from '@/store/modules/app/app-lock'
import { useAppStoreMenu } from '@/store/modules/app/app-menu'
import { useAppStoreRoute } from '@/store/modules/app/app-route'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { useAppStoreTab } from '@/store/modules/app/app-tab'
import { useStoreCompCapJS } from '@/store/modules/component/comp-capjs'
import {
  getAccessTokenRef,
  getAccessTokenValue,
  hydrateAccessTokenStorage,
} from '@/store/modules/user/access-token'
import { executeRoleModeSwitch, executeRoleSwitch } from '@/store/modules/user/role-switch'
import { publishSessionKey, publishSignout } from '@/store/modules/user/session-key-sync'
import { clearSessionMarker, setSessionMarker } from '@/store/modules/user/session-marker'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserPreference } from '@/store/modules/user/user-preference'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { notifyDesktopDeviceLoginAuthReady } from '@/utils/desktop/device-login'
import {
  completeDesktopQrDeepLinkAfterAuth,
  resetDesktopQrDeepLinkOnPrincipalChange,
  resetDesktopQrDeepLinkState,
} from '@/utils/desktop/qr-deep-link-install'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

// JUST DO NOT CHANGE THIS
const opaqueServerIdentifier = 'walnut-admin'

type OpaqueModule = typeof import('@serenity-kit/opaque')

let opaqueModulePromise: Promise<OpaqueModule> | null = null

/**
 * 惰性加载 OPAQUE 客户端模块（C15）。
 *
 * 为什么惰性：`@serenity-kit/opaque` 是单模块（内含内联 WASM），只有登录 / 改密 / 锁屏兜底
 * 这些认证动作会用到；静态 import 会让它随入口闭包进首屏（所有页面替登录付这份钱）。
 */
function loadOpaque(): Promise<OpaqueModule> {
  opaqueModulePromise ??= import('@serenity-kit/opaque')
    .then(async (module) => {
      await module.ready
      return module
    })
    .catch((error: unknown) => {
      opaqueModulePromise = null
      throw error
    })

  return opaqueModulePromise
}

/** 从 JWT payload 解 userId（只解码不验签；仅用于判断登录主体是否变化）。 */
function decodeTokenUserId(token: string | null | undefined): string | null {
  if (token === null || token === undefined || token === '') return null
  const segment = token.split('.')[1]
  if (!segment) return null
  try {
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    const parsed = JSON.parse(atob(padded)) as { userId?: unknown }
    return typeof parsed.userId === 'string' && parsed.userId !== '' ? parsed.userId : null
  } catch {
    return null
  }
}

type RememberStorage = Ref<Partial<Omit<LoginFormModel, 'rememberMe'>> | null>

/**
 * 「记住我」的持久化值。**占位 ref**：`hydrateUserAuthStorage()` 会把 `useAppStorageAsync`
 * 返回的、带写穿透 watcher 的 ref 换上来（与原实现「state 里直接放 storage ref」同一形态）。
 *
 * 改造前这里是模块顶层 `await useAppStorageAsync(...)`：它让**整张 import 图**挂起 ——
 * 只要有人 import 本 store（axios 拦截器就 import），所有下游模块的求值都得等一次
 * IndexedDB + AES 读；模块图里任何一个环都因此变成「靠 TLA 掩盖求值顺序」。
 * 现在改成启动序列的显式一步（见下），模块求值回归同步。
 */
let rememberStorage: RememberStorage = ref({ userName: '', password: '' })

let storageHydrated = false
let storageHydration: Promise<void> | null = null

/**
 * 读出本 store 的持久化字段（access token / remember me），幂等。
 *
 * **语义与改造前的两处模块顶层 await 完全等价**：同样的 key、初始值、加密 localStorage，
 * 读到的值也一样；变的是「谁在等」—— 由 `bootstrap.ts` 的 `store-hydration` 步骤 await，
 */
export function hydrateUserAuthStorage() {
  storageHydration ??= (async () => {
    const [, remember] = await Promise.all([
      hydrateAccessTokenStorage(),
      useAppStorageAsync(
        AppConstPersistKey.REMEMBER,
        {
          userName: '',
          password: '',
        },
        {
          storage: enhancedAesGcmLocalStorage(true),
        },
      ),
    ])

    rememberStorage = remember
    storageHydrated = true
  })()

  return storageHydration
}

/**
 * `state()` 的前置条件：持久化字段已 hydrate。
 *
 * 为什么响亮地失败：`state` 在第一次 `useAppStoreUserAuth()` 时执行，若那时还是占位 ref，
 * token 会**静默**变成空串（表现为「刷新后变未登录」），排查成本极高。抛错直接把接线错误
 */
function requireStorageHydrated() {
  if (!storageHydrated) {
    throw new Error(
      '[user-auth] 持久化状态尚未 hydrate：bootstrap 必须先 await hydrateUserAuthStorage() 再用本 store',
    )
  }
}

const useAppStoreUserAuthInside = defineStore(StoreKeys.USER_AUTH, {
  state: (): IStoreUser.Auth => {
    requireStorageHydrated()

    return {
      loading: false,
      accessToken: getAccessTokenRef(),
      remember: rememberStorage,
    }
  },

  getters: {
    getLoading(state) {
      return state.loading
    },
    getAccessToken(state) {
      return state.accessToken
    },
    getRemember(state) {
      return state.remember
    },
  },

  actions: {
    setLoading(payload: boolean) {
      this.loading = payload
    },
    setAccessToken(payload: string) {
      this.accessToken = payload
    },
    setRemember(payload: LoginFormModel | undefined) {
      this.remember = payload
    },

    clearTokens() {
      this.setAccessToken('')
      // HAS_SESSION 只是恢复线索：AT 已清，不能再让下一个标签页/刷新尝试恢复。
      clearSessionMarker()
      // 登出 / 会话终止属于认证边界：深链待处理票与 handled 去重表一并清空。
      resetDesktopQrDeepLinkState()
    },

    /**
     * @description get new access token use refresh token
     */
    async GetNewATWithRT(): Promise<string> {
      const { accessToken } = await refreshTokenAPI()

      this.setAccessToken(accessToken)

      // when refresh AT, also refresh session key sliding storage
      const appStoreSecurity = useAppStoreSecurity()
      appStoreSecurity.touchSessionKey()

      // 刷新成功 = RT 仍现役：标记可恢复，并把（可能刚刚滑动过 TTL 的）sessionKey 广播给其它标签页。
      setSessionMarker(true)
      publishSessionKey(appStoreSecurity.getSessionKey)

      return accessToken
    },

    /**
     * @description switch role (self): disconnect socket BEFORE PATCH
     */
    async SwitchRole(roleId: string) {
      await executeRoleSwitch(
        {
          destroySocket,
          reconnectSocket: () => this.reconnectSocketAfterFailedSwitch(),
          requestSwitchRole: (id) => switchRoleAPI(id),
          executeAfterSwitchRole: () => this.ExecuteAfterSwitchRole(),
        },
        roleId,
      )
    },

    /**
     * @description switch role mode (self): disconnect socket BEFORE PATCH
     */
    async SwitchRoleMode(roleMode: RoleModeType) {
      await executeRoleModeSwitch(
        {
          destroySocket,
          reconnectSocket: () => this.reconnectSocketAfterFailedSwitch(),
          requestSwitchRoleMode: (mode) => switchRoleModeAPI(mode),
          executeAfterSwitchRole: () => this.ExecuteAfterSwitchRole(),
        },
        roleMode,
      )
    },

    /**
     * 切换失败后的 socket 恢复：仅在仍持有 AT（未被拦截器登出清空）时重连；
     * `setupSocket` 动态解析，保持 user-auth → socket/instance 的单向依赖。
     */
    async reconnectSocketAfterFailedSwitch() {
      if (!this.getAccessToken) return

      const { setupSocket } = await import('@/socket/index')
      await setupSocket()
    },

    /**
     * @description refresh AT and permission after switch role
     */
    async ExecuteAfterSwitchRole() {
      // SwitchRole 已在 PATCH 前断过；这里再调一次是幂等兜底（socket 已置空）
      destroySocket()

      const accessToken = await this.GetNewATWithRT()

      // 新角色的权限树由 AppCoreFn1 重建；先拆旧路由与动态认证页，避免旧角色路由残留
      useAppStoreRoute().resetDynamicAuthRoutes()
      appDynamicRoutes.teardown()

      await this.ExecuteCoreFnAfterAuth(accessToken)
    },

    /**
     * @description core function after signin to execute
     */
    async ExecuteCoreFnAfterAuth(at: string, sessionKey?: string) {
      const appStoreSecurity = useAppStoreSecurity()
      const userStoreProfile = useAppStoreUserProfile()
      const appStoreMenu = useAppStoreMenu()

      // set session key
      if (sessionKey) {
        appStoreSecurity.setSessionKey(sessionKey)
        // 同源其它标签页要立刻拿到同一个 sessionKey（新标签页恢复 / 多标签签名一致）
        publishSessionKey(sessionKey)
      }

      // 登录成功 = 存在可恢复会话；即使本次响应没带 sessionKey，也要留下线索让新标签页
      // 走「向其它标签页请求 → 拿不到就回登录页」，而不是直接以为未登录。
      setSessionMarker(true)

      // 账号切换（旧会话主体存在且与新 AT 不同）：登录前的深链待处理票 / 去重表
      // 属于上一个账号边界，不能带入新主体；首次登录（无旧主体）保留待处理票供接续。
      resetDesktopQrDeepLinkOnPrincipalChange(
        decodeTokenUserId(getAccessTokenValue()),
        decodeTokenUserId(at),
      )

      // set tokens
      this.setAccessToken(at)

      // 桌面壳：登录完成 = 可以带着 admin-desktop AT 处理冷启动排队的设备 intent。
      notifyDesktopDeviceLoginAuthReady()

      // get user profile
      //
      // 锁定态下 `getProfile` 被 Lock guard 拦成 40118；接住后读锁状态并返回即可。
      try {
        await userStoreProfile.getProfile()
      } catch (error) {
        if (error instanceof Error && error.message === 'User Locked') {
          await useAppStoreLock().onInitLockState()
          return
        }
        // MFA 强制流程（40114）：拦截器已把路由切到 `/mfa-required` 并 reject
        // `Error('MFA Required')`。这里不能往上抛 —— 刷新落在 `/mfa-required` 时本函数
        // 会被启动/守卫序列再次调用，再抛就是 `[runtime-fatal] unhandledrejection`
        if (error instanceof Error && error.message === 'MFA Required') {
          return
        }
        throw error
      }

      // get menus/permissions/keys etc
      await AppCoreFn1()

      // send beacon
      sendUserMonitorBeacon({ userId: userStoreProfile.profile.id, auth: true })

      // 登录前收到桌面壳 QR 深链（未登录被守卫重定向到 /auth）：优先接续到确认页，
      // 不要再 goIndex 把用户带离确认页。ticket 只在内存槽里，不写 URL。
      if (await completeDesktopQrDeepLinkAfterAuth()) return

      // push to the index menu
      await appStoreMenu.goIndex()
    },

    /**
     * @description email way to auth
     */
    async AuthWithEmailAddress(payload: AuthOtpVerifyRequest) {
      const res = await verifyWithOTPAPI(payload)

      // execute core fn
      await this.ExecuteCoreFnAfterAuth(res.accessToken, res.sessionKey)
    },

    /**
     * @description text message way to auth
     */
    async AuthWithPhoneNumber(payload: AuthOtpVerifyRequest) {
      const res = await verifyWithOTPAPI(payload)

      // execute core fn
      await this.ExecuteCoreFnAfterAuth(res.accessToken, res.sessionKey)
    },

    /**
     * @description google way to auth
     */
    async AuthWithGoogleFedCM(payload: IRequestPayload.Auth.Google) {
      const res = await authWithGoogleAPI({
        credential: payload.credential,
        select_by: payload.select_by,
      })

      // execute core fn
      await this.ExecuteCoreFnAfterAuth(res.accessToken, res.sessionKey)
    },

    /**
     * @description opaque way to auth
     */
    async AuthWithOpaque(payload: LoginFormModel) {
      const { userName, password } = payload

      try {
        // OPAQUE 模块（含内联 WASM）的一次性加载发生在点击登录之后（按钮已由调用方置 loading）
        const opaque = await loadOpaque()

        // ==================== 步骤 1: 客户端开始登录 ====================
        const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
          password,
        })

        // ==================== 步骤 2: 发送登录请求到服务器 ====================
        const loginResponse = await opaqueLoginStartAPI({
          userName,
          start: startLoginRequest,
        })

        // ==================== 步骤 3: 客户端完成登录 ====================
        const loginResult = opaque.client.finishLogin({
          clientLoginState,
          loginResponse,
          password,
          identifiers: {
            client: userName,
            server: opaqueServerIdentifier,
          },
        })

        // this normally means password error
        if (!loginResult) {
          await opaqueLoginClientErrorAPI({
            userName,
            clientError: OpaqueClientError.PASSWORD_ERROR,
          })
          return
        }

        // export key can be used on end-to-end encryption
        const { finishLoginRequest, exportKey: _exportKey, serverStaticPublicKey } = loginResult

        // server static public key check
        if (serverStaticPublicKey !== import.meta.env.VITE_SERVER_STATIC_PUBLIC_KEY) {
          await opaqueLoginClientErrorAPI({
            userName,
            clientError: OpaqueClientError.SERVER_STATIC_KEY_MISMATCH,
          })
          return
        }

        // ==================== 步骤 4: 发送最终登录确认到服务器 ====================
        const res = await opaqueLoginFinishAPI({
          userName,
          finish: finishLoginRequest,
        })

        // remember me
        if (payload.rememberMe) this.setRemember({ userName, password })
        else this.setRemember(undefined)

        // execute core fn
        await this.ExecuteCoreFnAfterAuth(res.accessToken, res.sessionKey)
      } catch (error: any) {
        console.error('Login failed:', error)
      }
    },

    async opaqueRegisterCore(
      userName: string,
      newPassword: string,
      startApi: ({
        userName,
        registrationRequest,
      }: {
        userName: string
        registrationRequest: string
      }) => Promise<string>,
      finishApi: ({
        userName,
        registrationRecord,
      }: {
        userName: string
        registrationRecord: string
      }) => Promise<boolean>,
    ) {
      // 加载失败（chunk 拉不到）直接向上抛原始错误：下面的 catch 只负责改写 API 错误，
      // 把一个没有 `response` 的加载错误塞进去只会得到空 message。
      const opaque = await loadOpaque()

      try {
        // ==================== 步骤 1: 开始注册流程 ====================
        const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
          password: newPassword,
        })

        // ==================== 步骤 2: 发送注册请求到服务器 ====================
        const registrationResponse = await startApi({ userName, registrationRequest })

        // ==================== 步骤 3: 完成注册，生成新的注册记录 ====================
        const { registrationRecord, serverStaticPublicKey } = opaque.client.finishRegistration({
          clientRegistrationState,
          registrationResponse,
          password: newPassword,
          identifiers: {
            client: userName,
            server: opaqueServerIdentifier,
          },
        })

        // server static public key check
        if (serverStaticPublicKey !== import.meta.env.VITE_SERVER_STATIC_PUBLIC_KEY) {
          useAppMsgError(AppI18n().global.t('app.base.failure'))
          return
        }

        // ==================== 步骤 4: 提交新的注册记录 ====================
        await finishApi({ userName, registrationRecord })
      } catch (error: any) {
        console.error(error)
        throw new Error(error.response?.data?.message)
      }
    },

    /**
     *敏感口令操作前的再认证（OPAQUE 旧口令交换 → 一次性 ticket）。
     *
     * 服务端 `reauth/finish` 只发放 ticket、**不签发 token、不建会话**；ticket 与
     * 当前 userId + deviceId 绑定，TTL 300s，finish 腿原子消费。
     */
    async reauthWithOpaque(userName: string, currentPassword: string): Promise<string> {
      const opaque = await loadOpaque()

      const { clientLoginState, startLoginRequest } = opaque.client.startLogin({
        password: currentPassword,
      })

      const loginResponse = await opaqueReauthStartAPI({ start: startLoginRequest })

      const loginResult = opaque.client.finishLogin({
        clientLoginState,
        loginResponse,
        password: currentPassword,
        identifiers: {
          client: userName,
          server: opaqueServerIdentifier,
        },
      })

      if (!loginResult) {
        throw new Error(AppI18n().global.t('app.base.failure'))
      }

      const { finishLoginRequest, serverStaticPublicKey } = loginResult

      if (serverStaticPublicKey !== import.meta.env.VITE_SERVER_STATIC_PUBLIC_KEY) {
        throw new Error(AppI18n().global.t('app.base.failure'))
      }

      const { reauthToken } = await opaqueReauthFinishAPI({ finish: finishLoginRequest })

      return reauthToken
    },

    /**
     *忘记口令（匿名 OTP → OPAQUE 重置）。
     *
     * 服务端在 `start` 验码后返回 userName —— OPAQUE 客户端 `finishRegistration` 的
     * `identifiers.client` 必须与服务端 `createRegistrationResponse(userIdentifier)` 同源。
     */
    async ForgetPasswordWithOtp(payload: {
      type: IOtpType
      identifier: string
      verifyCode: string
      newPassword: string
    }) {
      const opaque = await loadOpaque()

      const { clientRegistrationState, registrationRequest } = opaque.client.startRegistration({
        password: payload.newPassword,
      })

      const startRes = await passwordForgetStartAPI({
        type: payload.type,
        identifier: payload.identifier,
        verifyCode: payload.verifyCode,
        start: registrationRequest,
      })

      const { registrationRecord, serverStaticPublicKey } = opaque.client.finishRegistration({
        clientRegistrationState,
        registrationResponse: startRes.start,
        password: payload.newPassword,
        identifiers: {
          client: startRes.userName,
          server: opaqueServerIdentifier,
        },
      })

      if (serverStaticPublicKey !== import.meta.env.VITE_SERVER_STATIC_PUBLIC_KEY) {
        throw new Error(AppI18n().global.t('app.base.failure'))
      }

      await passwordForgetFinishAPI({
        resetToken: startRes.resetToken,
        finish: registrationRecord,
      })
    },

    /**
     * @description opaque way to change password for user
     */
    async changePasswordWithOpaque(currentPassword: string, newPassword: string) {
      const userStoreProfile = useAppStoreUserProfile()

      const userName = userStoreProfile.profile.userName!

      //先证明持有当前口令（或由调用方走 OTP 再认证），再进入 OPAQUE 改密流。
      const reauthToken = await this.reauthWithOpaque(userName, currentPassword)

      // password change also means re-register in opaque auth system
      await this.opaqueRegisterCore(
        userName,
        newPassword,
        ({ registrationRequest }) =>
          opaqueChangePasswordStartAPI({ start: registrationRequest, reauthToken }),
        ({ registrationRecord }) =>
          opaqueChangePasswordFinishAPI({ finish: registrationRecord, reauthToken }),
      )
    },

    /**
     * @description opaque way to update password for admin
     */
    async updatePasswordWithOpaqueForAdmin({
      userId,
      userName,
      newPassword,
    }: {
      userId: string
      userName: string
      newPassword: string
    }) {
      // password change also means re-register in opaque auth system
      await this.opaqueRegisterCore(
        userName,
        newPassword,
        ({ registrationRequest }) =>
          updatePasswordStartAPI({ id: userId, start: registrationRequest }),
        ({ registrationRecord }) =>
          updatePasswordFinishAPI({ id: userId, finish: registrationRecord }),
      )
    },

    /**
     * @description signout, need to clean lots of state
     */
    async Signout(callApi = true, broadcast = true) {
      const userStoreProfile = useAppStoreUserProfile()
      const userStorePermission = useAppStoreUserPermission()
      const appStoreMenu = useAppStoreMenu()
      const appStoreTab = useAppStoreTab()
      const compStoreCapJS = useStoreCompCapJS()
      const appStoreCachedViews = useAppStoreCachedViews()
      const appStoreLock = useAppStoreLock()
      const appStoreRoute = useAppStoreRoute()
      const userStorePreference = useAppStoreUserPreference()
      const appStoreSecurity = useAppStoreSecurity()

      // 同源其它标签页同步登出（只广播意图；本地清理在 finally 里照常执行）。
      // `SignoutFromPeer` 传 broadcast=false，避免「收到广播 → 再广播」的环。
      if (broadcast) publishSignout()

      try {
        // call signout to remove refresh_token
        if (callApi) {
          // 已是登出链，signout 自身返回 40109 时不得再触发 40109 自愈（防重复撤会话）
          await signoutAPI({ _duplicateAuthRetried: true })
        }
      } catch {
        // 网络失败（离线 / 后端不可达 / 5xx）不能阻断本地登出：服务端 RT 可能仍现役，
        // 下次登录按 40109 处理即可；本地态必须清干净，否则界面停留在“已登录”假象。
      } finally {
        // clear tokens
        this.clearTokens()

        // remove dynamic permission routes + dynamic auth routes so stale paths 404
        appDynamicRoutes.teardown()
        appStoreRoute.resetDynamicAuthRoutes()
        appStoreRoute.$reset()

        // clear session key
        appStoreSecurity.clearSessionKey()

        // clear capjs token
        compStoreCapJS.$reset()

        // clear user profile
        userStoreProfile.$reset()

        // clear menus
        appStoreMenu.$reset()

        // clear permissions
        userStorePermission.$reset()

        // clear tab
        appStoreTab.$reset()

        // clear cached views
        appStoreCachedViews.$reset()

        // clear preference
        userStorePreference.$reset()

        // clear lock
        appStoreLock.$reset()

        // disconnect socket
        destroySocket()

        // send beacon
        sendUserMonitorBeacon({ userId: null, auth: false })

        const id = setTimeout(async () => {
          // push to signin page
          await useAppRouterPush({ name: mainoutConst.auth.name, replace: true, force: true })
          clearTimeout(id)
        }, 200)
      }
    },

    /**
     * 收到其它同源标签页的登出广播：只清本地态，不再广播回去。
     *
     * 不调 signout API：发起登出的标签页已经撤了本设备（client_type 维度）的 RT；
     * 本标签页拿同一个 RT cookie 再打一次 signout 只会得到一个 40102。
     */
    async SignoutFromPeer() {
      await this.Signout(false, false)
    },
  },
})

const useAppStoreUserAuthOutside = () => useAppStoreUserAuthInside(store)

export function useAppStoreUserAuth() {
  if (getCurrentInstance()) return useAppStoreUserAuthInside()
  return useAppStoreUserAuthOutside()
}
