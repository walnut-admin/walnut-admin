import { applyDecorators, Delete, HttpCode, HttpStatus } from '@nestjs/common'
import { ApiParam } from '@nestjs/swagger'

import { WalnutAdminConstAppConfig } from '@walnut-server/const/app/config'
import { WalnutAdminConstDecoratorLogOperateAction } from '@walnut-server/const/decorator/logOperate'
import { ApiWalnutOkResponse } from '@walnut-server/decorators/swagger'
import { WalnutAdminDecoratorOperateLog } from './operate-log/operate-log.decorator'

export function WalnutAdminDecoratorDeleteMany(
  options: IWalnutAdminCrudOptions,
  field: string = WalnutAdminConstAppConfig.deleteManyField,
) {
  const { operateLog, swagger } = options

  const { title, needOperateLog = true } = operateLog

  const { DTO, description = `根据 ${field} (逗号分割)删除 ${title}`, isArray = false } = swagger

  const decorators = [
    Delete(`/deleteMany/:${field}`),
    HttpCode(HttpStatus.OK),
    ApiWalnutOkResponse({
      description,
      DTO,
      isArray,
    }),
    ApiParam({
      name: field,
      type: String,
      required: true,
      description: `${title} ${field} 字符串，逗号分割`,
    }),
  ]

  if (needOperateLog) {
    decorators.push(
      WalnutAdminDecoratorOperateLog({
        title,
        action: WalnutAdminConstDecoratorLogOperateAction.DELETE_MANY,
      }),
    )
  }

  return applyDecorators(...decorators)
}
