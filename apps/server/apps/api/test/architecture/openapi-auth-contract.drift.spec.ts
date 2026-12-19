import type { OpenAPIObject } from '@nestjs/swagger'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { scanAuthorizationMatrix } from '../api/auth/authorization-matrix.scan'

/**
 * OpenAPI 契约的运行时形状门禁（读 check-in 的 `apps/server/openapi.json`，不连 DB）。
 *
 * - 登录 `AuthSuccessDTO` 必带 `sessionKey`；refresh / MFA / TOTP / WebAuthn 必须引用不含
 *   `sessionKey` 的 `AuthTokenRotationDTO`（旧实现让轮换端点复用登录 DTO，schema 说谎）；
 * - 权限 / 角色 / Device·Sign·CAP·Free 以 `x-walnut-*` 扩展出现在每个 operation；
 * - Google 与 refresh 必须声明请求体。
 *
 * 生成物没重新导出时本 spec 直接红（与 `openapi:check` / 前端类型生成同源）。
 */

interface IOperation {
  operationId?: string
  requestBody?: {
    required?: boolean
    content?: Record<string, { schema?: { $ref?: string } }>
  }
  responses?: Record<
    string,
    {
      content?: Record<string, { schema?: { allOf?: Array<{ properties?: Record<string, any> }> } }>
    }
  >
  [key: string]: unknown
}

const document = JSON.parse(
  readFileSync(join(process.cwd(), 'openapi.json'), 'utf8'),
) as OpenAPIObject

function operationOf(
  path: string,
  method: 'get' | 'post' | 'put' | 'patch' | 'delete',
): IOperation {
  const pathItem = document.paths?.[path] as Record<string, IOperation> | undefined
  const operation = pathItem?.[method]
  if (operation === undefined) throw new Error(`openapi.json 缺少 ${method.toUpperCase()} ${path}`)
  return operation
}

/** 本仓 200 响应统一包 `{ data, code, msg }`；数据形状在 allOf[0].properties.data */
function dataRefOf(operation: IOperation): string | undefined {
  const schema = operation.responses?.['200']?.content?.['application/json']?.schema
  const data = schema?.allOf?.[0]?.properties?.data as { $ref?: string } | undefined
  return data?.$ref
}

function requestBodyRefOf(operation: IOperation): string | undefined {
  return operation.requestBody?.content?.['application/json']?.schema?.$ref
}

function componentSchema(name: string): Record<string, any> {
  const schema = (document.components?.schemas as Record<string, any> | undefined)?.[name]
  if (schema === undefined) throw new Error(`openapi.json 缺少 components.schemas.${name}`)
  return schema
}

function extensionOf(operation: IOperation, key: string): unknown {
  return (operation as Record<string, unknown>)[key]
}

function operationEntries(): Array<{ path: string; method: string; operation: IOperation }> {
  const entries: Array<{ path: string; method: string; operation: IOperation }> = []
  for (const [path, item] of Object.entries(document.paths ?? {})) {
    for (const method of ['get', 'post', 'put', 'patch', 'delete', 'options', 'head']) {
      const operation = (item as Record<string, IOperation | undefined>)[method]
      if (operation !== undefined) entries.push({ path, method, operation })
    }
  }
  return entries
}

describe('openapi：登录 vs 轮换响应 DTO', () => {
  it('authSuccessDTO 仍要求 accessToken + sessionKey', () => {
    const schema = componentSchema('AuthSuccessDTO')
    expect(schema.required).toEqual(expect.arrayContaining(['accessToken', 'sessionKey']))
    expect(schema.properties?.sessionKey?.type).toBe('string')
  })

  it('authTokenRotationDTO 只要求 accessToken，且没有 sessionKey', () => {
    const schema = componentSchema('AuthTokenRotationDTO')
    expect(schema.required).toEqual(['accessToken'])
    expect(schema.properties?.sessionKey).toBeUndefined()
    expect(schema.properties?.refreshToken?.type).toBe('string')
  })

  it.each([
    ['refresh', '/auth/refresh', 'post'],
    ['mfa verify', '/auth/mfa/verify', 'post'],
    ['totp verify', '/system/user/mfa/totp/verify', 'post'],
    ['webauthn verify', '/system/user/mfa/webauthn/authenticate/verify', 'post'],
  ] as const)('%s 的 200 data 引用 AuthTokenRotationDTO', (_label, path, method) => {
    expect(dataRefOf(operationOf(path, method))).toBe('#/components/schemas/AuthTokenRotationDTO')
  })

  it.each([
    ['google', '/auth/google', 'post'],
    ['otp verify', '/auth/otp/verify', 'post'],
    ['opaque login finish', '/auth/opaque/user/login/finish', 'post'],
  ] as const)('%s 的 200 data 仍引用 AuthSuccessDTO', (_label, path, method) => {
    expect(dataRefOf(operationOf(path, method))).toBe('#/components/schemas/AuthSuccessDTO')
  })
})

