import type { IWalnutAdminRealm } from '@walnut/contract'
import type { EntityManager } from 'typeorm'
import type { WalnutRealmWriteActor } from '../realm-write'
import { Injectable } from '@nestjs/common'
import { runAfterCommit } from '@walnut-server/db'
import { Realm } from '@walnut/contract'
import { DataScopeService } from '../data-scope/data-scope.service'
import { SysLocaleSharedService } from '../locale/shared/locale.shared.service'
import { assertRealmWriteAllowed } from '../realm-write'
import {
  flattenSysMenuMeta,
  SysMenuDTOCreateRequest,
  SysMenuDTOListRequest,
  SysMenuDTOUpdateRequest,
} from './dto/menu.dto'
import { SysMenuEntity } from './entity/menu.entity'
import { SysMenuBasicRepository } from './menu.basic.repository'
import { SysMenuSharedService } from './shared/menu.shared.service'

/**
 * 权限派生缓存（AUTH:ROLE:PERMISSIONS / AUTH:REALM:PERMISSIONS / AUTH:USER:AUTHZ 快照的
 * permissions 字段）真正依赖的菜单列：
 * - `permission`：权限串本体；
 * - `status`：role populate / realm 权限 / visitor 可见菜单的过滤条件；
 * - `show`：visitor 可见菜单（`findVisibleMenusByRealm`：status=true && show=true）的派生输入；
 * - `realm`：菜单权限按账号域隔离。
 * 其余列（title / icon / path / order / pid / type 等）只影响每次请求实时组装的菜单树
 * 与路由树（不进入权限缓存），更新它们无需清权限缓存。
 */
const PERMISSION_RELEVANT_MENU_COLUMNS: ReadonlySet<string> = new Set([
  'permission',
  'status',
  'show',
  'realm',
])

@Injectable()
export class SysMenuService {
  constructor(
    private readonly menuBasicRepo: SysMenuBasicRepository,
    private readonly menuSharedService: SysMenuSharedService,
    private readonly localeSharedService: SysLocaleSharedService,
    private readonly dataScopeService: DataScopeService,
  ) {}

  /** realm-write 判据（BE-09）：有 userId 时用 effective 角色解析 root，缺省回退 AT 快照 */
  private async assertRealmWrite(
    actor: WalnutRealmWriteActor,
    realm: IWalnutAdminRealm,
    em?: EntityManager,
  ): Promise<void> {
    if (realm === Realm.ADMIN || actor === undefined) {
      assertRealmWriteAllowed(actor, realm)
      return
    }

    const effectiveIsRoot =
      actor.userId !== undefined
        ? await this.dataScopeService.isRootActor(actor.userId, em)
        : undefined
    assertRealmWriteAllowed(actor, realm, effectiveIsRoot)
  }

  /**
   * @description get full menu tree (delegate to shared)
   */
  async getMenuTreeAndTreeWithoutTypeElement() {
    return this.menuSharedService.getMenuTreeAndTreeWithoutTypeElement()
  }

  /**
   * 菜单写路径的派生缓存全量失效（BE-09）：清角色 / realm / 用户级权限快照并 bump 世代；
   * 事务内推迟到提交后。菜单维度反查不现实，权限缓存可由客户端重拉重建。
   */
  private async invalidatePermissionsCache() {
    await runAfterCommit(async () => {
      await this.menuSharedService.clearAllPermissionsCache()
    })
  }

  /** update 前比对：仅在权限相关列（permission/status/show/realm）实际变化时触发全清 */
  private hasPermissionRelevantMenuChange(
    current: Partial<SysMenuEntity>,
    flattened: Partial<SysMenuEntity>,
  ): boolean {
    const currentRecord = current as Record<string, unknown>

    return Object.entries(flattened).some(
      ([key, value]) => PERMISSION_RELEVANT_MENU_COLUMNS.has(key) && currentRecord[key] !== value,
    )
  }

