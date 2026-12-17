import type { SysUserEntity } from '@walnut-server/identity'
import type { IWalnutAdminRealm, RoleModeType } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { SysRoleEntity } from '../role/entity/role.entity'
import type {
  IWalnutAdminEffectiveRoleSelection,
  IWalnutAdminEffectiveRoleUser,
} from './effective-roles'
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common'
import { EventEmitter2 } from '@nestjs/event-emitter'
import { ALSRequestService } from '@walnut-server/als'
import { AppTechCacheAppSettingsService } from '@walnut-server/cache'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutAdminConstAppEvent } from '@walnut-server/const/app/event'
import { WalnutAdminConstRoleMode } from '@walnut-server/const/role'
import { SysUserRepositoryService } from '@walnut-server/identity'
import { SharedScopeResolverService } from '@walnut-server/scope-resolver'
import { SysRoleRepoService } from '../role/repo/role.repo.service'
import { resolveWalnutEffectiveRoles } from './effective-roles'

/**
 * 有效角色解析的唯一 loader（AU-03）：统一加载用户 + junction 绑定 + 角色行 +
 * effectiveRoleMode，供 RbacAuthorizationProvider / DataScopeService / SysRoleSharedService
 * 复用。请求 ALS 上下文内按 `(userId, realm, em)` Promise 单飞（跨请求不缓存，持久化
 * 缓存仍由 AUTHZ 版本键 / 数据权限 epoch 失效链负责）；无 ALS 时直读。
 */
export interface IWalnutAdminUserRoleContext {
  user: SysUserEntity | null
  boundRoleIds: string[]
  /** 全部绑定角色行（按 boundRoleIds 顺序；可能含跨 realm / 停用角色） */
  boundRoles: SysRoleEntity[]
  /** 账号域（user.realm ?? requestedRealm ?? admin） */
  realm: IWalnutAdminRealm
  /** 调用方显式 requestedRealm 且与用户行不一致（provider fail-closed 用） */
  realmMismatch: boolean
  /** 绑定角色中属于账号域的角色（保留停用行，顺序同 junction） */
  realmRoles: SysRoleEntity[]
  /** 绑定角色中属于账号域且 status=true（有效候选） */
  enabledRoles: SysRoleEntity[]
}

export interface IWalnutAdminUserRoleLoadOptions {
  em?: EntityManager
  /** 授权 provider 的请求 realm（用于 realmMismatch / 无用户时的兜底域） */
  requestedRealm?: IWalnutAdminRealm
  /** 跳过请求级 memo（写路径后强制重算 / 测试） */
  bypassRequestCache?: boolean
}

export interface IWalnutAdminEffectiveRoleModeResolution {
  mode: RoleModeType
  source: 'functional' | 'forced' | 'fallback'
}

export interface IWalnutAdminEffectiveRoleResolution extends IWalnutAdminUserRoleContext {
  effectiveRoleMode: RoleModeType
  effectiveRoleModeSource: IWalnutAdminEffectiveRoleModeResolution['source']
  selection: IWalnutAdminEffectiveRoleSelection<SysRoleEntity>
}

export interface IWalnutAdminEffectiveRoleResolveOptions extends IWalnutAdminUserRoleLoadOptions {
  /**
   * 用户不存在 / 停用时返回 null（actor 高角色判定 fail-closed）。
   * 缺省 false：容忍缺失（目标保护 / 描述符路径保持既有语义）。
   */
  requireEnabledUser?: boolean
  /** 强制 effectiveRoleMode（目标保护 = COMBINE） */
  effectiveRoleModeOverride?: RoleModeType
  /** functional role 读取失败时的回落值（未给则原样抛出，保持既有失败语义） */
  roleModeFallback?: RoleModeType
}

/** EntityManager 身份稳定编号（仅用于请求级 memo 键；不跨请求） */
const emIdentity = new WeakMap<object, number>()
let nextEmIdentity = 1
function emCacheSegment(em: EntityManager | undefined): string {
  if (em === undefined) return 'no-em'
  let id = emIdentity.get(em)
  if (id === undefined) {
    id = nextEmIdentity
    nextEmIdentity += 1
    emIdentity.set(em, id)
  }
  return `em-${id}`
}

