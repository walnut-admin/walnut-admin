import type { NestExpressApplication } from '@nestjs/platform-express'
import type { WalnutRootUserFixture } from '../../helpers/auth-login'
import { randomUUID } from 'node:crypto'
import { AppTechCacheVerifyCodeService, AppTechRedisService } from '@walnut-server/cache'
import { AppSmsService } from '@walnut-server/sms'
import { UUID_PATTERN } from '@walnut/contract/id'
import { WalnutAdminConstAppResponseCode } from '@walnut/contract/response-code'
import { generate } from 'otplib'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  bodyOf,
  expectOk,
  WalnutApiClient,
  walnutCacheKey,
  walnutCachePrefix,
} from '../../helpers/api-client'
import { overrideAppSettings } from '../../helpers/app-settings'
import {
  cleanupRootUserFixture,
  obtainOpaqueReauthTicket,
  performHttpOpaqueLogin,
  registerRootUserFixture,
} from '../../helpers/auth-login'
import { EMAIL_SETTING_KEY, emailSetting } from '../../helpers/auth-policy-fixtures'
import { clearThrottlerState, createApiApp } from '../../helpers/create-api-app'
import { clearOtpSendQuota } from '../../helpers/otp-abuse'

/**
 * C 段：`system/user/identity` 的 `/:type/:purpose` 系 —— status / check→bind（OTP 真实闭环：check 经 Bull 队列投递邮件任务但不真发（测试环境无 worker），验证码落在 AUTH:VERIFY_CODE 缓存，用例从真实缓存通道读回）/ unbind / update / verify / send-code / update-status。
 * 修复面：
 * `POST list` 空 DTO 在 forbidUnknownValues 下曾恒 40099（"an unknown value..."）——DTO 补 @Allow 校验元数据后 20000（带不带 body 均可）；
 * bind 的 setAsSecurity 补 IsOptional：缺字段按默认 false 落库（不再 40099）；
 * update（rebind）的 null 判据改 `!= null`：partial DTO 未给键材料化成显式 null，旧 `!== undefined` 判据把 null 当「给了值」→ verified 分支恒拦 useVerifyEndpoint；
 * update-status 的守卫探测腿改容错（缺失身份跳过）：无 phone security 身份不再 40401，有 email security 身份即可正常抛 40119（SensitiveVerificationFailed）。
 * F-03 修复面：
 * `POST list` 直返实体数组，行实体（SysUserIdentityEntity）无 @Expose，被全局 ClassSerializer（excludeExtraneousValues）剥成 `[{}]`，与 swagger 声明双重不符；controller 补 plainToInstance(SysUserIdentityListResponseDTO, …)（AppMonitorUserController.list 同款），行 DTO = RealPickType 安全字段子集 —— `value`（AES-256-GCM 密文）与 `valueHash`（HMAC 查找键）自 wire 面剔除，spec 断言行字段面齐全且无两密文键。
 */

interface IdentityStatus {
  password: { set: boolean; lastChanged: string }
  phoneNumber: { bound: boolean; maskedValue: string | null; verified: boolean; status: boolean }
  emailAddress: { bound: boolean; maskedValue: string | null; verified: boolean; status: boolean }
}