describe('openapi：请求体补齐（Google / refresh）', () => {
  it('/auth/google 声明 credential 请求体', () => {
    const operation = operationOf('/auth/google', 'post')
    const body = requestBodyRefOf(operation)
    expect(body, 'Google 登录缺少 @ApiBody').toBe('#/components/schemas/AuthGoogleLoginDTO')

    const schema = componentSchema('AuthGoogleLoginDTO')
    expect(schema.required).toEqual(expect.arrayContaining(['credential']))
    expect(schema.properties?.credential?.type).toBe('string')
    expect(schema.properties?.clientType).toBeDefined()
  })

  it('/auth/refresh 声明 body.refreshToken（非浏览器端通道）', () => {
    const operation = operationOf('/auth/refresh', 'post')
    expect(requestBodyRefOf(operation), 'refresh 缺少 @ApiBody').toBe(
      '#/components/schemas/AuthRefreshDTO',
    )

    const schema = componentSchema('AuthRefreshDTO')
    expect(schema.properties?.refreshToken?.type).toBe('string')
    expect(schema.required ?? []).not.toContain('refreshToken')
  })
})

describe('openapi：授权 / 守卫扩展', () => {
  it('每个 operation 都声明 x-walnut-guards（jwt 三档 + 五个自由开关）', () => {
    const missing = operationEntries()
      .filter(({ operation }) => extensionOf(operation, 'x-walnut-guards') === undefined)
      .map(({ method, path }) => `${method.toUpperCase()} ${path}`)

    expect(missing, `以下 operation 缺少 x-walnut-guards：\n${missing.join('\n')}`).toEqual([])

    for (const { operation } of operationEntries()) {
      expect(extensionOf(operation, 'x-walnut-guards')).toMatchObject({
        jwt: expect.stringMatching(/^(free|optional|required)$/),
        device: expect.stringMatching(/^(free|required)$/),
        sign: expect.stringMatching(/^(free|required)$/),
        cap: expect.stringMatching(/^(free|required)$/),
        mfa: expect.stringMatching(/^(free|required)$/),
        lock: expect.stringMatching(/^(free|required)$/),
      })
    }
  })

  it.each([
    ['/auth/refresh', 'post', { jwt: 'free', sign: 'free', mfa: 'free', lock: 'free' }],
    [
      '/app/setting/public',
      'get',
      { jwt: 'free', device: 'free', sign: 'free', cap: 'free', lock: 'free' },
    ],
  ] as const)('%s 的守卫自由开关与装饰器一致', (path, method, expected) => {
    expect(extensionOf(operationOf(path, method), 'x-walnut-guards')).toMatchObject(expected)
  })

  it('@HasPermission handler 的 operation 带 x-walnut-permission', () => {
    expect(extensionOf(operationOf('/system/user', 'post'), 'x-walnut-permission')).toEqual(
      'system:user:create',
    )
  })

  it('每个被扫描到的 @HasPermission handler 的 operation 都有 permission（+ role）扩展', () => {
    const byOperationId = new Map(
      operationEntries()
        .map(({ operation }) => [operation.operationId, operation] as const)
        .filter(([operationId]) => operationId !== undefined),
    )

    const missing: string[] = []

    for (const item of scanAuthorizationMatrix()) {
      const operationId = item.handler.replace('.', '_')
      const operation = byOperationId.get(operationId)
      if (operation === undefined) {
        missing.push(`${item.handler} → openapi 缺 operationId ${operationId}`)
        continue
      }
      if (extensionOf(operation, 'x-walnut-permission') === undefined) {
        missing.push(`${item.handler} → 缺 x-walnut-permission`)
      }
      if (item.hasRole && extensionOf(operation, 'x-walnut-role') === undefined) {
        missing.push(`${item.handler} → 缺 x-walnut-role`)
      }
    }

    expect(missing, `以下 handler 的授权扩展没进 OpenAPI：\n${missing.join('\n')}`).toEqual([])
  })

  it('/auth/keys 用独立权限点（不再是 root/developer 角色门）', () => {
    const operation = operationOf('/auth/keys', 'get')
    expect(extensionOf(operation, 'x-walnut-permission')).toEqual('app:shared:vendor:keys')
    expect(extensionOf(operation, 'x-walnut-role')).toBeUndefined()
  })

  it('x-walnut-permission 的值形态非空（字符串或非空字符串数组）', () => {
    const malformed = operationEntries()
      .map(({ method, path, operation }) => ({
        label: `${method.toUpperCase()} ${path}`,
        value: extensionOf(operation, 'x-walnut-permission'),
      }))
      .filter(({ value }) => value !== undefined)
      .filter(({ value }) => {
        if (typeof value === 'string') return value.length === 0
        return (
          !Array.isArray(value) ||
          value.length === 0 ||
          value.some((item) => typeof item !== 'string' || item.length === 0)
        )
      })

    expect(malformed, `x-walnut-permission 形态不合法：${JSON.stringify(malformed)}`).toEqual([])
  })
})
