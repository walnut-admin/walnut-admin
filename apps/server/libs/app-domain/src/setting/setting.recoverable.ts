import type { Provider } from '@nestjs/common'
import type { IWalnutAdminRecoverableRecoverer } from '@walnut-server/repository'
import type { EntityManager } from 'typeorm'
import { WalnutAdminConstAppSettingKeys } from '@walnut-server/const/app/cache'
import { WalnutModelName } from '@walnut-server/db'
import { WalnutAdminExceptionBadRequest } from '@walnut-server/exceptions/base.exception'
import {
  createWalnutAdminSnapshotRecoverer,
  WalnutAdminRecoverableRegistry,
} from '@walnut-server/repository'
import { SysRoleRepoService } from '@walnut-server/system'
import { AppSettingEntity } from './entity/setting.entity'
import { assertDefaultRoleAssignable } from './setting.role-validation'

/**
 * 回收站恢复器登记：恢复按快照直插，不走 Service 写通道；因此
 * `app.functional.role` 的脏 defaultRole 必须复用 `assertDefaultRoleAssignable`
 * —— 非法快照在 insert 前 40000，`sys_deleted` 行由外层事务回滚保留。
 * LINK: apps/docs/src/zh-CN/content/backend/permissions/authorization.md
 */
export function createAppSettingSnapshotRecoverer(
  roleRepoService?: Pick<SysRoleRepoService, 'findById'>,
): IWalnutAdminRecoverableRecoverer {
  const insertRecoverer = createWalnutAdminSnapshotRecoverer(AppSettingEntity)

  return {
    recover: async (content: Record<string, unknown>, em: EntityManager) => {
      if (content.settingKey === WalnutAdminConstAppSettingKeys.APP_FUNCTIONAL_ROLE) {
        // 未接角色仓库只可能来自「结构登记」（drift spec），绝不允许它成为运行期绕过：
        // 没有校验器时对 app.functional.role 一律 fail-closed。
        if (roleRepoService === undefined) {
          throw new WalnutAdminExceptionBadRequest({
            _devMsg:
              'app.functional.role recovery requires the role repository validator (fail-closed)',
          })
        }

        await assertDefaultRoleAssignable(content.settingValue, roleRepoService, em)
      }

      await insertRecoverer.recover(content, em)
    },
  }
}

export function registerAppSettingRecoverable(
  registry: WalnutAdminRecoverableRegistry,
  roleRepoService?: Pick<SysRoleRepoService, 'findById'>,
): void {
  registry.register({
    modelName: WalnutModelName.APP_SETTING,
    entityTarget: AppSettingEntity,
    recoverer: createAppSettingSnapshotRecoverer(roleRepoService),
  })
}

/**
 * 模块装配期登记：与 `createWalnutAdminRecoverableRegistrar` 同形，但多注入角色仓库
 * （运行期恢复必须校验 defaultRole）。`SysRoleRepoModule` 是 @Global，无需额外 import。
 */
export const appSettingRecoverableProvider: Provider = {
  provide: Symbol('WALNUT_ADMIN_APP_SETTING_RECOVERABLE_REGISTRAR'),
  useFactory: (registry: WalnutAdminRecoverableRegistry, roleRepo: SysRoleRepoService) => {
    registerAppSettingRecoverable(registry, roleRepo)
    return true
  },
  inject: [WalnutAdminRecoverableRegistry, SysRoleRepoService],
}
