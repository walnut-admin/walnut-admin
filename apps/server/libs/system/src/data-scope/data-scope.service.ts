import type { IWalnutAdminDataScopeDescriptor } from '@walnut-server/db'
import type { IIdentityDataScopeInvalidator } from '@walnut-server/identity'
import type { EntityManager } from 'typeorm'
import type {
  IWalnutAdminDataScopeResolveInput,
  IWalnutAdminDataScopeRoleSnapshot,
} from './data-scope.resolver'
import { Injectable, Logger } from '@nestjs/common'
import { AppTechCacheAppSettingsService, AppTechCacheService } from '@walnut-server/cache'
import {
  WalnutAdminConstAppCacheKeys,
  WalnutAdminConstAppCacheType,
  WalnutAdminConstAppSettingKeys,
} from '@walnut-server/const/app/cache'
import {
  WalnutAdminConstDataScope,
  WalnutAdminConstDataScopeMode,
} from '@walnut-server/const/app/dataScope'
import { WalnutAdminConstRoleMode, WalnutAdminConstSafeUserId } from '@walnut-server/const/role'
import { WalnutAdminExceptionNoAccessPermission } from '@walnut-server/exceptions/business/auth'
import { SysUserRepositoryService } from '@walnut-server/identity'
import { SharedScopeResolverService } from '@walnut-server/scope-resolver'
import { AppTokenService } from '@walnut-server/token'
import { isWalnutAdminRootActor, Role } from '@walnut/contract'
import { SysDeptBasicRepository } from '../dept/dept.basic.repository'
import { SysRoleRepoService } from '../role/repo/role.repo.service'
import { resolveWalnutDataScopeDescriptor } from './data-scope.resolver'
import { resolveWalnutEffectiveRoles } from './effective-roles'

/**
 * `app.functional.role` 是 effective roleMode 的来源（GLOBAL 取 globalValue / LOCAL 取
 * user.roleMode）。写设置时用本判定决定是否 bump 数据权限 epoch；create/update 与
 * `updateAppSettingByKey` 两条写通道共用，避免只按「新 key」判定漏掉改名离开的场景。
 */
export function isWalnutDataScopeSettingKey(settingKey: string | null | undefined): boolean {
  return settingKey === WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE
}

/** UUID 归一口径同 user.crud / role.service（去连字符 + 小写） */
function normalizeUuid(value: string): string {
  return value.replaceAll('-', '').toLowerCase()
}

const SAFE_USER_UUID_SET = new Set(WalnutAdminConstSafeUserId.map(normalizeUuid))

/**
 * 数据权限解析服务（apps/docs/src/zh-CN/content/plans/data-scope-design.md §4 设计要点 1 / 6；
 * 部门维度见 apps/docs/src/zh-CN/content/plans/data-scope-phase2-3-plan.md §1.1）。职责：
 * 1. **解析**：按用户 junction 角色的实时值（user.role_mode / current_role_id / user.dept_id + sys_user_role + sys_role.data_scope + sys_role_dept）产出描述符 ——不信任 AT payload 的角色快照（同一个教训：角色移除后旧 AT 仍在有效期内）；部门子树（DEPT_AND_CHILD / DEPT_OR_SELF）在需要时经递归 CTE 预解析；2. **缓存**：`AUTH:DATA_SCOPE:<epoch>:<userId>`（不带 deviceId —— 角色不随设备变；epoch 是全局世代，见 `bumpEpoch`），TTL 与访问令牌同寿命（与 AUTH:PERMISSIONS 同口径）；`AUTH:DATA_SCOPE:dept:<userId>`（账号部门，RLS WITH CHECK 用）不参与世代。3. **失效**：写入口清单见下。
 * 失效点清单（改这些写路径时必须同步调本服务的 invalidate*）：
 * 角色 dataScope / status 修改 → `invalidateForRole(roleId)`（role.service.update）；
 * 世代语义（重要）：上面的 `invalidate*` 删的都是**当前 epoch** 的键；`bumpEpoch()` 之后旧世代的键不再被读取，交给 TTL 自然回收（不做 SCAN 全量删除 —— 扫描成本与原子性都差）。因此失效点清单同时包含「精确失效」与「全局世代」两类通道。
 * 二期语义演进（重要）：CUSTOM 从「角色成员 userIds 快照」改为「部门清单」后，**角色成员变化不再影响同角色其他成员**（清单与成员无关）；原先为此设计的 `invalidateForUserRoleChanges` / `invalidateForRecoveredUser` 已删除。
 * 角色删除端点当前不存在（role controller 只有 create/read/update/list）；未来新增删除通道时必须先按 roleId 反查成员再 `invalidateForUsers`，否则被删角色的描述符会驻留到 TTL 到期。
 */
