import { describe, expect, it } from 'vitest'
import {
  DEFERRED_HANDLERS,
  EXECUTED_SCOPES,
  findPreemptionCodeViolations,
  PARAM_VALUES,
  PREEMPTION_CODES,
} from '../api/auth/authorization-matrix.expectations'
import {
  concreteAuthorizationPath,
  scanAuthorizationMatrix,
} from '../api/auth/authorization-matrix.scan'
import { ROUTE_COVERAGE_EXEMPTIONS } from './permission-coverage.registry'

/**
 * 授权矩阵扫描器 + 执行计划的结构门禁（R2-B2）：扫描面有牙；scope 按模块族；
 * 公开/SSE 有标记且不进执行集；未执行 handler 必须有 DEFERRED 登记（owner/reason/
 * expiresAt，悬空/重复/过期/冗余即红）；PARAM_VALUES / PREEMPTION 只指向真实 handler。
 */
describe('授权矩阵扫描器：模块族 + 公开/流式标记', () => {
  const cases = scanAuthorizationMatrix()
  const authSystemCases = cases.filter((item) => item.scope === 'auth-system')
  const appDomainCases = cases.filter((item) => item.scope === 'app-domain')

  it('扫描面有牙（不是空集合）', () => {
    expect(cases.length).toBeGreaterThan(100)
    expect(authSystemCases.length).toBeGreaterThan(80)
    expect(appDomainCases.length).toBeGreaterThan(20)
    expect(new Set(cases.map((item) => item.scope)).size).toBeGreaterThan(2)
  })

  it('关键授权端点都在矩阵里（显式谓词 + CRUD 复合装饰器 + SetMetadata）', () => {
    const handlers = new Set(cases.map((item) => item.handler))

    // 显式 @Get/@Post
    expect(handlers).toContain('AuthOpaqueAdminController.changePasswordStart')
    expect(handlers).toContain('SysUserLockController.resetUserLock')
    // Round17：TOTP 状态已统一为本人自助（无管理权限点）→ 不再进入按权限点驱动的授权矩阵，
    // 由 permission-coverage 的 permission-exemption 账本 + 因子证明 / 敏感守卫覆盖。
    expect(handlers).not.toContain('SysUserMfaTotpController.updateStatus')
    // CRUD 复合装饰器：@WalnutAdminDecoratorList() 等不写 @Post，漏认会整片逃逸
    expect(handlers).toContain('SysUserController.list')
    expect(handlers).toContain('SysRoleController.update')
    expect(handlers).toContain('SysMenuController.delete')
    // 直写 SetMetadata(PermissionMetadataKey.PERMISSION) 的形态
    expect(handlers).toContain('AppKeyController.getCurrent')
    // app-domain 扩面代表（libs/app-domain 与 apps/api/src/modules/app 两处都要有）
    expect(handlers).toContain('AppDemoController.list')
    expect(handlers).toContain('AppMonitorUserController.forceQuit')
  })

  it('类级 @HasPermission 展开到每个方法（AppErrorController 不能 0 条）', () => {
    const errorCase = cases.find((item) => item.handler === 'AppErrorController.error40000')

    expect(
      errorCase,
      '类级 @WalnutAdminDecoratorHasPermission 未被展开 —— AppErrorController 会从矩阵消失',
    ).toBeDefined()
    expect(errorCase?.permission).toEqual(['Permissions.TEST'])
    // 类级 @HasRole(ROOT/DEVELOPER) 同步保留，least-privilege actor 允许 40106
    expect(errorCase?.hasRole).toBe(true)
    expect(errorCase?.isPublic).toBe(false)
    expect(errorCase?.scope).toBe('app-domain')
  })

  it('每个用例都有非空权限元数据与可执行路由', () => {
    const malformed = cases.filter(
      (item) =>
        item.permission.length === 0 ||
        item.permission.some((permission) => permission.trim().length === 0) ||
        !item.path.startsWith('/') ||
        item.path.includes('//'),
    )

    expect(
      malformed.map(
        (item) => `${item.handler} ${item.verb} ${item.path} ${item.permission.join('|')}`,
      ),
    ).toEqual([])

    const concrete = concreteAuthorizationPath('/system/user/:id/devices/:deviceId')
    expect(concrete).toBe('/system/user/it-id/devices/it-deviceId')
    expect(concrete).not.toContain(':')
  })

  it('auth-system 作用域只覆盖 auth / system 模块（防止 scope 判据漂移）', () => {
    const wrong = authSystemCases.filter(
      (item) =>
        !item.file.startsWith('apps/api/src/modules/auth/') &&
        !item.file.startsWith('apps/api/src/modules/system/'),
    )

    expect(wrong.map((item) => `${item.handler} @ ${item.file}`)).toEqual([])
  })

  it('app-domain 作用域只覆盖 libs/app-domain 与 modules/app（libs 里的 handler 也被扫到）', () => {
    const wrong = appDomainCases.filter(
      (item) =>
        !item.file.startsWith('libs/app-domain/') &&
        !item.file.startsWith('apps/api/src/modules/app/'),
    )

    expect(wrong.map((item) => `${item.handler} @ ${item.file}`)).toEqual([])
    expect(appDomainCases.some((item) => item.file.startsWith('libs/app-domain/'))).toBe(true)
  })

  it('公开（JwtFree/JwtOptional）与 SSE handler 带显式标记、且不会进执行集', () => {
    for (const item of cases) {
      expect(typeof item.isPublic, `${item.handler} isPublic 应是布尔`).toBe('boolean')
      expect(typeof item.isStream, `${item.handler} isStream 应是布尔`).toBe('boolean')
    }

    const executable = cases.filter(
      (item) =>
        (EXECUTED_SCOPES as readonly string[]).includes(item.scope) &&
        !item.isPublic &&
        !item.isStream,
    )
    expect(executable.some((item) => item.isPublic || item.isStream)).toBe(false)

    // 公开 + 权限元数据是「必须显式评审」的形态：当前不存在；出现时先登记再放行。
    const publicWithPermission = cases.filter((item) => item.isPublic)
    const deferred = new Set(DEFERRED_HANDLERS.map((entry) => entry.handler))
    expect(
      publicWithPermission
        .filter((item) => !deferred.has(item.handler))
        .map((item) => item.handler),
    ).toEqual([])
  })
})

