import { WalnutAdminConstAppResponseCode } from '@walnut/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SharedMaskService } from '../../shared/mask/mask.service'
import { AppErrorService } from '../error.service'

/**
 * 5xx 错误上报会把 request body / query 存进 `app_error.payload`，并把
 * message / stack 原样落库。`password/forget/finish` 的活 `resetToken`、OTP / MFA 的
 * 活 `verifyCode` / `reauthToken` 不能经这条 DB 路径泄露；TypeORM 唯一键 detail
 * 还会把 `(jti)=(...)` 带进 message / stack。
 */

const LEAK_FINISH = 'LEAK_FINISH'
const LEAK_REAUTH_TOKEN = 'LEAK_REAUTH_TOKEN'
const LEAK_RESET_TOKEN = 'LEAK_RESET_TOKEN'
const LEAK_VERIFY_CODE = 'LEAK_VERIFY_CODE'
const LEAK_IDENTIFIER = 'LEAK_IDENTIFIER'
const LEAK_USERNAME = 'LEAK_USERNAME'
const LEAK_PASS = 'LEAK_PASS'
const LEAK_JTI = 'LEAK_JTI'

const LEAK_MARKERS = [
  LEAK_FINISH,
  LEAK_REAUTH_TOKEN,
  LEAK_RESET_TOKEN,
  LEAK_VERIFY_CODE,
  LEAK_IDENTIFIER,
  LEAK_USERNAME,
  LEAK_PASS,
  LEAK_JTI,
] as const

const REQUEST_PATH = '/auth/password/forget/finish'

function createHarness() {
  const add = vi.fn(async (_process: unknown, _payload: unknown, _options?: unknown) => undefined)
  const repo = { create: vi.fn(async () => undefined) }
  const service = new AppErrorService(repo as never, { add } as never, new SharedMaskService())

  const request = {
    path: REQUEST_PATH,
    url: `${REQUEST_PATH}?resetToken=${LEAK_RESET_TOKEN}&code=LEAK_CODE`,
    method: 'POST',
    headers: {},
    body: {
      finish: LEAK_FINISH,
      reauthToken: LEAK_REAUTH_TOKEN,
      resetToken: LEAK_RESET_TOKEN,
      verifyCode: LEAK_VERIFY_CODE,
      identifier: LEAK_IDENTIFIER,
      userName: LEAK_USERNAME,
      password: LEAK_PASS,
      remark: 'keep-me',
    },
    params: {},
    query: { resetToken: LEAK_RESET_TOKEN },
    realIp: '203.0.113.9',
  } as unknown as IWalnutAdminExpressRequest

  const error = new Error(
    `duplicate key value violates unique constraint "uq_auth_session_jti"; Key (jti)=(${LEAK_JTI}) already exists.`,
  )
  error.name = 'QueryFailedError'
  error.stack = `QueryFailedError: duplicate key ... (jti)=(${LEAK_JTI})\n    at PostgresQueryRunner.query`

  const resData = {
    code: WalnutAdminConstAppResponseCode.INTERNAL_SERVER_ERROR,
    msg: 'internal',
  }

  return { service, add, request, error, resData }
}

function loggerText(call: unknown[] | undefined): string {
  return JSON.stringify(call ?? [])
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('error reporter：DB payload 不含活凭据 / jti', () => {
  it('body / query 与 message / stack 全路径脱敏，path 不带 query', async () => {
    const { service, add, request, error, resData } = createHarness()

    await service.addErrorQueue(request, resData as never, 500, error)

    expect(add).toHaveBeenCalledTimes(1)

    const payload = loggerText(add.mock.calls[0])
    for (const marker of LEAK_MARKERS) {
      expect(payload, `${marker} 不得写进 app_error 队列 payload`).not.toContain(marker)
    }

    const record = add.mock.calls[0]?.[1] as {
      path: string
      message: string
      stack: string
      payload: { body: string; params: string; query: string }
    }

    expect(record.path).toBe(REQUEST_PATH)
    expect(record.path).not.toContain('?')
    expect(record.message).toContain('[MASKED]')
    expect(record.stack).toContain('[MASKED]')

    expect(JSON.parse(record.payload.body)).toMatchObject({
      finish: '[MASKED]',
      reauthToken: '[MASKED]',
      resetToken: '[MASKED]',
      verifyCode: '[MASKED]',
      identifier: '[MASKED]',
      userName: '[MASKED]',
      // 非敏感字段保持可读
      remark: 'keep-me',
    })
    expect(JSON.parse(record.payload.query)).toEqual({ resetToken: '[MASKED]' })
  })
})
