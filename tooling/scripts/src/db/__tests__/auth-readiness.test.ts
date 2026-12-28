/**
 * `db:auth-readiness` 的纯函数用例：判定矩阵（健康 / 干净空库 bootstrap / 回归）、
 * 报表不泄密、参数解析与 safe id 对拍。真库整链路在 auth-readiness.pg.int.test.ts（默认跳过）。
 */
import type {
  AuthReadinessEvaluation,
  AuthReadinessIdentityRow,
  AuthReadinessSnapshot,
} from '../auth-readiness.ts'
import type { IdentityCryptoKeys } from '../credential-check.ts'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REPO_ROOT } from '../../lib/repo-root.ts'
import { encryptIdentityValue, hashIdentityValue } from '../admin-credential.ts'
import {
  AUTH_READINESS_MARKER_BOOTSTRAP,
  AUTH_READINESS_MARKER_FAILED,
  AUTH_READINESS_MARKER_OK,
  evaluateAuthReadiness,
  fingerprintSecret,
  formatAuthReadinessLines,
  formatSecretFingerprint,
  parseAuthReadinessArgs,
  REQUIRED_ACCOUNTS,
  resolveEffectiveRoleModeForUser,
  resolveFunctionalRolePolicy,
  ROOT_CONTACT_SLOTS,
} from '../auth-readiness.ts'
import { normalizeLoginIdentifier } from '../login-identifier-migration.ts'
import {
  SAFE_DEVELOPER_ROLE_ID,
  SAFE_DEVELOPER_USER_ID,
  SAFE_ROLE_IDS,
  SAFE_ROOT_ROLE_ID,
  SAFE_ROOT_USER_ID,
  SAFE_USER_IDS,
} from '../safe-identities.ts'

const KEYS: IdentityCryptoKeys = {
  encryptionKey: Buffer.alloc(32, 7).toString('base64'),
  hashSalt: 'spec-readiness-salt',
}
const OTHER_KEYS: IdentityCryptoKeys = {
  encryptionKey: Buffer.alloc(32, 9).toString('base64'),
  hashSalt: 'spec-other-salt',
}

const ADMIN_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
/** 与 seed 的 admin 角色同 id（`0924…` 在 uuid 排序上先于 root 角色 `3055…`，用于验证 switchable 回退） */
const ADMIN_ROLE_ID = '09240451-323b-5349-9d58-7635f638a24d'
const OPS_USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

/** 形状像 OPAQUE registration record 的假记录（256 字符、base64url，含 `-` / `_`） */
const FAKE_RECORD = `${'A'.repeat(252)}-_==`
const ROOT_EMAIL = 'root@example.com'
const ROOT_PHONE = '13800138000'

let sequence = 0
function nextId(): string {
  sequence += 1
  return `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`
}

function passwordIdentity(
  userId: string,
  userName: string,
  options: {
    keys?: IdentityCryptoKeys
    metadata?: Record<string, unknown> | null
    record?: string
    value?: string
    valueHash?: string
    purpose?: string
    verified?: boolean
    status?: boolean
  } = {},
): AuthReadinessIdentityRow {
  const keys = options.keys ?? KEYS
  const record = options.record ?? FAKE_RECORD
  return {
    id: nextId(),
    userId,
    userName,
    type: 'password',
    purpose: options.purpose ?? 'login',
    value: options.value ?? encryptIdentityValue(record, keys.encryptionKey),
    valueHash: options.valueHash ?? hashIdentityValue(record, keys.hashSalt),
    verified: options.verified ?? true,
    status: options.status ?? true,
    metadata:
      options.metadata === undefined
        ? { format: 'opaque-v1', algo: 'opaque', version: 1 }
        : options.metadata,
  }
}

function contactIdentity(
  type: 'emailAddress' | 'phoneNumber',
  purpose: 'login' | 'security',
  raw: string,
  options: {
    keys?: IdentityCryptoKeys
    hash?: 'canonical' | 'raw' | 'tampered'
    verified?: boolean
    status?: boolean
    userId?: string
    userName?: string
  } = {},
): AuthReadinessIdentityRow {
  const keys = options.keys ?? KEYS
  const channel = type === 'emailAddress' ? 'email' : 'sms'
  const normalized = normalizeLoginIdentifier(channel, raw)
  const hashMode = options.hash ?? 'canonical'
  const hashTarget =
    hashMode === 'raw'
      ? raw
      : hashMode === 'tampered'
        ? `${raw}-tampered`
        : normalized.ok
          ? normalized.value
          : raw
  return {
    id: nextId(),
    userId: options.userId ?? SAFE_ROOT_USER_ID,
    userName: options.userName ?? 'root',
    type,
    purpose,
    value: encryptIdentityValue(raw, keys.encryptionKey),
    valueHash: hashIdentityValue(hashTarget, keys.hashSalt),
    verified: options.verified ?? true,
    status: options.status ?? true,
    metadata: {},
  }
}

/** `sys_policy_value` 的全局组合 / 全局切换 / LOCAL 策略夹具（与 server descriptor 形状一致） */
function globalRolePolicy(
  globalValue: 'combinable' | 'switchable',
): AuthReadinessSnapshot['policy'] {
  return {
    ok: true,
    functionalRoleValue: {
      scope: 'global',
      globalValue,
      localKey: 'roleMode',
      defaultRole: ADMIN_ROLE_ID,
    },
  }
}

function localRolePolicy(
  globalValue: 'combinable' | 'switchable' = 'combinable',
): AuthReadinessSnapshot['policy'] {
  return {
    ok: true,
    functionalRoleValue: {
      scope: 'scope',
      globalValue,
      localKey: 'roleMode',
      defaultRole: ADMIN_ROLE_ID,
    },
  }
}

