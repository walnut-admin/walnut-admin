import type { ConfigService } from '@nestjs/config'
import Sts20150401Module from '@alicloud/sts20150401'
import { cjsDefault } from '@walnut-server/utils/cjs-interop'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SharedAliService } from '../ali.service'

/**
 * STS 签发链路的对象键前缀与动作集接线（全局模型）：
 * - 所有用户默认只用本人前缀 `u/<userId>/`（对象资源 + 本人 ListObjects），不再有 bucket 级自动权限；
 * - 动作集由角色显式属性 `readOnlyOnly` 决定（只读角色只给只读动作）；
 * - 角色属性读取失败 → 按只读 fail-closed。
 * 单测只在 assumeRole 方法边界 spy；用 `vi.spyOn(Client.prototype, 'assumeRole')` 而非 vi.mock：
 * Vitest `isolate:false` 下真实 SDK 已被其它单测求值，vi.mock 失效会真打阿里云。
 */

interface IAssumeRoleRequestLike {
  policy?: string
  roleArn?: string
  roleSessionName?: string
}

const stsCalls: IAssumeRoleRequestLike[] = []

/** 与 ali.service 同一解包方式（CJS 默认导出互操作），拿到真实 Client 类 */
const StsClient = cjsDefault<typeof Sts20150401Module>(Sts20150401Module)

const FAKE_CREDENTIALS = {
  accessKeyId: 'test-access-key-id',
  accessKeySecret: 'test-access-key-secret',
  securityToken: 'test-security-token',
}

function installAssumeRoleSpy(): void {
  vi.spyOn(StsClient.prototype, 'assumeRole').mockImplementation(async (request) => {
    stsCalls.push(request)
    return { body: { credentials: FAKE_CREDENTIALS } } as unknown as Awaited<
      ReturnType<typeof StsClient.prototype.assumeRole>
    >
  })
}

const OSS_CONFIG = {
  region: 'cn-hangzhou',
  bucket: 'walnut-admin-test-bucket',
  id: 'test-ak',
  secret: 'test-sk',
  endPoint: 'sts.cn-hangzhou.aliyuncs.com',
  roleArn: 'acs:ram::1000000000000000:role/walnut-sts',
  roleSessionName: 'walnut-sts',
}

function createService(
  options: {
    readOnlyOnly?: boolean
    providerMissing?: boolean
    providerThrows?: boolean
  } = {},
): { service: SharedAliService; getRoles: ReturnType<typeof vi.fn> } {
  const configService = {
    get: (key: string) => (key === 'vendor.ali.OSS' ? OSS_CONFIG : undefined),
  } as unknown as ConfigService

  const getRoles = vi.fn(async () => {
    if (options.providerThrows === true) {
      throw new Error('authz down')
    }
    return {
      roleIds: ['role-1'],
      roleNames: ['role'],
      roleMode: 'combinable',
      effectiveRoleMode: 'combinable',
      currentRole: null,
      currentRoleName: 'role',
      mfaSetup: false,
      hasSuper: false,
      readOnlyOnly: options.readOnlyOnly ?? false,
      requiresMfa: true,
      readOnlyRoleIds: options.readOnlyOnly === true ? ['role-1'] : [],
    }
  })

  const provider =
    options.providerMissing === true
      ? undefined
      : ({ getRoles, getPermissions: vi.fn(), getDataScope: vi.fn() } as never)

  return { service: new SharedAliService(configService, provider), getRoles }
}

function payload() {
  return {
    userId: 'user-1',
    userName: 'tester',
    sid: 'sid-1',
    roleIds: ['role-1'],
    roleNames: ['role'],
    currentRole: 'role-1',
    currentRoleName: 'role',
    roleMode: 'combinable' as const,
    ct: 'admin-web' as const,
    mfaSetup: false,
    mfaVerified: false,
  } satisfies IWalnutAdminAccessTokenPayload
}