  // base CRUD
  async create(dto: SysMenuDTOCreateRequest, actor?: WalnutRealmWriteActor) {
    // meta 对象 → 19 个拍平列（B5；meta 缺省时零列，DB 默认值兜底）。
    const realm = dto.realm ?? Realm.ADMIN
    await this.assertRealmWrite(actor, realm)

    const created = await this.menuBasicRepo.create({ ...flattenSysMenuMeta(dto), realm })

    // REV-SEC-04：create 也必须失效权限缓存 —— 新菜单即使未挂角色，也可能立即进入
    // visitor 可见菜单派生（visitor 只读权限来自全量可见菜单，不依赖 role_menu）或
    // root 的 realm 全量权限串。create 低频，统一全量失效最稳妥。
    await this.invalidatePermissionsCache()

    return created
  }

  async read(id: string) {
    return this.menuBasicRepo.readById(id)
  }

  async update(id: string, dto: SysMenuDTOUpdateRequest, actor?: WalnutRealmWriteActor) {
    // 真 PATCH（F1）：DTO 的 preserveAbsent 已让未提供的顶层键保持 undefined，
    // 这里再显式滤掉 undefined —— 未提供的列**不进 UPDATE 语句**，不再被整行覆盖成 NULL（历史 bug：只给 title 的 update 会清掉 name/title 等未给列）。
    // meta 给了则 19 列全量产出（未给键回填 schema 默认值），对齐 Mongo 版整体替换 meta 子文档的语义；meta 未给时 meta 列原样不动。
    const current = await this.menuBasicRepo.readById(id)
    const currentRealm: IWalnutAdminRealm = current.realm ?? Realm.ADMIN
    // BE-09：按**目标行当前 realm** 判写权限（非 root / 非系统通道不可改 app realm 行）；
    // 若 update 试图改 realm，新域同样要过权（admin → app 的跨域迁移只允许 root / 系统通道）。
    await this.assertRealmWrite(actor, currentRealm)

    const flattened = Object.fromEntries(
      Object.entries(flattenSysMenuMeta(dto)).filter(([, value]) => value !== undefined),
    ) as Partial<SysMenuEntity>

    if (flattened.realm !== undefined && flattened.realm !== currentRealm) {
      await this.assertRealmWrite(actor, flattened.realm)
    }

    const updated = await this.menuBasicRepo.update(id, flattened)

    // REV-ARCH-20：只有权限相关列（permission/status/show/realm）变化才影响派生权限缓存；
    // title/icon/order/type/pid 等仅影响实时组装的菜单树（每次请求从 DB 现算、不缓存），
    // 不触发权限缓存全清与世代 bump。
    if (this.hasPermissionRelevantMenuChange(current, flattened)) {
      await this.invalidatePermissionsCache()
    }

    return updated
  }

  /**
   * B5 迁移：menu 本体已迁 PG，级联删 locale 也是 PG —— 单一 em 句柄贯通
   * （软删 menu + sys_deleted 快照 + 级联 locale 同一事务）。
   * title 为空的菜单没有对应 locale（key 非空列），跳过级联与 Mongo 版
   * 「按 undefined 键删除命中 0 行」的行为等价。
   */
  async delete(
    id: string,
    userId: string,
    cascade: number,
    em?: EntityManager,
    actor?: WalnutRealmWriteActor,
  ) {
    // BE-09：删除前按目标行 realm 判写权限（与 create/update 同一条 realm-write 判据）
    const current = await this.menuBasicRepo.readById(id, em)
    await this.assertRealmWrite(actor, current.realm ?? Realm.ADMIN, em)

    const deletedMenu = await this.menuBasicRepo.deleteSoftById(id, userId, em)

    if (cascade === 1 && deletedMenu.title !== null) {
      // delete all locales with deleted menu title
      await this.localeSharedService.deleteByKey(deletedMenu.title, userId, em)
    }

    await this.invalidatePermissionsCache()

    return deletedMenu
  }

  async list(params: SysMenuDTOListRequest) {
    return this.menuBasicRepo.list(params)
  }
}
