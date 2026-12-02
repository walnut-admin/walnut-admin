import { ArgumentMetadata, Injectable, PipeTransform } from '@nestjs/common'
import { WalnutAdminConstAppConfig } from '@walnut-server/const/app/config'

import { WalnutAdminExceptionInvalidID } from '@walnut-server/exceptions/base/400'
import { isUuid } from '@walnut/contract/id'
import isNil from 'lodash/isNil.js'

/**
 * PostgreSQL `uuid` 主键的入口校验（对应 Mongo 版 `WalnutAdminPipeMongoId`）。
 * 判据真源在 `@walnut/contract/id`（语法级 8-4-4-4-12 hex，不区分版本 —— v4
 * （gen_random_uuid）/ v7（uuidv7）/ v5（ETL 派生）三种存量通道都要放行，见 phase2
 * 第 3 节 ID 三通道），这里只做 pipe 包装。
 */

@Injectable()
export class WalnutAdminPipeUuid implements PipeTransform<unknown, string> {
  transform(value: unknown, _metadata: ArgumentMetadata) {
    if (isNil(value) || !isUuid(value)) {
      throw new WalnutAdminExceptionInvalidID()
    }

    return value
  }
}

@Injectable()
export class WalnutAdminPipeUuids implements PipeTransform<unknown, string[]> {
  transform(value: unknown, _metadata: ArgumentMetadata) {
    if (isNil(value)) {
      throw new WalnutAdminExceptionInvalidID()
    }

    const ids = (value as string).split(WalnutAdminConstAppConfig.idSeparator)

    ids.forEach((id) => {
      if (!isUuid(id)) {
        throw new WalnutAdminExceptionInvalidID()
      }
    })

    return ids
  }
}
