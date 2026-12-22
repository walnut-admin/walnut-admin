import type { ConfigService } from '@nestjs/config'
import Sts20150401Module from '@alicloud/sts20150401'
import { cjsDefault } from '@walnut-server/utils/cjs-interop'
import { Realm, Role } from '@walnut/contract'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SharedAliService } from '../ali.service'

/**
 * Round17：STS 签发链路的对象键前缀（F-12 应用端开放）。
 *
 * `ali.policy.spec.ts` 覆盖纯函数；这里补「service 真的把解析出的前缀传进 AssumeRole policy」
 * 的接线断言，防止有人只改 policy 忘了接 user.realm：
 * - app realm（含 app-user / visitor）→ policy 只允许 `u/<userId>/*` 与本人前缀 ListObjects；
 * - admin realm（admin / developer）→ 维持 bucket 级 Action 白名单（现有 OSSUpload 对象键
 *   `${folder}/${fileName}` 不含 userId，硬收窄会把 admin 上传打坏）。
 *
 * 阿里云 SDK 是外部依赖，单测只在 `assumeRole` 方法边界做 spy，不发真实网络请求。
 *
 * 为什么用 `vi.spyOn(Client.prototype, 'assumeRole')` 而不是 `vi.mock('@alicloud/sts20150401')`：
 * 仓内 Vitest 预设是 `isolate: false`（同一 worker 复用模块图）；其它单测会先 import
 * `@walnut-server/app-domain` 桶（转出 ali.service → 真实 SDK），到本文件时真实模块已被求值，
 * `vi.mock` 不会再生效 → 真实打出阿里云 STS（`InvalidAccessKeyId.NotFound`）。spy 原型方法对
 * 模块加载顺序不敏感；`restoreMocks: true` 会在每个用例前还原。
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
    stsCalls.push(request as unknown as IAssumeRoleRequestLike)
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

function createService(): SharedAliService {
  const configService = {
    get: (key: string) => (key === 'vendor.ali.OSS' ? OSS_CONFIG : undefined),
  } as unknown as ConfigService

  return new SharedAliService(configService)
}

function payload(realm: 'admin' | 'app', currentRoleName: string) {
  return {
    userId: 'user-1',
    userName: 'tester',
    sid: 'sid-1',
    roleIds: ['role-1'],
    roleNames: [currentRoleName],
    currentRole: 'role-1',
    currentRoleName,
    roleMode: 'combinable' as const,
    realm,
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

describe('SharedAliService.getSTSToken：app realm 用户前缀收窄（Round17）', () => {
  const bucket = OSS_CONFIG.bucket

  beforeEach(() => {
    stsCalls.length = 0
    installAssumeRoleSpy()
  })

  it('app-user → AssumeRole policy 只允许 u/<userId>/* 对象与本人前缀 ListObjects', async () => {
    const result = await createService().getSTSToken(payload(Realm.APP, 'app-user'))
    const policy = lastPolicy()

    expect(result).toEqual({
      accessKeyId: 'test-access-key-id',
      accessKeySecret: 'test-access-key-secret',
      stsToken: 'test-security-token',
      region: OSS_CONFIG.region,
      bucket: OSS_CONFIG.bucket,
    })

    expect(policy.Statement.flatMap((statement) => statement.Action)).toEqual([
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

  it.each([
    ['app-user', 'app-user'],
    ['visitor', Role.VISITOR],
    ['自定义 app 角色', 'app-operator'],
  ])('app realm %s → 都锁在 u/user-1/ 前缀（不因角色名放宽）', async (_label, currentRoleName) => {
    await createService().getSTSToken(payload(Realm.APP, currentRoleName))
    const policy = lastPolicy()

    expect(resourcesOf(policy)).toEqual([
      `acs:oss:*:*:${bucket}/u/user-1/*`,
      `acs:oss:*:*:${bucket}`,
    ])
    expect(resourcesOf(policy)).not.toContain(`acs:oss:*:*:${bucket}/*`)
  })

  it('admin realm（admin / developer）→ 仍传 null，bucket 级 Action 白名单保持原语义', async () => {
    for (const currentRoleName of [Role.ADMIN, Role.DEVELOPER]) {
      await createService().getSTSToken(payload(Realm.ADMIN, currentRoleName))
      const policy = lastPolicy()

      expect(resourcesOf(policy)).toEqual([`acs:oss:*:*:${bucket}/*`, `acs:oss:*:*:${bucket}`])
      expect(policy.Statement.every((statement) => statement.Condition === undefined)).toBe(true)
    }
  })

  it('admin realm visitor → 仍只读 + bucket 级（现有语义，不因 Round17 改变）', async () => {
    await createService().getSTSToken(payload(Realm.ADMIN, Role.VISITOR))
    const policy = lastPolicy()

    expect(policy.Statement.flatMap((statement) => statement.Action)).toEqual([
      'oss:GetObject',
      'oss:ListObjects',
    ])
    expect(resourcesOf(policy)).toEqual([`acs:oss:*:*:${bucket}/*`, `acs:oss:*:*:${bucket}`])
  })
})
