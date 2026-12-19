import type { INestApplication } from '@nestjs/common'
import type { OpenAPIObject, ParameterObject, ResponseObject, SchemaObject } from '@nestjs/swagger'
import { DiscoveryModule } from '@nestjs/core'
import { Test } from '@nestjs/testing'
import { getDataSourceToken } from '@nestjs/typeorm'
import { WalnutAdminConstCookieKeys } from '@walnut-server/const/app/cookie'
import { WalnutPGConnectionName } from '@walnut-server/db'
import {
  SecuritySensitiveCheckResponseDTO,
  SecuritySensitiveService,
  WalnutAdminConstSecurityLevel,
  WalnutAdminConstSecuritySensitiveType,
  WalnutAdminConstVerifyMethod,
} from '@walnut-server/security'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createSwaggerDocument } from '@/common/swagger/swagger.document'
import { SecuritySensitiveController } from '../sensitive.controller'

/**
 * F-07：`GET /security/sensitive/check` 的必填 query 参数此前在 openapi 里是空数组，
 * 端点「文档层面不可调用」。
 *
 * 根因不是漏写装饰器，而是 union 字面量类型（`IWalnutAdminConstSecurityLevel`）经
 * `emitDecoratorMetadata` 反射成 `Object` —— @nestjs/swagger 只自动文档化反射型为
 * String / Number / Boolean 的 `@Query` 参数。所以断言必须落在文档产物上：
 * 单看装饰器源码看不出「最终 parameters 里到底有没有它」。
 */
describe('security/sensitive swagger 声明', () => {
  let app: INestApplication | undefined
  let document: OpenAPIObject
  let parameters: ParameterObject[]

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [DiscoveryModule],
      controllers: [SecuritySensitiveController],
      providers: [
        { provide: SecuritySensitiveService, useValue: {} },
        // verify 端点挂 @WalnutTx()（WalnutTxInterceptor 依赖 PG 连接）；文档形状用不到连接
        { provide: getDataSourceToken(WalnutPGConnectionName), useValue: {} },
      ],
    }).compile()

    app = moduleRef.createNestApplication()
    await app.init()

    document = createSwaggerDocument(app)
    parameters = (document.paths['/security/sensitive/check']?.get?.parameters ??
      []) as ParameterObject[]
  })

  afterAll(async () => {
    // beforeAll 失败时 app 未赋值：避免用「close undefined」掩盖真正的装配错误
    await app?.close()
  })

  function queryParameter(name: string) {
    const found = parameters.find((parameter) => parameter.name === name)
    expect(found, `query parameter ${name}`).toBeDefined()

    return found!
  }

  it('level 是必填 query 枚举（此前该 op 的 parameters 为空）', () => {
    const level = queryParameter('level')

    expect(level.in).toBe('query')
    expect(level.required).toBe(true)
    expect((level.schema as SchemaObject).enum).toEqual(
      Object.values(WalnutAdminConstSecurityLevel),
    )
  })

  it('type 是可选 query 枚举（与实现一致：不传也能调）', () => {
    const operationType = queryParameter('type')

    expect(operationType.in).toBe('query')
    expect(operationType.required).toBe(false)
    expect((operationType.schema as SchemaObject).enum).toEqual(
      Object.values(WalnutAdminConstSecuritySensitiveType),
    )
  })

  it('200 响应是项目壳 + SecuritySensitiveCheckResponseDTO（handler 本就 plainToInstance 它）', () => {
    const operation = document.paths['/security/sensitive/check']?.get
    if (!operation) throw new Error('该端点应已在 document.paths 里')

    expect(operation.summary).toBe('Check verification status for a security level')

    const responses = operation.responses as Record<string, ResponseObject>
    expect(Object.keys(responses)).toEqual(['200'])

    const responseSchema = responses['200']?.content?.['application/json']?.schema as SchemaObject
    const properties = (responseSchema.allOf as SchemaObject[])[0]?.properties as Record<
      string,
      SchemaObject
    >

    expect((properties.data as { $ref?: string }).$ref).toBe(
      `#/components/schemas/${SecuritySensitiveCheckResponseDTO.name}`,
    )
    expect(document.components?.schemas?.[SecuritySensitiveCheckResponseDTO.name]).toBeDefined()
  })

  it('该端点仍是登录态（bearer 声明同时生效）', () => {
    const operation = document.paths['/security/sensitive/check']?.get
    expect(operation?.security).toEqual([{ bearer: [] }])
  })
})