// F-03：POST list 行形态（SysUserIdentityListItemDTO 安全字段子集；密文 value/valueHash 不在面内）
interface IdentityListRow {
  id: string
  userId: string
  type: string
  purpose: string
  maskedValue: string | null
  verified: boolean
  verifiedAt: string | null
  isPrimary: boolean
  status: boolean
  metadata: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

describe('C 段：system/user/identity 状态机（check/bind/verify/unbind）（真实 HTTP 全链）', () => {
  let app: NestExpressApplication
  let api: WalnutApiClient
  /** 第二个 root 用户（value 已占用的冲突路径用） */
  let apiB: WalnutApiClient
  let fixture: WalnutRootUserFixture | null = null
  let fixtureB: WalnutRootUserFixture | null = null

  const seed8 = randomUUID().slice(0, 8)
  const emailOf = (tag: string) => `identity-${seed8}-${tag}@example.com`
  let verifyCodeService: AppTechCacheVerifyCodeService

  /**
   * Round7：敏感操作改为「每次请求一次性 ticket」。不测试验证链的用例由测试客户端
   * 自动完成 40119 → challenge → 测试 ticket → 带 `X-Sign-Ticket` 重放一次（见
   * `WalnutApiClient.enableSensitiveAutoStepUp`）；断言 40119 的用例临时关闭该开关。
   * ticket 消费即焚，没有「撤销授权键」这回事。
   */
  async function grantSensitivePermission(): Promise<void> {
    // 兼容旧调用点：开关已在 beforeAll 打开，无需预置任何 Redis 键。
  }

  async function revokeSensitivePermission(): Promise<void> {
    // ticket 一次性消费，无需撤销。
  }

  /**
   * 登录身份移除 / 改绑 / 停用后 authzVersion INCR，旧 AT 下一次请求即 40120。
   * 用例继续用同一设备时走 refresh（RT 仍有效）换新 AT。
   */
  async function refreshAuth(): Promise<void> {
    const res = await api.root('POST', api.apiPath('/auth/refresh'))
    expectOk(res, 'refresh auth after identity credential change')
    const accessToken = bodyOf<{ accessToken: string }>(res).data.accessToken
    api.setAuth({ ...api.getAuth()!, accessToken })
  }

  beforeAll(async () => {
    app = await createApiApp()
    api = await WalnutApiClient.create(app)
    verifyCodeService = app.get(AppTechCacheVerifyCodeService)

    // 本 spec 断言 email/phone 初始未绑定并以 TOTP 作 step-up 锚点 → 不挂默认 security email。
    fixture = await registerRootUserFixture(app, api.pgDataSource, `uid-a-${seed8}`, {
      seedSecurityEmail: false,
    })
    fixtureB = await registerRootUserFixture(app, api.pgDataSource, `uid-b-${seed8}`, {
      seedSecurityEmail: false,
    })

    const tokens = await performHttpOpaqueLogin(api, app, fixture)
    api.setAuth(tokens)
    await api.seedMfaVerifiedCache(fixture.userId)
    api.enableSensitiveAutoStepUp()

    // Round7：进入 40119 需有可用验证方式；给 fixture 绑 TOTP 作常驻 mfa 锚点，
    // 既有 identity 状态机用例（未绑 security 邮箱时也会调高敏端点）语义不变。
    const enrollTicket = await obtainOpaqueReauthTicket(api, app, fixture)
    const gen = await api.root('POST', api.apiPath('/system/user/mfa/totp/generate'), {
      reauthToken: enrollTicket,
    })
    expectOk(gen, 'totp generate (sensitive availability anchor)')
    const generated = bodyOf<{ secret: string; totpId: string }>(gen).data
    const bind = await api.root('POST', api.apiPath('/system/user/mfa/totp/bind'), {
      name: 'uid-spec-anchor',
      code: await generate({ strategy: 'totp', secret: generated.secret }),
      tempTotpId: generated.totpId,
      reauthToken: enrollTicket,
    })
    expectOk(bind, 'totp bind (sensitive availability anchor)')

    // 第二客户端 + 第二登录（value 占用冲突的请求方）
    apiB = await WalnutApiClient.create(app)
    const tokensB = await performHttpOpaqueLogin(apiB, app, fixtureB)
    apiB.setAuth(tokensB)
    await apiB.seedMfaVerifiedCache(fixtureB.userId)
  })

  afterEach(async () => {
    await revokeSensitivePermission()
    vi.restoreAllMocks()
  })

  /** SCAN 清理本 run 前缀下的 OTP 防滥用键（冷却 / 标识 / IP / 设备 / 预算 / 失败锁） */
  async function clearOtpAbuseKeys(): Promise<void> {
    const redis = app.get(AppTechRedisService).getClient()
    const pattern = `${walnutCachePrefix()}_AUTH:OTP:*`
    const keys: string[] = []
    for await (const batch of redis.scanIterator({ MATCH: pattern, COUNT: 200 })) {
      const list = Array.isArray(batch) ? batch : [batch]
      keys.push(...list.filter((key): key is string => typeof key === 'string' && key !== ''))
    }
    if (keys.length > 0) await redis.del(keys)
  }

  beforeEach(async () => {
    await clearThrottlerState(app)
    await clearOtpSendQuota(app)
    await clearOtpAbuseKeys()
  })

  afterAll(async () => {
    if (api !== undefined && fixture !== null && fixtureB !== null) {
      await api.pgDataSource.query(
        'DELETE FROM sys_user_identity WHERE user_id = ANY($1::uuid[])',
        [[fixture.userId, fixtureB.userId]],
      )
      await api.pgDataSource.query('DELETE FROM sys_user WHERE id = ANY($1::uuid[])', [
        [fixture.userId, fixtureB.userId],
      ])
      await cleanupRootUserFixture(api.pgDataSource, fixture)
      await api.pgDataSource.query('DELETE FROM sys_device WHERE device_id = ANY($1::text[])', [
        [api.deviceId, apiB.deviceId],
      ])
      await api.cleanupWalnutCacheKeys(
        seed8,
        api.deviceId,
        apiB.deviceId,
        fixture.userId,
        fixtureB.userId,
      )
    }
    await app.close()
  })

  it('status/login 初始形态：password set=true（opaque 注册落的身份）、email/phone 未绑定', async () => {
    const res = await api.root('GET', api.apiPath('/system/user/identity/status/login'))
    expectOk(res, 'identity status login')

    const data = bodyOf<IdentityStatus>(res).data
    expect(data.password.set).toBe(true)
    expect(data.emailAddress).toEqual({
      bound: false,
      maskedValue: null,
      verified: false,
      status: false,
    })
    expect(data.phoneNumber).toEqual({
      bound: false,
      maskedValue: null,
      verified: false,
      status: false,
    })

    const statusSecurity = await api.root(
      'GET',
      api.apiPath('/system/user/identity/status/security'),
    )
    expectOk(statusSecurity, 'identity status security')
    expect(bodyOf<IdentityStatus>(statusSecurity).data.emailAddress.bound).toBe(false)
  })

  it('仅口令一种登录方式时解绑 password → 40000（keep-one 判据不再豁免 password）', async () => {
    // fixture 此刻只有 opaque 注册落的 password/login 身份（email 尚未绑定）
    await grantSensitivePermission()

    const res = await api.root('DELETE', api.apiPath('/system/user/identity/unbind/password/login'))
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((bodyOf(res) as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.unbindAtLeastOneLoginMethodRequired',
    )

    // 行未被删除
    const rows: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, 'password', 'login'],
    )
    expect(rows[0]?.c).toBe(1)
  })

  it('check → 20000 + 验证码落 AUTH:VERIFY_CODE 缓存（邮件任务进队列不真发）', async () => {
    const email = emailOf('bind')
    const res = await api.root(
      'POST',
      api.apiPath('/system/user/identity/check/emailAddress/login'),
      {
        identifier: email,
      },
    )
    expectOk(res, 'identity check')
    expect(bodyOf<boolean>(res).data).toBe(true)

    const code = await verifyCodeService.getVerifyCodeForAuthUserCache(
      fixture!.userId,
      email,
      'identity:login',
    )
    expect(code).not.toBeNull()
    expect(String(code)).toMatch(/^\d{4,8}$/)
  })

  it('bind：错码 → 40000（不成行）；缺 setAsSecurity 走默认 false；解绑后带 setAsSecurity 重绑 → security 身份同落', async () => {
    const email = emailOf('bind')
    // 上一用例已 check 过，缓存里有真码；这里故意错 —— bind 失败不成行
    const badBind = await api.root(
      'POST',
      api.apiPath('/system/user/identity/bind/emailAddress/login'),
      {
        identifier: email,
        verifyCode: '000000',
        setAsSecurity: false,
      },
    )
    expect(bodyOf(badBind).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    // 失败后 value 仍可 check（重发新码，缓存被刷新）
    const recheck = await api.root(
      'POST',
      api.apiPath('/system/user/identity/check/emailAddress/login'),
      {
        identifier: email,
      },
    )
    expectOk(recheck, 'identity recheck after failed bind')

    // ② 修复：缺 setAsSecurity 由 IsOptional 放行，默认 false → 正常绑定、不落 security 行
    const missingFlag = await api.root(
      'POST',
      api.apiPath('/system/user/identity/bind/emailAddress/login'),
      {
        identifier: email,
        verifyCode: String(
          await verifyCodeService.getVerifyCodeForAuthUserCache(
            fixture!.userId,
            email,
            'identity:login',
          ),
        ),
      },
    )
    expectOk(missingFlag, 'identity bind without setAsSecurity')
    expect(bodyOf<boolean>(missingFlag).data).toBe(true)

    const noSecurityRows: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, 'emailAddress', 'security'],
    )
    expect(noSecurityRows[0]?.c).toBe(0)

    // 解绑后重走 check→bind，验证 setAsSecurity=true 的 security 身份同落（后续 update-status
    // 用例依赖该 security 身份进入 40119 验证流程）。：unbind 需 account_critical
    // 敏感授权（此处直接预置授权键；无授权的 40119 面由独立用例覆盖）。
    await grantSensitivePermission()
    const unbindRes = await api.root(
      'DELETE',
      api.apiPath('/system/user/identity/unbind/emailAddress/login'),
    )
    expectOk(unbindRes, 'identity unbind before rebind')
    await refreshAuth()

    // 同一用例内第二次 check：清掉 OTP 冷却（真实环境 60s 内重发同标识被 42901 拦，
    // 这是防滥用闸门的预期行为；用例只为验证后续 setAsSecurity 重绑闭环）。
    await clearOtpAbuseKeys()
    const recheck2 = await api.root(
      'POST',
      api.apiPath('/system/user/identity/check/emailAddress/login'),
      {
        identifier: email,
      },
    )
    expectOk(recheck2, 'identity recheck before rebind with security')

    const bindRes = await api.root(
      'POST',
      api.apiPath('/system/user/identity/bind/emailAddress/login'),
      {
        identifier: email,
        verifyCode: String(
          await verifyCodeService.getVerifyCodeForAuthUserCache(
            fixture!.userId,
            email,
            'identity:login',
          ),
        ),
        setAsSecurity: true,
      },
    )
    expectOk(bindRes, 'identity bind')
    expect(bodyOf<boolean>(bindRes).data).toBe(true)

    // setAsSecurity + login purpose → security 身份同值落第二行
    const securityRows: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, 'emailAddress', 'security'],
    )
    expect(securityRows[0]?.c).toBe(1)

