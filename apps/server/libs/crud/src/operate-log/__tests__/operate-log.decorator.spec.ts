import type { ExecutionContext } from '@nestjs/common'
import { WalnutAdminConstDecoratorLogOperateAction } from '@walnut-server/const/decorator/logOperate'
import { I18nContext } from 'nestjs-i18n'
import { firstValueFrom, of } from 'rxjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WalnutAdminInterceptorRequestOperateLog } from '../operate-log.decorator'

/**
 * operate-log 的 `requestData` 会经 `SysLogOperateDTOSafe` 暴露给 `LOG.OPERATE.READ`，
 * 是 DB 审计面而不是 stdout。`change-password/finish`、admin `password/update/finish` 的
 * `{ finish, reauthToken }` 必须与日志同口径脱敏；`finish` 是 OPAQUE registration record，
 * 与 `sys_user_identity.value` 是同一份凭据材料，拒绝分支的 `reauthToken` 仍是活的。
 */

const LEAK_FINISH = 'LEAK_FINISH'
const LEAK_REAUTH_TOKEN = 'LEAK_REAUTH_TOKEN'
const LEAK_RESET_TOKEN = 'LEAK_RESET_TOKEN'
const LEAK_VERIFY_CODE = 'LEAK_VERIFY_CODE'
const LEAK_IDENTIFIER = 'LEAK_IDENTIFIER'
const LEAK_USERNAME = 'LEAK_USERNAME'
const LEAK_VERIFIER = 'LEAK_VERIFIER'

const LEAK_MARKERS = [
  LEAK_FINISH,
  LEAK_REAUTH_TOKEN,
  LEAK_RESET_TOKEN,
  LEAK_VERIFY_CODE,
  LEAK_IDENTIFIER,
  LEAK_USERNAME,
  LEAK_VERIFIER,
] as const

const REQUEST_PATH = '/auth/opaque/user/change-password/finish'

function createHarness() {
  const writer = { create: vi.fn(async (_record: unknown) => ({ id: 'log-1' })) }
  const reflector = {
    get: vi
      .fn()
      .mockReturnValueOnce('修改口令')
      .mockReturnValueOnce(WalnutAdminConstDecoratorLogOperateAction.UPDATE)
      .mockReturnValueOnce('user.updatePassword'),
  }

  const interceptor = new WalnutAdminInterceptorRequestOperateLog(
    reflector as never,
    writer,
    { emit: vi.fn() } as never,
    { get: vi.fn(() => undefined) } as never,
    { getLocationFromBaidu: vi.fn(async () => 'somewhere') },
  )

  const request = {
    id: 'request-1',
    method: 'POST',
    path: REQUEST_PATH,
    // query 与 body 都带活凭据；operate-log 的 url 列同样不能落 query
    url: `${REQUEST_PATH}?reauthToken=${LEAK_REAUTH_TOKEN}`,
    httpVersion: '1.1',
    realIp: '203.0.113.7',
    os: 'test-os',
    browser: 'test-browser',
    params: {},
    query: { reauthToken: LEAK_REAUTH_TOKEN },
    body: {
      finish: LEAK_FINISH,
      reauthToken: LEAK_REAUTH_TOKEN,
      resetToken: LEAK_RESET_TOKEN,
      verifyCode: LEAK_VERIFY_CODE,
      identifier: LEAK_IDENTIFIER,
      userName: LEAK_USERNAME,
      verifier: LEAK_VERIFIER,
      remark: 'keep-me',
    },
    signedCookies: {},
    user: { userId: 'user-1', userName: 'operator' },
  }

  const context = {
    getHandler: () => ({}),
    getClass: () => class TestController {},
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({ statusCode: 200 }),
    }),
  } as unknown as ExecutionContext

  return { interceptor, writer, context }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('operate-log requestData：凭据 / 登录标识脱敏', () => {
  it('写库前掩码 finish / reauthToken / resetToken / 验证码 / 登录标识，url 不带 query', async () => {
    vi.spyOn(I18nContext, 'current').mockReturnValue({
      t: async (key: string) => key,
    } as never)

    const { interceptor, writer, context } = createHarness()

    await firstValueFrom(interceptor.intercept(context, { handle: () => of({ ok: true }) }))
    await vi.waitFor(() => expect(writer.create).toHaveBeenCalledTimes(1))

    const record = writer.create.mock.calls[0]?.[0] as {
      url: string
      requestData: Record<string, unknown>
      rawRequestData: unknown
    }

    const requestDataText = JSON.stringify(record.requestData)
    for (const marker of LEAK_MARKERS) {
      expect(requestDataText, `${marker} 不得写进 operate-log requestData`).not.toContain(marker)
      expect(JSON.stringify(record.rawRequestData), `${marker} 不得落 raw 旁路列`).not.toContain(
        marker,
      )
    }

    expect(record.requestData).toMatchObject({
      finish: '[MASKED]',
      reauthToken: '[MASKED]',
      resetToken: '[MASKED]',
      verifyCode: '[MASKED]',
      identifier: '[MASKED]',
      userName: '[MASKED]',
      verifier: '[MASKED]',
      // 非敏感字段保持可读
      remark: 'keep-me',
    })
    expect(record.url).toBe(REQUEST_PATH)
    expect(record.url).not.toContain('?')
  })
})