/** 读 `sys_policy_value` 失败（如当前库没跑 Policy Center migration）→ 服务端回退 GLOBAL SWITCHABLE */
function failedRolePolicy(
  error = 'relation "sys_policy_value" does not exist',
): AuthReadinessSnapshot['policy'] {
  return { ok: false, error }
}

function healthySnapshot(): AuthReadinessSnapshot {
  return {
    users: [
      {
        id: SAFE_ROOT_USER_ID,
        userName: 'root',
        status: true,
        roleMode: 'switchable',
        currentRoleId: SAFE_ROOT_ROLE_ID,
      },
      {
        id: SAFE_DEVELOPER_USER_ID,
        userName: 'developer',
        status: true,
        roleMode: 'switchable',
        currentRoleId: SAFE_DEVELOPER_ROLE_ID,
      },
      {
        id: ADMIN_USER_ID,
        userName: 'admin',
        status: true,
        roleMode: 'switchable',
        currentRoleId: ADMIN_ROLE_ID,
      },
    ],
    roles: [
      {
        id: SAFE_ROOT_ROLE_ID,
        roleName: 'root',
        status: true,
        isSuper: true,
        isReadOnly: false,
        requireMfa: true,
        isProtected: true,
      },
      {
        id: SAFE_DEVELOPER_ROLE_ID,
        roleName: 'developer',
        status: true,
        isSuper: false,
        isReadOnly: false,
        requireMfa: true,
        isProtected: true,
      },
      {
        id: ADMIN_ROLE_ID,
        roleName: 'admin',
        status: true,
        isSuper: false,
        isReadOnly: false,
        requireMfa: true,
        isProtected: false,
      },
    ],
    userRoles: [
      { userId: SAFE_ROOT_USER_ID, roleId: SAFE_ROOT_ROLE_ID },
      { userId: SAFE_DEVELOPER_USER_ID, roleId: SAFE_DEVELOPER_ROLE_ID },
      { userId: ADMIN_USER_ID, roleId: ADMIN_ROLE_ID },
    ],
    identities: [
      passwordIdentity(SAFE_ROOT_USER_ID, 'root'),
      passwordIdentity(SAFE_DEVELOPER_USER_ID, 'developer'),
      passwordIdentity(ADMIN_USER_ID, 'admin'),
      contactIdentity('emailAddress', 'login', ROOT_EMAIL),
      contactIdentity('emailAddress', 'security', ROOT_EMAIL),
      contactIdentity('phoneNumber', 'login', ROOT_PHONE),
      contactIdentity('phoneNumber', 'security', ROOT_PHONE),
    ],
    // 无 policy 行 → descriptor 默认 GLOBAL COMBINABLE（生产默认形态）
    policy: { ok: true },
  }
}

/** seed 刚播完、Demo 数据平面跑完但从未 bootstrap 过凭证的新库：admin 在，root/developer 不在，identity 0 行 */
function cleanBootstrapSnapshot(): AuthReadinessSnapshot {
  return {
    users: [
      {
        id: ADMIN_USER_ID,
        userName: 'admin',
        status: true,
        roleMode: 'switchable',
        currentRoleId: ADMIN_ROLE_ID,
      },
    ],
    roles: [
      {
        id: SAFE_ROOT_ROLE_ID,
        roleName: 'root',
        status: true,
        isSuper: true,
        isReadOnly: false,
        requireMfa: true,
        isProtected: true,
      },
      {
        id: SAFE_DEVELOPER_ROLE_ID,
        roleName: 'developer',
        status: true,
        isSuper: false,
        isReadOnly: false,
        requireMfa: true,
        isProtected: true,
      },
      {
        id: ADMIN_ROLE_ID,
        roleName: 'admin',
        status: true,
        isSuper: false,
        isReadOnly: false,
        requireMfa: true,
        isProtected: false,
      },
    ],
    userRoles: [{ userId: ADMIN_USER_ID, roleId: ADMIN_ROLE_ID }],
    identities: [],
    policy: { ok: true },
  }
}

function finding(evaluation: AuthReadinessEvaluation, id: string) {
  const found = evaluation.findings.find((item) => item.id === id)
  if (found === undefined)
    throw new Error(`没有判据 ${id}：${evaluation.findings.map((f) => f.id).join(', ')}`)
  return found
}

function failures(evaluation: AuthReadinessEvaluation) {
  return evaluation.findings.filter((item) => item.severity === 'fail')
}

