import type { ResponseBase } from '@walnut/contract'
import type { AxiosResponse } from 'axios'
import type { IAppResponseError } from '@/utils/http/types'
import {
  getTerminalAuthErrorMessage,
  isLegacyTerminalAuthErrorCode,
  shouldRevokeServerSessionOnLegacyTerminalAuthError,
} from '@walnut/client/auth-error'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { removeCurrentPageRequests } from '@walnut/http/adapters/cancel'
import { get, isArray, set } from 'lodash-es'
import { signoutAPI } from '@/api/auth'
import { useAppMsgError, useAppMsgWarning } from '@/hooks/component/useMessage'
import { AppRouter } from '@/router/index'
import {
  mainoutConst,
  mainoutLockRoute,
  mainoutMfaRequiredRoute,
  mainoutMfaVerifiedRoute,
} from '@/router/routes/mainout'
import { useAppStoreRoute } from '@/store/modules/app/app-route'
import { useAppStoreSecurity } from '@/store/modules/app/app-security'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { replayAppRequest } from '@/utils/http/replay'
import { createAuthRetryHandler } from './authRetry'
import { SingletonPromiseCapJSInteraction, SingletonPromiseCapJSRefresh } from './capJSToken'
import { decryptResponseValue } from './crypto'
import { SingletonPromiseDeviceReset } from './device'
import {
  createDuplicateAuthHealer,
  DUPLICATE_AUTH_HEALED_MESSAGE,
  shouldHealDuplicateAuth,
} from './duplicateAuth'
import { SingletonPromiseRefreshToken } from './refreshToken'
import { SingletonPromiseRsaDecryptFailed } from './rsaDecrypt'
import { SingletonPromiseRsaPubKeyNotFound } from './rsaPubKeyNotFound'
import { SingletonPromiseSensitiveVerify } from './sensitiveVerify'
import { SingletonPromiseSign } from './sign'

/**
 * 40109 自愈器（模块级单例）：并发 40109 只撤一次 RT。store / 消息 hook 都在
 * **用到时**才解析，避免把 store 图拖进拦截器的模块求值。
 *
 * signout 请求带 `_duplicateAuthRetried`：它自己的响应即使仍是 40109，
 * 也只会落到统一错误路径，不会再次进本分支（无递归）。
 */
let duplicateAuthHealer: (() => Promise<void>) | null = null

function healDuplicateAuth() {
  duplicateAuthHealer ??= createDuplicateAuthHealer({
    revokeServerSession: async () => {
      await signoutAPI({ _duplicateAuthRetried: true })
    },
    signoutLocally: async () => {
      await useAppStoreUserAuth().Signout(false)
    },
    notify: useAppMsgWarning,
  })

  return duplicateAuthHealer()
}

/**
 * 40101/40120 刷新重放 + 40112/40113 签名重放的策略处理器（每请求最多一次）。
 * 重放仍命中同类错误时返回 `handled: false` 落到底部终态错误路径（提示 + reject）。
 */
const authRetryHandler = createAuthRetryHandler({
  refreshToken: (config) => SingletonPromiseRefreshToken(config),
  refreshSignKey: async () => {
    useAppStoreSecurity().clearSignAesKey()
    await SingletonPromiseSign()
  },
  replay: (config) => replayAppRequest(config),
})

