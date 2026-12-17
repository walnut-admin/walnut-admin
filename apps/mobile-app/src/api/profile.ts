import type { components } from '@walnut/api-types'
import type { MobileHttpClient } from '@/http/fetch-client'
import {
  WalnutAdminConstAppResponseCode as ResponseCode,
  SystemEndpointRoutes,
  USER_AGE_MAX,
  USER_AGE_MIN,
  USER_AVATAR_MAX_LENGTH,
  USER_DESCRIPTION_MAX_LENGTH,
  USER_NICKNAME_MAX_LENGTH,
} from '@walnut/contract'
import { FetchHttpError } from '@/http/fetch-client'

/**
 * 移动端自助个人资料（app / admin 双域会话共用）：`GET/PUT /system/user/me/profile`。
 *
 * 只读写展示字段（nickName / description / age / avatar）；`userName` 是登录标识，
 * 服务端 DTO 白名单会拒绝任何自助改名（40099）。响应 / 载荷直接消费生成物 DTO，
 * 客户端只做与 contract 常量同源的本地预校验（长度 / 年龄范围 / 头像 URL 形态）。
 */

export type MobileProfile = components['schemas']['SysUserDTOResponse']
export type MobileProfileUpdateRequest = components['schemas']['SysUserMeDTOUpdateProfileRequest']

export interface MobileProfileForm {
  nickName: string
  bio: string
  age: string
  avatar: string
}

export interface MobileProfileFieldErrors {
  nickName?: string
  bio?: string
  age?: string
  avatar?: string
}

export type BuildMobileProfileUpdateResult =
  | { ok: true; payload: MobileProfileUpdateRequest }
  | { ok: false; errors: MobileProfileFieldErrors }

/** 与服务端 `AVATAR_URL_RE` 同口径：http(s) URL 或站内相对路径（拒绝 `//` 协议相对 / javascript:）。 */
const AVATAR_URL_RE = /^(?:https?:\/\/\S+|\/(?!\/)\S*)$/i

function containsControlChar(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0
    return code <= 0x1f || code === 0x7f
  })
}

export function profileToForm(
  profile: Partial<MobileProfile> | null | undefined,
): MobileProfileForm {
  if (profile === null || profile === undefined || typeof profile !== 'object') {
    return { nickName: '', bio: '', age: '', avatar: '' }
  }

  return {
    nickName: typeof profile.nickName === 'string' ? profile.nickName : '',
    bio: typeof profile.description === 'string' ? profile.description : '',
    age: typeof profile.age === 'number' && Number.isFinite(profile.age) ? String(profile.age) : '',
    avatar: typeof profile.avatar === 'string' ? profile.avatar : '',
  }
}

export type ProfileAgeParseResult = { ok: true; age: number | null } | { ok: false }

/**
 * 年龄输入（文本框字符串）→ 服务端可接受的值：空串 = null（清空）；否则必须是
 * `USER_AGE_MIN..USER_AGE_MAX` 内的整数。非法输入不提交，由页面提示范围。
 */
export function parseProfileAgeInput(
  raw: string | number | null | undefined,
): ProfileAgeParseResult {
  if (raw === null || raw === undefined) return { ok: true, age: null }
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= USER_AGE_MIN && raw <= USER_AGE_MAX
      ? { ok: true, age: raw }
      : { ok: false }
  }

  const value = raw.trim()
  if (value === '') return { ok: true, age: null }
  if (!/^\d+$/.test(value)) return { ok: false }
  const age = Number(value)
  return Number.isInteger(age) && age >= USER_AGE_MIN && age <= USER_AGE_MAX
    ? { ok: true, age }
    : { ok: false }
}

/** 本地校验 + 构造更新载荷（只含白名单字段；空昵称 / 头像落 null，年龄空串落 null）。 */
export function validateMobileProfileForm(form: MobileProfileForm): BuildMobileProfileUpdateResult {
  const errors: MobileProfileFieldErrors = {}

  const nickName = form.nickName.trim()
  if (nickName.length > USER_NICKNAME_MAX_LENGTH) {
    errors.nickName = `昵称不能超过 ${USER_NICKNAME_MAX_LENGTH} 个字符`
  } else if (containsControlChar(nickName)) {
    errors.nickName = '昵称不能包含控制字符'
  }

  const bio = form.bio.trim()
  if (bio.length > USER_DESCRIPTION_MAX_LENGTH) {
    errors.bio = `个人简介不能超过 ${USER_DESCRIPTION_MAX_LENGTH} 个字符`
  } else if (containsControlChar(bio)) {
    errors.bio = '个人简介不能包含控制字符'
  }

  const avatar = form.avatar.trim()
  if (avatar.length > USER_AVATAR_MAX_LENGTH) {
    errors.avatar = `头像地址不能超过 ${USER_AVATAR_MAX_LENGTH} 个字符`
  } else if (containsControlChar(avatar)) {
    errors.avatar = '头像地址不能包含控制字符'
  } else if (avatar !== '' && !AVATAR_URL_RE.test(avatar)) {
    errors.avatar = '头像需为 http(s) 链接或站内相对路径'
  }

  const parsedAge = parseProfileAgeInput(form.age)
  if (!parsedAge.ok) {
    errors.age = `年龄需为 ${USER_AGE_MIN}-${USER_AGE_MAX} 的整数，可留空`
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    payload: {
      nickName: nickName === '' ? null : nickName,
      description: bio,
      avatar: avatar === '' ? null : avatar,
      age: parsedAge.ok ? parsedAge.age : null,
    },
  }
}

