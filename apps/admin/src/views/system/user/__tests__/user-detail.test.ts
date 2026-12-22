import type { SystemDeptTree } from '@walnut/api-types'
import type { UserDetailModel } from '../user-detail'
import { describe, expect, it } from 'vitest'
import { buildDeptNameIndex, buildUserDetailFields } from '../user-detail'

const LABELS: Record<string, string> = {
  'app.base.userName': '用户名',
  'app.base.nickName': '昵称',
  'table.user.roles': '用户角色',
  'table.user.deptId': '所属部门',
  'app.base.status': '状态',
  'app.base.enabled': '已启用',
  'app.base.disabled': '已禁用',
  'app.selfService.mfa.title': '二次验证（MFA）',
  'app.base.phoneNumber': '手机号码',
  'app.base.emailAddress': '邮箱地址',
  'app.base.description': '描述',
  'app.base.createdAt': '创建时间',
  'app.base.updatedAt': '更新时间',
  'app.base.none': '暂无',
}

const t = (key: string) => LABELS[key] ?? key

function deptNode(id: string, deptName: string, children: SystemDeptTree[] = []): SystemDeptTree {
  return {
    id,
    deptCode: id,
    deptName,
    leader: null,
    phone: null,
    email: null,
    sortOrder: 0,
    status: 'enabled',
    children,
  }
}

const DEPT_TREE: SystemDeptTree[] = [
  deptNode('dept-root', '总部', [
    deptNode('dept-rd', '研发部', [deptNode('dept-web', '前端组')]),
    deptNode('dept-ops', '运维部'),
  ]),
]

function role(roleName: string) {
  return { roleName } as unknown as NonNullable<UserDetailModel['roles_list']>[number]
}

function baseUser(overrides: Partial<UserDetailModel> = {}): UserDetailModel {
  return {
    userName: 'alice',
    nickName: '爱丽丝',
    deptId: 'dept-web',
    status: true,
    mfaSetup: false,
    roles_list: [role('admin'), role('ops')],
    description: '值班管理员',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-21T00:00:00.000Z',
    ...overrides,
  }
}

function fieldValue(
  fields: ReturnType<typeof buildUserDetailFields>,
  key: string,
): string | undefined {
  return fields.find((field) => field.key === key)?.value
}

describe('buildDeptNameIndex：部门树摊平', () => {
  it('递归解析嵌套部门；重复 id 不循环', () => {
    const cyclic = [deptNode('a', 'A', [deptNode('b', 'B', [])])]
    ;(cyclic[0]!.children![0]!.children as SystemDeptTree[]).push(cyclic[0]!)

    const index = buildDeptNameIndex(cyclic)
    expect(index.get('a')).toBe('A')
    expect(index.get('b')).toBe('B')
    expect(index.size).toBe(2)
  })
})

describe('buildUserDetailFields：只读详情字段（无联系方式时）', () => {
  it('保留原有编辑表单字段，并补充安全资料字段', () => {
    const fields = buildUserDetailFields(baseUser(), { t, deptTree: DEPT_TREE })

    expect(fields.map((field) => field.key)).toEqual([
      'userName',
      'nickName',
      'roles',
      'deptId',
      'status',
      'mfaSetup',
      'description',
      'createdAt',
      'updatedAt',
    ])
    expect(fieldValue(fields, 'userName')).toBe('alice')
    expect(fieldValue(fields, 'nickName')).toBe('爱丽丝')
    expect(fieldValue(fields, 'roles')).toBe('admin、ops')
    expect(fieldValue(fields, 'deptId')).toBe('前端组')
    expect(fieldValue(fields, 'status')).toBe('已启用')
    expect(fieldValue(fields, 'mfaSetup')).toBe('已禁用')
    expect(fieldValue(fields, 'description')).toBe('值班管理员')
    expect(fieldValue(fields, 'createdAt')).toBe('2026-12-20T00:00:00.000Z')
    expect(fieldValue(fields, 'updatedAt')).toBe('2026-12-21T00:00:00.000Z')
  })

  it('没有手机号 / 邮箱数据时整行省略，不伪造「暂无 / 未绑定」', () => {
    const fields = buildUserDetailFields(baseUser(), { t, deptTree: DEPT_TREE })
    expect(fields.some((field) => field.key === 'phoneNumber')).toBe(false)
    expect(fields.some((field) => field.key === 'emailAddress')).toBe(false)
  })

  it('空值回退到「暂无」；部门 id 在树里找不到时保留 id（不吞数据）', () => {
    const fields = buildUserDetailFields(
      baseUser({
        nickName: null,
        status: undefined,
        mfaSetup: undefined,
        roles_list: [],
        deptId: 'dept-missing',
        description: '   ',
        createdAt: undefined,
      }),
      { t, deptTree: DEPT_TREE },
    )

    expect(fieldValue(fields, 'nickName')).toBe('暂无')
    expect(fieldValue(fields, 'status')).toBe('暂无')
    expect(fieldValue(fields, 'mfaSetup')).toBe('暂无')
    expect(fieldValue(fields, 'roles')).toBe('暂无')
    expect(fieldValue(fields, 'deptId')).toBe('dept-missing')
    expect(fieldValue(fields, 'description')).toBe('暂无')
    expect(fieldValue(fields, 'createdAt')).toBe('暂无')
  })

  it('部门树为空时仍能展示：回退为 deptId，不抛错', () => {
    const fields = buildUserDetailFields(baseUser(), { t, deptTree: [] })
    expect(fieldValue(fields, 'deptId')).toBe('dept-web')
  })
})

