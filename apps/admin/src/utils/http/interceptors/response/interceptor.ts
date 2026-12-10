import type { ResponseBase } from '@walnut/contract'
import type { AxiosResponse } from 'axios'
import type { IAppResponseError } from '@/utils/http/types'
import {
  getTerminalAuthErrorMessage,
  isTerminalAuthErrorCode,
  shouldRevokeServerSessionOnTerminalAuthError,
} from '@walnut/client/auth-error'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { removeCurrentPageRequests } from '@walnut/http/adapters/cancel'
import { get, isArray, set } from 'lodash-es'
import { useAppMsgError } from '@/hooks/component/useMessage'
import { AppRouter } from '@/router/index'
import {
  mainoutConst,
  mainoutLockRoute,
  mainoutMfaRequiredRoute,
  mainoutMfaVerifiedRoute,
} from '@/router/routes/mainout'
import { useAppStoreRoute } from '@/store/modules/app/app-route'
import { useAppStoreUserAuth } from '@/store/modules/user/user-auth'
import { replayAppRequest } from '@/utils/http/replay'
import { SingletonPromiseCapJSInteraction, SingletonPromiseCapJSRefresh } from './capJSToken'
import { decryptResponseValue } from './crypto'
import { SingletonPromiseDeviceReset } from './device'
import { SingletonPromiseRefreshToken } from './refreshToken'
import { SingletonPromiseRsaDecryptFailed } from './rsaDecrypt'
import { SingletonPromiseRsaPubKeyNotFound } from './rsaPubKeyNotFound'
import { SingletonPromiseSensitiveVerify } from './sensitiveVerify'
import { SingletonPromiseSign } from './sign'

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
   *
   * 只克隆 config，不动 response 的其它字段；重放沿用原请求参数（cache 命中时的
   * 语义与旧实现一致 —— 复用同一 URL / params 的请求配置）。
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
  // P1（review CAP-5）：`comp-capjs.ts:56-59` 的 `refreshCapJSToken` 失败时 **return ''**（不抛），
  // 旧实现无条件重放原请求 ⇒ 40117 → 空 token → 重放 → 40117 … 无限打转，直到 CAP 自己的
  // 4 次/60 秒限流返回 42900 把用户直接踢到 /not-allowed 页。
  // 照 40101（refreshToken.ts）与 40605（下面的 `_deviceResetRetried`）的写法：
  // **每个请求最多自愈一次**，且**只有真拿到新 token 才重放**。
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

  // when access token is expired OR the authz version is stale, refresh and replay.
  // P0-2：40120 是「授权输入已变更（角色/禁用/改密/全端登出）」的独立码 —— 与 40101
  // 共用同一条刷新路径，但保留独立语义便于观测（服务端日志/指标按码区分）。
  if (
    code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCESS_TOKEN_EXPIRED ||
    code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_AUTHZ_VERSION_STALE
  ) {
    await SingletonPromiseRefreshToken(config)
    return await replayAppRequest(config)
  }

  // when signature is expired, call session key api to get new aes key
  if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_EXPIRED_SIGNATURE) {
    await SingletonPromiseSign()
    return await replayAppRequest(config)
  }

  // refresh token is expired, so this user need to signout and re-signin
  if (code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED) {
    // store 只在这一路才需要：顶层取会把它拖进拦截器的模块求值图（store → api → axios → 拦截器）
    await useAppStoreUserAuth().Signout(false)
    return Promise.reject(new Error('Refresh Token Expired'))
  }

  /**
   * P1 多端内核的终态错误（2026-12-11 复审）：40121/40122/40123/40124 都不能靠
   * refresh 自愈 —— 40121/40122 是端不匹配（换端重登），40123/40124 是会话绝对过期 /
   * RT 重用（服务端已撤销会话）。旧实现没有分支 → 只弹 toast、token 与路由都不清，
   * 形成「提示但永不登出」的循环。40121/40122 说明端不对但服务端 RT 仍现役 ——
   * 必须 `Signout(true)` 调 signout API 撤 RT，否则同设备重登撞 40109；
   * 40123/40124 服务端会话已撤销，只做本地登出。
   */
  if (isTerminalAuthErrorCode(code)) {
    await useAppStoreUserAuth().Signout(shouldRevokeServerSessionOnTerminalAuthError(code))
    return Promise.reject(new Error(getTerminalAuthErrorMessage(code)))
  }

  // rsa decrypt failed
  if (code === WalnutAdminConstAppResponseCode.BAD_REQUEST_DECRYPT_FAILED) {
    // allow to execute encrypt logic in request interceptor again
    config._encrypted = false
    await SingletonPromiseRsaDecryptFailed(res)
    return await replayAppRequest(config)
  }

  // rsa pub key not found
  if (code === WalnutAdminConstAppResponseCode.BAD_REQUEST_RSA_PUB_KEY_NOT_FOUND) {
    await SingletonPromiseRsaPubKeyNotFound()
    return await replayAppRequest(config)
  }

  // P0-1：设备 cookie 过期 / 被清 / 行没了 —— 40605 是**可自愈**的，不是永久拒绝。
  // 学 40101 的写法：清本地 device 缓存 → 重走 /system/device/initial → 重放原请求；
  // `_deviceResetRetried` 保证每个请求只自愈一次（自愈后仍 40605 就落到下面的
  // notAllowed 分支，不会打转）。自愈本身失败（initial 也被拒 / 网络）同样落到下面。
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
      // P0-1：自愈后的重放必须是一次**真实的新请求**。cache / throttle 两层适配器都按
      // URL 复用在途 promise：自愈前发出的同 URL 请求 B 可能早于 initial 的 Set-Cookie 落盘
      // 而拿到 40605，且 B 的拦截器已把**共享的同一个 config** 的 `_deviceResetRetried` 置
      // true；重放若复用 B 的在途 promise，就会带着这个 flag 再吃一次 40605 ⇒ 被踢到
      // /not-allowed?type=device（自然复现率 12.5%）。
      // 绕开两层去重的开关收口在 replayAppRequest（`@/utils/http/replay`），这里不再手写。
      // E2E U8 用例守此行为（apps/e2e/tests/risk/device.spec.ts）。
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
    // 用通用 notAllowed 作为 reason（详细文案走 sys_locale，新增 key 要动 seed，另批做）。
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
  // `sensitive_op:<userId>:<deviceId>:<level>` 没有授权 ⇒ 40119 + meta 挑战描述符；
  // 客户端弹全局 VerifyAuth，用户完成验证后服务端把授权写进 Redis（15 分钟），
  // **原请求重放一次即可放行**（没有 ticket / 一次性凭证机制）。
  //
  // 与 40117 / 40605 同一套自愈纪律：
  // - `_sensitiveVerifyRetried`：每个请求最多自愈一次 —— 验证通过后重放仍 40119（level 不匹配 /
  //   授权过期边界）就落到下面的统一提示，绝不再弹第二次窗（否则是无限弹窗）；
  // - 重放统一走 replayAppRequest，关掉 cache / throttle 两层按 URL 复用在途 promise 的去重
  //   （同 40605 的理由：自愈前发出的同 URL 请求可能带着旧结果回来，复用它的在途 promise 等于没重放）；
  // - 并发 40119 由 `SingletonPromiseSensitiveVerify` 并成一次弹窗，各自拿到结果再重放。
  if (
    code === WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED &&
    !config._sensitiveVerifyRetried
  ) {
    config._sensitiveVerifyRetried = true

    const verified = await SingletonPromiseSensitiveVerify(meta)

    if (verified) {
      return await replayAppRequest(config)
    }

    // 用户取消 / 描述符不可用：交给函数末尾的统一错误路径（提示 + reject），不回滚业务状态。
  }

  useAppMsgError(msg)
  // TODO when to 500
  // await AppRouter.replace({ name: layoutConst.serverError.name, force: true })
  // 兜底错误必须**带码**：启动期（naive-ui provider 未挂载）toast 会降级成 console，
  // 此时用户看到的只有这个 Error 的 message；旧实现写死「Missing Error Code」，
  // 等于把所有未登记的码变成同一个无法定位的字符串。
  //
  // 同时把 `code / msg / meta` 挂回 Error：锁屏解锁（40000）需要 `meta.retryAfterSec`
  // 做就地倒计时，旧实现只留 message，调用方无法拿到退避秒数。
  const error: IAppResponseError = Object.assign(new Error(`[${code}] ${msg || 'Unknown error'}`), {
    code,
    msg,
    meta,
  })
  return Promise.reject(error)
}
