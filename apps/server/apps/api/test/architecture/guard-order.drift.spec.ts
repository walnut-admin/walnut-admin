import { describe, expect, it } from 'vitest'

import { AUTH_PIPELINE_GUARD_SEQUENCE } from './auth-pipeline.registry'
import { walkModuleGraph } from './module-graph'

/**
 * G2 —— APP_GUARD 的 **14 元黄金序列**（K5 把 Throttler 迁回组合根、并在其后插入 Authorization）。
 * 顺序真源是「模块扫描顺序 × 模块内 providers 数组序」（前序 DFS，根模块先于 imports）；
 * 本 spec 用模块图走查复算，因此拦得住「搬了但搬错位置」。静态解析而非 import AppModule
 * 的理由见 module-graph.ts 头注释（求值期副作用）。
 * phase 断言：RealmGuard 在 authentication 之后、post-auth 第一个 Risk/CAP 之前（admission）。
 */

const APP_MODULE_ENTRY = 'apps/api/src/app/app.module.ts'

/**
 * 黄金序列 —— 与 apps/server/AGENTS.md「Security Guard 执行顺序」一节逐字一致。
 * 注意 Risk 与 Cap 各出现**两次**（认证前 / 认证后各一个实例；Nest 每次注册生成独立
 * UUID token，见 scanner.js:273-296 —— 所以这不是笔误，也不许去重）。
 */
const GOLDEN_APP_GUARD_SEQUENCE = AUTH_PIPELINE_GUARD_SEQUENCE.map((entry) => entry.className)

const moduleGraph = walkModuleGraph(APP_MODULE_ENTRY)

/** 按模块扫描序把每条 APP_GUARD 摊平，并记住它来自哪个文件（失败时能直接定位） */
const flattenedGuards = moduleGraph.flatMap((node) =>
  node.guardClasses.map((className) => ({ className, file: node.file })),
)

const indexesOf = (className: string): number[] =>
  flattenedGuards
    .map((guard, index) => (guard.className === className ? index : -1))
    .filter((index) => index >= 0)

describe('g2 · APP_GUARD 黄金序列（拍板 D1）', () => {
  it('模块图走查本身是有牙的（不是空图）', () => {
    expect(moduleGraph.length).toBeGreaterThan(20)
    expect(moduleGraph[0]?.className).toBe('AppModule')
    expect(flattenedGuards.length).toBeGreaterThan(0)
  })

  it('黄金序列 14 条 APP_GUARD 的 useClass 逐位等于登记表', () => {
    expect(flattenedGuards.map((guard) => guard.className)).toEqual(GOLDEN_APP_GUARD_SEQUENCE)
  })

  it('k5：Throttler 与 Authorization 都来自 app.module.ts，且 Authorization 严格在其后', () => {
    const throttlerIndex = indexesOf('WalnutAdminGuardThrottler')[0]
    const authorizationIndex = indexesOf('WalnutAdminGuardAuthorization')[0]

    expect(throttlerIndex).toBeDefined()
    expect(authorizationIndex).toBeDefined()
    expect(authorizationIndex).toBe((throttlerIndex ?? -1) + 1)

    expect(flattenedGuards[throttlerIndex ?? -1]?.file).toBe(APP_MODULE_ENTRY)
    expect(flattenedGuards[authorizationIndex ?? -1]?.file).toBe(APP_MODULE_ENTRY)

    // 反证：只看 app.module.ts 就能数到全部 14 条（顺序真源回到组合根）
    const rootOnly = moduleGraph
      .filter((node) => node.file === APP_MODULE_ENTRY)
      .flatMap((node) => node.guardClasses)
    expect(rootOnly).toHaveLength(14)
    expect(rootOnly).toContain('WalnutAdminGuardThrottler')
    expect(rootOnly).toContain('WalnutAdminGuardAuthorization')

    // tech.module.ts 不再注册 APP_GUARD（worker / features 模块不依赖该注册）
    const techNodes = moduleGraph.filter(
      (node) => node.file === 'apps/api/src/modules/techniques/tech.module.ts',
    )
    expect(techNodes.flatMap((node) => node.guardClasses)).toEqual([])
  })
})

