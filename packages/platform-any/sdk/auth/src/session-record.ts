import type { IWalnutAdminAccessTokenPayload } from '@walnut/contract'
import type {
  AuthResponsePayload,
  AuthSessionRecord,
  AuthSessionView,
  SessionCommitMode,
} from './types'
import { AuthSessionError } from './types'

const UNSAFE_CREDENTIAL_CHARS = /[\r\n\0]/

/** 与各端 storage 防线同口径：凭据 / 展示用字符串上限（不含任何密钥材料）。 */
const MAX_ACCESS_TOKEN_LENGTH = 64 * 1024
const MAX_REFRESH_TOKEN_LENGTH = 4 * 1024
const MAX_SESSION_KEY_LENGTH = 4 * 1024
const MAX_USER_NAME_LENGTH = 512

/** 凭据字符串防线：长度上限 + 不允许 CR / LF / NUL（防 header 注入）。 */
export function isSafeCredentialString(value: string, maxLength: number): boolean {
  return value.length <= maxLength && !UNSAFE_CREDENTIAL_CHARS.test(value)
}

function assertSafeCredential(label: string, value: string, maxLength: number): void {
  if (value !== '' && !isSafeCredentialString(value, maxLength)) {
    throw new AuthSessionError(
      'INVALID_TOKEN_PAYLOAD',
      `${label} is not a safe credential string (length limit or CR/LF/NUL)`,
    )
  }
}

/**
 * 解出 JWT payload：只做 base64url 解码，不验签（验签在服务端）。
 * 中文 / 非法 base64 / 缺字段一律返回 null，绝不抛。
 * `atob` / `TextDecoder` 按可选全局读取（不依赖 DOM lib / Node 全局类型）。
 */
export function decodeJwtPayload(token: string): IWalnutAdminAccessTokenPayload | null {
  const segments = token.split('.')
  if (segments.length < 2) return null

  const payloadSegment = segments[1]
  if (!payloadSegment) return null

  const base64 = payloadSegment.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')

  try {
    const runtime = globalThis as {
      atob?: (data: string) => string
      TextDecoder?: new () => { decode: (input: Uint8Array) => string }
    }
    if (!runtime.atob || !runtime.TextDecoder) return null

    const binary = runtime.atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }

    const json = new runtime.TextDecoder().decode(bytes)
    const parsed: unknown = JSON.parse(json)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null

    return parsed as IWalnutAdminAccessTokenPayload
  } catch {
    return null
  }
}

/**
 * AT 是否仍在本地可用窗口内（默认预留 60s，避免请求在途跨过 exp）。
 * 解不出 exp 时交给服务端判断（40101 会触发刷新），本地不擅自清态。
 */
export function isAccessTokenUsable(token: string, skewMs = 60_000, now = Date.now()): boolean {
  const payload = decodeJwtPayload(token)
  if (payload === null || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    return true
  }
  return payload.exp * 1000 > now + skewMs
}

/** 本地已存 AT 的载体一致性（启动恢复时先判，避免拿着串端 AT 继续请求）。 */
export function isSessionRecordForClientType(
  record: Pick<AuthSessionRecord, 'accessToken'>,
  clientType: string,
  allowedClientTypes: readonly string[] = [],
): boolean {
  const decoded = decodeJwtPayload(record.accessToken)
  if (decoded === null) {
    // 解不出 payload 时交给服务端：40101/40121 会触发刷新或清态。
    return true
  }
  return (
    decoded.ct === undefined || decoded.ct === clientType || allowedClientTypes.includes(decoded.ct)
  )
}

export interface MergeAuthSessionOptions {
  /** 本端 clientType（payload.clientType 与 AT `ct` 都必须与之一致）。 */
  clientType: string
  /**
   * 额外允许的 clientType（如 admin 的 web 产物同时跑在桌面壳：AT 的 `ct` 为 `admin-desktop`）。
   * 默认只接受 `clientType`；防串端校验不放松其它端。
   */
  allowedClientTypes?: readonly string[]
  /** 缺省 `refresh`；`login` 不继承旧 RT / sessionKey / userName。 */
  mode?: SessionCommitMode
  requireRefreshToken?: boolean
  requireSessionKey?: boolean
  /** 响应缺 sessionKey 时的兜底（如小程序登录握手值）；优先于当前会话值。 */
  fallbackSessionKey?: string
  /** 显式 userName（小程序传页面解析出的名字）；优先于 AT claim。 */
  userName?: string
  /** userName 兜底（当前会话也没有时）。 */
  fallbackUserName?: string
}

