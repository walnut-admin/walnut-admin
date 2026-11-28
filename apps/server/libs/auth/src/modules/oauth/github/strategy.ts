import type { StrategyOptionsWithRequest, VerifyFunctionWithRequest } from 'passport-oauth2'
import { Buffer } from 'node:buffer'
import OAuth2Strategy, { InternalOAuthError } from 'passport-oauth2'

/**
 * GitHub OAuth 2.0 strategy 的选项：形状取自 `@types/passport-oauth2` 的
 * `StrategyOptionsWithRequest`（本策略注册在需要 request 的 verify 回调上，
 * 所以固定 `passReqToCallback: true`）；authorizationURL / tokenURL 由本策略
 * 固定为 GitHub 的两个端点，不接受调用方覆盖。
 */
type OAuthGitHubStrategyOptions = Omit<StrategyOptionsWithRequest, 'authorizationURL' | 'tokenURL'>

/**
 * `GET https://api.github.com/user` 响应里本策略消费的字段（GitHub REST 文档的
 * User 对象）：`id` 是整数而不是字符串；`name` / `email` 允许为 null（email 还受
 * 资料可见性影响，故另走 `/user/emails` 兜底主邮箱）。
 */
interface OAuthGitHubUserResponse {
  id: number
  login: string
  name: string | null
  email: string | null
  avatar_url: string
}

/** `GET https://api.github.com/user/emails` 的数组元素（GitHub REST 文档的 Email 对象）。 */
interface OAuthGitHubEmailItem {
  email: string
  primary: boolean
  verified: boolean
  visibility: string | null
}

/** 交给 passport 的 profile：GitHub 原始用户对象 + 归一化的 provider / email。 */
type OAuthGitHubProfile = OAuthGitHubUserResponse & { provider: 'github' }

/** `userProfile` 的完成回调；err 形状对齐 `passport-oauth2` 基类的 done 签名。 */
type OAuthGitHubProfileCallback = (err?: Error | null, profile?: OAuthGitHubProfile) => void

/**
 * oauth 0.10 `_executeRequest` 的真实回调形状：成功分支 `err` 为 null，`body` 是
 * `result`（初值 ''、逐 chunk 累加）得到的字符串。`@types/oauth` 的 `dataCallback`
 * 把这里与其它会返回 Buffer 的 API 共用一个签名，故这里显式声明、读取时再收窄。
 */
interface OAuthDataError {
  statusCode: number
  data?: unknown
}

const GITHUB_AUTHORIZATION_URL = 'https://github.com/login/oauth/authorize'
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token'
const GITHUB_USER_PROFILE_URL = 'https://api.github.com/user'
const GITHUB_USER_EMAIL_URL = 'https://api.github.com/user/emails'

class Strategy extends OAuth2Strategy {
  private readonly _userProfileURL = GITHUB_USER_PROFILE_URL
  private readonly _userEmailURL = GITHUB_USER_EMAIL_URL

  constructor(options: OAuthGitHubStrategyOptions, verify: VerifyFunctionWithRequest) {
    super(
      {
        ...options,
        authorizationURL: GITHUB_AUTHORIZATION_URL,
        tokenURL: GITHUB_TOKEN_URL,
      },
      verify,
    )

    this.name = 'github'
    // 不能删：GitHub 的 user / emails 接口只认 Authorization: Bearer；去掉后
    // oauth2 会把 access_token 拼进 query string，GitHub 直接 401。
    this._oauth2.useAuthorizationHeaderforGET(true)
  }

  override userProfile(accessToken: string, done: OAuthGitHubProfileCallback): void {
    this._oauth2.get(
      this._userProfileURL,
      accessToken,
      (err: OAuthDataError | null, body: string | Buffer | undefined) => {
        if (err) {
          return done(new InternalOAuthError('Failed to fetch user profile', err))
        }

        try {
          const profile = JSON.parse(body as string) as OAuthGitHubUserResponse

          this._oauth2.get(
            this._userEmailURL,
            accessToken,
            (emailErr: OAuthDataError | null, emailBody: string | Buffer | undefined) => {
              if (emailErr) {
                return done(null, Object.assign(profile, { provider: 'github' } as const))
              }

              const emailArr = JSON.parse(emailBody as string) as OAuthGitHubEmailItem[]

              if (emailArr.length === 0) {
                return done(null, Object.assign(profile, { provider: 'github' } as const))
              }

              const mainEmail = emailArr.find((item) => item.primary && item.verified)

              if (!mainEmail) {
                return done(null, Object.assign(profile, { provider: 'github' } as const))
              }

              return done(
                null,
                Object.assign(profile, {
                  provider: 'github',
                  email: mainEmail.email,
                } as const),
              )
            },
          )
        } catch {
          return done(new Error('Failed to parse user profile'))
        }
      },
    )
  }
}

export { Strategy }