export type MobileProfileErrorCode =
  | 'VALIDATION'
  | 'RATE_LIMITED'
  | 'CLIENT_NOT_ALLOWED'
  | 'SESSION_ENDED'
  | 'UNAVAILABLE'
  | 'UNKNOWN'

export class MobileProfileError extends Error {
  readonly code: MobileProfileErrorCode
  /** 服务端业务码；本地错误为空。 */
  readonly httpCode?: number

  constructor(code: MobileProfileErrorCode, message: string, httpCode?: number) {
    super(message)
    this.name = 'MobileProfileError'
    this.code = code
    this.httpCode = httpCode
  }
}

const PROFILE_HTTP_ERROR_MAP: Readonly<Record<number, MobileProfileErrorCode>> = {
  [ResponseCode.BAD_REQUEST]: 'VALIDATION',
  [ResponseCode.BAD_REQUEST_DATA_ERROR]: 'VALIDATION',
  [ResponseCode.UNAUTHORIZED_CLIENT_NOT_ALLOWED]: 'CLIENT_NOT_ALLOWED',
  [ResponseCode.UNAUTHORIZED_REFRESH_TOKEN_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_SESSION_ABSOLUTE_EXPIRED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_RT_REUSE_DETECTED]: 'SESSION_ENDED',
  [ResponseCode.UNAUTHORIZED_CLIENT_MISMATCH]: 'SESSION_ENDED',
  [ResponseCode.TOO_MANY_REQUESTS]: 'RATE_LIMITED',
  [ResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED]: 'RATE_LIMITED',
  [ResponseCode.SERVICE_UNAVAILABLE]: 'UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN]: 'UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE_DEPENDENCY_DOWN]: 'UNAVAILABLE',
  [ResponseCode.SERVICE_UNAVAILABLE_MAINTENANCE]: 'UNAVAILABLE',
}

const PROFILE_ERROR_MESSAGES: Readonly<Record<MobileProfileErrorCode, string>> = {
  VALIDATION: '资料校验失败，请检查填写内容后重试',
  RATE_LIMITED: '操作过于频繁，请稍后重试',
  CLIENT_NOT_ALLOWED: '服务端暂未开放当前端的资料修改能力，请稍后再试',
  SESSION_ENDED: '当前登录会话已结束，请重新登录',
  UNAVAILABLE: '资料服务暂不可用，请稍后再试',
  UNKNOWN: '个人资料操作失败，请稍后再试',
}

export function toMobileProfileError(error: unknown): MobileProfileError {
  if (error instanceof MobileProfileError) return error

  if (error instanceof FetchHttpError) {
    const code = PROFILE_HTTP_ERROR_MAP[error.code] ?? 'UNKNOWN'
    return new MobileProfileError(code, error.message, error.code)
  }

  return new MobileProfileError('UNKNOWN', error instanceof Error ? error.message : String(error))
}

/** UI 文案：未登记的本地错误保留原始 message。 */
export function describeMobileProfileError(error: unknown): string {
  const profileError = toMobileProfileError(error)
  if (profileError.code === 'UNKNOWN' && profileError.message !== '') {
    return profileError.message
  }
  return PROFILE_ERROR_MESSAGES[profileError.code]
}

export interface ProfileApi {
  getProfile: () => Promise<MobileProfile>
  updateProfile: (payload: MobileProfileUpdateRequest) => Promise<MobileProfile>
}

export function createProfileApi(deps: {
  client: Pick<MobileHttpClient, 'get' | 'put'>
}): ProfileApi {
  return {
    async getProfile(): Promise<MobileProfile> {
      try {
        return await deps.client.get<MobileProfile>({
          url: SystemEndpointRoutes.USER_ME_PROFILE,
        })
      } catch (error) {
        throw toMobileProfileError(error)
      }
    },

    async updateProfile(payload: MobileProfileUpdateRequest): Promise<MobileProfile> {
      try {
        return await deps.client.put<MobileProfile>({
          url: SystemEndpointRoutes.USER_ME_PROFILE,
          data: payload,
        })
      } catch (error) {
        throw toMobileProfileError(error)
      }
    },
  }
}