describe('健康快照 → 通过（含计数与不泄密）', () => {
  it('全绿：verdict=ok、无 fail；计数准确；哨兵判据都在', () => {
    const evaluation = evaluateAuthReadiness(healthySnapshot(), KEYS)

    expect(evaluation.verdict).toBe('ok')
    expect(evaluation.bootstrapState).toBe(false)
    expect(failures(evaluation)).toEqual([])
    expect(evaluation.counts).toEqual({
      users: 3,
      identities: 7,
      passwordIdentities: 3,
      passwordLoginIdentities: 3,
      emailIdentities: 2,
      phoneIdentities: 2,
    })
    expect(finding(evaluation, 'identity:non-empty').severity).toBe('ok')
    expect(finding(evaluation, 'password:all-usable').severity).toBe('ok')
    for (const userName of ['root', 'developer', 'admin']) {
      expect(finding(evaluation, `account:${userName}`).severity).toBe('ok')
    }
    expect(finding(evaluation, 'root:contact').severity).toBe('ok')
    expect(finding(evaluation, 'roles:unsafe-bindings').severity).toBe('ok')
    expect(finding(evaluation, 'policy:functional-role').severity).toBe('ok')
    expect(evaluation.functionalRolePolicy).toMatchObject({
      scope: 'global',
      globalValue: 'combinable',
      source: 'default',
    })
  })

  it('报告文本只含计数 / 用户名 / 槽位名：不出现明文、密文、valueHash、口令 registration record 或 env 密钥', () => {
    const snapshot = healthySnapshot()
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)
    const text = formatAuthReadinessLines(evaluation).join('\n')

    expect(text).toContain('[ok]')
    expect(text).toContain('root 账号与角色')
    expect(text).toContain('developer 账号与角色')
    expect(text).toContain('admin 账号与角色')
    expect(text).toContain('password 身份')

    const secrets = [
      FAKE_RECORD,
      ROOT_EMAIL,
      ROOT_PHONE,
      KEYS.encryptionKey,
      KEYS.hashSalt,
      ...snapshot.identities.flatMap((identity) => [
        identity.value ?? '',
        identity.valueHash ?? '',
      ]),
    ].filter((value) => value !== '')

    expect(secrets.length).toBeGreaterThan(10)
    for (const secret of secrets) {
      expect(text, `报告里出现了不该输出的值（长度 ${secret.length}）`).not.toContain(secret)
    }
  })
})

describe('新库首装 bootstrap：默认严格，显式放行只认干净空库', () => {
  it('干净空库默认 → bootstrap-required（所有失败都是缺凭证类，且 bootstrapDowngradable=true）', () => {
    const evaluation = evaluateAuthReadiness(cleanBootstrapSnapshot(), KEYS)

    expect(evaluation.verdict).toBe('bootstrap-required')
    expect(evaluation.bootstrapState).toBe(true)
    expect(evaluation.counts.identities).toBe(0)

    const failed = failures(evaluation)
    expect(failed.map((item) => item.id).sort()).toEqual(
      [
        'account:admin',
        'account:developer',
        'account:root',
        'identity:non-empty',
        'password:all-usable',
        'root:contact',
      ].sort(),
    )
    expect(failed.every((item) => item.bootstrapDowngradable)).toBe(true)
    expect(finding(evaluation, 'identity:non-empty').detail).toContain('40103')
    expect(finding(evaluation, 'account:root').detail).toContain("user_name='root'")
  })

  it('干净空库 + --allow-bootstrap → bootstrap-allowed：全部降级为 warning，无 fail', () => {
    const evaluation = evaluateAuthReadiness(cleanBootstrapSnapshot(), KEYS, {
      allowBootstrap: true,
    })

    expect(evaluation.verdict).toBe('bootstrap-allowed')
    expect(failures(evaluation)).toEqual([])
    expect(evaluation.findings.every((item) => item.severity !== 'fail')).toBe(true)
    expect(evaluation.findings.some((item) => item.severity === 'warn')).toBe(true)
    expect(finding(evaluation, 'account:root').severity).toBe('warn')
    expect(finding(evaluation, 'identity:non-empty').severity).toBe('warn')
  })

  it('有 identity（哪怕只有 admin 口令）→ 不干净，开 --allow-bootstrap 也 failed', () => {
    const snapshot = cleanBootstrapSnapshot()
    snapshot.identities.push(passwordIdentity(ADMIN_USER_ID, 'admin'))
    const evaluation = evaluateAuthReadiness(snapshot, KEYS, { allowBootstrap: true })

    expect(evaluation.bootstrapState).toBe(false)
    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'account:root').severity).toBe('fail')
    // 「缺账号」属于缺凭证类，但 state 不干净 ⇒ 开关不生效、结论仍是 failed
    expect(finding(evaluation, 'account:root').bootstrapDowngradable).toBe(true)
  })

  it('root 账号已建但还没有任何 identity → 不干净，开 --allow-bootstrap 也 failed', () => {
    const snapshot = cleanBootstrapSnapshot()
    snapshot.users.push({
      id: SAFE_ROOT_USER_ID,
      userName: 'root',
      status: true,
      roleMode: 'switchable',
      currentRoleId: SAFE_ROOT_ROLE_ID,
    })
    const evaluation = evaluateAuthReadiness(snapshot, KEYS, { allowBootstrap: true })

    expect(evaluation.bootstrapState).toBe(false)
    expect(evaluation.verdict).toBe('failed')
  })

  it('干净空库但角色表缺 root 角色 → 非「缺凭证」类失败，开 --allow-bootstrap 仍 failed', () => {
    const snapshot = cleanBootstrapSnapshot()
    snapshot.roles = snapshot.roles.filter((role) => role.roleName !== 'root')
    const evaluation = evaluateAuthReadiness(snapshot, KEYS, { allowBootstrap: true })

    expect(evaluation.bootstrapState).toBe(true)
    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'roles:required').detail).toContain('root 不存在')
    expect(finding(evaluation, 'roles:required').bootstrapDowngradable).toBe(false)
  })
})

