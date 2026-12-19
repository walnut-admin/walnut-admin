import type { IWalnutAdminClientPolicyFieldSources } from '@walnut/contract'
import { ClientType, createDefaultClientPolicy } from '@walnut/contract'
import { describe, expect, it } from 'vitest'
import { formatClientPolicyDiagnostics } from '../client-policy.diagnostics'

function sources(
  patch: Partial<IWalnutAdminClientPolicyFieldSources> = {},
): IWalnutAdminClientPolicyFieldSources {
  return {
    allowConcurrent: 'default',
    shareToken: 'default',
    maxSessions: 'default',
    onNewLogin: 'default',
    replaceScope: 'default',
    absoluteTtlSeconds: 'default',
    allowedLoginChannels: 'default',
    requireDevice: 'default',
    requireSign: 'default',
    requireCap: 'default',
    requireMfa: 'default',
    requireMfaSetup: 'default',
    status: 'default',
    ...patch,
  }
}

describe('formatClientPolicyDiagnostics：一行结构化 JSON', () => {
  it('包含每端每个字段的生效值与 source，不含换行', () => {
    const line = formatClientPolicyDiagnostics([
      {
        policy: createDefaultClientPolicy('admin', ClientType.ADMIN_WEB),
        sources: sources(),
        version: 1,
        updatedAt: new Date('2026-12-12T00:00:00.000Z'),
        effectiveAbsoluteTtlSeconds: 604800,
      },
    ])

    expect(line.includes('\n')).toBe(false)

    const parsed = JSON.parse(line) as {
      policies: Array<{
        clientType: string
        version: number
        updatedAt: string | null
        fields: Record<string, { value: unknown; source: string }>
      }>
    }

    const [policy] = parsed.policies
    expect(policy).toMatchObject({
      clientType: 'admin-web',
      version: 1,
      updatedAt: '2026-12-12T00:00:00.000Z',
    })
    expect(policy?.fields.maxSessions).toEqual({ value: 5, source: 'default' })
    expect(policy?.fields.absoluteTtlSeconds).toEqual({ value: 604800, source: 'default' })
    expect(policy?.fields.status).toEqual({ value: true, source: 'default' })
  })

  it('缺行端（version=0 / updatedAt=null）与 invalid 来源可表达', () => {
    const line = formatClientPolicyDiagnostics([
      {
        policy: createDefaultClientPolicy('app', ClientType.MINIAPP),
        sources: sources({ maxSessions: 'invalid', onNewLogin: 'env' }),
        version: 0,
        updatedAt: null,
        effectiveAbsoluteTtlSeconds: 2592000,
      },
    ])

    const parsed = JSON.parse(line) as {
      policies: Array<{
        version: number
        updatedAt: string | null
        fields: Record<string, { value: unknown; source: string }>
      }>
    }

    expect(parsed.policies[0]).toMatchObject({ version: 0, updatedAt: null })
    expect(parsed.policies[0]?.fields.maxSessions?.source).toBe('invalid')
    expect(parsed.policies[0]?.fields.onNewLogin?.source).toBe('env')
  })

  it('不输出 token / secret 形态字段（只保留白名单字段）', () => {
    const line = formatClientPolicyDiagnostics([
      {
        policy: createDefaultClientPolicy('admin', ClientType.ADMIN_WEB),
        sources: sources(),
        version: 1,
        updatedAt: null,
        effectiveAbsoluteTtlSeconds: 604800,
      },
    ])

    expect(line).not.toContain('accessToken')
    expect(line).not.toContain('secret')
    expect(line).not.toContain('password')
  })
})
