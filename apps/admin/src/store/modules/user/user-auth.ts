import type { AuthOtpVerifyRequest } from '@walnut/api-types'
import type { IOtpType } from '@walnut/contract/identity'
import type { RoleModeType } from '@walnut/contract/role'
import type { Ref } from 'vue'
import type { IRequestPayload, LoginFormModel } from '@/api/request'
import type { IStoreUser } from '@/store/types'
import {
  detectOpaqueIdentifierType,
  finishOpaqueLogin,
  finishOpaqueReauth,
  finishOpaqueRegistration,
  OpaqueServerStaticKeyMismatchError,
  startOpaqueLogin,
  startOpaqueReauth,
  startOpaqueRegistration,
} from '@walnut/client/auth/opaque'
import { assertPasswordPolicy } from '@walnut/client/auth/password'
import { enhancedAesGcmLocalStorage } from '@walnut/client/persistent/enhance/index'
import { useAppStorageAsync } from '@walnut/client/persistent/storage/async'
import { defineStore } from 'pinia'
import { getCurrentInstance, ref } from 'vue'
import { signoutAPI } from '@/api/auth'
import { authWithGoogleAPI } from '@/api/auth/google'
import {
  opaqueChangePasswordFinishAPI,
  opaqueChangePasswordStartAPI,
  opaqueLoginClientErrorAPI,
  opaqueLoginFinishAPI,
  opaqueLoginStartAPI,
  opaqueReauthFinishAPI,
  opaqueReauthStartAPI,
  opaqueRegisterFinishAPI,
  opaqueRegisterStartAPI,
} from '@/api/auth/opaque'
import { verifyWithOTPAPI } from '@/api/auth/otp'
import { passwordForgetFinishAPI, passwordForgetStartAPI } from '@/api/auth/password'
import { updatePasswordFinishAPI, updatePasswordStartAPI } from '@/api/system/user'
import { switchRoleAPI, switchRoleModeAPI } from '@/api/system/user_me'
import { OPAQUE_SERVER_IDENTIFIER } from '@/const/auth'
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
import { commitAdminLoginExportKey } from '@/store/modules/user/login-export-key'
import { executeRoleModeSwitch, executeRoleSwitch } from '@/store/modules/user/role-switch'
import { publishSignout } from '@/store/modules/user/session-key-sync'
import { clearSessionMarker } from '@/store/modules/user/session-marker'
import { createSignoutSingleFlight } from '@/store/modules/user/signout-single-flight'
import { useAppStoreUserPermission } from '@/store/modules/user/user-permission'
import { useAppStoreUserPreference } from '@/store/modules/user/user-preference'
import { useAppStoreUserProfile } from '@/store/modules/user/user-profile'
import { assertAdminNewPasswordAcceptable } from '@/utils/auth/password'
import { notifyDesktopDeviceLoginAuthReady } from '@/utils/desktop/device-login'
import {
  completeDesktopQrDeepLinkAfterAuth,
  resetDesktopQrDeepLinkOnPrincipalChange,
  resetDesktopQrDeepLinkState,
} from '@/utils/desktop/qr-deep-link-install'
import {
  clearErrorFlowSessionState,
  clearLoginNotice,
} from '@/utils/http/business/error-flow-state'
import {
  clearAdminSessionKeyAfterSessionEnd,
  prepareAdminSessionKeyAfterAuth,
  readCurrentSessionKeySid,
  revokeAndClearAdminSessionKey,
} from '@/utils/http/business/session-key'
import { StoreKeys } from '../../constant'
import { store } from '../../pinia'

/** 同一次登出的单飞闸（见 signout-single-flight.ts）：socket FORCE_QUIT / 广播 / 40102 并发不重入。 */
const runSignoutSingleFlight = createSignoutSingleFlight()