describe('password 身份：复用 db:credential-check 的判定，永不因 bootstrap 放行旧行', () => {
  it('metadata 缺失（旧格式）→ fail，detail 指明 metadata.format', () => {
    const snapshot = healthySnapshot()
    const rootPassword = snapshot.identities.find(
      (identity) => identity.userId === SAFE_ROOT_USER_ID && identity.type === 'password',
    )!
    rootPassword.metadata = {}
    const evaluation = evaluateAuthReadiness(snapshot, KEYS, { allowBootstrap: true })

    expect(evaluation.verdict).toBe('failed')
    const failed = finding(evaluation, 'password:all-usable')
    expect(failed.severity).toBe('fail')
    expect(failed.detail).toContain('root')
    expect(evaluation.passwordRows.some((row) => row.detail.includes('metadata.format'))).toBe(true)
  })

  it('换过 USER_ID_ENCRYPTION_KEY（密文解不开）→ fail', () => {
    const snapshot = healthySnapshot()
    const rootPassword = snapshot.identities.find(
      (identity) => identity.userId === SAFE_ROOT_USER_ID && identity.type === 'password',
    )!
    rootPassword.value = encryptIdentityValue(FAKE_RECORD, OTHER_KEYS.encryptionKey)
    const evaluation = evaluateAuthReadiness(snapshot, KEYS, { allowBootstrap: true })

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'password:all-usable').severity).toBe('fail')
    expect(evaluation.passwordRows.some((row) => row.detail.includes('AES-GCM 解密失败'))).toBe(
      true,
    )
  })

  it('valueHash 与解密后的 registration record 不一致 → fail', () => {
    const snapshot = healthySnapshot()
    const developerPassword = snapshot.identities.find(
      (identity) => identity.userId === SAFE_DEVELOPER_USER_ID && identity.type === 'password',
    )!
    developerPassword.valueHash = hashIdentityValue('another-record', KEYS.hashSalt)
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'password:all-usable').detail).toContain('developer')
    expect(evaluation.passwordRows.some((row) => row.hashMatch === false)).toBe(true)
  })

  it('非必需账号的 password 行坏了也判 fail（口令表是全量探针）', () => {
    const snapshot = healthySnapshot()
    snapshot.users.push({
      id: OPS_USER_ID,
      userName: 'ops',
      status: true,
      roleMode: 'switchable',
      currentRoleId: null,
    })
    snapshot.identities.push(passwordIdentity(OPS_USER_ID, 'ops', { metadata: {} }))
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'password:all-usable').detail).toContain('ops')
  })

  it('必需账号缺 password login 行（干净态之外）→ fail 且不能 bootstrap 放行', () => {
    const snapshot = healthySnapshot()
    snapshot.identities = snapshot.identities.filter(
      (identity) => !(identity.userId === SAFE_DEVELOPER_USER_ID && identity.type === 'password'),
    )
    const evaluation = evaluateAuthReadiness(snapshot, KEYS, { allowBootstrap: true })

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'account:developer').severity).toBe('fail')
    expect(finding(evaluation, 'account:developer').detail).toContain('缺 password / login 身份行')
  })

  it('必需账号的 password 行 verified=false → fail', () => {
    const snapshot = healthySnapshot()
    const rootPassword = snapshot.identities.find(
      (identity) => identity.userId === SAFE_ROOT_USER_ID && identity.type === 'password',
    )!
    rootPassword.verified = false
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'account:root').detail).toContain('verified=true 且 status=true')
  })
})

describe('root / developer / admin 账号与角色', () => {
  it('developer 不存在 → fail，detail 点名账号', () => {
    const snapshot = healthySnapshot()
    snapshot.users = snapshot.users.filter((user) => user.userName !== 'developer')
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'account:developer').detail).toContain("user_name='developer'")
  })

  it('root 没有 root 角色 junction → fail', () => {
    const snapshot = healthySnapshot()
    snapshot.userRoles = snapshot.userRoles.filter(
      (binding) => !(binding.userId === SAFE_ROOT_USER_ID && binding.roleId === SAFE_ROOT_ROLE_ID),
    )
    snapshot.users[0]!.currentRoleId = null
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'account:root').detail).toContain('未绑定启用中的 root 角色')
  })

  it('在 GLOBAL SWITCHABLE 下 root 绑了 root 但 current_role_id 指向 admin → 实际生效角色不是 root，fail', () => {
    const snapshot = healthySnapshot()
    snapshot.policy = globalRolePolicy('switchable')
    snapshot.userRoles.push({ userId: SAFE_ROOT_USER_ID, roleId: ADMIN_ROLE_ID })
    snapshot.users[0]!.currentRoleId = ADMIN_ROLE_ID
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'account:root').detail).toContain('实际生效角色是 admin')
  })

  it('在 GLOBAL SWITCHABLE 下 root 同时绑 root+admin、current_role_id=NULL → 按 role_id 排序回退到 admin，fail（与登录语义一致）', () => {
    const snapshot = healthySnapshot()
    snapshot.policy = globalRolePolicy('switchable')
    snapshot.userRoles.push({ userId: SAFE_ROOT_USER_ID, roleId: ADMIN_ROLE_ID })
    snapshot.users[0]!.currentRoleId = null
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'account:root').detail).toContain('实际生效角色是 admin')
  })

  it('root 角色被停用 → fail', () => {
    const snapshot = healthySnapshot()
    snapshot.roles.find((role) => role.id === SAFE_ROOT_ROLE_ID)!.status = false
    const evaluation = evaluateAuthReadiness(snapshot, KEYS, { allowBootstrap: true })

    expect(evaluation.verdict).toBe('failed')
    const detail = finding(evaluation, 'account:root').detail
    expect(detail).toContain('角色 root status=false')
    expect(detail).toContain('未绑定启用中的 root 角色')
  })

  it('root 角色缺少 is_super / is_protected → fail（管理员语义读显式属性）', () => {
    const snapshot = healthySnapshot()
    const rootRole = snapshot.roles.find((role) => role.id === SAFE_ROOT_ROLE_ID)!
    rootRole.isSuper = false
    rootRole.isProtected = false
    const evaluation = evaluateAuthReadiness(snapshot, KEYS, { allowBootstrap: true })

    expect(evaluation.verdict).toBe('failed')
    const detail = finding(evaluation, 'account:root').detail
    expect(detail).toContain('is_super=false')
    expect(detail).toContain('is_protected=false')
    expect(finding(evaluation, 'roles:required').detail).toContain('is_super=false')
  })

  it('root 不是内置 safe user id → fail（保护层认不出它）', () => {
    const snapshot = healthySnapshot()
    snapshot.users[0]!.id = OPS_USER_ID
    for (const binding of snapshot.userRoles) {
      if (binding.userId === SAFE_ROOT_USER_ID) binding.userId = OPS_USER_ID
    }
    for (const identity of snapshot.identities) {
      if (identity.userId === SAFE_ROOT_USER_ID) identity.userId = OPS_USER_ID
    }
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'account:root').detail).toContain('不是内置 safe user id')
  })

  it('root 角色 id 不是内置 safe role id → fail', () => {
    const snapshot = healthySnapshot()
    snapshot.roles.find((role) => role.id === SAFE_ROOT_ROLE_ID)!.id = OPS_USER_ID
    for (const binding of snapshot.userRoles) {
      if (binding.roleId === SAFE_ROOT_ROLE_ID) binding.roleId = OPS_USER_ID
    }
    snapshot.users[0]!.currentRoleId = OPS_USER_ID
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'account:root').detail).toContain('不是内置 safe role id')
  })

  it('admin 没有 password login 行 → fail（seed 管理员不可登录不能静默放过）', () => {
    const snapshot = healthySnapshot()
    snapshot.identities = snapshot.identities.filter(
      (identity) => !(identity.userId === ADMIN_USER_ID && identity.type === 'password'),
    )
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'account:admin').detail).toContain('缺 password / login 身份行')
  })

  it('在 GLOBAL COMBINABLE 下 role_mode 不参与：绑 root 即生效；未绑 root 仍 fail', () => {
    const good = healthySnapshot()
    good.users[0]!.roleMode = 'combinable'
    good.users[0]!.currentRoleId = null
    expect(evaluateAuthReadiness(good, KEYS).verdict).toBe('ok')

    const bad = healthySnapshot()
    bad.users[0]!.roleMode = 'combinable'
    bad.userRoles = bad.userRoles.filter(
      (binding) => !(binding.userId === SAFE_ROOT_USER_ID && binding.roleId === SAFE_ROOT_ROLE_ID),
    )
    expect(finding(evaluateAuthReadiness(bad, KEYS), 'account:root').detail).toContain(
      '未绑定启用中的 root 角色',
    )
  })
})