describe('buildUserDetailFields：手机号 / 邮箱只以脱敏形态出现', () => {
  it('read 返回原始手机号 / 邮箱时在客户端脱敏，输出不含原文', () => {
    const rawPhone = '13812345678'
    const rawEmail = 'zhangsan@example.com'
    const fields = buildUserDetailFields(
      baseUser({ phoneNumber: rawPhone, emailAddress: rawEmail }),
      { t, deptTree: DEPT_TREE },
    )

    expect(fieldValue(fields, 'phoneNumber')).toBe('138****5678')
    expect(fieldValue(fields, 'emailAddress')).toBe('z******n@example.com')

    const serialized = JSON.stringify(fields)
    expect(serialized).not.toContain(rawPhone)
    expect(serialized).not.toContain(rawEmail)
    expect(serialized).not.toContain('1234')
    expect(serialized).not.toContain('zhangsan')
  })

  it('服务端已给 *Masked 字段时优先使用，原值即使同时存在也不进入输出', () => {
    const fields = buildUserDetailFields(
      baseUser({
        phoneNumberMasked: '+86138****5678',
        emailAddressMasked: 'z******n@example.com',
        phoneNumber: '13812345678',
        emailAddress: 'zhangsan@example.com',
      }),
      { t, deptTree: DEPT_TREE },
    )

    expect(fieldValue(fields, 'phoneNumber')).toBe('+86138****5678')
    expect(fieldValue(fields, 'emailAddress')).toBe('z******n@example.com')
    const serialized = JSON.stringify(fields)
    expect(serialized).not.toContain('13812345678')
    expect(serialized).not.toContain('zhangsan@example.com')
  })

  it('带国家码手机号与异常短号码按脱敏口径处理；非法邮箱整体遮掉，不泄露原文', () => {
    const fields = buildUserDetailFields(
      baseUser({
        phoneNumber: '+8613812345678',
        emailAddress: 'not-an-email',
      }),
      { t, deptTree: DEPT_TREE },
    )
    expect(fieldValue(fields, 'phoneNumber')).toBe('+86138****5678')
    expect(fieldValue(fields, 'emailAddress')).toBe('******')
    expect(JSON.stringify(fields)).not.toContain('13812345678')
    expect(JSON.stringify(fields)).not.toContain('not-an-email')
  })

  it('手机号 / 邮箱只出现一次，且不包含角色 id / 密码等无关字段', () => {
    const fields = buildUserDetailFields(
      baseUser({ phoneNumber: '13812345678', emailAddress: 'zhangsan@example.com' }),
      { t, deptTree: DEPT_TREE },
    )
    expect(fields.filter((field) => field.key === 'phoneNumber')).toHaveLength(1)
    expect(fields.filter((field) => field.key === 'emailAddress')).toHaveLength(1)
    expect(fields.some((field) => field.key === 'password')).toBe(false)
    expect(fieldValue(fields, 'roles')).toBe('admin、ops')
  })
})