/**
 * `auth-client` 的存储端口要读本 store，静态 import 会形成 user-auth ↔ auth-client 运行时环
 * （check-cycles 新增互引即红）。登录 / 刷新 / 换角色热路径本来就要等网络，首次动态 import
 * 只多一次已缓存模块解析；之后走 Vite 模块缓存。
 */
async function loadAdminAuthClient() {
  const { getAdminAuthClient } = await import('@/utils/http/business/auth-client')
  return getAdminAuthClient()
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
     * @description get new access token use refresh token（由 `@walnut/auth-sdk` 驱动：单飞 / Web Locks /
     * 40102-rotate 重试 / 陈旧守卫 / 落盘广播都在 SDK；cookie RT，记录里 refreshToken 恒为空串）。
     * `AppCoreFn1()` 不在这里：由 `SessionPort.refresh` 的 afterCommit / 旧拦截器在刷新后自行调用。
     */
    async GetNewATWithRT(): Promise<string> {
      const client = await loadAdminAuthClient()
      await client.refresh()
      return client.getAccessToken()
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
     * 会话建立先交 `@walnut/auth-sdk` 提交（校验 ct / 合并记录 / version++ / login 清旧会话）；
     * 持久化端口把 AT 写回内存、sessionKey 写回 sessionStorage、置 `HAS_SESSION` 并广播。
     */
    async ExecuteCoreFnAfterAuth(at: string, sessionKey?: string, exportKey?: string) {
      // 登录成功：清掉上一次会话遗留的设备页 / 账号锁定 transient 状态与未消费的登录页原因 banner
      //（旧会话的结束原因不应在新会话里再出现；已展示的 banner 由登录页本地 ref 持有，不受影响）。
      clearErrorFlowSessionState()
      clearLoginNotice()
      const userStoreProfile = useAppStoreUserProfile()
      const appStoreMenu = useAppStoreMenu()

      // 账号切换判断要用登录前的 AT 主体，必须在 commit 写回新 AT 之前取。
      const previousAccessToken = getAccessTokenValue()
      const sessionKeyIssued = typeof sessionKey === 'string' && sessionKey !== ''
      await (
        await loadAdminAuthClient()
      ).commitAuthResponse(
        { accessToken: at, ...(sessionKeyIssued ? { sessionKey } : {}) },
        // 登录响应带新 sessionKey → 新会话（不继承旧值）；MFA 轮换等只回 AT → rotate（保留旧 sessionKey / RT）
        { mode: sessionKeyIssued ? 'login' : 'rotate' },
      )

      // 客户端加密根 exportKey（与签名 sessionKey 分离）：只存内存、不写 storage / 日志。
      // 登录时确定：OPAQUE 传 finishOpaqueLogin().exportKey；其余登录方式未传 → 本地 CSPRNG 生成
      // （同一状态/消费路径；不发送服务端）。rotate 不重新生成 → 保留当前值；登出清空。
      commitAdminLoginExportKey(sessionKeyIssued, exportKey)

      // Round12 Sign v3（ADR 0055）：登录 / MFA 后都尝试登记每会话 P-256 key；不用 AT `mfaVerified`
      // （设备信任）预判 MFA——由服务端 MFA guard 裁决；终态失败（non-fresh / 已登记 / 丢钥 / revoked）
      // 清会话回登录；refresh / 同 sid 换 AT 复用同一把 key。MFA 未完成 → 40114/40115 → 本次 skipped。
      const sessionKeyOutcome = await prepareAdminSessionKeyAfterAuth(at)
      if (sessionKeyOutcome === 'relogin') return

      // 账号切换（旧会话主体存在且与新 AT 不同）：登录前的深链待处理票 / 去重表
      // 属于上一个账号边界，不能带入新主体；首次登录（无旧主体）保留待处理票供接续。
      resetDesktopQrDeepLinkOnPrincipalChange(
        decodeTokenUserId(previousAccessToken),
        decodeTokenUserId(at),
      )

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
     * @description opaque way to auth（统一端点：identifier 可为 userName / 已验证邮箱 / 已验证手机号）
     */
    async AuthWithOpaque(payload: LoginFormModel) {
      const identifier = payload.userName.trim()
      const { password } = payload

      try {
        // OPAQUE 模块（含内联 WASM）的一次性加载发生在点击登录之后（按钮已由调用方置 loading）
        const startState = await startOpaqueLogin(password)

        // ==================== 步骤 2: 发送登录请求到服务器 ====================
        const loginStart = await opaqueLoginStartAPI({
          identifier,
          identifierType: detectOpaqueIdentifierType(identifier),
          start: startState.start,
        })

        // ==================== 步骤 3: 客户端完成登录 ====================
        // identifiers.client 必须是服务端解析出的 canonical userName（start 响应下发）
        const loginResult = await finishOpaqueLogin({
          state: startState.state,
          response: loginStart.start,
          password,
          identifier: loginStart.identifier,
          serverIdentifier: OPAQUE_SERVER_IDENTIFIER,
          expectedServerStaticPublicKey: import.meta.env.VITE_SERVER_STATIC_PUBLIC_KEY,
        })

        if (!loginResult.ok) {
          // 服务端 client-error 恒以 40103 结束（拦截器已提示）；这里等它写完审计日志
          await opaqueLoginClientErrorAPI({
            userName: loginStart.identifier,
            clientError: loginResult.error,
          }).catch(() => undefined)
          return
        }

        // ==================== 步骤 4: 发送最终登录确认到服务器 ====================
        const res = await opaqueLoginFinishAPI({
          userName: loginStart.identifier,
          finish: loginResult.finish,
        })

        // remember me：保存用户输入的 identifier（下次可直接用邮箱/手机号/账号名登录）
        if (payload.rememberMe) this.setRemember({ userName: identifier, password })
        else this.setRemember(undefined)

        // execute core fn
        // OPAQUE 复用客户端 `finishOpaqueLogin().exportKey`（client-only，不发送服务端）；其他登录
        // 方式不传 → ExecuteCoreFnAfterAuth 内本地生成，同一 exportKey 状态 / 消费路径。
        await this.ExecuteCoreFnAfterAuth(res.accessToken, res.sessionKey, loginResult.exportKey)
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
      const startState = await startOpaqueRegistration(newPassword)

      try {
        // ==================== 步骤 2: 发送注册请求到服务器 ====================
        const registrationResponse = await startApi({
          userName,
          registrationRequest: startState.registrationRequest,
        })

        // ==================== 步骤 3: 完成注册，生成新的注册记录 ====================
        let registrationRecord: string

        try {
          const finished = await finishOpaqueRegistration({
            state: startState.state,
            response: registrationResponse,
            password: newPassword,
            identifier: userName,
            serverIdentifier: OPAQUE_SERVER_IDENTIFIER,
            expectedServerStaticPublicKey: import.meta.env.VITE_SERVER_STATIC_PUBLIC_KEY,
          })
          registrationRecord = finished.registrationRecord
        } catch (error) {
          if (error instanceof OpaqueServerStaticKeyMismatchError) {
            useAppMsgError(AppI18n().global.t('app.base.failure'))
            return
          }
          throw error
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
      const startState = await startOpaqueReauth(currentPassword)

      const loginResponse = await opaqueReauthStartAPI({ start: startState.start })

      const loginResult = await finishOpaqueReauth({
        state: startState.state,
        response: loginResponse,
        password: currentPassword,
        identifier: userName,
        serverIdentifier: OPAQUE_SERVER_IDENTIFIER,
        expectedServerStaticPublicKey: import.meta.env.VITE_SERVER_STATIC_PUBLIC_KEY,
      })

      if (!loginResult.ok) {
        throw new Error(AppI18n().global.t('app.base.failure'))
      }

      const { reauthToken } = await opaqueReauthFinishAPI({ finish: loginResult.finish })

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
      const normalizedPassword = assertPasswordPolicy(payload.newPassword, payload.identifier)

      const startState = await startOpaqueRegistration(normalizedPassword)

      const startRes = await passwordForgetStartAPI({
        type: payload.type,
        identifier: payload.identifier,
        verifyCode: payload.verifyCode,
        start: startState.registrationRequest,
      })

      let registrationRecord: string

      try {
        const finished = await finishOpaqueRegistration({
          state: startState.state,
          response: startRes.start,
          password: normalizedPassword,
          identifier: startRes.userName,
          serverIdentifier: OPAQUE_SERVER_IDENTIFIER,
          expectedServerStaticPublicKey: import.meta.env.VITE_SERVER_STATIC_PUBLIC_KEY,
        })
        registrationRecord = finished.registrationRecord
      } catch (error) {
        if (error instanceof OpaqueServerStaticKeyMismatchError) {
          throw new Error(AppI18n().global.t('app.base.failure'))
        }
        throw error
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

      // 口令策略 + k-anonymity 泄露检查（fail-open）；命中泄露 / 不合规直接抛给表单层
      await assertAdminNewPasswordAcceptable(newPassword, userName)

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
     * 经 OTP reauth 票据设置 / 重置当前用户口令（无可用口令 / legacy 需重置）。
     * register start 会把 ticket 绑定到 register 操作，finish 原子消费并全端下线。
     */
    async registerPasswordWithOpaque(
      newPassword: string,
      reauthToken: string,
      options: { passwordChecked?: boolean } = {},
    ) {
      const userName = useAppStoreUserProfile().profile.userName

      if (!userName) {
        throw new Error(AppI18n().global.t('app.base.failure'))
      }

      if (options.passwordChecked === true) {
        assertPasswordPolicy(newPassword, userName)
      } else {
        await assertAdminNewPasswordAcceptable(newPassword, userName)
      }

      await this.opaqueRegisterCore(
        userName,
        newPassword,
        ({ registrationRequest }) =>
          opaqueRegisterStartAPI({ start: registrationRequest, reauthToken }),
        ({ registrationRecord }) =>
          opaqueRegisterFinishAPI({ finish: registrationRecord, reauthToken }),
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
      await assertAdminNewPasswordAcceptable(newPassword, userName)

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
     * 单飞：socket FORCE_QUIT / 多标签广播 / 40102 清理可能并发进入，只允许一条链路执行，
     * 避免已撤 RT 后再发 `POST /auth/signout` → 40102；结束（含失败）后闸门复位。
     */
    async Signout(callApi = true, broadcast = true) {
      return runSignoutSingleFlight(async () => {
        // Sign v3：在 AT 仍有效时记录 sid，登出前 best-effort revoke、之后本地清理都要用。
        const sessionKeySid = readCurrentSessionKeySid()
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
          // Sign v3：普通登出先 best-effort 撤销会话 key（DELETE /auth/session-key，失败忽略、
          // 不阻断登出）；随后无论成败都清本地句柄。peer/终态登出（callApi=false）不发网络请求。
          if (callApi) await revokeAndClearAdminSessionKey()
          // call signout to remove refresh_token
          if (callApi) {
            // 已是登出链，signout 自身返回 40109 时不得再触发 40109 自愈（防重复撤会话）
            await signoutAPI({ _duplicateAuthRetried: true })
          }
        } catch {
          // 网络失败（离线 / 后端不可达 / 5xx）不能阻断本地登出：服务端 RT 可能仍现役，
          // 下次登录按 40109 处理即可；本地态必须清干净，否则界面停留在“已登录”假象。
        } finally {
          // Sign v3：清本地会话 P-256（句柄 + 会话状态）；普通登出上面已 best-effort revoke。
          await clearAdminSessionKeyAfterSessionEnd(sessionKeySid)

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

          // 清掉设备页 / 账号锁定的 transient 状态（登录页原因 banner 不在此清：它由登录页一次性消费）
          clearErrorFlowSessionState()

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
      })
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