@Injectable()
/**
 * implements 是端口绑定的编译期守护 —— libs/identity 的 user 写路径
 * （role 整组替换 / deptId 变更 / 删除 / 切角色）只认
 * WALNUT_ADMIN_IDENTITY_DATA_SCOPE_INVALIDATOR 端口的 invalidateForUser。
 */
export class DataScopeService implements IIdentityDataScopeInvalidator {
  private readonly logger = new Logger(DataScopeService.name)

  constructor(
    private readonly cacheService: AppTechCacheService,
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    private readonly scopeResolverService: SharedScopeResolverService,
    private readonly tokenService: AppTokenService,
    private readonly userRepoService: SysUserRepositoryService,
    private readonly roleRepoService: SysRoleRepoService,
    private readonly deptBasicRepo: SysDeptBasicRepository,
  ) {}

  /**
   * 全局缓存世代（/ L2）。键落在 `WALNUT_CACHE_` 命名空间**之外**：
   * 它必须是裸整数（INCR 语义），且不能被监控台的 clear / 按 key 删除重置为 0 ——
   * 否则尚未过期的旧 epoch 描述符会复活。读路径 GET 不到按 0（不写）。
   */
  private getEpochCacheKey(): string {
    return `${WalnutAdminConstAppCacheKeys.AUTH_DATA_SCOPE}:EPOCH`
  }

  /**
   * 读全局世代；Redis 异常返回 null。null 表示**跳过描述符缓存**（调用方直接重算，
   * 不读也不写）—— 不能回落 0：epoch 0 的旧键可能仍在 TTL 内，回落会把旧世代描述符
   * 当成当前值。
   */
  private async tryGetEpoch(): Promise<number | null> {
    try {
      const raw = await this.cacheService.redis.get(this.getEpochCacheKey())
      const epoch = raw === null ? 0 : Number.parseInt(raw, 10)
      return Number.isFinite(epoch) && epoch >= 0 ? epoch : 0
    } catch (error) {
      this.logger.warn(
        'read data scope epoch failed, bypassing descriptor cache for this resolution',
        error,
      )
      return null
    }
  }

  private buildCacheKey(epoch: number, userId: string): string {
    return `${WalnutAdminConstAppCacheKeys.AUTH_DATA_SCOPE}:${epoch}:${userId}`
  }

  /**
   * 全局失效入口：epoch + 1（INCR，O(1) 且天然并发安全）。
   * 旧世代的描述符键自然孤儿化，由 TTL 回收 —— 不做 SCAN 全量删除。
   * 失败只 warn 不向上抛：失效动作失败不应让设置写返回 500；代价是旧描述符残留最长一个 AT TTL（下一次 bump 会一并孤儿化）。
   * **单实例边界**：本方案依赖进程内 APP:SETTING memo 在写时同步清理（见 `appSettings.cache.ts` 的一致性说明）—— 多实例部署下其他实例的 memo 不会随 epoch bump 失效，扩多实例前需另行评估（与同一前置条件）。
   */
  async bumpEpoch(): Promise<void> {
    try {
      await this.cacheService.redis.incr(this.getEpochCacheKey())
    } catch (error) {
      this.logger.warn(
        'bump data scope epoch failed; stale descriptors may persist until TTL',
        error,
      )
    }
  }

