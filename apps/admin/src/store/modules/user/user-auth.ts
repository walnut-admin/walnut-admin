import type { AuthOtpVerifyRequest } from '@walnut/api-types'
import type { IOtpType } from '@walnut/contract/identity'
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
import { AppConstPersistKey } from '@/const/persistent'
import { AppCoreFn1 } from '@/core'
import { useAppMsgError } from '@/hooks/component/useMessage'
import { sendUserMonitorBeacon } from '@/hooks/web/useMonitor'
import { AppI18n } from '@/locales/index'
import { AppRouter, useAppRouterPush } from '@/router/index'
import { AppRootRoute } from '@/router/routes/builtin'
import { mainoutConst } from '@/router/routes/mainout'
import { destroySocket } from '@/socket/instance'
import { useAppStoreCachedViews } from '@/store/modules/app/app-cached-views'
import { useAppStoreLock } from '@/store/modules/app/app-lock'
import { useAppStoreMenu } from '@/store/modules/app/app-menu'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { useAppStoreTab } from '@/store/modules/app/app-tab'
import { useStoreCompCapJS } from '@/store/modules/component/comp-capjs'
import { getAccessTokenRef, hydrateAccessTokenStorage } from '@/store/modules/user/access-token'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserPreference } from '@/store/modules/user/user-preference'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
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
 *
 * 为什么必须 `await module.ready`：模块求值时会**异步**实例化内联 WASM（模块顶层
 * `ready = __wbg_init(...)`），而 `client.startLogin/finishLogin/...` 是同步函数、直接读
 * wasm 导出。静态 import 时代「应用启动 → 用户点登录」的几秒时间差掩盖了这个竞态；
 * 惰性化后 `await import()` 返回时 WASM 往往还没就绪，不显式等 `ready` 就会以
 * 「wasm 未定义」的 TypeError 失败。
 *
 * 缓存 Promise 而不是模块对象：并发调用（登录与锁屏兜底同时触发）共享同一次加载。
 * 失败时清空缓存，下次认证动作允许重试（chunk 加载失败通常是瞬时的）。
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
 * 因此第一次被读取之前依旧保证已就绪。启动顺序的破坏会被 `state()` 的断言立刻暴露。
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
 * 摆在冒烟/控制台里。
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

      return accessToken
    },

    /**
     * @description refresh AT and permission after switch role
     */
    async ExecuteAfterSwitchRole() {
      // destroy socket
      destroySocket()

      const accessToken = await this.GetNewATWithRT()

      // remove root route will remove all it's children
      AppRouter.removeRoute(AppRootRoute.name!)
      AppRouter.addRoute(AppRootRoute)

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
      }

      // set tokens
      this.setAccessToken(at)

      // get user profile
      //
      // D3 续（L2 实测）：锁定态下 `getProfile` 会被服务端 Lock guard 拦成 40118，
      // 响应拦截器把路由切到 `/lock` 后 reject `Error('User Locked')`。此前的调用点
      // （MFA 验证页 / 登录漏斗）没有接住它 ⇒ `[runtime-fatal] unhandledrejection`
      // 把整个应用打进「页面遇到无法恢复的错误」遮罩，锁屏 watchdog 反而被自己挡住。
      // 锁定不是异常终止：读一次 LockFree 的锁状态（`onInitLockState` 会 push `/lock`）
      // 后返回即可；解锁成功后 `logicAfterUnlock` 会重新走完整的 profile + core init。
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
        // 全屏遮罩挡住绑定表单（2026-11-27 手动回归实测）。绑定/验证成功后流程会重新
        // 走到此处补全 profile + core init。
        if (error instanceof Error && error.message === 'MFA Required') {
          return
        }
        throw error
      }

      // get menus/permissions/keys etc
      await AppCoreFn1()

      // send beacon
      sendUserMonitorBeacon({ userId: userStoreProfile.profile.id, auth: true })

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
     * P1-9：敏感口令操作前的再认证（OPAQUE 旧口令交换 → 一次性 ticket）。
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
     * P1-9：忘记口令（匿名 OTP → OPAQUE 重置）。
     *
     * 服务端在 `start` 验码后返回 userName —— OPAQUE 客户端 `finishRegistration` 的
     * `identifiers.client` 必须与服务端 `createRegistrationResponse(userIdentifier)` 同源。
     * `finish` 成功即写新口令、全端下线并 INCR authzVersion（旧 AT 下一次请求 40120/40101）。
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

      // P1-9：先证明持有当前口令（或由调用方走 OTP 再认证），再进入 OPAQUE 改密流。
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
    async Signout(callApi = true) {
      const userStoreProfile = useAppStoreUserProfile()
      const userStorePermission = useAppStoreUserPermission()
      const appStoreMenu = useAppStoreMenu()
      const appStoreTab = useAppStoreTab()
      const compStoreCapJS = useStoreCompCapJS()
      const appStoreCachedViews = useAppStoreCachedViews()
      const appStoreLock = useAppStoreLock()
      const userStorePreference = useAppStoreUserPreference()
      const appStoreSecurity = useAppStoreSecurity()

      // call signout to remove refresh_token
      if (callApi) {
        await signoutAPI()
      }

      // clear tokens
      this.clearTokens()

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
    },
  },
})

const useAppStoreUserAuthOutside = () => useAppStoreUserAuthInside(store)

export function useAppStoreUserAuth() {
  if (getCurrentInstance()) return useAppStoreUserAuthInside()
  return useAppStoreUserAuthOutside()
}
