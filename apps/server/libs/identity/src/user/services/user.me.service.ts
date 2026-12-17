import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { IWalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import {
  SysUserGenderConst,
  USER_AGE_MAX,
  USER_AGE_MIN,
  USER_AVATAR_MAX_LENGTH,
  USER_DESCRIPTION_MAX_LENGTH,
  USER_NICKNAME_MAX_LENGTH,
} from '@walnut/contract'
import { SysUserMfaSharedService } from '../../user_mfa/shared/user_mfa.shared.service'
import { SysUserEntity } from '../entity/user.entity'
import { SysUserRepositoryService } from '../repo/user.repo.service'
import { SysUserSharedService } from '../shared/user.shared.service'

/**
 * 自助资料允许修改的字段白名单（BE-07 / AU-19 app 资料扩展）。
 * `userName` 不在其中：它是登录标识（OPAQUE `userIdentifier` / 用户名登录定位键）
 * 与授权输入（改名须由管理员更新并 bump av / 校验唯一性），不能由 `/me` 自助修改。
 * `age` 是 AU-19 解冻的展示字段：只做展示、不参与登录 / 账号查找 / 合并；范围由
 * 契约常量 `USER_AGE_MIN..USER_AGE_MAX` 收口（DB CHECK 仅 age > 0）。
 */
export type ISysUserMeEditableProfileField =
  | 'nickName'
  | 'avatar'
  | 'description'
  | 'gender'
  | 'age'

const SELF_PROFILE_EDITABLE_FIELDS: readonly ISysUserMeEditableProfileField[] = [
  'nickName',
  'avatar',
  'description',
  'gender',
  'age',
]

const SELF_PROFILE_EDITABLE_FIELD_SET = new Set<string>(SELF_PROFILE_EDITABLE_FIELDS)

/**
 * 可显式清空（null）的展示字段白名单 —— 与 `sys_user` 列可空性一致：
 * nickName / description / avatar / age 可空；gender 是 NOT NULL（DB 默认 9 UNDESCRIBED），
 * 传 null 必须受控拒绝 40000，不能落到 UPDATE 触发 NOT NULL 500。
 */
const SELF_PROFILE_NULLABLE_FIELD_SET = new Set<ISysUserMeEditableProfileField>([
  'nickName',
  'description',
  'avatar',
  'age',
])

/** 契约上限表（服务层兜底：直接调用绕过 DTO 时同样拒绝超长 / 越界值） */
const PROFILE_STRING_MAX_LENGTH: Partial<Record<ISysUserMeEditableProfileField, number>> = {
  nickName: USER_NICKNAME_MAX_LENGTH,
  description: USER_DESCRIPTION_MAX_LENGTH,
  avatar: USER_AVATAR_MAX_LENGTH,
}

function containsControlChar(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0
    return code <= 0x1f || code === 0x7f
  })
}

/** 头像只接受 http(s) URL 或站内相对路径（拒绝 javascript: / 协议相对 // 等注入面） */
const AVATAR_URL_RE = /^(?:https?:\/\/\S+|\/(?!\/)\S*)$/i

/** 自助资料更新 payload 的专用类型（只含允许字段，写入面不接触授权列） */
export type ISysUserMeEditableProfile = Partial<Pick<SysUserEntity, ISysUserMeEditableProfileField>>

@Injectable()
export class SysUserMeService {
  constructor(
    private readonly sysUserRepoService: SysUserRepositoryService,

    private readonly sysUserMfaSharedService: SysUserMfaSharedService,
    private readonly sysUserSharedService: SysUserSharedService,
  ) {}

  /**
   * @description get user profile
   */
  async getUserProfile(userId: string) {
    const user = await this.sysUserRepoService.findUserByUserId(userId)
    if (!user) {
      return null
    }

    return this.sysUserRepoService.attachPopulatedRoles(user)
  }