  /** 账号自己的部门（仅 RLS 的 sys_user / sys_employee WITH CHECK 使用） */
  private getUserDeptCacheKey(userId: string): string {
    return `${WalnutAdminConstAppCacheKeys.AUTH_DATA_SCOPE}:dept:${userId}`
  }

  /**
   * 解析当前用户账号的部门（`sys_user.dept_id`），缓存口径与描述符一致。
   * 为什么单独一条腿：描述符是「可见明细」（SELF 不携带 deptIds），而 RLS 的 sys_user / sys_employee WITH CHECK 需要知道「本人当前部门」才能区分「自助更新但没改部门」与「把 dept_id 改到天花板外」。空值缓存成空串（区分「无部门」与缓存 miss）。
   */
  async resolveUserDeptId(userId: string, em?: EntityManager): Promise<string | null> {
    const cached = await this.cacheService.get<string>(this.getUserDeptCacheKey(userId))

    if (cached !== null && cached !== undefined) {
      return cached === '' ? null : cached
    }

    const user = await this.userRepoService.findUserByUserId(userId, em)
    const deptId = user?.deptId ?? null

    try {
      await this.cacheService.set(this.getUserDeptCacheKey(userId), deptId ?? '', {
        ttl: this.tokenService.getAccessTokenExpireSeconds(),
        t: WalnutAdminConstAppCacheType.AUTH,
      })
    } catch (error) {
      this.logger.warn(`write data scope user dept cache failed for user ${userId}`, error)
    }

    return deptId
  }

  /**
   * 解析某用户的数据权限描述符（缓存优先）。
   *
   * 无用户 / 无启用角色 → 默认拒绝（CUSTOM 空集）。缓存正负结果都写
   * （避免无角色用户每请求都打库）。
   */
  async resolveForUser(
    userId: string,
    em?: EntityManager,
  ): Promise<IWalnutAdminDataScopeDescriptor> {
    const epoch = await this.tryGetEpoch()

    // epoch 不可读 → 跳过描述符缓存（不读不写）：宁可每次重算，也不把可能过期的
    // 旧世代键当成当前值。
    if (epoch === null) {
      return this.computeForUser(userId, em)
    }

    const cacheKey = this.buildCacheKey(epoch, userId)
    const cached = await this.cacheService.get<IWalnutAdminDataScopeDescriptor>(cacheKey)

    if (cached !== null && cached !== undefined) {
      return cached
    }

    const descriptor = await this.computeForUser(userId, em)

    try {
      await this.cacheService.set(cacheKey, descriptor, {
        ttl: this.tokenService.getAccessTokenExpireSeconds(),
        t: WalnutAdminConstAppCacheType.AUTH,
      })
    } catch (error) {
      // 缓存失败不影响本次判定；下一次请求重算（Redis 故障时数据权限仍然正确）
      this.logger.warn(`write data scope cache failed for user ${userId}`, error)
    }

    return descriptor
  }

