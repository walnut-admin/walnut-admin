import type { SystemUserProfileUpdateRequest } from '@/api/system/user_me'

/** 本页提交的 profile 载荷（age 为 AU-19 新增展示字段；生成类型更新前先本地扩展） */
export type SelfServiceProfileUpdatePayload = SystemUserProfileUpdateRequest & {
  age?: number | null
}

export interface SelfServiceProfileForm {
  nickName: string
  bio: string
  age: number | null
}

export interface SelfServiceProfileLike {
  nickName?: string | null
  description?: string | null
  age?: number | null
}

export function createSelfServiceProfileForm(
  profile: SelfServiceProfileLike | null | undefined,
): SelfServiceProfileForm {
  return {
    nickName: typeof profile?.nickName === 'string' ? profile.nickName : '',
    bio: typeof profile?.description === 'string' ? profile.description : '',
    age: typeof profile?.age === 'number' && Number.isFinite(profile.age) ? profile.age : null,
  }
}

/**
 * 只提交白名单字段（nickName 必填 string|null；bio 空串保留；age null 表示清空）。
 * 布尔 / 授权字段（status / roleMode / userName 等）不触碰。
 */
export function buildProfileUpdatePayload(
  form: SelfServiceProfileForm,
): SelfServiceProfileUpdatePayload {
  const nickName = form.nickName.trim()
  return {
    nickName: nickName === '' ? null : nickName,
    description: form.bio.trim(),
    age: form.age,
  }
}

export interface SelfServiceTotpStatusLike {
  status?: boolean
  verified?: boolean
}

export interface SelfServiceTotpStatusControl {
  /** 已绑定 TOTP 且当前账号可写（visitor 只读不展示） */
  canToggle: boolean
  /** 当前是否启用 */
  isEnabled: boolean
  /** 点击后要提交的目标状态 */
  nextStatus: boolean
}

/**
 * TOTP 启停控件的纯决策：只绑定成功（verified）的本人因子可切换；只读访客不可切换。
 * 后端对 app realm 走本人自助（服务层仍要求既有因子证明），admin realm 走管理面权限点。
 */
export function resolveSelfServiceTotpStatusControl(
  status: SelfServiceTotpStatusLike | null | undefined,
  readOnly: boolean,
): SelfServiceTotpStatusControl {
  const isEnabled = status?.status === true
  const canToggle = !readOnly && status?.verified === true
  return { canToggle, isEnabled, nextStatus: !isEnabled }
}
