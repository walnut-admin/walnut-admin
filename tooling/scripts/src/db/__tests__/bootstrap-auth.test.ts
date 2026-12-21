import type { BootstrapAuthResult } from '../bootstrap-auth.ts'
/**
 * `db:bootstrap-auth` 的纯函数用例：参数 / stdin 秘密合并（不回显）、结果行格式、
 * 以及与仓库 seed 的 admin 固定 id 对拍。真库收尾链路在 bootstrap-auth.pg.int.test.ts。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import {
  formatBootstrapAuthLines,
  parseBootstrapAuthArgs,
  resolveBootstrapSecrets,
  SEED_ADMIN_ROLE_ID,
  SEED_ADMIN_USER_ID,
} from '../bootstrap-auth.ts'

const BASE_FLAGS = {
  envFile: '',
  dryRun: false,
  payloadStdin: false,
  adminPassword: 'admin-pass-fixture',
  rootEmail: 'Root@Example.com',
  rootPhone: '+86 138 0013 8000',
}

function readJson(path: string): unknown[] {
  const text = readFileSync(join(REPO_ROOT, path), 'utf8').replace(/^\uFEFF/, '')
  return JSON.parse(text) as unknown[]
}

describe('parseBootstrapAuthArgs', () => {
  it('默认 dryRun=false / payloadStdin=false；支持全部旗标', () => {
    expect(parseBootstrapAuthArgs([])).toEqual({
      envFile: '',
      dryRun: false,
      payloadStdin: false,
    })
    expect(
      parseBootstrapAuthArgs([
        '--dry-run',
        '--payload-stdin',
        '--env-file',
        'apps/server/env-local/.env.production',
        '--pg-db',
        'walnut_pg',
        '--admin-password',
        'a',
        '--root-password',
        'b',
        '--developer-password',
        'c',
        '--root-email',
        'root@example.com',
        '--root-phone',
        '13800138000',
      ]),
    ).toMatchObject({
      dryRun: true,
      payloadStdin: true,
      envFile: 'apps/server/env-local/.env.production',
      pgDbName: 'walnut_pg',
      adminPassword: 'a',
      rootPassword: 'b',
      developerPassword: 'c',
      rootEmail: 'root@example.com',
      rootPhone: '13800138000',
    })
  })

  it('未知参数与缺值都抛前置错误', () => {
    expect(() => parseBootstrapAuthArgs(['--nope'])).toThrowError(/未知参数/)
    expect(() => parseBootstrapAuthArgs(['--admin-password'])).toThrowError(/缺参数值/)
  })
})

describe('resolveBootstrapSecrets —— 旗标 / --payload-stdin 合并与规范化', () => {
  it('只给 --admin-password：root/developer 沿用该口令；邮箱/手机号规范化为 canonical', () => {
    const secrets = resolveBootstrapSecrets(BASE_FLAGS, '')
    expect(secrets).toEqual({
      adminPassword: 'admin-pass-fixture',
      rootPassword: 'admin-pass-fixture',
      developerPassword: 'admin-pass-fixture',
      rootEmail: 'root@example.com',
      rootPhone: '13800138000',
    })
  })

  it('--payload-stdin 的 JSON 可提供全部秘密；旗标优先级更高', () => {
    const payload = JSON.stringify({
      adminPassword: 'from-payload-admin',
      rootPassword: 'from-payload-root',
      developerPassword: 'from-payload-dev',
      rootEmail: 'root@example.com',
      rootPhone: '13800138000',
    })
    const secrets = resolveBootstrapSecrets(
      { envFile: '', dryRun: true, payloadStdin: true, rootPassword: 'from-flag-root' },
      payload,
    )
    expect(secrets).toEqual({
      adminPassword: 'from-payload-admin',
      rootPassword: 'from-flag-root',
      developerPassword: 'from-payload-dev',
      rootEmail: 'root@example.com',
      rootPhone: '13800138000',
    })
  })

  it('缺 admin 口令 / 邮箱 / 手机号 → 前置错误；错误信息不回显秘密值', () => {
    expect(() =>
      resolveBootstrapSecrets({ envFile: '', dryRun: false, payloadStdin: false }, ''),
    ).toThrowError(/缺 admin 口令/)
    expect(() =>
      resolveBootstrapSecrets(
        { envFile: '', dryRun: false, payloadStdin: false, adminPassword: 'secret-admin-pw' },
        '',
      ),
    ).toThrowError(/缺 root 邮箱/)
    const error = (() => {
      try {
        resolveBootstrapSecrets(
          {
            envFile: '',
            dryRun: false,
            payloadStdin: false,
            adminPassword: 'secret-admin-pw',
            rootEmail: 'not-an-email',
            rootPhone: '13800138000',
          },
          '',
        )
        return null
      } catch (caught) {
        return caught as Error
      }
    })()
    expect(error?.message).toContain('root 邮箱不合法')
    expect(error?.message).not.toContain('not-an-email')
    expect(error?.message).not.toContain('secret-admin-pw')
  })

  it('--payload-stdin 必须有 JSON 对象；空 stdin / 非 JSON / 非对象都报前置错误', () => {
    const flags = { envFile: '', dryRun: true, payloadStdin: true }
    expect(() => resolveBootstrapSecrets(flags, '')).toThrowError(/stdin 为空/)
    expect(() => resolveBootstrapSecrets(flags, 'not-json')).toThrowError(/不是合法 JSON/)
    expect(() => resolveBootstrapSecrets(flags, '[]')).toThrowError(/必须是 JSON 对象/)
  })
})

describe('formatBootstrapAuthLines —— 只含账号 / 槽位 / 动作 / 密钥长度', () => {
  const secrets = resolveBootstrapSecrets(BASE_FLAGS, '')
  const result: BootstrapAuthResult = {
    dryRun: true,
    committed: false,
    accounts: [
      {
        userName: 'root',
        userId: '7323c6ec-322f-588d-bb6a-81a768912c35',
        roleName: 'root',
        roleId: '3055c85c-8f55-53c9-8c7a-366fef0a8183',
        userAction: 'insert',
        roleAction: 'noop',
        bindingAction: 'insert',
        passwordAction: 'write',
        handshakeSessionKeyLength: 64,
        contacts: [
          { label: 'email login', action: 'insert' },
          { label: 'email security', action: 'noop' },
          { label: 'phone login', action: 'insert' },
          { label: 'phone security', action: 'insert' },
        ],
      },
      {
        userName: 'admin',
        userId: 'aefa0706-4102-5438-99f3-85e0683335b8',
        roleName: 'admin',
        roleId: '09240451-323b-5349-9d58-7635f638a24d',
        userAction: 'noop',
        roleAction: 'noop',
        bindingAction: 'noop',
        passwordAction: 'noop',
        handshakeSessionKeyLength: 64,
        contacts: [],
      },
    ],
  }

  it('dry-run 文案是「将新增 / 将写入」；noop 是「已就绪 / 已可用」', () => {
    const lines = formatBootstrapAuthLines(result)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('root：账号 将新增')
    expect(lines[0]).toContain('角色 root 已就绪')
    expect(lines[0]).toContain('绑定 将新增')
    expect(lines[0]).toContain('口令 将写入')
    expect(lines[0]).toContain('OPAQUE 握手自验通过')
    expect(lines[0]).toContain('email login 将新增')
    expect(lines[1]).toContain('admin：账号 已就绪')
    expect(lines[1]).toContain('口令 已可用（未重写）')
    expect(lines[1]).toContain('联系身份 —')
  })

  it('结果行不含任何明文秘密（口令 / 邮箱 / 手机号）', () => {
    const text = formatBootstrapAuthLines(result).join('\n')
    for (const secret of [
      secrets.adminPassword,
      secrets.rootEmail,
      secrets.rootPhone,
      'Root@Example.com',
      '+86 138 0013 8000',
    ]) {
      expect(text).not.toContain(secret)
    }
  })
})

describe('admin 固定 id 与仓库 seed 对拍', () => {
  it('固定 id SEED_ADMIN_USER_ID / SEED_ADMIN_ROLE_ID 与 apps/server/db/seed 的 admin 行逐字一致', () => {
    const users = readJson('apps/server/db/seed/sys_user.json') as {
      id: string
      user_name: string
    }[]
    const roles = readJson('apps/server/db/seed/sys_role.json') as {
      id: string
      role_name: string
    }[]
    expect(users.find((row) => row.user_name === 'admin')?.id).toBe(SEED_ADMIN_USER_ID)
    expect(roles.find((row) => row.role_name === 'admin')?.id).toBe(SEED_ADMIN_ROLE_ID)
  })
})