  /** 绕过缓存重算（测试/失效后立即重算用） */
  async computeForUser(
    userId: string,
    em?: EntityManager,
  ): Promise<IWalnutAdminDataScopeDescriptor> {
    const user = await this.userRepoService.findUserByUserId(userId, em)

    if (user === null || user === undefined) {
      return { mode: WalnutAdminConstDataScopeMode.CUSTOM, deptIds: [] }
    }

    const boundRoleIds = await this.roleRepoService.findRoleIdsByUserId(userId, em)
    const boundRoles =
      boundRoleIds.length > 0 ? await this.roleRepoService.findByIds(boundRoleIds, em) : []

    // 数据权限只认用户所在账号域的角色 —— 跨 realm 的历史绑定（例如 app 角色误挂到 admin 用户）不能把 root / 全量部门语义带进来。
    // orderedRoleIds 同步收窄：resolver 的 SWITCH 判定按「绑定序首个有效角色」回退，
    // 把域外角色留在序列里会让 currentRole 指向一个不在 roleSnapshots 里的 id。
    const userRealm = user.realm ?? 'admin'
    const roles = boundRoles.filter((role) => (role.realm ?? 'admin') === userRealm)
    const orderedRoleIds = roles.map((role) => role.id)

    const roleSnapshots: IWalnutAdminDataScopeRoleSnapshot[] = roles.map((role) => ({
      id: role.id,
      roleName: role.roleName,
      status: role.status,
      dataScope: role.dataScope,
    }))

    const functionalRole = await this.cacheAppSettingsService.getFunctionalRole()
    const effectiveRoleMode = this.scopeResolverService.resolve(functionalRole, {
      roleMode: user.roleMode,
    })

    // root 恒 ALL：无需再查 CUSTOM 部门清单 / 部门子树
    const hasRoot = roleSnapshots.some((role) => role.status && role.roleName === Role.ROOT)

    const activeDeptRoles = roleSnapshots.filter(
      (role) => role.status && role.roleName !== Role.ROOT && role.roleName !== Role.VISITOR,
    )

    const userDeptId = user.deptId ?? null

    // 子树只在 DEPT_AND_CHILD / DEPT_OR_SELF 出现且用户有部门时查询（一次 CTE 覆盖全部角色）
    const needsSubtree =
      userDeptId !== null &&
      !hasRoot &&
      activeDeptRoles.some(
        (role) =>
          role.dataScope === WalnutAdminConstDataScope.DEPT_AND_CHILD ||
          role.dataScope === WalnutAdminConstDataScope.DEPT_OR_SELF,
      )

    const userDeptSubtreeIds = needsSubtree
      ? await this.deptBasicRepo.findDeptIdsInSubtree(userDeptId, em)
      : []

    const customDeptIds: Record<string, string[]> = {}
    if (!hasRoot) {
      for (const role of activeDeptRoles) {
        if (role.dataScope === WalnutAdminConstDataScope.CUSTOM) {
          customDeptIds[role.id] = await this.roleRepoService.findDeptIdsByRoleId(role.id, em)
        }
      }
    }

    const input: IWalnutAdminDataScopeResolveInput = {
      userId,
      userDeptId,
      userDeptSubtreeIds,
      roleMode: effectiveRoleMode,
      currentRoleId: user.currentRole,
      orderedRoleIds,
      roles: roleSnapshots,
      customDeptIds,
    }

    return resolveWalnutDataScopeDescriptor(input)
  }

  /**
   * 管理端「按 id 操作用户」的部门天花板校验：ALL 放行、SELF 仅本人、部门系按目标 deptId
   * 是否在描述符部门集内（DEPT_OR_SELF 额外放行本人）。先执行高角色目标保护 —— ALL 数据权限
   * 不是 root 目标的放行条件。actor === target 的自操作在目标保护前放行；safe role 的授予/替换
   * 仍由 user/role 写路径拦截。只判定不写库。
   */
  async assertUserInScope(
    actorUserId: string,
    targetUserId: string,
    em?: EntityManager,
  ): Promise<void> {
    if (actorUserId === targetUserId) {
      return
    }

    await this.assertTargetUserProtected(actorUserId, targetUserId, em)

    const descriptor = await this.resolveForUser(actorUserId, em)

    if (descriptor.mode === WalnutAdminConstDataScopeMode.ALL) {
      return
    }

    if (descriptor.mode === WalnutAdminConstDataScopeMode.SELF) {
      throw new WalnutAdminExceptionNoAccessPermission()
    }

    const target = await this.userRepoService.findUserByUserId(targetUserId, em)
    if (target === null || target === undefined) {
      throw new WalnutAdminExceptionNoAccessPermission()
    }

    if (
      descriptor.mode === WalnutAdminConstDataScopeMode.DEPT_OR_SELF &&
      target.id === actorUserId
    ) {
      return
    }

    const targetDeptId = target.deptId ?? null
    const deptIds = descriptor.deptIds ?? []

    if (targetDeptId === null || !deptIds.includes(targetDeptId)) {
      throw new WalnutAdminExceptionNoAccessPermission()
    }
  }