    // 绑定成功后再 check → 仍是同一 20000 接受形态（防枚举，不再回 identityAlreadyBound）
    // 且不重发验证码（已消费的码缓存保持空）。先清 OTP 冷却：本用例刚发过码，
    // 60s 内同标识重发会被 42901 闸门拦（属预期限流，与存在性无关）。
    await clearOtpAbuseKeys()
    const alreadyBound = await api.root(
      'POST',
      api.apiPath('/system/user/identity/check/emailAddress/login'),
      {
        identifier: email,
      },
    )
    expectOk(alreadyBound, 'identity recheck already bound')
    expect(bodyOf<boolean>(alreadyBound).data).toBe(true)
    expect(
      await verifyCodeService.getVerifyCodeForAuthUserCache(
        fixture!.userId,
        email,
        'identity:login',
      ),
    ).toBeNull()
  })

  it('status 回 bound=true + maskedValue（首字符+星号+末字符@domain）；行 id 形状（uuid）', async () => {
    const email = emailOf('bind')
    const statusRes = await api.root('GET', api.apiPath('/system/user/identity/status/login'))
    const status = bodyOf<IdentityStatus>(statusRes).data
    expect(status.emailAddress.bound).toBe(true)
    expect(status.emailAddress.verified).toBe(true)
    expect(status.emailAddress.status).toBe(true)
    // 掩码形态：local 首字符 + (len-2) 个星号 + local 末字符 @ domain
    const [local = ''] = email.split('@')
    expect(status.emailAddress.maskedValue).toBe(
      `${local.charAt(0)}${'*'.repeat(local.length - 2)}${local.charAt(local.length - 1)}@example.com`,
    )

    const rows: Array<{ id: string }> = await api.pgDataSource.query(
      'SELECT id FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, 'emailAddress', 'login'],
    )
    expect(rows[0]?.id).toMatch(UUID_PATTERN)
  })

  it('POST list → 20000 行形态（@Allow 可达；安全字段面齐全、无 value/valueHash 密文键）', async () => {
    const withBody = await api.root('POST', api.apiPath('/system/user/identity/list'), {})
    expectOk(withBody, 'identity list with body')

    const list = bodyOf<{ data: IdentityListRow[]; total: number }>(withBody).data
    expect(Array.isArray(list.data)).toBe(true)
    // total 是真实行计数（service 侧 identities.length），与 data 长度一致
    expect(list.total).toBe(list.data.length)
    expect(list.total).toBeGreaterThanOrEqual(1)

    // F-03：行此前被全局 ClassSerializer（excludeExtraneousValues）剥成 {}（行实体无 @Expose）。
    // 修复后行 = SysUserIdentityListItemDTO 安全字段子集 —— 密文面两键是本修复的验收核心：
    // value 是 AES-256-GCM 密文、valueHash 是 HMAC 查找键，均不得出现在 wire。
    const email = emailOf('bind')
    const [local = ''] = email.split('@')
    for (const row of list.data) {
      expect(row).not.toHaveProperty('value')
      expect(row).not.toHaveProperty('valueHash')
      expect(row.id).toMatch(UUID_PATTERN)
      expect(row.userId).toBe(fixture!.userId)
      expect(typeof row.type).toBe('string')
      expect(typeof row.purpose).toBe('string')
      expect(row.maskedValue === null || typeof row.maskedValue === 'string').toBe(true)
      expect(typeof row.verified).toBe('boolean')
      expect(typeof row.isPrimary).toBe('boolean')
      expect(typeof row.status).toBe('boolean')
      expect(typeof row.metadata).toBe('object')
      expect(row.metadata).not.toBeNull()
      expect(typeof row.createdAt).toBe('string')
      expect(typeof row.updatedAt).toBe('string')
    }

    // email login 行与 status 端点对拍：maskedValue 掩码形态（首字符+星号+末字符@domain）、
    // verified/verifiedAt 已随 bind 闭环落库
    const emailRow = list.data.find((row) => row.type === 'emailAddress' && row.purpose === 'login')
    expect(emailRow).toBeDefined()
    expect(emailRow!.maskedValue).toBe(
      `${local.charAt(0)}${'*'.repeat(local.length - 2)}${local.charAt(local.length - 1)}@example.com`,
    )
    expect(emailRow!.verified).toBe(true)
    expect(emailRow!.verifiedAt).toEqual(expect.any(String))

    const noBody = await api.root('POST', api.apiPath('/system/user/identity/list'))
    expectOk(noBody, 'identity list without body')
  })

  it('value 已被他人占用：另一用户 check 仍为同一 20000 接受形态（不泄露且不发码）；bind 仍被拦', async () => {
    const email = emailOf('bind')

    // 防枚举：check 对新值 / 已占用值 / 自己已绑定值返回完全相同的
    // 成功壳（20000 + data=true），不在响应中泄露目标是否存在 / 归属谁。
    const checkRes = await apiB.root(
      'POST',
      apiB.apiPath('/system/user/identity/check/emailAddress/login'),
      {
        identifier: email,
      },
    )
    expectOk(checkRes, 'identity check used-value stays accepted')
    expect(bodyOf<boolean>(checkRes).data).toBe(true)
    // 不给已占用目标发真实验证码（缓存无 B 用户作用域的码）
    expect(
      await verifyCodeService.getVerifyCodeForAuthUserCache(
        fixtureB!.userId,
        email,
        'identity:login',
      ),
    ).toBeNull()

    // 唯一性仍在 bind 侧原子执行：无论是否猜码都 40000
    const bindRes = await apiB.root(
      'POST',
      apiB.apiPath('/system/user/identity/bind/emailAddress/login'),
      {
        identifier: email,
        verifyCode: '123456',
        setAsSecurity: false,
      },
    )
    expect(bodyOf(bindRes).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
  })

  it('防枚举不变量：新值与已占用值的 check 响应状态/壳/业务码/数据完全同形', async () => {
    const newEmail = emailOf('uniform-new')
    const usedEmail = emailOf('bind')

    const newRes = await apiB.root(
      'POST',
      apiB.apiPath('/system/user/identity/check/emailAddress/login'),
      { identifier: newEmail },
    )
    const usedRes = await apiB.root(
      'POST',
      apiB.apiPath('/system/user/identity/check/emailAddress/login'),
      { identifier: usedEmail },
    )

    expect(newRes.status).toBe(usedRes.status)
    expect(bodyOf(newRes).code).toBe(WalnutAdminConstAppResponseCode.SUCCESS)
    expect(bodyOf(usedRes).code).toBe(bodyOf(newRes).code)
    expect(bodyOf<boolean>(newRes).data).toBe(true)
    expect(bodyOf<boolean>(usedRes).data).toBe(true)
    expect(Object.keys(bodyOf(newRes)).sort()).toEqual(Object.keys(bodyOf(usedRes)).sort())
    // 新值真实收到码；已占用值不落码
    expect(
      await verifyCodeService.getVerifyCodeForAuthUserCache(
        fixtureB!.userId,
        newEmail,
        'identity:login',
      ),
    ).not.toBeNull()
    expect(
      await verifyCodeService.getVerifyCodeForAuthUserCache(
        fixtureB!.userId,
        usedEmail,
        'identity:login',
      ),
    ).toBeNull()
  })

  it('OTP 闸门：email sendEnable=0 → check / send-code 均 50301 且不发码', async () => {
    const restore = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ sendEnable: 0 }),
    })
    try {
      const email = emailOf('disabled')
      const checkRes = await api.root(
        'POST',
        api.apiPath('/system/user/identity/check/emailAddress/login'),
        { identifier: email },
      )
      expect(bodyOf(checkRes).code).toBe(
        WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
      )
      expect(
        await verifyCodeService.getVerifyCodeForAuthUserCache(
          fixture!.userId,
          email,
          'identity:login',
        ),
      ).toBeNull()

      // send-code 同样被通道开关拦住（已有未验证身份行：复用上例已验证 email 行）
      const boundEmail = emailOf('bind')
      await verifyCodeService.delVerifyCodeForAuthUserCache(
        fixture!.userId,
        boundEmail,
        'identity:login',
      )
      const sendRes = await api.root(
        'POST',
        api.apiPath('/system/user/identity/send-code/emailAddress/login'),
      )
      expect(bodyOf(sendRes).code).toBe(
        WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
      )
      expect(
        await verifyCodeService.getVerifyCodeForAuthUserCache(
          fixture!.userId,
          boundEmail,
          'identity:login',
        ),
      ).toBeNull()
    } finally {
      await restore()
    }
  })

  it('OTP 闸门：SMS sendEnable=0 → check 50301 且短信不投递', async () => {
    const restore = await overrideAppSettings(app, {
      'app.auth.phone': emailSetting({ sendEnable: 0 }),
    })
    const smsSendSpy = vi.spyOn(AppSmsService.prototype, 'sendVerifyCodeTextMessage')
    try {
      const phone = `139${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`
      const res = await api.root(
        'POST',
        api.apiPath('/system/user/identity/check/phoneNumber/login'),
        { identifier: phone },
      )
      expect(bodyOf(res).code).toBe(
        WalnutAdminConstAppResponseCode.SERVICE_UNAVAILABLE_ENDPOINT_DOWN,
      )
      expect(smsSendSpy).not.toHaveBeenCalled()
    } finally {
      await restore()
    }
  })

  it('OTP 闸门：check 冷却（同一标识二次 → 42901 cooldown）且不写新码', async () => {
    const email = emailOf('cooldown')
    const first = await api.root(
      'POST',
      api.apiPath('/system/user/identity/check/emailAddress/login'),
      { identifier: email },
    )
    expectOk(first, 'identity check first')

    const second = await api.root(
      'POST',
      api.apiPath('/system/user/identity/check/emailAddress/login'),
      { identifier: email },
    )
    expect(bodyOf(second).code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED)
    expect((bodyOf<{ meta?: { dimension?: string } }>(second).meta ?? {}).dimension).toBe(
      'cooldown',
    )
  })

  it('OTP 闸门：通道日预算 dailyLimit=1 → 第二次发码 42901 daily-budget 且不落码', async () => {
    const day = new Date().toISOString().slice(0, 10)
    const redis = app.get(AppTechRedisService).getClient()
    await redis.del(walnutCacheKey(`AUTH:OTP:BUDGET:email:${day}`))

    const restore = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ dailyLimit: 1 }),
    })
    try {
      const firstEmail = emailOf('budget-a')
      const secondEmail = emailOf('budget-b')

      const first = await api.root(
        'POST',
        api.apiPath('/system/user/identity/check/emailAddress/login'),
        { identifier: firstEmail },
      )
      expectOk(first, 'identity check budget #1')

      const second = await api.root(
        'POST',
        api.apiPath('/system/user/identity/check/emailAddress/login'),
        { identifier: secondEmail },
      )
      expect(bodyOf(second).code).toBe(
        WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS_RATE_LIMITED,
      )
      expect((bodyOf<{ meta?: { dimension?: string } }>(second).meta ?? {}).dimension).toBe(
        'daily-budget',
      )
      expect(
        await verifyCodeService.getVerifyCodeForAuthUserCache(
          fixture!.userId,
          secondEmail,
          'identity:login',
        ),
      ).toBeNull()
    } finally {
      await restore()
    }
  })

  it('OTP 闸门：send-code 也挂动态 throttle（sendLimit=1 → 第二次 42900）', async () => {
    const restore = await overrideAppSettings(app, {
      [EMAIL_SETTING_KEY]: emailSetting({ sendLimit: 1, sendTtl: 600 }),
    })
    try {
      await verifyCodeService.delVerifyCodeForAuthUserCache(
        fixture!.userId,
        emailOf('bind'),
        'identity:login',
      )
      const first = await api.root(
        'POST',
        api.apiPath('/system/user/identity/send-code/emailAddress/login'),
      )
      expectOk(first, 'identity send-code #1')

      const second = await api.root(
        'POST',
        api.apiPath('/system/user/identity/send-code/emailAddress/login'),
      )
      expect(bodyOf(second).code).toBe(WalnutAdminConstAppResponseCode.TOO_MANY_REQUESTS)
    } finally {
      await restore()
    }
  })

  it('update / unbind 未授权 → 40119（敏感守卫与 status 同级）', async () => {
    api.enableSensitiveAutoStepUp(false)
    try {
      // 无授权键：两条路径都在守卫层被拦（40119），不进入 service
      const updateRes = await api.root(
        'PUT',
        api.apiPath('/system/user/identity/update/emailAddress/login'),
        {
          value: emailOf('unauthorized'),
        },
      )
      expect(bodyOf(updateRes).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      )

      const unbindRes = await api.root(
        'DELETE',
        api.apiPath('/system/user/identity/unbind/emailAddress/login'),
      )
      expect(bodyOf(unbindRes).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      )

      // 身份行未被改动（update 的 value 仍是上例绑定的值）
      const rows: Array<{ c: number }> = await api.pgDataSource.query(
        'SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
        [fixture!.userId, 'emailAddress', 'login'],
      )
      expect(rows[0]?.c).toBe(1)
    } finally {
      api.enableSensitiveAutoStepUp(true)
    }
  })

  it('update（rebind）→ 20000 改值并回 verified=false（null 判据改 != null；需敏感授权）', async () => {
    const newEmail = emailOf('bind2')
    await grantSensitivePermission()

    // ③ 修复：partial DTO 未给键材料化成显式 null，旧 `!== undefined` 把 null 当「给了值」
    // → verified 分支恒拦 useVerifyEndpoint。改 `!= null` 后 `{value}` 可到改值逻辑。
    const valueOnly = await api.root(
      'PUT',
      api.apiPath('/system/user/identity/update/emailAddress/login'),
      {
        value: newEmail,
      },
    )
    expectOk(valueOnly, 'identity update value only')
    expect(bodyOf<boolean>(valueOnly).data).toBe(true)
    await refreshAuth()

    const rows: Array<{ value: string | null; verified: boolean }> = await api.pgDataSource.query(
      'SELECT value, verified FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, 'emailAddress', 'login'],
    )
    expect(rows[0]?.verified).toBe(false)

    // 显式 verified=true 仍走 useVerifyEndpoint 拒绝（另一新值，避免先撞 identityAlreadyUsed）
    const withVerified = await api.root(
      'PUT',
      api.apiPath('/system/user/identity/update/emailAddress/login'),
      {
        value: emailOf('bind3'),
        verified: true,
      },
    )
    expect(bodyOf(withVerified).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)
    expect((bodyOf(withVerified) as unknown as { _devMsg?: string })._devMsg).toBe(
      'business.auth.useVerifyEndpoint',
    )

    // 值仍停在 bind2（withVerified 请求未落改值）
    const rowsAfter: Array<{ value: string | null; verified: boolean }> =
      await api.pgDataSource.query(
        'SELECT value, verified FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
        [fixture!.userId, 'emailAddress', 'login'],
      )
    expect(rowsAfter[0]?.verified).toBe(false)
  })

  it('send-code/verify 闭环：未验证态（上例 update 已回 false）→ 码进缓存 → 错码 40000 → 对码 verified=true', async () => {
    // 上例 update 已把行置 verified=false；这里再按真实列语义确认一次（幂等）
    await api.pgDataSource.query(
      'UPDATE sys_user_identity SET verified = false, verified_at = NULL WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, 'emailAddress', 'login'],
    )

    const sendRes = await api.root(
      'POST',
      api.apiPath('/system/user/identity/send-code/emailAddress/login'),
    )
    expectOk(sendRes, 'identity send-code')

    // send-code 解密的是行上现值（上例 update 后的新 identifier）
    const code = await verifyCodeService.getVerifyCodeForAuthUserCache(
      fixture!.userId,
      emailOf('bind2'),
      'identity:login',
    )
    expect(code).not.toBeNull()

    const badVerify = await api.root(
      'POST',
      api.apiPath('/system/user/identity/verify/emailAddress/login'),
      {
        verifyCode: '000000',
      },
    )
    expect(bodyOf(badVerify).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST)

    const verifyRes = await api.root(
      'POST',
      api.apiPath('/system/user/identity/verify/emailAddress/login'),
      {
        verifyCode: String(code),
      },
    )
    expectOk(verifyRes, 'identity verify')

    const rows: Array<{ verified: boolean }> = await api.pgDataSource.query(
      'SELECT verified FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, 'emailAddress', 'login'],
    )
    expect(rows[0]?.verified).toBe(true)
  })

  it('update-status → 40119（探测腿容错跳过缺失身份，email security 身份使验证流程可达）', async () => {
    api.enableSensitiveAutoStepUp(false)
    try {
      // phoneNumber/security 身份缺失 → 探测腿跳过（不再 getIdentityOrThrow → 40401）；
      // password 通道已摘除；email security 身份在 → availableMethods=[email] →
      // SensitiveOperationGuard 抛 40119（SensitiveVerificationFailed），前端据此走验证流程。
      const res = await api.root(
        'PUT',
        api.apiPath('/system/user/identity/status/emailAddress/login'),
        {
          status: false,
        },
      )
      expect(bodyOf(res).code).toBe(
        WalnutAdminConstAppResponseCode.UNAUTHORIZED_SENSITIVE_VERIFICATION_REQUIRED,
      )
    } finally {
      api.enableSensitiveAutoStepUp(true)
    }
  })

  it('unbind → 删行；status 回未绑定；再 unbind → 40401（需敏感授权）', async () => {
    await grantSensitivePermission()
    const unbindRes = await api.root(
      'DELETE',
      api.apiPath('/system/user/identity/unbind/emailAddress/login'),
    )
    expectOk(unbindRes, 'identity unbind login')
    await refreshAuth()

    const rows: Array<{ c: number }> = await api.pgDataSource.query(
      'SELECT count(*)::int AS c FROM sys_user_identity WHERE user_id = $1 AND type = $2 AND purpose = $3',
      [fixture!.userId, 'emailAddress', 'login'],
    )
    expect(rows[0]?.c).toBe(0)

    const statusRes = await api.root('GET', api.apiPath('/system/user/identity/status/login'))
    expect(bodyOf<IdentityStatus>(statusRes).data.emailAddress.bound).toBe(false)

    const reunbind = await api.root(
      'DELETE',
      api.apiPath('/system/user/identity/unbind/emailAddress/login'),
    )
    expect(bodyOf(reunbind).code).toBe(WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND)
  })

  it('参数守卫：非法 purpose 枚举 → 40099', async () => {
    const res = await api.root('GET', api.apiPath('/system/user/identity/status/unknown-purpose'))
    expect(bodyOf(res).code).toBe(WalnutAdminConstAppResponseCode.BAD_REQUEST_DATA_ERROR)
  })
})
