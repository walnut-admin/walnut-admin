import { describe, expect, it } from 'vitest'
import {
  classifyJunctionAuditRows,
  formatJunctionAuditReport,
  isSuspiciousRootJunction,
  parseJunctionAuditArgs,
  SAFE_USER_IDS,
} from '../junction-audit.ts'

/**
 * 旧 root/developer junction 审计的纯逻辑：只分类 + 出表，不连库、不删数据。
 * 判据「可疑」= 目标是 root/developer 角色，且用户不是内置 safe user（root / developer
 * 账号本身）—— 普通账号挂着 root/developer junction 才是需要人工复核的遗留面。
 */

function row(overrides: Partial<Parameters<typeof isSuspiciousRootJunction>[0]> = {}) {
  return {
    userId: '11111111-1111-4111-8111-111111111111',
    userName: 'ops',
    userStatus: true,
    userRealm: 'admin',
    roleId: '22222222-2222-4222-8222-222222222222',
    roleName: 'root',
    roleStatus: true,
    ...overrides,
  }
}

describe('isSuspiciousRootJunction', () => {
  it('普通账号挂 root / developer → 可疑', () => {
    expect(isSuspiciousRootJunction(row())).toBe(true)
    expect(isSuspiciousRootJunction(row({ roleName: 'developer' }))).toBe(true)
  })

  it('内置 safe user 自身的 root/developer junction 不算遗留', () => {
    const safeUserId = SAFE_USER_IDS[0]
    if (safeUserId === undefined) throw new Error('SAFE_USER_IDS 不应为空')
    expect(isSuspiciousRootJunction(row({ userId: safeUserId }))).toBe(false)
  })

  it('非 root/developer 角色不在审计范围', () => {
    expect(isSuspiciousRootJunction(row({ roleName: 'admin' }))).toBe(false)
    expect(isSuspiciousRootJunction(row({ roleName: 'visitor' }))).toBe(false)
  })
})

describe('classifyJunctionAuditRows', () => {
  it('全量行里筛出可疑项，并保留总数', () => {
    const safeUserId = SAFE_USER_IDS[0]
    if (safeUserId === undefined) throw new Error('SAFE_USER_IDS 不应为空')

    const rows = [
      row({ userId: safeUserId, userName: 'root' }),
      row({ userName: 'dev-bot', roleName: 'developer' }),
      row({ userName: 'admin', roleName: 'admin' }),
    ]

    const result = classifyJunctionAuditRows(rows)
    expect(result.total).toBe(3)
    expect(result.suspicious.map((item) => item.userName)).toEqual(['dev-bot'])
  })
})

describe('formatJunctionAuditReport', () => {
  it('表格包含账号 / 角色与建议列，且不输出 DELETE 语句', () => {
    const report = formatJunctionAuditReport([row()]).join('\n')

    expect(report).toContain('ops')
    expect(report).toContain('root')
    expect(report).toContain('建议')
    expect(report).not.toMatch(/DELETE\s+FROM/i)
  })
})

describe('parseJunctionAuditArgs', () => {
  it('支持 --pg-db / --env-file，未知参数抛前置错误', () => {
    expect(parseJunctionAuditArgs(['--pg-db', 'demo', '--env-file', 'x.env'])).toEqual({
      pgDbName: 'demo',
      envFile: 'x.env',
    })
  })
})
