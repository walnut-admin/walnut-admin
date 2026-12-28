import { describe, expect, it } from 'vitest'
import {
  buildAliOSSStsPolicy,
  buildAliOSSUserObjectKeyPrefix,
  resolveAliOSSObjectKeyPrefix,
} from '../ali.policy'

/**
 * ALI STS 最小权限 policy（全局模型）：所有用户默认只用本人前缀 `u/<userId>/`；
 * 动作集由显式角色属性 `readOnly`（is_read_only）决定；不再有 bucket 级自动权限。
 *
 * 底线是**不许再出现 fail-open**：任何 statement 的 Resource 都不许是裸 *；
 * bucket 缺失 / userId 非法时必须抛错而不是退回 * 或 bucket 级。
 */

const BUCKET = 'walnut-admin-test'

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

function parsePolicy(policy: string) {
  return JSON.parse(policy) as IPolicy
}

function actionsOf(policy: IPolicy) {
  return policy.Statement.flatMap((statement) => statement.Action)
}

function resourcesOf(policy: IPolicy) {
  return policy.Statement.flatMap((statement) => statement.Resource)
}

describe('buildAliOSSStsPolicy：readOnly 动作集', () => {
  it('readOnly=true → 只有 GetObject / ListObjects', () => {
    const policy = parsePolicy(
      buildAliOSSStsPolicy({
        readOnly: true,
        bucket: BUCKET,
        objectKeyPrefix: 'u/user-1/',
      }),
    )

    expect(policy.Version).toBe('1')
    expect(actionsOf(policy)).toEqual(['oss:GetObject', 'oss:ListObjects'])
    expect(actionsOf(policy)).not.toContain('oss:PutObject')
    expect(actionsOf(policy)).not.toContain('oss:DeleteObject')
  })

  it('readOnly=false → 只拿到本 bucket 内的读写上传动作（含分片续传/中止），不给删除', () => {
    const policy = parsePolicy(
      buildAliOSSStsPolicy({
        readOnly: false,
        bucket: BUCKET,
        objectKeyPrefix: 'u/user-1/',
      }),
    )

    expect(actionsOf(policy)).toEqual([
      'oss:GetObject',
      'oss:PutObject',
      'oss:AbortMultipartUpload',
      'oss:ListParts',
      'oss:ListObjects',
    ])
    expect(actionsOf(policy)).not.toContain('oss:DeleteObject')
  })
})

describe('buildAliOSSStsPolicy：用户前缀收窄', () => {
  it('给出前缀 → 对象资源收窄到该前缀，ListObjects 用 oss:Prefix 条件收窄', () => {
    const policy = parsePolicy(
      buildAliOSSStsPolicy({
        readOnly: false,
        bucket: BUCKET,
        objectKeyPrefix: '/u/user-1/',
      }),
    )

    // 首尾多余的 / 会被归一化掉（避免 acs:oss:*:*:bucket//u// 这种无效资源）
    expect(resourcesOf(policy)).toEqual([
      `acs:oss:*:*:${BUCKET}/u/user-1/*`,
      `acs:oss:*:*:${BUCKET}`,
    ])

    // 列目录也必须收窄：否则能列出整桶（含别人的对象键）
    const listStatement = policy.Statement.find((statement) =>
      statement.Action.includes('oss:ListObjects'),
    )
    expect(listStatement?.Condition).toEqual({
      StringLike: { 'oss:Prefix': ['u/user-1/', 'u/user-1/*'] },
    })
    expect(resourcesOf(policy)).not.toContain(`acs:oss:*:*:${BUCKET}/*`)
  })

  it('只读 + 前缀 → 还是只读（前缀不放大动作集）', () => {
    const policy = parsePolicy(
      buildAliOSSStsPolicy({
        readOnly: true,
        bucket: BUCKET,
        objectKeyPrefix: 'u/user-1',
      }),
    )

    expect(actionsOf(policy)).toEqual(['oss:GetObject', 'oss:ListObjects'])
    expect(resourcesOf(policy)).toEqual([
      `acs:oss:*:*:${BUCKET}/u/user-1/*`,
      `acs:oss:*:*:${BUCKET}`,
    ])
  })

  it('两个用户的前缀互不覆盖：user-1 的策略不含 user-2 的键空间', () => {
    const policy = parsePolicy(
      buildAliOSSStsPolicy({
        readOnly: false,
        bucket: BUCKET,
        objectKeyPrefix: resolveAliOSSObjectKeyPrefix({ userId: 'user-1' }),
      }),
    )
    const resources = resourcesOf(policy).join(' ')
    const conditions = JSON.stringify(
      policy.Statement.map((statement) => statement.Condition ?? null),
    )

    expect(resources).not.toContain('user-2')
    expect(conditions).not.toContain('user-2')
  })
})