@Injectable()
export class EffectiveRoleLoaderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EffectiveRoleLoaderService.name)
  private readonly eventListeners: Array<{ event: string; listener: (payload?: unknown) => void }> =
    []

  constructor(
    private readonly userRepoService: SysUserRepositoryService,
    private readonly roleRepoService: SysRoleRepoService,
    private readonly cacheAppSettingsService: AppTechCacheAppSettingsService,
    private readonly scopeResolverService: SharedScopeResolverService,
    @Optional() private readonly alsRequestService?: ALSRequestService,
    // 写路径同请求失效：Policy Center / setting 变更、授权版本 bump 时清理当前 ALS memo
    @Optional() private readonly emitter?: EventEmitter2,
  ) {}

  onModuleInit(): void {
    this.attachRequestMemoInvalidation()
  }

  onModuleDestroy(): void {
    this.detachRequestMemoInvalidation()
  }

  private attachRequestMemoInvalidation(): void {
    if (this.emitter === undefined || this.eventListeners.length > 0) return
    const emitter = this.emitter as unknown as {
      on?: (event: string, listener: (payload?: unknown) => void) => unknown
    }
    const on = emitter.on
    if (typeof on !== 'function') return

    const add = (event: string, listener: (payload?: unknown) => void): void => {
      this.eventListeners.push({ event, listener })
      on.call(emitter, event, listener)
    }

    add(WalnutAdminConstAppEvent.AUTH_POLICY_CHANGED, (payload) => {
      const key =
        typeof payload === 'object' && payload !== null
          ? (payload as { key?: unknown }).key
          : undefined
      if (
        typeof key === 'string' &&
        key !== '' &&
        key !== WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE
      ) {
        return
      }
      this.invalidateRequestMemo()
    })

    add(WalnutAdminConstAppEvent.APP_SETTING_CHANGED, (payload) => {
      const keys =
        typeof payload === 'object' && payload !== null
          ? (payload as { keys?: unknown }).keys
          : undefined
      const keyList: readonly unknown[] = Array.isArray(keys) ? (keys as unknown[]) : []
      if (
        keyList.length > 0 &&
        !keyList.includes(WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE)
      ) {
        return
      }
      this.invalidateRequestMemo()
    })

    add(WalnutAdminConstAppEvent.AUTH_AUTHZ_VERSION_BUMPED, (payload) => {
      const userId =
        typeof payload === 'object' && payload !== null
          ? (payload as { userId?: unknown }).userId
          : undefined
      if (typeof userId === 'string' && userId !== '') {
        this.invalidateRequestMemo(userId)
      } else {
        this.invalidateRequestMemo()
      }
    })
  }

  private detachRequestMemoInvalidation(): void {
    if (this.eventListeners.length === 0) return
    const emitter = this.emitter as unknown as {
      off?: (event: string, listener: (payload?: unknown) => void) => unknown
      removeListener?: (event: string, listener: (payload?: unknown) => void) => unknown
    }
    for (const { event, listener } of this.eventListeners) {
      if (typeof emitter.off === 'function') {
        emitter.off(event, listener)
      } else if (typeof emitter.removeListener === 'function') {
        emitter.removeListener(event, listener)
      }
    }
    this.eventListeners.length = 0
  }

  /**
   * 请求级 memo 失效入口：
   * - 不传 userId：清本请求全部有效角色 memo（Policy Center / setting 变更、整表事件）；
   * - 传 userId：只清该用户的 memo（用户角色绑定 / 禁用 / 改密等写路径）。
   * 无 ALS 上下文时 no-op（非请求通道不缓存）。
   */
  invalidateRequestMemo(userId?: string): void {
    const als = this.alsRequestService
    if (als === undefined || !als.hasActiveContext()) return
    if (userId === undefined || userId === '') {
      als.deleteRequestMemoByPrefix('effective-role:')
      return
    }
    als.deleteRequestMemoByPrefix(`effective-role:${userId}:`)
  }

  /**
   * 请求级单飞 memo：
   * - 默认命中已有 Promise（并发同一 key 只打一次库）；
   * - `bypassRequestCache=true` 强制重新计算，**并把新 Promise 写回 memo**，让本次请求内的
   *   后续默认调用看到新值（不再保留旧 memo）；失败时删除该 key，允许后续重试。
   */
  private async withRequestMemo<T>(
    key: string,
    bypass: boolean | undefined,
    factory: () => Promise<T>,
  ): Promise<T> {
    const als = this.alsRequestService
    if (als === undefined || !als.hasActiveContext()) {
      return factory()
    }

    if (bypass !== true) {
      const existing = als.getRequestMemo<Promise<T>>(key)
      if (existing !== undefined) {
        return existing
      }
    }

    const pending = factory()
    als.setRequestMemo(key, pending)
    try {
      return await pending
    } catch (error) {
      // 失败不缓存：允许同请求内后续调用重新尝试（上层 guard 仍按 fail-closed 处理）
      als.deleteRequestMemo(key)
      throw error
    }
  }

  /** 单用户行（请求级 memo；provider getDataScope / snapshot effectiveRoleMode 共用） */
  async loadUser(
    userId: string,
    options: Pick<IWalnutAdminUserRoleLoadOptions, 'em' | 'bypassRequestCache'> = {},
  ): Promise<SysUserEntity | null> {
    const key = `effective-role:${userId}:user:${emCacheSegment(options.em)}`
    return this.withRequestMemo(key, options.bypassRequestCache, async () =>
      this.userRepoService.findUserByUserId(userId, options.em),
    )
  }

  /** 用户实时绑定 roleId 列表（junction 顺序；可带 em 走调用方事务 / 请求 memo） */
  async loadBoundRoleIds(
    userId: string,
    options: Pick<IWalnutAdminUserRoleLoadOptions, 'em' | 'bypassRequestCache'> = {},
  ): Promise<string[]> {
    const key = `effective-role:${userId}:bound-ids:${emCacheSegment(options.em)}`
    return this.withRequestMemo(key, options.bypassRequestCache, async () =>
      this.roleRepoService.findRoleIdsByUserId(userId, options.em),
    )
  }

  /**
   * 读取用户 + 绑定角色上下文（按 junction 顺序规范化 + realm 过滤）。
   * 这是「有效角色 / 绑定角色」两套判定的统一取数面。
   */
  async loadUserRoleContext(
    userId: string,
    options: IWalnutAdminUserRoleLoadOptions = {},
  ): Promise<IWalnutAdminUserRoleContext> {
    const key = `effective-role:${userId}:context:${emCacheSegment(options.em)}:${options.requestedRealm ?? ''}`
    return this.withRequestMemo(key, options.bypassRequestCache, async () => {
      const user = await this.loadUser(userId, options)
      const boundRoleIds = await this.loadBoundRoleIds(userId, options)
      const boundRoles =
        boundRoleIds.length > 0
          ? await this.roleRepoService.findByIds(boundRoleIds, options.em)
          : []

      const realm: IWalnutAdminRealm = user?.realm ?? options.requestedRealm ?? 'admin'
      const realmMismatch =
        options.requestedRealm !== undefined &&
        user !== null &&
        (user.realm ?? 'admin') !== options.requestedRealm

      const roleById = new Map(boundRoles.map((role) => [role.id, role]))
      const orderedBoundRoles = boundRoleIds
        .map((roleId) => roleById.get(roleId))
        .filter((role): role is SysRoleEntity => role !== undefined)
      const realmRoles = orderedBoundRoles.filter((role) => (role.realm ?? 'admin') === realm)
      const enabledRoles = realmRoles.filter((role) => role.status === true)

      return {
        user,
        boundRoleIds,
        boundRoles,
        realm,
        realmMismatch,
        realmRoles,
        enabledRoles,
      }
    })
  }

  /**
   * 按任意 roleMode/currentRole 目标（如 AT payload / 用户行）解析 effectiveRoleMode。
   * 唯一读取 `app.functional.role` 并调用 scopeResolver 的口径。
   */
  async resolveEffectiveRoleModeForTarget(target: Record<string, unknown>): Promise<RoleModeType> {
    const functionalRole = await this.cacheAppSettingsService.getFunctionalRole()
    return this.scopeResolverService.resolve(functionalRole, target)
  }

  /**
   * 解析 effectiveRoleMode（`app.functional.role` GLOBAL/LOCAL 的 scope resolver 语义）。
   * 统一所有调用方的设置读取与 target 形状；`user === null` 按 `fallback ?? COMBINE` 处理。
   */
  async resolveEffectiveRoleMode(
    user: IWalnutAdminEffectiveRoleUser | null | undefined,
    options: {
      override?: RoleModeType
      fallback?: RoleModeType
    } = {},
  ): Promise<IWalnutAdminEffectiveRoleModeResolution> {
    if (options.override !== undefined) {
      return { mode: options.override, source: 'forced' }
    }

    if (user === null || user === undefined) {
      return {
        mode: options.fallback ?? WalnutAdminConstRoleMode.COMBINE,
        source: 'fallback',
      }
    }

    try {
      const functionalRole = await this.cacheAppSettingsService.getFunctionalRole()
      return {
        mode: this.scopeResolverService.resolve(functionalRole, user),
        source: 'functional',
      }
    } catch (error) {
      if (options.fallback !== undefined) {
        this.logger.warn('Failed to resolve effective role mode; falling back', error)
        return { mode: options.fallback, source: 'fallback' }
      }
      throw error
    }
  }

  /**
   * 对已加载上下文应用 effectiveRoleMode 收窄（纯选择，不查库）。
   * 调用方（authorization provider）已处理 realm mismatch / 空角色快照语义时使用。
   */
  resolveSelectionFromContext(
    context: IWalnutAdminUserRoleContext,
    effectiveRoleMode: RoleModeType,
  ): IWalnutAdminEffectiveRoleSelection<SysRoleEntity> {
    const user: IWalnutAdminEffectiveRoleUser | null =
      context.user === null
        ? null
        : {
            roleMode: context.user.roleMode,
            currentRole: context.user.currentRole ?? null,
            realm: context.user.realm ?? 'admin',
          }

    return resolveWalnutEffectiveRoles({
      user,
      boundRoleIds: context.boundRoleIds,
      roles: context.boundRoles,
      effectiveRoleMode,
    })
  }

  /**
   * 统一有效角色解析（操作者 / 目标保护共用）：
   * - `requireEnabledUser=true` 且用户缺失/停用 → null（actor fail-closed）；
   * - `effectiveRoleModeOverride=COMBINE` → 取全部启用绑定角色（目标保护不看当前角色切换）。
   */
  async resolveEffectiveRoles(
    userId: string,
    options: IWalnutAdminEffectiveRoleResolveOptions = {},
  ): Promise<IWalnutAdminEffectiveRoleResolution | null> {
    const key = `effective-role:${userId}:resolve:${emCacheSegment(options.em)}:${options.requestedRealm ?? ''}:${options.effectiveRoleModeOverride ?? ''}:${options.requireEnabledUser === true ? 'strict' : 'lenient'}:${options.roleModeFallback ?? ''}`
    return this.withRequestMemo(key, options.bypassRequestCache, async () => {
      const context = await this.loadUserRoleContext(userId, options)

      if (
        options.requireEnabledUser === true &&
        (context.user === null || context.user.status === false)
      ) {
        return null
      }

      const roleMode = await this.resolveEffectiveRoleMode(context.user, {
        override: options.effectiveRoleModeOverride,
        fallback: options.roleModeFallback,
      })

      const selection = this.resolveSelectionFromContext(context, roleMode.mode)

      return {
        ...context,
        effectiveRoleMode: roleMode.mode,
        effectiveRoleModeSource: roleMode.source,
        selection,
      }
    })
  }
}
