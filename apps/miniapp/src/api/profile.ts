import { SystemEndpointRoutes, USER_AGE_MAX, USER_AGE_MIN } from '@walnut/contract'
import { httpClient } from '@/http/axios-client'

/**
 * 小程序个人资料（app realm 自助）：`GET/PUT /system/user/me/profile`。
 *
 * 只读写展示字段（nickName / description / age）；`userName` 是登录标识，服务端
 * DTO 白名单会拒绝任何自助改名（40099）。响应/载荷用本文件窄类型，避免依赖
 * 生成物刷新时机（`@walnut/api-types` 随后由 openapi 管线统一更新）。
 */
export interface MiniAppProfile {
  id?: string
  userName?: string | null
  nickName?: string | null
  description?: string | null
  age?: number | null
}

export interface MiniAppProfileUpdateRequest {
  nickName: string | null
  description: string
  age: number | null
}

export function getProfileAPI() {
  return httpClient.get<MiniAppProfile>({
    url: SystemEndpointRoutes.USER_ME_PROFILE,
  })
}

export function updateProfileAPI(data: MiniAppProfileUpdateRequest) {
  return httpClient.put<MiniAppProfile>({
    url: SystemEndpointRoutes.USER_ME_PROFILE,
    data,
  })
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

/**
 * 保存按钮可用性：必须已有一次成功加载（避免资料加载失败时用空白表单覆盖服务端数据），
 * 且用户确实改过表单（无变更不提交）。
 */
export function canSaveMiniAppProfile(input: {
  loaded: boolean
  dirty: boolean
  loading: boolean
  saving: boolean
}): boolean {
  return input.loaded && input.dirty && !input.loading && !input.saving
}

export function buildMiniAppProfileUpdate(form: {
  nickName: string
  bio: string
  age: string | number | null
}): { ok: true; payload: MiniAppProfileUpdateRequest } | { ok: false } {
  const parsedAge = parseProfileAgeInput(form.age)
  if (!parsedAge.ok) return { ok: false }

  const nickName = form.nickName.trim()
  return {
    ok: true,
    payload: {
      nickName: nickName === '' ? null : nickName,
      description: form.bio.trim(),
      age: parsedAge.age,
    },
  }
}
