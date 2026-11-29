import { ArgumentMetadata, Injectable, PipeTransform } from '@nestjs/common'
import { WalnutAdminExceptionRequestDataError } from '@walnut-server/exceptions/base/400'
import isNil from 'lodash/isNil.js'

@Injectable()
export class WalnutAdminPipeParamEnum implements PipeTransform<Record<string, string>, string> {
  constructor(
    private vals: Record<string, string | number>,
    private options: { required: boolean } = { required: true },
  ) {}

  transform(value: unknown, metadata: ArgumentMetadata) {
    const { required } = this.options

    if (isNil(value)) {
      // required: false 时缺省放行（值不参与枚举比对 —— String(undefined) 恒不在值集里，
      // 落到下面会把「未传」误判成「传错」，optional 形态根本不可用）
      if (!required) {
        return undefined as unknown as string
      }

      throw new WalnutAdminExceptionRequestDataError(
        `type: ${metadata.type}; field: ${metadata.data}`,
      )
    }

    // 枚举值域是 string | number：只让有稳定字符串形态的原始值参与比对 ——
    // 对象 / 数组 / 函数经 String() 会得到 '[object Object]' / 逗号拼接 / 源码文本，
    // 都是假值，可能与声明值集撞车，按「不在枚举内」拒绝。
    const comparable =
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint'
        ? String(value)
        : undefined

    if (comparable === undefined || !Object.values(this.vals).map(String).includes(comparable)) {
      throw new WalnutAdminExceptionRequestDataError(
        `type: ${metadata.type}; field: ${metadata.data}`,
      )
    }

    return value as string
  }
}