  /**
   * 非本人操作 root/developer/safe user 目标时，仅当前 realm 内启用 root 角色的操作者可通过；
   * 目标保护看绑定角色（realm + status=true，不看 effectiveRoleMode/currentRole），
   * 操作者权限看有效 root（isRootActor）。actor === target 的自操作返回，不受此限。
   * 本方法是 assertUserInScope 与 identity 写路径（经端口）的唯一判定点。
   */
  async assertTargetUserProtected(
    actorUserId: string,
    targetUserId: string,
    em?: EntityManager,
  ): Promise<void> {
    if (actorUserId === targetUserId) {
      return
    }

    const protectedTarget = await this.isProtectedTargetUser(targetUserId, em)
    if (!protectedTarget) {
      return
    }

    if (await this.isRootActor(actorUserId, em)) {
      return
    }

    throw new WalnutAdminExceptionNoAccessPermission()
  }

  /**
   * 非抛出的数据权限判定（R2-B3）：不做高角色目标保护 —— 设备反查/history 需要按行过滤，
   * 把整台设备判死会让部门管理员永久失去管理权（SYS_USER 恢复另有专门判定）。
   * 语义同 assertUserInScope 的部门/本人腿；actor === target 放行。
   */
  async isUserInScope(
    actorUserId: string,
    targetUserId: string,
    em?: EntityManager,
  ): Promise<boolean> {
    if (actorUserId === targetUserId) {
      return true
    }

    const descriptor = await this.resolveForUser(actorUserId, em)

    if (descriptor.mode === WalnutAdminConstDataScopeMode.ALL) {
      return true
    }

    if (descriptor.mode === WalnutAdminConstDataScopeMode.SELF) {
      return false
    }

    const target = await this.userRepoService.findUserByUserId(targetUserId, em)
    if (target === null || target === undefined) {
      return false
    }

    const targetDeptId = target.deptId ?? null
    if (targetDeptId === null) {
      return false
    }

    return (descriptor.deptIds ?? []).includes(targetDeptId)
  }

  /**
   * 操作者是否当前 realm 内启用的 root / developer（R2 批次 B3）。
   * `SYS_USER` 快照恢复没有 role junction，无法做目标角色判定 —— 只能收紧到高角色操作者。
   * 与 `isRootActor` 同口径（只认同 realm + status=true），额外接受 developer。
   */
  async isRootOrDeveloperActor(actorUserId: string, em?: EntityManager): Promise<boolean> {
    return this.isActorWithAnyRole(actorUserId, [Role.ROOT, Role.DEVELOPER], em)
  }

  /**
   * 操作者是否当前 realm 内启用的 root / developer / admin（内置三角色）。
   * 设备 by-id 写（lock/unlock/ban/unban）在**无在线用户**时不再无条件放行 ——
   * controller 的角色门是最外层边界，这里给「绕过 HTTP 直达 service」的调用方留同一道
   * 保守判据；空闲设备对 root / developer / admin 保持可操作。
   */
  async isRootOrDeveloperOrAdminActor(actorUserId: string, em?: EntityManager): Promise<boolean> {
    return this.isActorWithAnyRole(actorUserId, [Role.ROOT, Role.DEVELOPER, Role.ADMIN], em)
  }

  /** 读用户行与 junction 绑定角色（actor 有效角色 / target 绑定角色两条腿共用一次查询形状） */
  private async loadUserAndBoundRoles(userId: string, em: EntityManager | undefined) {
    const user = await this.userRepoService.findUserByUserId(userId, em)
    const boundRoleIds = await this.roleRepoService.findRoleIdsByUserId(userId, em)
    const boundRoles =
      boundRoleIds.length > 0 ? await this.roleRepoService.findByIds(boundRoleIds, em) : []

    return { user, boundRoleIds, boundRoles }
  }