describe('effectiveRoleMode 复现服务端 app.functional.role 解析链', () => {
  /** root 同时绑 root+admin，current_role 指向 admin —— 旧实现按 user.role_mode 判，会产生误红/误绿 */
  function rootWithCurrentAdmin(overrides: { roleMode?: 'switchable' | 'combinable' } = {}) {
    const snapshot = healthySnapshot()
    snapshot.userRoles.push({ userId: SAFE_ROOT_USER_ID, roleId: ADMIN_ROLE_ID })
    snapshot.users[0]!.roleMode = overrides.roleMode ?? 'switchable'
    snapshot.users[0]!.currentRoleId = ADMIN_ROLE_ID
    return snapshot
  }

  it('默认（sys_policy_value 无行）→ GLOBAL COMBINABLE：switchable root 的 current_role=admin 仍 ok（不再误红）', () => {
    const evaluation = evaluateAuthReadiness(rootWithCurrentAdmin(), KEYS)

    expect(evaluation.verdict).toBe('ok')
    expect(evaluation.functionalRolePolicy).toMatchObject({
      scope: 'global',
      globalValue: 'combinable',
      source: 'default',
    })
    expect(finding(evaluation, 'policy:functional-role').severity).toBe('ok')
    expect(finding(evaluation, 'account:root').severity).toBe('ok')
    expect(finding(evaluation, 'account:root').detail).toContain('effectiveRoleMode=combinable')
  })

  it('显式 GLOBAL COMBINABLE 行：combinable root 的 current_role=admin 仍 ok；policy 来源=policy-center', () => {
    const snapshot = rootWithCurrentAdmin({ roleMode: 'combinable' })
    snapshot.policy = globalRolePolicy('combinable')
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('ok')
    expect(evaluation.functionalRolePolicy).toMatchObject({ source: 'policy-center' })
    expect(finding(evaluation, 'policy:functional-role').detail).toContain(
      'scope=global / globalValue=combinable',
    )
  })

  it('在 GLOBAL SWITCHABLE 下：combinable root 的 current_role=admin 绑 root+admin → fail（不再误绿）', () => {
    const snapshot = rootWithCurrentAdmin({ roleMode: 'combinable' })
    snapshot.policy = globalRolePolicy('switchable')
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(evaluation.functionalRolePolicy).toMatchObject({ globalValue: 'switchable' })
    const root = finding(evaluation, 'account:root')
    expect(root.detail).toContain('effectiveRoleMode=switchable')
    expect(root.detail).toContain('实际生效角色是 admin')
    // 建议不能再是「重跑 seed 改口令」：应指向角色/策略
    expect(root.suggestion).toContain('app.functional.role')
    expect(root.suggestion).not.toContain('db:seed:pg --admin')
  })

  it('在 GLOBAL SWITCHABLE 且 current_role=root → ok（只看 current/首个，不看用户行 combinable）', () => {
    const snapshot = healthySnapshot()
    snapshot.policy = globalRolePolicy('switchable')
    snapshot.users[0]!.roleMode = 'combinable'
    snapshot.users[0]!.currentRoleId = SAFE_ROOT_ROLE_ID
    expect(evaluateAuthReadiness(snapshot, KEYS).verdict).toBe('ok')
  })

  it('lOCAL（scope=scope）才用 sys_user.role_mode：combinable → ok；switchable → fail', () => {
    const combinable = rootWithCurrentAdmin({ roleMode: 'combinable' })
    combinable.policy = localRolePolicy()
    const okEval = evaluateAuthReadiness(combinable, KEYS)
    expect(okEval.verdict).toBe('ok')
    expect(okEval.functionalRolePolicy.scope).toBe('scope')
    expect(finding(okEval, 'account:root').detail).toContain('effectiveRoleMode=combinable')
    expect(finding(okEval, 'account:root').detail).toContain('sys_user.role_mode=combinable')

    const switchable = rootWithCurrentAdmin({ roleMode: 'switchable' })
    switchable.policy = localRolePolicy()
    const failEval = evaluateAuthReadiness(switchable, KEYS)
    expect(failEval.verdict).toBe('failed')
    expect(finding(failEval, 'account:root').detail).toContain('实际生效角色是 admin')
    expect(finding(failEval, 'account:root').detail).toContain('sys_user.role_mode=switchable')
  })

  it('读 app.functional.role 失败（sys_policy_value 不可读）→ fail-closed GLOBAL SWITCHABLE + policy warn', () => {
    const snapshot = rootWithCurrentAdmin({ roleMode: 'combinable' })
    snapshot.policy = failedRolePolicy()
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(evaluation.functionalRolePolicy).toMatchObject({
      scope: 'global',
      globalValue: 'switchable',
      source: 'fail-closed',
    })
    const policy = finding(evaluation, 'policy:functional-role')
    expect(policy.severity).toBe('warn')
    expect(policy.detail).toContain('fail-closed 回退 GLOBAL SWITCHABLE')
    expect(finding(evaluation, 'account:root').detail).toContain('effectiveRoleMode=switchable')
  })

  it('读失败回退 GLOBAL SWITCHABLE 但 current_role=root → 仍可 ok，policy 只 warn', () => {
    const snapshot = healthySnapshot()
    snapshot.policy = failedRolePolicy()
    snapshot.users[0]!.roleMode = 'combinable'
    snapshot.users[0]!.currentRoleId = SAFE_ROOT_ROLE_ID
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('ok')
    expect(finding(evaluation, 'policy:functional-role').severity).toBe('warn')
  })

  it('app.functional.role 值非法（globalValue / scope / defaultRole / 非对象）→ 一律 fail-closed GLOBAL SWITCHABLE', () => {
    const invalidValues: unknown[] = [
      'not-an-object',
      {
        scope: 'global',
        globalValue: 'sometimes',
        localKey: 'roleMode',
        defaultRole: ADMIN_ROLE_ID,
      },
      {
        scope: 'local',
        globalValue: 'combinable',
        localKey: 'roleMode',
        defaultRole: ADMIN_ROLE_ID,
      },
      { scope: 'global', globalValue: 'combinable', localKey: 'roleMode' },
    ]
    for (const functionalRoleValue of invalidValues) {
      const resolved = resolveFunctionalRolePolicy({ ok: true, functionalRoleValue })
      expect(resolved.source, JSON.stringify(functionalRoleValue)).toBe('fail-closed')
      expect(resolved.globalValue).toBe('switchable')

      const snapshot = rootWithCurrentAdmin({ roleMode: 'combinable' })
      snapshot.policy = { ok: true, functionalRoleValue }
      expect(
        evaluateAuthReadiness(snapshot, KEYS).verdict,
        JSON.stringify(functionalRoleValue),
      ).toBe('failed')
    }
  })

  it('lOCAL 但 localKey 非 roleMode（readiness 只识别 roleMode）→ 按 fail-closed SWITCHABLE 判', () => {
    const snapshot = rootWithCurrentAdmin({ roleMode: 'combinable' })
    snapshot.policy = {
      ok: true,
      functionalRoleValue: {
        scope: 'scope',
        globalValue: 'combinable',
        localKey: 'tenant',
        defaultRole: ADMIN_ROLE_ID,
      },
    }
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)
    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'account:root').detail).toContain('localKey=tenant')
  })

  it('策略解析纯函数：默认 / 合法行 / 读失败 / LOCAL 用户行', () => {
    expect(resolveFunctionalRolePolicy({ ok: true })).toMatchObject({
      scope: 'global',
      globalValue: 'combinable',
      source: 'default',
    })
    expect(resolveFunctionalRolePolicy(globalRolePolicy('switchable'))).toMatchObject({
      globalValue: 'switchable',
      source: 'policy-center',
    })
    expect(resolveFunctionalRolePolicy(failedRolePolicy('boom'))).toMatchObject({
      source: 'fail-closed',
      globalValue: 'switchable',
    })
    const local = resolveFunctionalRolePolicy(localRolePolicy())
    expect(local.scope).toBe('scope')
    expect(resolveEffectiveRoleModeForUser(local, { roleMode: 'combinable' })).toMatchObject({
      mode: 'combinable',
      source: 'local',
    })
    expect(resolveEffectiveRoleModeForUser(local, { roleMode: 'switchable' })).toMatchObject({
      mode: 'switchable',
      source: 'local',
    })
    expect(resolveEffectiveRoleModeForUser(local, { roleMode: '' })).toMatchObject({
      mode: 'switchable',
      source: 'fallback',
    })
  })
})

