import type { IWalnutAdminClientType, IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { IIdentityDataScopeInvalidator } from '../../identity.ports'
import { randomBytes } from 'node:crypto'
import { Inject, Injectable, Logger } from '@nestjs/common'
import {
  AppTechCacheAppSettingsService,
  AppTechCacheAuthzService,
  AppTechCachePermissionsService,
} from '@walnut-server/cache'
import { IWalnutAdminConstRoleMode, WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import { WalnutAdminExceptionDataNotFound } from '@walnut-server/exceptions/base/404'
import {
  WalnutAdminExceptionSignupBanned,
  WalnutAdminExceptionUserBannedToSignin,
} from '@walnut-server/exceptions/business/auth'
import { AppTokenService } from '@walnut-server/token'
import { getRealmByClientType } from '@walnut/contract'
import omit from 'lodash/omit.js'
import { WALNUT_ADMIN_IDENTITY_DATA_SCOPE_INVALIDATOR } from '../../identity.ports'
import { SysUserDeviceSharedService } from '../../user_device/shared/user_device.shared.service'
import { SysUserEntity } from '../entity/user.entity'
import { ISysUserPopulated, SysUserRepositoryService } from '../repo/user.repo.service'
import { assertNoSafeRoleAssignment } from '../role-assignment'

@Injectable()
export class SysUserSharedService {
  private readonly logger = new Logger(SysUserSharedService.name)

  constructor(
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    private readonly tokenService: AppTokenService,
    private readonly sysUserDeviceSharedService: SysUserDeviceSharedService,
    private readonly sysUserRepoService: SysUserRepositoryService,
    private readonly cachePermissionsService: AppTechCachePermissionsService,
    private readonly cacheAuthzService: AppTechCacheAuthzService,
    @Inject(WALNUT_ADMIN_IDENTITY_DATA_SCOPE_INVALIDATOR)
    private readonly dataScopeInvalidator: IIdentityDataScopeInvalidator,
  ) {}

  /**
   * @description update mfa status for user
   * Semantic wrapper around findUserByIdAndUpdate for MFA status updates
   */
  async updateMfaStatus(userId: string, mfaSetup: boolean, em?: EntityManager) {
    return this.sysUserRepoService.findUserByIdAndUpdate(userId, { mfaSetup }, em)
  }

  // sign up for non exist user
  async createForAuthUser(
    payload: Partial<SysUserEntity>,
    em?: EntityManager,
    realm?: IWalnutAdminRealm,
  ) {
    const functionalRole = await this.cacheAppSettingsService.getFunctionalRole()
    const effectiveRealm = realm ?? payload.realm ?? 'admin'

    // 订正脚本落地后 functionalRole.defaultRole 是 role 的 v5 uuid（phase3-plan §5
    // 残留窗口 2）—— PG 侧按 uuid 语义直用，不再有 ObjectId 包装。默认角色只挂在 admin realm。app realm 的默认角色/权限集是 的端侧
    // 登录范围（当前 app 自助注册会在 checkUserAndRoleStatus 处受控失败，而不是被塞进后台 visitor 角色轴）。
    const assignDefaultRole = effectiveRealm === 'admin'

    // defaultRole 来自设置，可能被脏数据写成 safe role。赋值点再拦一次，
    // repo.createUser 内部还有同判据的第二道防线。
    if (assignDefaultRole) {
      assertNoSafeRoleAssignment([functionalRole.defaultRole])
    }

    return this.sysUserRepoService.createUser(
      {
        ...omit(payload, ['roles_list']),
        realm: effectiveRealm,
        userName: payload.userName ?? `user_${randomBytes(4).toString('hex').slice(2, 8)}`,
        roles: assignDefaultRole ? [functionalRole.defaultRole] : [],
        currentRole: assignDefaultRole ? functionalRole.defaultRole : null,
        roleMode: WalnutAdminConstRoleMode.SWITCH,
      },
      em,
    )
  }

  /**
   * @description check user status, include role status, throw exception if banned
   */
  async checkUserAndRoleStatus(user: SysUserEntity & Partial<ISysUserPopulated>) {
    const { roles_list, status, currentRole, roleMode } = user

    // user banned to signin
    if (!status) {
      throw new WalnutAdminExceptionUserBannedToSignin()
    }

    // if no role is populated
    // this means all role bind to this user has been banned
    if (roles_list?.length === 0) {
      throw new WalnutAdminExceptionUserBannedToSignin()
    }

    // combine
    if (roleMode === WalnutAdminConstRoleMode.COMBINE) {
      // role combine mode
      // if no role has true status, also banned to sign in
      if (!roles_list?.some((i) => i.status)) {
        throw new WalnutAdminExceptionUserBannedToSignin()
      }
    }

    // switch
    if (roleMode === WalnutAdminConstRoleMode.SWITCH) {
      const currentRoleFromList = roles_list?.find((i) => i.id === currentRole)
      if (currentRoleFromList) {
        if (!currentRoleFromList.status) {
          throw new WalnutAdminExceptionUserBannedToSignin()
        }
      } else {
        this.logger.log('Cannot find current role in `roles_list` which should not happen')
        this.logger.log('This case should not happen, some logic is wrong, need to check')
      }
    }
  }

  /**
   * @description user change role 准入判据从 **effective** roleMode 改为用户行值 `role_mode`。effective 值只在 `app.functional.role` 显式配 LOCAL scope 时才跟随行值；零配置部署（GLOBAL/combinable）下它恒为 COMBINE，旧判据因此对所有用户恒 40000 ——
   * 前端角色切换入口也随之失效。switchRole 是「用户在自己的 junction 角色间切换」，与权限合并的计算口径无关：行值 switchable + 目标角色在 junction 内即允许
   * （`switchRoleMode` 只写行值，本判据下发即生效）。注意：AT payload 的 `roleMode`/`currentRoleName` 仍是登录时的行值快照；**guard 的 root/visitor 判定已统一经 AuthorizationProvider 取
   * `effectiveRoleMode`**，不要再新增按 AT 行值短路的守卫（否则 GLOBAL=COMBINE 下「junction 有 root、current=visitor」会出现口径分裂）。本方法的准入判据不受影响。
   */
  async switchRole(userId: string, roleId: string) {
    const user = await this.sysUserRepoService.findUserByUserId(userId)

    if (!user) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    if (user.roleMode === WalnutAdminConstRoleMode.COMBINE) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // roleId should be in `user.roles`
    if (
      !(await this.sysUserRepoService.populatedRolesList(userId)).map((i) => i.id).includes(roleId)
    ) {
      throw new WalnutAdminExceptionBadRequest()
    }

    // 授权版本必须在**写库之前** INCR。旧顺序先写 currentRole
    // 再 bump —— bump 失败时 DB 已切换、旧 AT 版本未失效（fail-open）。bump 失败即 5xx，
    // DB 未动；bump 成功但写入失败只是多拒一次旧 AT（fail-closed）。
    await this.cacheAuthzService.bumpVersion(userId)

    const updated = await this.sysUserRepoService.findUserByIdAndUpdate(userId, {
      currentRole: roleId,
    })

    // 数据权限一期：SWITCH 模式下 currentRole 直接决定描述符（缓存不带 deviceId），
    // 切换后必须失效，否则最长一个 AT TTL 内仍按旧角色过滤
    await this.cachePermissionsService.delPermissionsForUser(userId)
    await this.dataScopeInvalidator.invalidateForUser(userId)

    return updated
  }

  /**
   * @description user change role mode
   */
  async switchRoleMode(userId: string, roleMode: IWalnutAdminConstRoleMode) {
    const user = await this.sysUserRepoService.findUserByUserId(userId)

    if (!user) {
      throw new WalnutAdminExceptionDataNotFound()
    }

    // 先 bump 后写（理由同 switchRole：bump 失败不得留下“已写库但旧 AT 未失效”）
    await this.cacheAuthzService.bumpVersion(userId)

    const updated = await this.sysUserRepoService.findUserByIdAndUpdate(userId, { roleMode })

    // 数据权限一期：COMBINE/SWITCH 的解析口径随 roleMode 变化，缓存必须失效
    await this.cachePermissionsService.delPermissionsForUser(userId)
    await this.dataScopeInvalidator.invalidateForUser(userId)

    return updated
  }

  /**
   * @description get access token payload when user existed
   * `clientType` 由登录入口传入并写入 AT claims（`ct`）；未传时保持旧行为
   * （无 ct，刷新/策略按 admin-web 兼容）。
   */
  async getAccessTokenPayloadWhenUserExisted(
    payload: SysUserEntity,
    deviceId: string,
    em?: EntityManager,
    clientType?: IWalnutAdminClientType,
  ) {
    // av 必须在**角色组装之前**读取。旧顺序先读角色、后读 av，T1（读角色）~T2（读 av）之间发生的角色变更会签出「新 av + 旧 root 角色」。
    // 先读 av 后读角色：若期间发生 bump，AT 的旧 av 会在 generateAuthTokens 的复读
    // 比较中判为 40120（客户端重试），不会用旧角色冒充新版本。
    const av = await this.cacheAuthzService.getVersion(payload.id)

    // Step 1 - get user with role infos
    const user = await this.getUserWithPopulatedRoles(payload, em)

    // Step 2 - check user status
    await this.checkUserAndRoleStatus(user)

    // Step 2.5 - get user device trusted status
    const isTrusted = await this.sysUserDeviceSharedService.getUserDeviceTrusted(user.id, deviceId)

    // Step 3 - construct access token payload（av 由签发点复读比对后覆盖）
    const tokenPayload = await this.tokenService.getJwtAccessTokenPayload(user, {
      isTrusted,
      clientType,
    })

    return { ...tokenPayload, av }
  }

  /**
   * @description get access token payload after automatic sign up for non exist user
   * **app realm 的匿名注册受控拒绝**。app realm 的默认角色/权限轴是 的端侧登录范围，当前没有可授予的 app 角色（seed 只有 admin realm 的 visitor）。
   * 旧实现会给 app realm 新用户写零角色行并**照常签发 AT** —— 登录在后续 `checkUserAndRoleStatus` 才失败，留下一段「有会话、零角色」的半可用状态。
   * 这里在**建用户之前**拦下：realm 不是 admin 即 40108 Signup Banned，绝不签出零角色会话。等 定义 app 角色轴后，把本闸替换成「授予该角色」即可。
   */
  async getAccessTokenPayloadAfterAutomaticSignUpForNonExistUser(
    payload: Partial<SysUserEntity>,
    deviceId: string,
    em?: EntityManager,
    clientType?: IWalnutAdminClientType,
  ) {
    // Step 0 - realm 闸（purpose-built：不建零角色半可用会话）
    // 新用户 realm 跟随登录入口（clientType → realm）
    const realm: IWalnutAdminRealm =
      clientType !== undefined ? getRealmByClientType(clientType) : (payload.realm ?? 'admin')

    if (realm !== 'admin') {
      throw new WalnutAdminExceptionSignupBanned()
    }

    // Step 1 - sign up for the non exist user
    const user = await this.createForAuthUser(payload, em, realm)

    // 同 getAccessTokenPayloadWhenUserExisted —— av 先于角色组装读取
    const av = await this.cacheAuthzService.getVersion(user.id)

    // Step 2 - populate role infos
    const _user = await this.getUserWithPopulatedRoles(user, em)

    // Step 2.5 - get user device trusted status
    const isTrusted = await this.sysUserDeviceSharedService.getUserDeviceTrusted(_user.id, deviceId)

    // Step 3 - construct access token payload
    const tokenPayload = await this.tokenService.getJwtAccessTokenPayload(_user, {
      isTrusted,
      clientType,
    })

    return { ...tokenPayload, av }
  }

  /**
   * @description get user with populated role through condition
   * （供 refresh.shared 等跨模块消费方复用 —— Mongo 版为实体的 populate 方法）
   */
  async getUserWithPopulatedRoles<T extends SysUserEntity>(user: T, em?: EntityManager) {
    return this.sysUserRepoService.attachPopulatedRoles(user, em)
  }
}
