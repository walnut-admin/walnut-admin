import type { Logger } from '@nestjs/common'
import type { IWalnutAuthConfig } from '@walnut-server/config/modules/auth.config'
import { Injectable, Logger as NestLogger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { AppTechCacheService } from '@walnut-server/cache'
import { WalnutAdminConstAppCacheKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminExceptionTooManyRequestsRateLimited } from '@walnut-server/exceptions/base.exception'
import {
  WalnutAdminExceptionServiceUnavailable,
  WalnutAdminExceptionServiceUnavailableDependencyDown,
} from '@walnut-server/exceptions/base/503'
import {
  WalnutAdminExceptionWechatCodeInvalid,
  WalnutAdminExceptionWechatUpstreamRejected,
} from '@walnut-server/exceptions/business/auth'
import { digestLogIdentifier } from '@walnut-server/utils/mask'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import axios from 'axios'

/** 出站 HTTP 请求的窄形状（单测直接给 fake，不需要 nock/msw） */
export interface IWechatHttpRequest {
  method: 'GET' | 'POST'
  /** 完整 URL（不含 query；query 走 params —— secret 只出现在 params，永不进日志） */
  url: string
  params?: Record<string, string | number | undefined>
  body?: unknown
  timeoutMs: number
}

export interface IWechatHttpResponse {
  status: number
  data: unknown
}

/**
 * 微信 HTTP 端口 —— 唯一允许发真实网络请求的地方。
 *
 * 不把 axios 的 error 原样抛出：axios 的 message 可能带完整 URL（含 `secret` 查询参数）。
 * 这里只返回 `{ status, data }` 与受控异常，调用方（WechatApiService）自行构造安全日志。
 */
@Injectable()
export class WechatHttpPort {
  async request(request: IWechatHttpRequest): Promise<IWechatHttpResponse> {
    const response = await axios.request({
      method: request.method,
      url: request.url,
      params: request.params,
      data: request.body,
      timeout: request.timeoutMs,
      responseType: 'json',
      // 4xx/5xx 也按响应处理，由上层按 errcode / status 映射
      validateStatus: () => true,
      maxRedirects: 0,
    })

    return { status: response.status, data: response.data }
  }
}

/** code2Session 的成功结果：session_key **刻意不返回*/
export interface IWechatCode2SessionResult {
  openid: string
  unionid?: string
}

/** 微信手机号（已通过 watermark.appid 校验） */
export interface IWechatPhoneInfo {
  phoneNumber: string
  purePhoneNumber: string
  countryCode: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** 微信官方频率限制的退避建议：下一分钟 */
const WECHAT_RATE_LIMIT_RETRY_AFTER_SECONDS = 60

/**
 * 出站 URL 的日志面：只保留 pathname。
 *
 * query / hash 可能带 `secret` / `js_code` / `access_token`（调用方违约或未来改法都可能），
 * 因此即使 `IWechatHttpRequest.url` 的约定是「不含 query」，日志也必须再剥一层。
 */
function toLogPathname(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return url.split(/[?#]/, 1)[0] ?? ''
  }
}

/** 解析后的微信配置（appId / secret 必存在；缺失时 50301） */
interface IResolvedWechatConfig {
  appId: string
  secret: string
  apiBaseUrl: string
  timeoutMs: number
}

/**
 * 微信服务端 API 客户端（code2Session / stable_token / getPhoneNumber）。
 *
 * 安全边界：
 * - `session_key` 只在 code2Session 的局部变量里存在，解析出 openid 后立即丢弃
 *   （不落库 / 不返回 / 不进日志）；
 * - `secret` 与 `code` 只出现在出站请求参数里，日志只打 errcode 与 errmsg 摘要；
 * - 所有错误映射为受控业务码（40131/40132/42901/50302），不把 axios error 抛给上层。
 */
@Injectable()
export class WechatApiService {
  private readonly logger: Logger

  constructor(
    private readonly http: WechatHttpPort,
    private readonly configService: ConfigService,
    private readonly cacheService: AppTechCacheService,
    @Optional() logger?: Logger,
  ) {
    this.logger = logger ?? new NestLogger(WechatApiService.name)
  }

  /**
   * 读取并校验微信配置。AppID / Secret 任一缺失 = 通道不可用（受控 50301），
   * 不是服务启动失败 —— 没有小程序部署的环境不该因为少两个变量起不来。
   */
  private resolveConfig(): IResolvedWechatConfig {
    const config = this.configService.get<IWalnutAuthConfig['wechat']>('auth.wechat')
    const appId = config?.appId
    const secret = config?.secret

    if (appId === undefined || secret === undefined) {
      this.logger.warn('wechat channel disabled: WECHAT_MINIAPP_APPID / SECRET missing')
      throw new WalnutAdminExceptionServiceUnavailable({
        errCode: WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
      })
    }

    return {
      appId,
      secret,
      apiBaseUrl: config?.apiBaseUrl ?? 'https://api.weixin.qq.com',
      timeoutMs: config?.timeoutMs ?? 5000,
    }
  }

  private accessTokenCacheKey(appId: string): string {
    return `${WalnutAdminConstAppCacheKeys.AUTH_WECHAT_ACCESS_TOKEN}:${appId}`
  }

  /** 当前部署的 AppID（watermark 校验 / 绑定行 app_id）；缺失时 50301 */
  getAppId(): string {
    return this.resolveConfig().appId
  }

  /** 安全日志：errcode + errmsg 摘要（原文可能含内部细节，也能反推配置） */
  private logErrcode(context: string, errcode: number, errmsg: string | undefined): void {
    this.logger.warn(
      `wechat ${context} failed: errcode=${errcode}, errmsgDigest=${
        errmsg === undefined ? 'n/a' : digestLogIdentifier(errmsg)
      }`,
    )
  }

  /** errcode → 内部受控异常（统一入口，避免每个接口各写一份） */
  private throwErrcode(context: string, errcode: number, errmsg: string | undefined): never {
    this.logErrcode(context, errcode, errmsg)

    switch (errcode) {
      case -1:
        throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
      case 40029:
      case 40163:
        throw new WalnutAdminExceptionWechatCodeInvalid()
      case 40226:
        throw new WalnutAdminExceptionWechatUpstreamRejected()
      case 45011:
        throw new WalnutAdminExceptionTooManyRequestsRateLimited({
          meta: { retryAfter: WECHAT_RATE_LIMIT_RETRY_AFTER_SECONDS },
        })
      default:
        // 40013 / 40125 / 41002 / 40001 / 42001 等：配置或上游故障，
        // 不回显细节（appid / secret 的进一步信息绝不外泄）
        throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }
  }

  /** 出站请求 + 传输层失败归一化（超时 / HTTP 非 200 / 非 JSON） */
  private async request(
    context: string,
    request: IWechatHttpRequest,
  ): Promise<Record<string, unknown>> {
    let response: IWechatHttpResponse

    try {
      response = await this.http.request(request)
    } catch (error) {
      // 不打印 axios error 本体：message 可能带完整 URL（含 secret）；这里只留 method + pathname。
      const code = isRecord(error) ? readString(error.code) : undefined
      const pathname = toLogPathname(request.url)
      this.logger.warn(
        `wechat ${context} transport failed: method=${request.method}, pathname=${pathname}, code=${code ?? 'unknown'}`,
      )
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }

    if (response.status < 200 || response.status >= 300) {
      const pathname = toLogPathname(request.url)
      this.logger.warn(
        `wechat ${context} http status=${response.status}, method=${request.method}, pathname=${pathname}`,
      )
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }

    if (!isRecord(response.data)) {
      this.logger.warn(`wechat ${context} returned non-json body`)
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }

    return response.data
  }

  /**
   * `auth.code2Session`：`wx.login` 的 code → openid（+ 条件 unionid）。
   * `session_key` 解析后立即丢弃，**不进入返回值**。
   */
  async code2Session(code: string): Promise<IWechatCode2SessionResult> {
    const { appId, secret, apiBaseUrl, timeoutMs } = this.resolveConfig()

    const data = await this.request('code2session', {
      method: 'GET',
      url: `${apiBaseUrl}/sns/jscode2session`,
      params: {
        appid: appId,
        secret,
        js_code: code,
        grant_type: 'authorization_code',
      },
      timeoutMs,
    })

    if (typeof data.errcode === 'number' && data.errcode !== 0) {
      this.throwErrcode('code2session', data.errcode, readString(data.errmsg))
    }

    const openid = readString(data.openid)
    if (openid === undefined) {
      this.logger.warn('wechat code2session response missing openid')
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }

    // session_key 不做任何持久化 / 返回 / 日志 —— 解构都不需要，直接丢弃
    const unionid = readString(data.unionid)
    return unionid === undefined ? { openid } : { openid, unionid }
  }

  /**
   * stable access_token（官方推荐，替代旧 `cgi-bin/token`）。
   * 缓存原文，TTL = expires_in - 300（平台会提前约 5 分钟更新）。
   * 普通模式（force_refresh=false）：有效期内重复调用不会刷新 token。
   */
  async getAccessToken(): Promise<string> {
    const { appId, secret, apiBaseUrl, timeoutMs } = this.resolveConfig()
    const cacheKey = this.accessTokenCacheKey(appId)

    const cached = await this.cacheService.get<string>(cacheKey)
    if (typeof cached === 'string' && cached !== '') {
      return cached
    }

    const data = await this.request('stable_token', {
      method: 'POST',
      url: `${apiBaseUrl}/cgi-bin/stable_token`,
      body: {
        grant_type: 'client_credential',
        appid: appId,
        secret,
        force_refresh: false,
      },
      timeoutMs,
    })

    if (typeof data.errcode === 'number' && data.errcode !== 0) {
      this.throwErrcode('stable_token', data.errcode, readString(data.errmsg))
    }

    const accessToken = readString(data.access_token)
    if (accessToken === undefined) {
      this.logger.warn('wechat stable_token response missing access_token')
      throw new WalnutAdminExceptionServiceUnavailableDependencyDown()
    }

    const expiresIn =
      typeof data.expires_in === 'number' && Number.isFinite(data.expires_in)
        ? data.expires_in
        : 7200
    const ttl = Math.max(60, Math.floor(expiresIn) - 300)

    await this.cacheService.set(cacheKey, accessToken, { t: 'auth', ttl })
    return accessToken
  }

  /**
   * 手机号快速验证（新方式）：phone code → phone_info。
   * 带 `openid` 校验绑定关系；`watermark.appid` 必须等于配置 AppID（否则 40132）；
   * 40001/42001 刷新一次 token 后重试，仍失败 50302。
   */
  async getPhoneNumber(phoneCode: string, openid?: string): Promise<IWechatPhoneInfo> {
    const config = this.resolveConfig()

    const callOnce = async (): Promise<Record<string, unknown>> => {
      const accessToken = await this.getAccessToken()
      return this.request('getphonenumber', {
        method: 'POST',
        url: `${config.apiBaseUrl}/wxa/business/getuserphonenumber`,
        params: { access_token: accessToken },
        body: {
          code: phoneCode,
          ...(openid === undefined ? {} : { openid }),
        },
        timeoutMs: config.timeoutMs,
      })
    }

    let data = await callOnce()

    if (data.errcode === 40001 || data.errcode === 42001) {
      // token 失效：丢弃缓存并重取一次（普通模式稳定版，不会 force refresh 互相踢）
      await this.cacheService.del(this.accessTokenCacheKey(config.appId))
      this.logger.warn(
        `wechat getphonenumber token invalid (errcode=${String(data.errcode)}), refreshing once`,
      )
      data = await callOnce()
    }

    if (typeof data.errcode === 'number' && data.errcode !== 0) {
      this.throwErrcode('getphonenumber', data.errcode, readString(data.errmsg))
    }

    const phoneInfo = isRecord(data.phone_info) ? data.phone_info : undefined
    const watermark =
      phoneInfo !== undefined && isRecord(phoneInfo.watermark) ? phoneInfo.watermark : undefined

    if (phoneInfo === undefined || watermark === undefined) {
      this.logger.warn('wechat getphonenumber response missing phone_info/watermark')
      throw new WalnutAdminExceptionWechatUpstreamRejected()
    }

    if (readString(watermark.appid) !== config.appId) {
      // 摘要 appid（公开信息，但日志仍不写完整值，便于关联排障）
      this.logger.warn(
        `wechat getphonenumber watermark mismatch: appid=${digestLogIdentifier(String(watermark.appid ?? ''))}`,
      )
      throw new WalnutAdminExceptionWechatUpstreamRejected()
    }

    const phoneNumber = readString(phoneInfo.phoneNumber)
    const purePhoneNumber = readString(phoneInfo.purePhoneNumber)
    const countryCode = readString(phoneInfo.countryCode)

    if (phoneNumber === undefined || purePhoneNumber === undefined || countryCode === undefined) {
      this.logger.warn('wechat getphonenumber phone_info incomplete')
      throw new WalnutAdminExceptionWechatUpstreamRejected()
    }

    return { phoneNumber, purePhoneNumber, countryCode }
  }
}