function nonEmpty(value: string | undefined): value is string {
  return typeof value === 'string' && value.length > 0
}

function acceptsClientType(options: MergeAuthSessionOptions, clientType: string): boolean {
  return (
    clientType === options.clientType || options.allowedClientTypes?.includes(clientType) === true
  )
}

/**
 * 纯函数：校验登录 / 刷新 / 轮换响应并合并出下一条会话记录（不写存储、不发事件）。
 * `login` 不继承旧值；`refresh` / `rotate` 缺 RT / sessionKey 时回落旧值；
 * 校验失败抛 `AuthSessionError`（CLIENT_MISMATCH / INVALID_TOKEN_PAYLOAD / MISSING_REFRESH_TOKEN）。
 */
export function mergeAuthSessionRecord(
  current: AuthSessionRecord | null,
  payload: AuthResponsePayload,
  options: MergeAuthSessionOptions,
): AuthSessionRecord {
  const mode: SessionCommitMode = options.mode ?? 'refresh'
  const base = mode === 'login' ? null : current

  const accessToken = typeof payload.accessToken === 'string' ? payload.accessToken : ''
  if (accessToken === '') {
    throw new AuthSessionError(
      'INVALID_TOKEN_PAYLOAD',
      'login/refresh response is missing accessToken',
    )
  }
  assertSafeCredential('accessToken', accessToken, MAX_ACCESS_TOKEN_LENGTH)

  if (payload.clientType !== undefined && !acceptsClientType(options, payload.clientType)) {
    throw new AuthSessionError(
      'CLIENT_MISMATCH',
      `${options.clientType} client received a ${payload.clientType} token payload`,
    )
  }

  const decoded = decodeJwtPayload(accessToken)
  if (decoded !== null && decoded.ct !== undefined && !acceptsClientType(options, decoded.ct)) {
    throw new AuthSessionError(
      'CLIENT_MISMATCH',
      `${options.clientType} client received an AT for ${decoded.ct}`,
    )
  }

  // `requireRefreshToken` 的含义是「本次响应必须回传新 RT」（native 轮换 / MFA rotate）；
  // 不能只看合并后的值 —— 否则 refresh/rotate 模式回落到旧 RT 会掩盖「服务端没回新 RT」。
  if (options.requireRefreshToken === true && !nonEmpty(payload.refreshToken)) {
    throw new AuthSessionError(
      'MISSING_REFRESH_TOKEN',
      `${mode === 'login' ? 'login' : 'refresh'} response is missing refreshToken (non-browser clients must persist it)`,
    )
  }

  const refreshToken = nonEmpty(payload.refreshToken)
    ? payload.refreshToken
    : (base?.refreshToken ?? '')
  assertSafeCredential('refreshToken', refreshToken, MAX_REFRESH_TOKEN_LENGTH)

  const sessionKey = nonEmpty(payload.sessionKey)
    ? payload.sessionKey
    : nonEmpty(options.fallbackSessionKey)
      ? options.fallbackSessionKey
      : (base?.sessionKey ?? '')
  assertSafeCredential('sessionKey', sessionKey, MAX_SESSION_KEY_LENGTH)

  if (options.requireSessionKey === true && sessionKey === '') {
    throw new AuthSessionError('INVALID_TOKEN_PAYLOAD', 'login response is missing sessionKey')
  }

  const userName = nonEmpty(options.userName)
    ? options.userName
    : (decoded?.userName ?? base?.userName ?? options.fallbackUserName ?? '')
  assertSafeCredential('userName', userName, MAX_USER_NAME_LENGTH)

  return { accessToken, refreshToken, sessionKey, userName }
}

/** 由 AT claim + 会话记录构造无密展示视图（snapshot 用）。 */
export function buildAuthSessionView(
  record: AuthSessionRecord,
  expectedClientType: string,
): AuthSessionView {
  const decoded = decodeJwtPayload(record.accessToken)
  const realm = decoded?.realm
  return {
    userName: record.userName,
    userId: typeof decoded?.userId === 'string' ? decoded.userId : null,
    realm: realm === 'admin' || realm === 'app' ? realm : null,
    clientType: (decoded?.ct ?? expectedClientType) as AuthSessionView['clientType'],
    sid: typeof decoded?.sid === 'string' && decoded.sid !== '' ? decoded.sid : null,
    mfaVerified: decoded?.mfaVerified === true,
    accessTokenExpiresAt:
      typeof decoded?.exp === 'number' && Number.isFinite(decoded.exp) ? decoded.exp * 1000 : null,
  }
}