export async function responseInterceptors(res: AxiosResponse<ResponseBase<{ id: string }>, any>) {
  // code below is custom code in `axios.response.data`
  const { code, data, msg, meta } = res.data

  /**
   * 自愈 flag（`_capRefreshRetried` / `_deviceResetRetried` / `_sensitiveVerifyRetried`）
   * 必须挂在**本次消费者的 config 副本**上，不能直接改 `res.config`。
   *
   * 为什么（R-D §3.4）：cache / throttle 适配器按 URL 复用在途 promise，并发同 URL 的
   * 两个调用会拿到**同一个 AxiosResponse / config**。旧实现第一个消费者把共享 config 的
   * flag 置 true，第二个消费者看到 flag 已置位就跳过自愈（40605 会被踢去 /not-allowed，
   * 40119 只恢复一路）。克隆一次 config 后每个拦截器调用各有自己的 flag：
   * 两个消费者都会各自等待「单例自愈」完成并重放，重放仍失败时才在各自的 flag 上收口。
   */
  const config = { ...res.config }

  // normal success
  if (code === WalnutAdminConstAppResponseCode.SUCCESS) {
    // auto decrypt response data
    const keys = config._autoDecryptResponseData as string[]

    if (keys && (Array.isArray(keys) ? keys.length : true)) {
      const keyList = isArray(keys) ? keys : [keys]
      const decryptedData = { ...data }

      for (const key of keyList) {
        const encryptedVal = get(decryptedData, key)
        if (encryptedVal !== null) {
          const decryptedVal = await decryptResponseValue(encryptedVal)
          set(decryptedData, key, decryptedVal)
        }
      }

      return Promise.resolve(decryptedData)
    }
    return Promise.resolve(data)
  }

  // cap js token interaction required
  // manually call cap global modal and verify
  if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_INTERACTION_REQUIRED) {
    await SingletonPromiseCapJSInteraction()
    return await replayAppRequest(config)
  }

  // cap js token refresh required
  // https://capjs.js.org/guide/invisible.html
  //
  if (
    code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_CAPTCHA_REFRESH_REQUIRED &&
    !config._capRefreshRetried
  ) {
    config._capRefreshRetried = true

    const capToken = await SingletonPromiseCapJSRefresh()

    if (capToken) {
      return await replayAppRequest(config)
    }

    // 空串 = 无感刷新失败（WASM 被 CSP 拦 / cap.js 服务不可用 / 用户环境不支持）。
    // 不重放（重放必然再 40117），也不跳 /not-allowed（那不是用户做错了什么）——
    // 落到函数末尾的兜底：提示 + reject，由调用方决定重试。
    console.warn('[cap] silent refresh failed, original request is not replayed')
  }

  // 40101/40120 刷新重放；40112/40113 重取 signKey 后重放（40113 = 服务端 aes key 缓存缺失）；
  // 每请求每类最多一次，持久失败落到底部终态错误路径 reject。
  const authRetry = await authRetryHandler(code, config)
  if (authRetry.handled) return authRetry.value

  // refresh token is expired, so this user need to signout and re-signin
  if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED) {
    // store 只在这一路才需要：顶层取会把它拖进拦截器的模块求值图（store → api → axios → 拦截器）
    await useAppStoreUserAuth().Signout(false)
    return Promise.reject(new Error('Refresh Token Expired'))
  }

  /**
   * 40109（同设备已有现役会话）是可自愈的旧会话残留，不是终点：
   * 启动恢复失败（离线 / 502）或 signout API 失败时客户端只清了本地，服务端 RT 仍现役，
   * 下一次登录会一直撞 40109。处理：用现有 signout API 撤当前设备 RT → 清本地 → 回登录页
   * 并提示「已结束本设备旧会话，请重新登录」。
   *
   * `_duplicateAuthRetried` 保证每个请求只做一次：signout 自身若再返回 40109
   * （或撤 RT 后仍失败）就落到统一错误路径，不递归。没有 RT / 离线导致 signout 失败时，
   * 自愈器吞掉错误并照常清本地 —— 用户不会卡在登录页。
   */
  if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_DUPLICATE_AUTH) {
    if (shouldHealDuplicateAuth(code, config._duplicateAuthRetried === true)) {
      config._duplicateAuthRetried = true
      await healDuplicateAuth()
      return Promise.reject(new Error(DUPLICATE_AUTH_HEALED_MESSAGE))
    }
  }

  /**
   * 旧回滚管线（`USE_LEGACY_INTERCEPTORS=true`）的终态错误：40121/40122/40123/40124。
   * 这是 legacy 行为 —— 默认新管线里 40122 已是 capability-denied（只拒本次请求、
   * 保留会话，见 `@walnut/request` + `ADMIN_CODE_OVERRIDES`）；只有切回旧拦截器时
   * 才继续按终态处理 40122：`Signout(true)` 撤 RT + `Session Ended`。
   * 40121 服务端 RT 仍现役 → `Signout(true)` 撤 RT；40123/40124 服务端会话已撤销，
   * 只做本地登出。
   */
  if (isLegacyTerminalAuthErrorCode(code)) {
    await useAppStoreUserAuth().Signout(shouldRevokeServerSessionOnLegacyTerminalAuthError(code))
    return Promise.reject(new Error(getTerminalAuthErrorMessage(code)))
  }

  // rsa decrypt failed（已修死循环）：恢复明文/清 `_encrypted` 必须写在**重放用的克隆 config** 上
  // （旧实现写 res.config → 重放旧密文 → 无限 40011）；`_cryptoRetried` 与 40012 合计一次。
  if (
    code === WalnutAdminConstAppResponseCode.BAD_REQUEST_DECRYPT_FAILED &&
    !config._cryptoRetried
  ) {
    config._cryptoRetried = true
    // allow to execute encrypt logic in request interceptor again
    config._encrypted = false
    if (config._plainData !== undefined) config.data = config._plainData
    await SingletonPromiseRsaDecryptFailed()
    return await replayAppRequest(config)
  }

  // rsa pub key not found
  if (
    code === WalnutAdminConstAppResponseCode.BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND &&
    !config._cryptoRetried
  ) {
    config._cryptoRetried = true
    await SingletonPromiseRsaPubKeyNotFound()
    return await replayAppRequest(config)
  }

  //设备 cookie 过期 / 被清 / 行没了 —— 40605 是**可自愈**的，不是永久拒绝。
  // 学 40101 的写法：清本地 device 缓存 → 重走 /system/device/initial → 重放原请求；
  // `_deviceResetRetried` 保证每个请求只自愈一次（自愈后仍 40605 就落到下面的
  if (
    code === WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED &&
    !config._deviceResetRetried
  ) {
    config._deviceResetRetried = true

    let healed = false

    try {
      await SingletonPromiseDeviceReset()
      healed = true
    } catch (e) {
      console.warn('[device] reset failed, falling back to not-allowed page', e)
    }

    if (healed) {
      //自愈后的重放必须是一次**真实的新请求**。cache / throttle 两层适配器都按
      // URL 复用在途 promise：自愈前发出的同 URL 请求 B 可能早于 initial 的 Set-Cookie 落盘
      // 而拿到 40605，且 B 的拦截器已把**共享的同一个 config** 的 `_deviceResetRetried` 置
      return await replayAppRequest(config)
    }
  }

  // not allowed
  const notAllowedErrorCodeMap: Record<number, string> = {
    [WalnutAdminConstAppResponseCode.UNAUTHORIZED_BOT_VERIFY_FAILED]: 'capjsTokenInvalid',
    [WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE]: 'notAllowed',
    [WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_OS_UNSUPPORTED]: 'os',
    [WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_BROWSER_UNSUPPORTED]: 'browser',
    [WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_IP_BLOCKED]: 'ip',
    [WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_USER_AGENT_UNSUPPORTED]: 'userAgent',
    [WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_UNSUPPORTED]: 'device',
    [WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_LOCKED]: 'deviceLocked',
    [WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_DEVICE_BANNED]: 'deviceBanned',
    [WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_RISK_TOO_HIGH]: 'riskTooHigh',
    [WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS]: 'tooManyRequests',
    // 40608 Bot Detected：SecurityGuard 对可疑 UA/头在敏感路径上直接拒。
    // 之前漏了这一条 ⇒ 落到函数末尾的兜底分支 ⇒ 启动期抛出的 Error 文案是
    // 「Missing Error Code」，把真实原因（被判定为机器人）整条盖住。
    [WalnutAdminConstAppResponseCode.NOT_ACCEPTABLE_BOT_DETECTED]: 'notAllowed',
  }
  if (Object.keys(notAllowedErrorCodeMap).map(Number).includes(code)) {
    await AppRouter.replace({
      name: mainoutConst.notAllowed.name,
      force: true,
      query: { type: notAllowedErrorCodeMap[code] },
    })
    removeCurrentPageRequests(AppRouter.currentRoute.value.path)
    return Promise.reject(new Error('Not Allowed'))
  }

  // mfa required
  if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_REQUIRED) {
    const appStoreRoute = useAppStoreRoute()
    appStoreRoute.addDynamicAuthRoute(mainoutMfaRequiredRoute)
    await AppRouter.replace({ name: mainoutConst.mfaRequired.name, force: true })
    return Promise.reject(new Error('MFA Required'))
  }

  // mfa verified
  if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED) {
    const appStoreRoute = useAppStoreRoute()
    appStoreRoute.addDynamicAuthRoute(mainoutMfaVerifiedRoute)
    await AppRouter.replace({ name: mainoutConst.mfaVerified.name, force: true })
    return Promise.reject(new Error('MFA Verified'))
  }

  // user locked
  if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_LOCKED) {
    const appStoreRoute = useAppStoreRoute()
    appStoreRoute.addDynamicAuthRoute(mainoutLockRoute)
    await AppRouter.replace({ name: mainoutConst.lock.name, force: true })
    return Promise.reject(new Error('User Locked'))
  }

  // sensitive verification required (40119)
  //
  // 服务端契约（详见 `./sensitiveVerify.ts` 头注释）：守卫发现本设备在
  if (
    code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED &&
    !config._sensitiveVerifyRetried
  ) {
    config._sensitiveVerifyRetried = true

    const verified = await SingletonPromiseSensitiveVerify(meta)

    if (verified) {
      // legacy 回滚管线（USE_LEGACY_INTERCEPTORS=true；默认已关闭）：同样必须带一次性 ticket。
      if (config.headers !== undefined) {
        ;(config.headers as unknown as Record<string, string>)['X-Sign-Ticket'] = verified.ticket
      }
      return await replayAppRequest(config)
    }

    // 用户取消 / 描述符不可用：交给函数末尾的统一错误路径（提示 + reject），不回滚业务状态。
  }

  useAppMsgError(msg)
  // TODO when to 500
  // await AppRouter.replace({ name: layoutConst.serverError.name, force: true })
  // 兜底错误必须**带码**：启动期（naive-ui provider 未挂载）toast 会降级成 console，
  const error: IAppResponseError = Object.assign(new Error(`[${code}] ${msg || 'Unknown error'}`), {
    code,
    msg,
    meta,
  })
  return Promise.reject(error)
}