describe('g2 · K1 认证管线阶段（RealmGuard observe）', () => {
  it('每条 guard 的 phase 逐位等于阶段登记表', () => {
    expect(
      flattenedGuards.map((guard, index) => ({
        className: guard.className,
        phase: AUTH_PIPELINE_GUARD_SEQUENCE[index]?.phase,
      })),
    ).toEqual(
      AUTH_PIPELINE_GUARD_SEQUENCE.map((entry) => ({
        className: entry.className,
        phase: entry.phase,
      })),
    )
  })

  it('准入守卫在 JWT 之后、post-auth Risk/CAP 之前，且是唯一的 admission 阶段 guard', () => {
    const jwtIndex = indexesOf('JwtAccessGuard')[0]
    const realmIndex = indexesOf('WalnutAdminGuardRealm')[0]
    const riskIndexes = indexesOf('WalnutAdminGuardRisk')
    const capIndexes = indexesOf('WalnutAdminGuardCap')

    expect(jwtIndex).toBeDefined()
    expect(realmIndex).toBeDefined()
    expect(realmIndex).toBe((jwtIndex ?? -1) + 1)

    expect(riskIndexes).toHaveLength(2)
    expect(capIndexes).toHaveLength(2)
    expect(realmIndex).toBeLessThan(riskIndexes[1] ?? -1)
    expect(realmIndex).toBeLessThan(capIndexes[1] ?? -1)

    const admissionEntries = AUTH_PIPELINE_GUARD_SEQUENCE.filter(
      (entry) => entry.phase === 'admission',
    )
    expect(admissionEntries.map((entry) => entry.className)).toEqual(['WalnutAdminGuardRealm'])
  })

  it('风险 / CAP 各两次且分属 pre-auth / post-auth（不许去重）', () => {
    const riskPhases = indexesOf('WalnutAdminGuardRisk').map(
      (index) => AUTH_PIPELINE_GUARD_SEQUENCE[index]?.phase,
    )
    const capPhases = indexesOf('WalnutAdminGuardCap').map(
      (index) => AUTH_PIPELINE_GUARD_SEQUENCE[index]?.phase,
    )

    expect(riskPhases).toEqual(['pre-auth', 'post-auth'])
    expect(capPhases).toEqual(['pre-auth', 'post-auth'])
  })

  it('准入守卫只允许读 subject / session / realmFacts / declaration', () => {
    const realmEntry = AUTH_PIPELINE_GUARD_SEQUENCE.find(
      (entry) => entry.className === 'WalnutAdminGuardRealm',
    )

    expect(realmEntry?.allowedAuthContextReads).toEqual([
      'subject',
      'session',
      'realmFacts',
      'declaration',
    ])
  })

  it('授权守卫是最后一个（资源授权在 throttling 之后）', () => {
    const lastEntry = AUTH_PIPELINE_GUARD_SEQUENCE[AUTH_PIPELINE_GUARD_SEQUENCE.length - 1]
    const lastGuard = flattenedGuards[flattenedGuards.length - 1]

    expect(lastEntry?.className).toBe('WalnutAdminGuardAuthorization')
    expect(lastEntry?.phase).toBe('authorization')
    expect(lastGuard?.className).toBe('WalnutAdminGuardAuthorization')

    const throttlerIndex = indexesOf('WalnutAdminGuardThrottler')[0] ?? -1
    const authorizationIndex = indexesOf('WalnutAdminGuardAuthorization')[0] ?? -1
    expect(throttlerIndex).toBeGreaterThan(0)
    expect(throttlerIndex).toBeLessThan(authorizationIndex)
  })
})
