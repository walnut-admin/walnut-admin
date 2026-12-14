import type { NestExpressApplication } from '@nestjs/platform-express'
import type { AccountMatrix } from '../../api/helpers/account-matrix'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { generate } from 'otplib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  cleanupAccountMatrix,
  loginMatrixAccount,
  seedAccountMatrix,
} from '../../api/helpers/account-matrix'
import { bodyOf, expectOk, WalnutApiClient } from '../../api/helpers/api-client'
import { attemptHttpOpaqueLogin } from '../../api/helpers/auth-login'
import { createApiApp } from '../../api/helpers/create-api-app'

/**
 * 账号矩阵夹具自检（`api/helpers/account-matrix.ts`）。
 *
 * 这一份不是业务用例，而是夹具的「可重复 + 行为符合预期」回归：
 * - 固定 UUID 的账号能真实登录；
 * - 角色权限按 seed 角色 / 矩阵角色落进 `permissionStrings`；
 * - 禁用账号登录被 40104 拒绝；
 * - TOTP 账号的密文 secret 能被服务真实解密并完成 verify（不依赖绑定流程）。
 */
describe('account matrix fixture（集成库）', () => {
  let app: NestExpressApplication
  let matrix: AccountMatrix
  const deviceIds: string[] = []

  beforeAll(async () => {
    // API 级装配：URI 版本化 + ValidationPipe，WalnutApiClient 的 `/{prefix}/v{version}` 才能打通
    app = await createApiApp()
    matrix = await seedAccountMatrix(app)
  })

  afterAll(async () => {
    if (matrix !== undefined) {
      await cleanupAccountMatrix(app, matrix, { deviceIds })
    }
    await app?.close()
  })

  it('root：真实登录 + GET /auth/permissions 20000', async () => {
    const api = await WalnutApiClient.create(app)
    deviceIds.push(api.deviceId)

    await loginMatrixAccount(app, api, matrix.accounts.root)

    const res = await api.root('GET', api.apiPath('/auth/permissions'))
    expectOk(res, 'matrix root permissions')
  })

  it('受限委派管理员：permissionStrings 含 user:update，不含 role:update', async () => {
    const api = await WalnutApiClient.create(app)
    deviceIds.push(api.deviceId)

    await loginMatrixAccount(app, api, matrix.accounts.delegatedAdmin)

    const res = await api.root('GET', api.apiPath('/auth/permissions'))
    expectOk(res, 'matrix delegated admin permissions')

    const data = bodyOf<{ permissionStrings: string[] }>(res).data
    expect(data.permissionStrings).toContain('system:user:update')
    expect(data.permissionStrings).not.toContain('system:role:update')
  })

  it('禁用账号：登录被拒（40103/40104，取决于拒绝发生在口令还是状态检查）', async () => {
    const api = await WalnutApiClient.create(app)
    deviceIds.push(api.deviceId)

    const attempt = await attemptHttpOpaqueLogin(api, app, matrix.accounts.disabled)
    // 口令身份与状态检查的先后取决于登录链实现：两者都是「被拒」，但错误码不同
    expect([
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_INVALID_CREDENTIALS,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_ACCOUNT_BANNED,
    ]).toContain(attempt.code)
  })

  it('TOTP 账号：受保护端点先 40114/40115，现算 6 位码 verify 后放行', async () => {
    const api = await WalnutApiClient.create(app)
    deviceIds.push(api.deviceId)

    const account = matrix.accounts.totp
    if (account.mfa?.secret === undefined) {
      throw new Error('[account-matrix] totp 账号应带 secret')
    }

    await loginMatrixAccount(app, api, account)

    const blocked = await api.root('GET', api.apiPath('/system/user/me/profile'))
    expect([
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_REQUIRED,
      WalnutAdminConstAppResponseCode.UNAUTHORIZED_MFA_VERIFY_FAILED,
    ]).toContain(bodyOf(blocked).code)

    const code = await generate({ strategy: 'totp', secret: account.mfa.secret })
    const verified = await api.root('POST', api.apiPath('/system/user/mfa/totp/verify'), {
      code,
      trusted: false,
    })
    expectOk(verified, 'matrix totp verify')

    const passed = await api.root('GET', api.apiPath('/system/user/me/profile'))
    expectOk(passed, 'matrix totp profile after verify')
  })
})