describe('buildAliOSSUserObjectKeyPrefix：所有用户默认本人前缀', () => {
  it('合法 userId → u/<userId>/（首尾空白被归一化）', () => {
    expect(buildAliOSSUserObjectKeyPrefix('user-1')).toBe('u/user-1/')
    expect(buildAliOSSUserObjectKeyPrefix('  2b1c0f0e-9a2d-4b3c-8d7e-6f5a4b3c2d1e  ')).toBe(
      'u/2b1c0f0e-9a2d-4b3c-8d7e-6f5a4b3c2d1e/',
    )
  })

  it.each([
    ['空字符串', ''],
    ['空白', '   '],
    ['undefined', undefined],
    ['null', null],
    ['含 /', 'u/other'],
    ['含 * 通配符', 'user-*'],
    ['含 ? 通配符', 'user-?'],
    ['以 . 开头', '..'],
    ['含空格', 'user 1'],
  ])('非法 userId（%s）→ 抛错（fail-closed，绝不退回 null / bucket 级）', (_label, userId) => {
    expect(() => buildAliOSSUserObjectKeyPrefix(userId)).toThrow(/STS 需要合法的 userId/)
  })
})

describe('resolveAliOSSObjectKeyPrefix：不再区分账号维度，一律本人前缀', () => {
  it('任何用户 → u/<userId>/（不再返回 null 的 bucket 级授权）', () => {
    for (const userId of ['user-1', '2b1c0f0e-9a2d-4b3c-8d7e-6f5a4b3c2d1e']) {
      expect(resolveAliOSSObjectKeyPrefix({ userId })).toBe(`u/${userId}/`)
    }
  })

  it('userId 缺失 / 非法 → 抛错（不会退回 null 的 bucket 级授权）', () => {
    expect(() => resolveAliOSSObjectKeyPrefix({ userId: '' })).toThrow(/STS 需要合法的 userId/)
    expect(() => resolveAliOSSObjectKeyPrefix({ userId: 'user/*' })).toThrow(
      /STS 需要合法的 userId/,
    )
    expect(() => resolveAliOSSObjectKeyPrefix({})).toThrow(/STS 需要合法的 userId/)
  })
})

describe('buildAliOSSStsPolicy：fail-open 回归哨兵', () => {
  it('bucket 未配置 → 抛错（绝不退回 Resource: *）', () => {
    expect(() => buildAliOSSStsPolicy({ readOnly: false, bucket: '' })).toThrow(
      /VENDOR_KEYS_ALI_OSS_BUCKET/,
    )
    expect(() =>
      buildAliOSSStsPolicy({
        readOnly: true,
        bucket: '   ',
      }),
    ).toThrow(/VENDOR_KEYS_ALI_OSS_BUCKET/)
  })

  it('任何角色、任何前缀下 Resource 都不许是裸 *', () => {
    const readOnlyFlags = [true, false]
    const prefixes = [null, '', 'u/user-1']

    for (const readOnly of readOnlyFlags) {
      for (const objectKeyPrefix of prefixes) {
        const resources = resourcesOf(
          parsePolicy(
            buildAliOSSStsPolicy({
              readOnly,
              bucket: BUCKET,
              objectKeyPrefix,
            }),
          ),
        )

        expect(resources).not.toContain('*')
        expect(resources.every((resource) => resource.startsWith('acs:oss:*:*:'))).toBe(true)
      }
    }
  })
})