interface IPolicyStatement {
  Effect: string
  Action: string[]
  Resource: string[]
  Condition?: { StringLike: Record<string, string[]> }
}

interface IPolicy {
  Version: string
  Statement: IPolicyStatement[]
}

function lastPolicy(): IPolicy {
  const call = stsCalls[stsCalls.length - 1]
  const policy = call?.policy
  expect(
    typeof policy,
    'AssumeRoleRequest 必须带 policy（F-12 不许无 policy 继承角色的全量权限）',
  ).toBe('string')
  return JSON.parse(policy as string) as IPolicy
}

function resourcesOf(policy: IPolicy): string[] {
  return policy.Statement.flatMap((statement) => statement.Resource)
}

function actionsOf(policy: IPolicy): string[] {
  return policy.Statement.flatMap((statement) => statement.Action)
}

describe('sharedAliService.getSTSToken：本人前缀 + 角色属性动作集', () => {
  const bucket = OSS_CONFIG.bucket

  beforeEach(() => {
    stsCalls.length = 0
    installAssumeRoleSpy()
  })

  it('可写角色 → AssumeRole policy 只允许 u/<userId>/* 对象与本人前缀 ListObjects + 上传动作', async () => {
    const { service, getRoles } = createService({ readOnlyOnly: false })
    const result = await service.getSTSToken(payload())
    const policy = lastPolicy()

    expect(result).toEqual({
      accessKeyId: 'test-access-key-id',
      accessKeySecret: 'test-access-key-secret',
      stsToken: 'test-security-token',
      region: OSS_CONFIG.region,
      bucket: OSS_CONFIG.bucket,
    })
    expect(getRoles).toHaveBeenCalledWith('user-1', 'admin-web')

    expect(actionsOf(policy)).toEqual([
      'oss:GetObject',
      'oss:PutObject',
      'oss:AbortMultipartUpload',
      'oss:ListParts',
      'oss:ListObjects',
    ])
    expect(resourcesOf(policy)).toEqual([
      `acs:oss:*:*:${bucket}/u/user-1/*`,
      `acs:oss:*:*:${bucket}`,
    ])
    expect(resourcesOf(policy)).not.toContain(`acs:oss:*:*:${bucket}/*`)

    const listStatement = policy.Statement.find((statement) =>
      statement.Action.includes('oss:ListObjects'),
    )
    expect(listStatement?.Condition).toEqual({
      StringLike: { 'oss:Prefix': ['u/user-1/', 'u/user-1/*'] },
    })
  })

  it('只读角色（readOnlyOnly=true）→ 只读动作 + 本人前缀', async () => {
    const { service } = createService({ readOnlyOnly: true })
    await service.getSTSToken(payload())
    const policy = lastPolicy()

    expect(actionsOf(policy)).toEqual(['oss:GetObject', 'oss:ListObjects'])
    expect(resourcesOf(policy)).toEqual([
      `acs:oss:*:*:${bucket}/u/user-1/*`,
      `acs:oss:*:*:${bucket}`,
    ])
    expect(resourcesOf(policy)).not.toContain(`acs:oss:*:*:${bucket}/*`)
  })

  it('角色属性来源缺失 → 按只读 fail-closed（不给上传动作，仍锁本人前缀）', async () => {
    const { service } = createService({ providerMissing: true })
    await service.getSTSToken(payload())
    const policy = lastPolicy()

    expect(actionsOf(policy)).toEqual(['oss:GetObject', 'oss:ListObjects'])
    expect(resourcesOf(policy)).toEqual([
      `acs:oss:*:*:${bucket}/u/user-1/*`,
      `acs:oss:*:*:${bucket}`,
    ])
  })

  it('角色属性读取失败 → 按只读 fail-closed', async () => {
    const { service } = createService({ providerThrows: true })
    await service.getSTSToken(payload())
    const policy = lastPolicy()

    expect(actionsOf(policy)).toEqual(['oss:GetObject', 'oss:ListObjects'])
  })
})