describe('root 联系身份：email/phone × login/security 必须齐全且 verified', () => {
  it('缺一条（phone security）→ fail，detail 点名槽位', () => {
    const snapshot = healthySnapshot()
    snapshot.identities = snapshot.identities.filter(
      (identity) =>
        !(
          identity.type === 'phoneNumber' &&
          identity.purpose === 'security' &&
          identity.userId === SAFE_ROOT_USER_ID
        ),
    )
    const evaluation = evaluateAuthReadiness(snapshot, KEYS, { allowBootstrap: true })

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'root:contact').detail).toContain('缺失：phone security')
    // 缺槽位属于缺凭证类；但 root 已存在 ⇒ state 不干净，--allow-bootstrap 不放行
    expect(evaluation.bootstrapState).toBe(false)
    expect(finding(evaluation, 'root:contact').bootstrapDowngradable).toBe(true)
  })

  it('登录邮箱 verified=false → fail', () => {
    const snapshot = healthySnapshot()
    snapshot.identities.find(
      (identity) =>
        identity.type === 'emailAddress' &&
        identity.purpose === 'login' &&
        identity.userId === SAFE_ROOT_USER_ID,
    )!.verified = false
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'root:contact').detail).toContain('email login（verified=false')
  })

  it('安全手机 status=false → fail', () => {
    const snapshot = healthySnapshot()
    snapshot.identities.find(
      (identity) =>
        identity.type === 'phoneNumber' &&
        identity.purpose === 'security' &&
        identity.userId === SAFE_ROOT_USER_ID,
    )!.status = false
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'root:contact').detail).toContain('phone security（status=false')
  })

  it('联系身份密文被换过 key 加密（解不开）→ fail', () => {
    const snapshot = healthySnapshot()
    const phoneLogin = snapshot.identities.find(
      (identity) =>
        identity.type === 'phoneNumber' &&
        identity.purpose === 'login' &&
        identity.userId === SAFE_ROOT_USER_ID,
    )!
    phoneLogin.value = encryptIdentityValue(ROOT_PHONE, OTHER_KEYS.encryptionKey)
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'root:contact').detail).toContain('AES-GCM 解密失败')
  })

  it('解密出来不是合法邮箱 → fail', () => {
    const snapshot = healthySnapshot()
    const emailLogin = snapshot.identities.find(
      (identity) =>
        identity.type === 'emailAddress' &&
        identity.purpose === 'login' &&
        identity.userId === SAFE_ROOT_USER_ID,
    )!
    emailLogin.value = encryptIdentityValue('not-an-email', KEYS.encryptionKey)
    emailLogin.valueHash = hashIdentityValue('not-an-email', KEYS.hashSalt)
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('failed')
    expect(finding(evaluation, 'root:contact').detail).toContain('不是合法的邮箱/手机号')
  })

  it('login 行是 legacy 原文 hash（大写邮箱）→ 仍 ok（登录支持 legacy 回退）', () => {
    const snapshot = healthySnapshot()
    const emailLogin = snapshot.identities.find(
      (identity) =>
        identity.type === 'emailAddress' &&
        identity.purpose === 'login' &&
        identity.userId === SAFE_ROOT_USER_ID,
    )!
    Object.assign(
      emailLogin,
      contactIdentity('emailAddress', 'login', 'Root@Example.com', { hash: 'raw' }),
    )
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('ok')
    expect(finding(evaluation, 'root:contact').severity).toBe('ok')
  })

  it('valueHash 与当前盐不一致（盐轮换 / 旧盐）→ 只 warn，不阻断（email/phone 登录可走 legacy 解密回退）', () => {
    const snapshot = healthySnapshot()
    const emailSecurity = snapshot.identities.find(
      (identity) =>
        identity.type === 'emailAddress' &&
        identity.purpose === 'security' &&
        identity.userId === SAFE_ROOT_USER_ID,
    )!
    Object.assign(
      emailSecurity,
      contactIdentity('emailAddress', 'security', ROOT_EMAIL, { hash: 'tampered' }),
    )
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('ok')
    expect(failures(evaluation)).toEqual([])
    const contact = finding(evaluation, 'root:contact')
    expect(contact.severity).toBe('warn')
    expect(contact.detail).toContain('valueHash 与当前 USER_ID_HASH_SALT 不一致')
    expect(contact.detail).toContain('email security')
    expect(contact.suggestion).toContain('db:audit:login-identifiers')
  })
})