  async updateProfile(userId: string, payload: Partial<SysUserEntity>) {
    // BE-07：服务层同样白名单收口（DTO 之外的直接调用也不能改 userName / status /
    // roles / roleMode 等授权字段）。被拒字段一律 40000 并带可定位的字段名单，不落库。
    const record = payload as Record<string, unknown>
    const forbidden = Object.keys(record).filter(
      (key) => !SELF_PROFILE_EDITABLE_FIELD_SET.has(key) && record[key] !== undefined,
    )

    if (forbidden.length > 0) {
      throw new WalnutAdminExceptionBadRequest({
        errMsg: 'business.auth.profileFieldNotEditable',
        _devMsg: `profile field(s) not editable: ${forbidden.join(', ')}`,
      })
    }

    const update: ISysUserMeEditableProfile = {}
    for (const key of SELF_PROFILE_EDITABLE_FIELDS) {
      const value = record[key]
      if (value !== undefined) {
        this.assertEditableProfileFieldValue(key, value)
        update[key] = value as never
      }
    }

    return this.sysUserRepoService.findUserByIdAndUpdate(userId, update)
  }

  /**
   * 服务层值域兜底（与 DTO 校验同源，防绕过 DTO 的直接调用 / 内部调用写入极端值）。
   * 错误统一 40099 的受控请求数据错误，_devMsg 只带字段名 / 约束值，不回显用户输入。
   */
  private assertEditableProfileFieldValue(
    key: ISysUserMeEditableProfileField,
    value: unknown,
  ): void {
    if (value === null) {
      if (!SELF_PROFILE_NULLABLE_FIELD_SET.has(key)) {
        throw new WalnutAdminExceptionBadRequest({
          errMsg: 'business.auth.profileFieldCannotBeNull',
        })
      }
      // 清空语义：仅可空展示字段允许显式 null（nickName 清空后展示名回退 userName）
      return
    }

    const maxLength = PROFILE_STRING_MAX_LENGTH[key]
    if (maxLength !== undefined) {
      if (typeof value !== 'string') {
        throw new WalnutAdminExceptionRequestDataError(`profile ${key} must be a string or null`)
      }

      if (value.length > maxLength) {
        throw new WalnutAdminExceptionRequestDataError(
          `profile ${key} exceeds max length ${maxLength}`,
        )
      }

      if (containsControlChar(value)) {
        throw new WalnutAdminExceptionRequestDataError(`profile ${key} contains control characters`)
      }

      if (key === 'avatar' && value.trim() !== '' && !AVATAR_URL_RE.test(value.trim())) {
        throw new WalnutAdminExceptionRequestDataError(
          'profile avatar must be an http(s) URL or a site-relative path',
        )
      }

      return
    }

    if (key === 'age') {
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        throw new WalnutAdminExceptionRequestDataError('profile age must be an integer or null')
      }

      if (value < USER_AGE_MIN || value > USER_AGE_MAX) {
        throw new WalnutAdminExceptionRequestDataError(
          `profile age must be within ${USER_AGE_MIN}..${USER_AGE_MAX}`,
        )
      }

      return
    }

    if (key === 'gender') {
      if (
        typeof value !== 'number' ||
        !Object.values(SysUserGenderConst).includes(value as never)
      ) {
        throw new WalnutAdminExceptionRequestDataError('profile gender must be a valid enum value')
      }
    }
  }

  // 签名适配：mfa 侧迁 PG —— 事务句柄改 em，本方法只透传
  async getMfaStatus(userId: string, em?: EntityManager) {
    return this.sysUserMfaSharedService.getUserMfaTotalStatus(userId, em)
  }

  /**
   * @description switch role
   */
  async switchRole(userId: string, roleId: string) {
    return this.sysUserSharedService.switchRole(userId, roleId)
  }

  /**
   * @description switch role mode
   */
  async switchRoleMode(userId: string, roleMode: IWalnutAdminConstRoleMode) {
    return this.sysUserSharedService.switchRoleMode(userId, roleMode)
  }
}
