/// <reference types="./types" />

import type { IWalnutAdminConstDecoratorLogOperateTitle } from '@walnut-server/const/decorator/logOperate'
import type { ClassConstructor } from 'class-transformer'
import { WalnutAdminConstDecoratorLogOperateAction } from '@walnut-server/const/decorator/logOperate'

import { WalnutAdminDecoratorCreate } from './create'
import { WalnutAdminDecoratorDelete } from './delete'
import { WalnutAdminDecoratorDeleteMany } from './deleteMany'
import { WalnutAdminDecoratorList } from './list'
import { WalnutAdminDecoratorRead } from './read'
import { WalnutAdminDecoratorUpdate } from './update'

export { WalnutAdminDecoratorCreate } from './create'
export { WalnutAdminDecoratorDelete } from './delete'
export { WalnutAdminDecoratorDeleteMany } from './deleteMany'
export { WalnutAdminDecoratorList } from './list'
export {
  WalnutAdminDecoratorOperateLog,
  WalnutAdminInterceptorRequestOperateLog,
} from './operate-log/operate-log.decorator'
export {
  type IWalnutAdminOperateLogRecord,
  type IWalnutAdminOperateLogWriter,
  WALNUT_ADMIN_OPERATE_LOG_WRITER,
} from './operate-log/operate-log.ports'
export { WalnutAdminDecoratorRead } from './read'
export { WalnutAdminDecoratorUpdate } from './update'

interface WalnutAdminCrudDecoratorsOptions {
  title: IWalnutAdminConstDecoratorLogOperateTitle
  DTO: ClassConstructor<any>
  /**
   * list 端点实际返回的分页壳 DTO（行可能是 DTO 的字段子集）。
   * 缺省时 list 的行 schema 退回完整 `DTO`；见 `WalnutAdminDecoratorList` 的说明。
   */
  listResponseDTO?: ClassConstructor<any>
  /**
   * create / update / delete / deleteMany 的响应 `data` 是否为**数组**（默认单对象）。
   * 缺省 false 保持全站既有文档形态；locale 的写入是按 langId 拆行的批量映射，
   * controller 返回实体数组 —— 由调用方显式声明，避免文档再把数组标成单对象。
   */
  responseIsArray?: boolean
  extra?: {
    needOperateLog?: boolean
  }
}

export function WalnutCrudDecorators(options: WalnutAdminCrudDecoratorsOptions) {
  const { title, DTO, listResponseDTO, responseIsArray = false, extra = {} } = options

  const { needOperateLog = true } = extra

  return {
    WalnutAdminDecoratorList: () =>
      WalnutAdminDecoratorList({
        operateLog: { title, needOperateLog },
        swagger: { DTO, listResponseDTO },
      }),

    WalnutAdminDecoratorCreate: () =>
      WalnutAdminDecoratorCreate({
        operateLog: {
          title,
          action: WalnutAdminConstDecoratorLogOperateAction.CREATE,
          needOperateLog,
        },
        swagger: { DTO, isArray: responseIsArray },
      }),

    WalnutAdminDecoratorRead: (field?: string) =>
      WalnutAdminDecoratorRead(
        {
          operateLog: { title, needOperateLog },
          swagger: { DTO, isArray: responseIsArray },
        },
        field,
      ),

    WalnutAdminDecoratorUpdate: () =>
      WalnutAdminDecoratorUpdate({
        operateLog: {
          title,
          action: WalnutAdminConstDecoratorLogOperateAction.UPDATE,
          needOperateLog,
        },
        swagger: { DTO, isArray: responseIsArray },
      }),

    WalnutAdminDecoratorDelete: (field?: string) =>
      WalnutAdminDecoratorDelete(
        {
          operateLog: {
            title,
            action: WalnutAdminConstDecoratorLogOperateAction.DELETE,
            needOperateLog,
          },
          swagger: { DTO, isArray: responseIsArray },
        },
        field,
      ),

    WalnutAdminDecoratorDeleteMany: (field?: string) =>
      WalnutAdminDecoratorDeleteMany(
        {
          operateLog: {
            title,
            action: WalnutAdminConstDecoratorLogOperateAction.DELETE_MANY,
            needOperateLog,
          },
          swagger: { DTO, isArray: responseIsArray },
        },
        field,
      ),
  }
}
