import type { EntityManager } from 'typeorm'
import { Injectable } from '@nestjs/common'
import { IWalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { SysUserMfaSharedService } from '../../user_mfa/shared/user_mfa.shared.service'
import { SysUserEntity } from '../entity/user.entity'
import { SysUserRepositoryService } from '../repo/user.repo.service'
import { SysUserSharedService } from '../shared/user.shared.service'

/**
 * 自助资料允许修改的字段白名单（BE-07）。
 * `userName` 不在其中：它是登录标识（OPAQUE `userIdentifier` / 用户名登录定位键）
 * 与授权输入（改名须由管理员更新并 bump av / 校验唯一性），不能由 `/me` 自助修改。
 */
export type ISysUserMeEditableProfileField = 'nickName' | 'avatar' | 'description' | 'gender'

const SELF_PROFILE_EDITABLE_FIELDS: readonly ISysUserMeEditableProfileField[] = [
  'nickName',
  'avatar',
  'description',
  'gender',
]

const SELF_PROFILE_EDITABLE_FIELD_SET = new Set<string>(SELF_PROFILE_EDITABLE_FIELDS)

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
        update[key] = value as never
      }
    }

    return this.sysUserRepoService.findUserByIdAndUpdate(userId, update)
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
