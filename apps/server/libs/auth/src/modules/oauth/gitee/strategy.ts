import type { StrategyOptionsWithRequest, VerifyFunctionWithRequest } from 'passport-oauth2'
import { Buffer } from 'node:buffer'
import OAuth2Strategy, { InternalOAuthError } from 'passport-oauth2'

/**
 * Gitee OAuth 2.0 strategy 的选项：形状取自 `@types/passport-oauth2` 的
 * `StrategyOptionsWithRequest`（本策略注册在需要 request 的 verify 回调上，
 * 所以固定 `passReqToCallback: true`）；authorizationURL / tokenURL 由本策略
 * 固定为 Gitee 的两个端点，不接受调用方覆盖。
 */
type OAuthGiteeStrategyOptions = Omit<StrategyOptionsWithRequest, 'authorizationURL' | 'tokenURL'>

/**
 * `GET https://gitee.com/api/v5/user` 响应里本策略消费的字段（Gitee OpenAPI v5
 * 的 User 对象）：`id` 是整数；`name` / `avatar_url` / `email` 按文档为字符串，
 * 但用户资料/可见性可能给出空值，兜底主邮箱走 `/emails`。
 */
interface OAuthGiteeUserResponse {
  id: number
  login: string
  name: string
  email: string
  avatar_url: string
}

/**
 * `GET https://gitee.com/api/v5/emails` 的数组元素（Gitee OpenAPI v5 的 Email
 * 对象）。`scope` 的四个取值沿用接口实际返回值（`commmited` 为其原样拼写）。
 */
interface OAuthGiteeEmailItem {
  email: string
  state: 'confirmed'
  scope: ('primary' | 'commmited' | 'secure' | 'notified')[]
}

/** 交给 passport 的 profile：Gitee 原始用户对象 + 归一化的 provider / email。 */
type OAuthGiteeProfile = OAuthGiteeUserResponse & { provider: 'gitee' }

/** `userProfile` 的完成回调；err 形状对齐 `passport-oauth2` 基类的 done 签名。 */
type OAuthGiteeProfileCallback = (err?: Error | null, profile?: OAuthGiteeProfile) => void

/**
 * oauth 0.10 `_executeRequest` 的真实回调形状：成功分支 `err` 为 null，`body` 是
 * `result`（初值 ''、逐 chunk 累加）得到的字符串。`@types/oauth` 的 `dataCallback`
 * 把这里与其它会返回 Buffer 的 API 共用一个签名，故这里显式声明、读取时再收窄。
 */
interface OAuthDataError {
  statusCode: number
  data?: unknown
}

const GITEE_AUTHORIZATION_URL = 'https://gitee.com/oauth/authorize'
const GITEE_TOKEN_URL = 'https://gitee.com/oauth/token'
const GITEE_USER_PROFILE_URL = 'https://gitee.com/api/v5/user'
const GITEE_USER_EMAIL_URL = 'https://gitee.com/api/v5/emails'

class Strategy extends OAuth2Strategy {
  private readonly _userProfileURL = GITEE_USER_PROFILE_URL
  private readonly _userEmailURL = GITEE_USER_EMAIL_URL

  constructor(options: OAuthGiteeStrategyOptions, verify: VerifyFunctionWithRequest) {
    super(
      {
        ...options,
        authorizationURL: GITEE_AUTHORIZATION_URL,
        tokenURL: GITEE_TOKEN_URL,
      },
      verify,
    )

    this.name = 'gitee'
  }

  override userProfile(accessToken: string, done: OAuthGiteeProfileCallback): void {
    this._oauth2.get(
      this._userProfileURL,
      accessToken,
      (err: OAuthDataError | null, body: string | Buffer | undefined) => {
        if (err) {
          return done(new InternalOAuthError('Failed to fetch user profile', err))
        }

        try {
          const profile = JSON.parse(body as string) as OAuthGiteeUserResponse

          this._oauth2.get(
            this._userEmailURL,
            accessToken,
            (emailErr: OAuthDataError | null, emailBody: string | Buffer | undefined) => {
              if (emailErr) {
                return done(null, Object.assign(profile, { provider: 'gitee' } as const))
              }

              const emailArr = JSON.parse(emailBody as string) as OAuthGiteeEmailItem[]

              if (emailArr.length === 0) {
                return done(null, Object.assign(profile, { provider: 'gitee' } as const))
              }

              const mainEmail = emailArr.find(
                (item) => item.scope.includes('primary') && item.state === 'confirmed',
              )

              if (!mainEmail) {
                return done(null, Object.assign(profile, { provider: 'gitee' } as const))
              }

              return done(
                null,
                Object.assign(profile, {
                  provider: 'gitee',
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
