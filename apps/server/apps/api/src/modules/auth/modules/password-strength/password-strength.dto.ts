import {
  WalnutAdminDecoratorFieldNumber,
  WalnutAdminDecoratorFieldObject,
  WalnutAdminDecoratorFieldString,
} from '@walnut-server/decorators/field'

/** `POST /auth/password/strength/check` 请求：只接受 5 位 SHA-1 hex 前缀 */
export class PasswordStrengthCheckRequestDTO {
  @WalnutAdminDecoratorFieldString({
    validateOptions: { minLen: 5, maxLen: 5, pattern: /^[0-9a-f]{5}$/i },
    transformOptions: { req: { trim: true, upper: true } },
    swaggerOptions: {
      title: 'prefix',
      description: 'SHA-1 hex prefix (exactly 5 characters; uppercase normalized)',
    },
  })
  prefix: string
}

export class PasswordStrengthEntryDTO {
  constructor(partial: Partial<PasswordStrengthEntryDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { description: 'SHA-1 hex suffix (remaining 35 uppercase characters)' },
  })
  suffix: string

  @WalnutAdminDecoratorFieldNumber({
    swaggerOptions: { description: 'Matched occurrence count (local + remote sources)' },
  })
  count: number
}

export class PasswordStrengthCheckResultDTO {
  constructor(partial: Partial<PasswordStrengthCheckResultDTO>) {
    Object.assign(this, partial)
  }

  @WalnutAdminDecoratorFieldString({
    swaggerOptions: { description: 'Normalized uppercase 5-character SHA-1 prefix' },
  })
  prefix: string

  @WalnutAdminDecoratorFieldObject(PasswordStrengthEntryDTO, { isArray: true })
  entries: PasswordStrengthEntryDTO[]
}