describe('授权矩阵执行计划：每个作用域要么执行、要么逐 handler 登记延后', () => {
  const cases = scanAuthorizationMatrix()
  const deferred = new Map(DEFERRED_HANDLERS.map((entry) => [entry.handler, entry]))

  it('未执行作用域的每个 handler 都有 DEFERRED 登记', () => {
    const missing = cases
      .filter((item) => !item.isPublic && !item.isStream)
      .filter((item) => !(EXECUTED_SCOPES as readonly string[]).includes(item.scope))
      .filter((item) => !deferred.has(item.handler))
      .map((item) => `${item.handler}（scope=${item.scope}）`)

    expect(
      missing,
      `以下 handler 既不在执行作用域，也没有在 authorization-matrix.expectations.ts 登记：\n${missing.join('\n')}`,
    ).toEqual([])
  })

  it('登记项不悬空：DEFERRED 必须指向真实扫描到的 handler', () => {
    const handlers = new Set(cases.map((item) => item.handler))
    const stale = DEFERRED_HANDLERS.filter((entry) => !handlers.has(entry.handler)).map(
      (entry) => entry.handler,
    )

    expect(stale, `以下登记指向不存在的 handler：\n${stale.join('\n')}`).toEqual([])
  })

  it('登记项不重复、不冗余（已在执行集的 handler 不得再登记延后）', () => {
    const executed = new Set(
      cases
        .filter((item) => !item.isPublic && !item.isStream)
        .filter((item) => (EXECUTED_SCOPES as readonly string[]).includes(item.scope))
        .map((item) => item.handler),
    )
    const redundant = DEFERRED_HANDLERS.filter((entry) => executed.has(entry.handler)).map(
      (entry) => entry.handler,
    )

    expect(redundant, `以下 handler 已执行却仍登记延后：\n${redundant.join('\n')}`).toEqual([])
  })

  it('登记项带 owner/reason/expiresAt 且未过期', () => {
    const today = new Date()
    const invalid = DEFERRED_HANDLERS.filter(
      (entry) =>
        entry.owner.trim() === '' ||
        entry.reason.trim() === '' ||
        Number.isNaN(new Date(entry.expiresAt).getTime()) ||
        new Date(entry.expiresAt) < today,
    ).map((entry) => `${entry.handler} (expiresAt=${entry.expiresAt})`)

    expect(invalid, `以下延后登记缺 owner/reason 或已过期：\n${invalid.join('\n')}`).toEqual([])
  })

  it('preemptionCodes 指向真实 handler，且带非空 reason 与业务码', () => {
    const handlers = new Set(cases.map((item) => item.handler))
    const invalid: string[] = []

    for (const [handler, preemption] of Object.entries(PREEMPTION_CODES)) {
      if (!handlers.has(handler)) invalid.push(`${handler}（不存在）`)
      if (preemption.reason.trim() === '') invalid.push(`${handler}（reason 为空）`)
      if (preemption.codes.length === 0) invalid.push(`${handler}（codes 为空）`)
    }

    expect(invalid).toEqual([])
  })

  it('`PREEMPTION_CODES` 只允许真实失败码（禁止 20000 / 2xxxx 成功码）', () => {
    // 反例先行：成功码（含 20000）绝不能登记成「先于权限门的拒绝」——
    // 否则零权限 actor 拿到 20000 也会被判绿，矩阵直接失真。
    expect(
      findPreemptionCodeViolations({
        'FakeController.fake': { codes: [20000], reason: 'success is not a preemption' },
      }),
    ).not.toEqual([])
    expect(
      findPreemptionCodeViolations({
        'FakeController.fake': { codes: [20100], reason: 'any 2xxxx is success' },
      }),
    ).not.toEqual([])
    expect(
      findPreemptionCodeViolations({
        'FakeController.fake': { codes: [40114], reason: 'MFA guard runs before permission guard' },
      }),
    ).toEqual([])
    // 权限门自己的结果码不是「前置」拒绝，登记会掩盖 hasRole/权限元数据判据
    expect(
      findPreemptionCodeViolations({
        'FakeController.fake': { codes: [40105], reason: 'permission gate itself' },
      }),
    ).not.toEqual([])

    expect(findPreemptionCodeViolations(PREEMPTION_CODES)).toEqual([])
  })

  it('paramValues 只给真实存在的 handler 配路径参数', () => {
    const handlers = new Set(cases.map((item) => item.handler))
    const stale = Object.keys(PARAM_VALUES).filter((handler) => !handlers.has(handler))

    expect(stale, `以下 PARAM_VALUES 指向不存在的 handler：\n${stale.join('\n')}`).toEqual([])
  })
})

describe('授权覆盖豁免表：reason 与运行时缓存键一致', () => {
  it('getPermission 的豁免 reason 写的是用户级快照键，不是旧的 userId+device', () => {
    const exemption = ROUTE_COVERAGE_EXEMPTIONS.find(
      (item) => item.handler === 'AuthController.getPermission',
    )

    expect(exemption).toBeDefined()
    expect(exemption?.reason).toContain('AUTH:USER:AUTHZ:<userId>:<av>')
    expect(exemption?.reason).not.toContain('userId+device')
  })

  it('条数以 registry 为准：唯一 handler 数与登记数相等（不写死数字）', () => {
    const handlers = ROUTE_COVERAGE_EXEMPTIONS.map((item) => item.handler)

    expect(handlers.length).toBeGreaterThan(0)
    expect(new Set(handlers).size).toBe(handlers.length)
  })
})