describe('security/sensitive verify：MFA verify 指标（仅 method=mfa）', () => {
  const USER = {
    userId: 'user-1',
    userName: 'spec-user',
    realm: 'admin',
    ct: 'admin-web',
  } as IWalnutAdminAccessTokenPayload

  const DTO = {
    level: WalnutAdminConstSecurityLevel.ACCOUNT_CRITICAL,
    operationType: WalnutAdminConstSecuritySensitiveType.IDENTITY_MANAGE,
    method: WalnutAdminConstVerifyMethod.MFA,
    credential: '123456',
  } as never

  function makeController(metrics?: { recordMfaVerify: ReturnType<typeof vi.fn> }) {
    const verifyAndIssueTicket = vi.fn(async () => ({
      ticket: 'st_test-ticket',
      expiresAt: Date.now() + 45_000,
    }))
    const controller = new SecuritySensitiveController(
      { verifyAndIssueTicket } as never,
      metrics as never,
    )
    return { controller, verifyAndIssueTicket, metrics }
  }

  function request(): IWalnutAdminExpressRequest {
    return {
      signedCookies: { [WalnutAdminConstCookieKeys.DEVICE_ID]: 'dev-1' },
    } as unknown as IWalnutAdminExpressRequest
  }

  it('mfa 校验成功 → factor=totp / success', async () => {
    const metrics = { recordMfaVerify: vi.fn() }
    const { controller, verifyAndIssueTicket } = makeController(metrics)

    await expect(
      controller.verify(USER, { em: {} } as never, request(), DTO),
    ).resolves.toMatchObject({ ticket: 'st_test-ticket' })

    expect(verifyAndIssueTicket).toHaveBeenCalledOnce()
    expect(metrics.recordMfaVerify).toHaveBeenCalledExactlyOnceWith({
      realm: 'admin',
      clientType: 'admin-web',
      factor: 'totp',
      success: true,
    })
  })

  it('备用码成功 → factor=backup_code / success', async () => {
    const metrics = { recordMfaVerify: vi.fn() }
    const { controller } = makeController(metrics)

    await controller.verify(USER, { em: {} } as never, request(), {
      ...(DTO as Record<string, unknown>),
      credential: 'ABCD-EFGH-IJKL',
    } as never)

    expect(metrics.recordMfaVerify).toHaveBeenCalledExactlyOnceWith({
      realm: 'admin',
      clientType: 'admin-web',
      factor: 'backup_code',
      success: true,
    })
  })

  it('mfa 失败 → 记 failure 并原样抛回异常；缺 realm/ct 时回落请求 AuthContext', async () => {
    const metrics = { recordMfaVerify: vi.fn() }
    const { controller, verifyAndIssueTicket } = makeController(metrics)
    const boom = new Error('sensitive mfa rejected')
    verifyAndIssueTicket.mockRejectedValueOnce(boom)
    const req = {
      ...request(),
      auth: { subject: { realm: 'admin', clientType: 'miniapp' } },
    } as unknown as IWalnutAdminExpressRequest

    await expect(
      controller.verify(
        { userId: 'user-1', userName: 'spec-user' } as IWalnutAdminAccessTokenPayload,
        { em: {} } as never,
        req,
        DTO,
      ),
    ).rejects.toBe(boom)

    expect(metrics.recordMfaVerify).toHaveBeenCalledExactlyOnceWith({
      realm: 'admin',
      clientType: 'miniapp',
      factor: 'totp',
      success: false,
    })
  })

  it('非 mfa 方式不记 MFA verify 指标', async () => {
    const metrics = { recordMfaVerify: vi.fn() }
    const { controller, verifyAndIssueTicket } = makeController(metrics)

    await controller.verify(USER, { em: {} } as never, request(), {
      ...(DTO as Record<string, unknown>),
      method: WalnutAdminConstVerifyMethod.EMAIL,
      credential: '123456',
    } as never)

    expect(verifyAndIssueTicket).toHaveBeenCalledOnce()
    expect(metrics.recordMfaVerify).not.toHaveBeenCalled()
  })
})