describe('安全观察：非内置账号绑定 root/developer 只 warn，不阻断', () => {
  it('ops 账号挂 root → warn；必需账号仍全绿 → verdict ok', () => {
    const snapshot = healthySnapshot()
    snapshot.users.push({
      id: OPS_USER_ID,
      userName: 'ops',
      status: true,
      roleMode: 'switchable',
      currentRoleId: SAFE_ROOT_ROLE_ID,
    })
    snapshot.userRoles.push({ userId: OPS_USER_ID, roleId: SAFE_ROOT_ROLE_ID })
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('ok')
    const warning = finding(evaluation, 'roles:unsafe-bindings')
    expect(warning.severity).toBe('warn')
    expect(warning.detail).toContain('ops → root')
    expect(warning.suggestion).toContain('db:audit:junctions')
    expect(evaluation.unsafeSafeRoleBindings).toHaveLength(1)
  })

  it('demo.* 账号挂 developer（Demo 数据平面默认形态）→ 不告警，只作 ok 说明并保留全量审计入口', () => {
    const snapshot = healthySnapshot()
    snapshot.users.push({
      id: OPS_USER_ID,
      userName: 'demo.gu.chengan',
      status: true,
      roleMode: 'switchable',
      currentRoleId: SAFE_DEVELOPER_ROLE_ID,
    })
    snapshot.userRoles.push({ userId: OPS_USER_ID, roleId: SAFE_DEVELOPER_ROLE_ID })
    const evaluation = evaluateAuthReadiness(snapshot, KEYS)

    expect(evaluation.verdict).toBe('ok')
    expect(evaluation.unsafeSafeRoleBindings).toHaveLength(0)
    expect(evaluation.demoSafeRoleBindings).toHaveLength(1)
    const findingLine = finding(evaluation, 'roles:unsafe-bindings')
    expect(findingLine.severity).toBe('ok')
    expect(findingLine.detail).toContain('1 条 demo.*')
    expect(findingLine.detail).toContain('db:audit:junctions')
  })
})

