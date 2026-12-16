import type { SystemUserProfileUpdateRequest } from '@/api/system/user_me'

export interface SelfServiceProfileForm {
  nickName: string
  bio: string
}

export interface SelfServiceProfileLike {
  nickName?: string | null
  description?: string | null
}

export function createSelfServiceProfileForm(
  profile: SelfServiceProfileLike | null | undefined,
): SelfServiceProfileForm {
  return {
    nickName: typeof profile?.nickName === 'string' ? profile.nickName : '',
    bio: typeof profile?.description === 'string' ? profile.description : '',
  }
}

/** 只提交白名单字段（nickName 必填 string|null，布尔/其余字段不触碰） */
export function buildProfileUpdatePayload(
  form: SelfServiceProfileForm,
): SystemUserProfileUpdateRequest {
  const nickName = form.nickName.trim()
  return {
    nickName: nickName === '' ? null : nickName,
    description: form.bio.trim(),
  }
}