  /**
   * 解析用户的**有效角色**（realm + status 过滤 + effectiveRoleMode + currentRole），
   * 与 `RbacAuthorizationProvider` / `RolesGuard` 同口径 —— 只给操作者权限判定
   * （isRootActor / isActorWithAnyRole）使用；目标保护不读 effectiveRoleMode/currentRole。
   */
  private async resolveEffectiveRolesForUser(
    userId: string,
    em: EntityManager | undefined,
    options: { requireEnabledUser: boolean },
  ) {
    const { user, boundRoleIds, boundRoles } = await this.loadUserAndBoundRoles(userId, em)

    // actor 路径：用户不存在 / 停用 → 非高角色（fail-closed 保持既有语义）。
    if (
      options.requireEnabledUser &&
      (user === null || user === undefined || user.status === false)
    ) {
      return null
    }

    // 用户行缺失的调用方（目标保护等容错路径）按 admin 域 / SWITCH / 无 currentRole 处理。
    const effectiveRoleMode =
      user === null || user === undefined
        ? WalnutAdminConstRoleMode.COMBINE
        : this.scopeResolverService.resolve(
            await this.cacheAppSettingsService.getFunctionalRole(),
            user,
          )

    return resolveWalnutEffectiveRoles({
      user:
        user === null || user === undefined
          ? null
          : {
              roleMode: user.roleMode,
              currentRole: user.currentRole ?? null,
              realm: user.realm ?? 'admin',
            },
      boundRoleIds,
      roles: boundRoles,
      effectiveRoleMode,
    })
  }

  /**
   * 目标保护专用：按**绑定角色**（realm + status=true，忽略 effectiveRoleMode / currentRole）
   * 解析目标角色集合 —— 绑定 root/developer 的用户即使当前切到低权角色，仍是受保护目标；
   * 不能用有效角色口径（否则降权后的目标会被低权管理员改密/禁用）。
   */
  private async resolveBoundRolesForUser(userId: string, em: EntityManager | undefined) {
    const { user, boundRoleIds, boundRoles } = await this.loadUserAndBoundRoles(userId, em)

    // 固定 COMBINE = 取全部启用绑定角色；user 行缺失时按 admin 域保守判定存量绑定。
    return resolveWalnutEffectiveRoles({
      user:
        user === null || user === undefined
          ? null
          : {
              roleMode: user.roleMode,
              currentRole: user.currentRole ?? null,
              realm: user.realm ?? 'admin',
            },
      boundRoleIds,
      roles: boundRoles,
      effectiveRoleMode: WalnutAdminConstRoleMode.COMBINE,
    })
  }

  private async isActorWithAnyRole(
    actorUserId: string,
    roleNames: readonly string[],
    em?: EntityManager,
  ): Promise<boolean> {
    const effectiveRoles = await this.resolveEffectiveRolesForUser(actorUserId, em, {
      requireEnabledUser: true,
    })

    if (effectiveRoles === null) {
      return false
    }

    // 有效集合已按 effectiveRoleMode / currentRole / realm / status 收窄：
    // COMBINE 看全部绑定角色，SWITCH 只看当前（失效回退首角色）角色。
    return effectiveRoles.roleNames.some((roleName) => roleNames.includes(roleName))
  }

  /**
   * 目标是否是受保护用户（safe user / root / developer 角色成员）。
   * 2B 起 public：条件 step-up 守卫在服务层硬闸之外先判断是否需要二次认证。
   * 目标判定必须按**绑定角色**（realm + status=true，忽略 effectiveRoleMode / currentRole）：
   * 绑定 root/developer 的目标切到低权角色后仍受保护；actor === target 的放行仍由调用方处理。
   */
  async isProtectedTargetUser(targetUserId: string, em?: EntityManager): Promise<boolean> {
    if (SAFE_USER_UUID_SET.has(normalizeUuid(targetUserId))) {
      return true
    }

    const boundRoles = await this.resolveBoundRolesForUser(targetUserId, em)

    return boundRoles.roleNames.some(
      (roleName) => roleName === Role.ROOT || roleName === Role.DEVELOPER,
    )
  }

  /**
   * 操作者是否 root：只认**有效**角色集合里的 root（realm + status + effectiveRoleMode +
   * currentRole 与 RBAC 同口径）。2B 起 public：条件 step-up 守卫用；非 root 操作者继续走 40105 硬闸。
   */
  async isRootActor(actorUserId: string, em?: EntityManager): Promise<boolean> {
    const effectiveRoles = await this.resolveEffectiveRolesForUser(actorUserId, em, {
      requireEnabledUser: true,
    })

    if (effectiveRoles === null) {
      return false
    }

    return isWalnutAdminRootActor(
      effectiveRoles.effectiveRoleMode,
      effectiveRoles.roleNames,
      effectiveRoles.currentRoleName,
    )
  }