describe('parseAuthReadinessArgs', () => {
  it('默认严格（allowBootstrap=false），支持 --pg-db / --env-file / --allow-bootstrap', () => {
    expect(parseAuthReadinessArgs([])).toEqual({ envFile: '', allowBootstrap: false })
    expect(
      parseAuthReadinessArgs([
        '--pg-db',
        'walnut_pg',
        '--env-file',
        'apps/server/env-local/.env.production',
        '--allow-bootstrap',
      ]),
    ).toEqual({
      pgDbName: 'walnut_pg',
      envFile: 'apps/server/env-local/.env.production',
      allowBootstrap: true,
    })
  })

  it('未知参数与缺值都抛前置错误（不静默吞掉）', () => {
    expect(() => parseAuthReadinessArgs(['--dry-run'])).toThrowError(/未知参数/)
    expect(() => parseAuthReadinessArgs(['--pg-db'])).toThrowError(/缺参数值/)
  })
})

describe('env 指纹与判定标记', () => {
  it('指纹 = sha256 前 10 位 + 长度，稳定、可区分，且不包含原值', () => {
    const a = fingerprintSecret('USER_ID_ENCRYPTION_KEY', 'secret-value-a')
    const b = fingerprintSecret('USER_ID_ENCRYPTION_KEY', 'secret-value-b')
    const again = fingerprintSecret('USER_ID_ENCRYPTION_KEY', 'secret-value-a')

    expect(a.sha256Prefix).toMatch(/^[0-9a-f]{10}$/)
    expect(a.length).toBe('secret-value-a'.length)
    expect(a).toEqual(again)
    expect(a.sha256Prefix).not.toBe(b.sha256Prefix)

    const text = formatSecretFingerprint(a)
    expect(text).toContain('USER_ID_ENCRYPTION_KEY')
    expect(text).toContain(a.sha256Prefix)
    expect(text).not.toContain('secret-value-a')
  })

  it('判定标记是稳定的无 emoji 前缀（deploy 失败注解按它 grep）', () => {
    expect(AUTH_READINESS_MARKER_OK.startsWith('AUTH-READINESS ')).toBe(true)
    expect(AUTH_READINESS_MARKER_BOOTSTRAP.startsWith('AUTH-READINESS ')).toBe(true)
    expect(AUTH_READINESS_MARKER_FAILED.startsWith('AUTH-READINESS ')).toBe(true)
    expect(
      new Set([
        AUTH_READINESS_MARKER_OK,
        AUTH_READINESS_MARKER_BOOTSTRAP,
        AUTH_READINESS_MARKER_FAILED,
      ]).size,
    ).toBe(3)
  })
})

describe('safe id / 必需账号与 server 真源对拍', () => {
  it('内置 safe user / role UUID 与 apps/server/libs/const/src/role/index.ts 逐字一致', () => {
    const source = readFileSync(join(REPO_ROOT, 'apps/server/libs/const/src/role/index.ts'), 'utf8')
    for (const id of [...SAFE_USER_IDS, ...SAFE_ROLE_IDS]) {
      expect(source, `server 真源里找不到 safe id ${id}`).toContain(id)
    }
    expect(SAFE_USER_IDS).toHaveLength(2)
    expect(SAFE_ROLE_IDS).toHaveLength(2)
  })

  it('必需账号 = root / developer / admin；root 额外要求四条联系身份；root/developer 绑定 safe id', () => {
    expect(REQUIRED_ACCOUNTS.map((spec) => spec.userName)).toEqual(['root', 'developer', 'admin'])
    expect(REQUIRED_ACCOUNTS.find((spec) => spec.userName === 'root')).toMatchObject({
      roleName: 'root',
      safeUserId: SAFE_ROOT_USER_ID,
      safeRoleId: SAFE_ROOT_ROLE_ID,
      expectedRoleFlags: { isSuper: true, isReadOnly: false, isProtected: true },
      requiresContactIdentities: true,
    })
    expect(REQUIRED_ACCOUNTS.find((spec) => spec.userName === 'developer')).toMatchObject({
      roleName: 'developer',
      safeUserId: SAFE_DEVELOPER_USER_ID,
      safeRoleId: SAFE_DEVELOPER_ROLE_ID,
      expectedRoleFlags: { isSuper: false, isReadOnly: false, isProtected: true },
      requiresContactIdentities: false,
    })
    expect(REQUIRED_ACCOUNTS.find((spec) => spec.userName === 'admin')).toMatchObject({
      roleName: 'admin',
      requiresContactIdentities: false,
    })
    expect(ROOT_CONTACT_SLOTS.map((slot) => `${slot.type}:${slot.purpose}`)).toEqual([
      'emailAddress:login',
      'emailAddress:security',
      'phoneNumber:login',
      'phoneNumber:security',
    ])
  })
})