  /**
   * 失效单个用户（用户角色变更 / 部门变更 / 当前角色切换 / 角色模式切换 / 删除 / 恢复）
   */
  async invalidateForUser(userId: string): Promise<void> {
    await this.invalidateForUsers([userId])
  }

  /**
   * 批量失效：epoch 只读一次（N 个用户不做 N 次 Redis 往返）。
   * 只删当前世代的键；bumpEpoch 之后的旧键已不可达，等 TTL 回收。
   * epoch 不可读时仍清账号部门键（描述符键已无法定位，交给 TTL）。
   */
  async invalidateForUsers(userIds: string[]): Promise<void> {
    const ids = [...new Set(userIds)]
    if (ids.length === 0) {
      return
    }

    const epoch = await this.tryGetEpoch()
    const keys = ids.flatMap((userId) => {
      const deptKey = this.getUserDeptCacheKey(userId)
      return epoch === null ? [deptKey] : [this.buildCacheKey(epoch, userId), deptKey]
    })

    await Promise.all(keys.map(async (key): Promise<unknown> => this.cacheService.del(key)))
  }

  /**
   * 失效某角色的全部成员（角色 dataScope / status 修改）
   *
   * 与 AUTH:PERMISSIONS 的 `delPermissionsForUser` 同一反查腿：sys_user_role 按
   * role_id 点查，角色成员量级小。
   */
  async invalidateForRole(roleId: string, em?: EntityManager): Promise<void> {
    const userIds = await this.roleRepoService.findUserIdsByRoleId(roleId, em)
    await this.invalidateForUsers(userIds)
  }

  /**
   * `sys_role_dept` 变更：该角色成员的 CUSTOM 部门清单变了，按角色维度失效。
   * （角色 update 的 deptIds 整组替换已并入现有成员反查腿；本方法供独立写端点复用。）
   */
  async invalidateForRoleDeptChange(roleId: string, em?: EntityManager): Promise<void> {
    await this.invalidateForRole(roleId, em)
  }

  /**
   * 部门移动（parent 变更）后的失效。只失效「被移动子树内的用户」是不够的：移动不改变子树内用户自己的 subtree，真正变化的是**祖先链**用户的 DEPT_AND_CHILD（旧祖先失去该子树、新祖先获得）。因此这里失效三组：被移动子树 + 新祖先链 + 调用方捕获的旧祖先链。
   * @param deptId 被移动的部门
   * @param oldAncestorDeptIds 移动**前**的祖先链（服务层在 update 前取好；缺省视为无）
   * @param em 可选事务句柄（只读查询用）
   */
  async invalidateForDeptMove(
    deptId: string,
    oldAncestorDeptIds: readonly string[] = [],
    em?: EntityManager,
  ): Promise<void> {
    const [subtreeIds, ancestorIds] = await Promise.all([
      this.deptBasicRepo.findDeptIdsInSubtree(deptId, em),
      this.deptBasicRepo.findAncestorDeptIds(deptId, em),
    ])

    await this.invalidateForDeptIds([...subtreeIds, ...ancestorIds, ...oldAncestorDeptIds], em)
  }

  /**
   * 部门删除：调用方在**删除前**取子树 id，事务提交后用本方法失效子树内用户。
   * （删除后 CTE 已查不到该子树，所以不能复用 invalidateForDeptMove。）
   */
  async invalidateForDeptIds(deptIds: readonly string[], em?: EntityManager): Promise<void> {
    const ids = [...new Set(deptIds.filter((id) => typeof id === 'string' && id !== ''))]
    if (ids.length === 0) {
      return
    }

    const userIds = await this.userRepoService.findUserIdsByDeptIds(ids, em)
    await this.invalidateForUsers(userIds)
  }
}
