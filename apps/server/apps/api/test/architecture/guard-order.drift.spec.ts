import { describe, expect, it } from 'vitest'

import { AUTH_PIPELINE_GUARD_SEQUENCE } from './auth-pipeline.registry'
import { walkModuleGraph } from './module-graph'

/**
 * G2 —— APP_GUARD 的 **13 元黄金序列**（K1 在 JWT 后插入 RealmGuard，其余一字不动）。
 * 顺序真源不是 app.module.ts 一个文件，而是「**模块被扫描的顺序** × 模块内 providers 数组序」：Scanner.insertProvider 在扫到某模块时把 enhancer 追加进 applicationProvidersApplyMap（scanner.js:262-291），而模块扫描是**前序 DFS**（根模块先于 imports，scanner.js:44-95）。
 * 所以第 13 位（Throttler）住在 tech.module.ts 里也照样排在 Lock 之后 —— 这正是 R1 的 C1：把 CAP 的两条单独挪进一个被 import 的模块，CAP 会掉到 JWT 之后，语义直接反转。
 * 本 spec 用**模块图走查**复算这个顺序，因此它拦得住「搬了但搬错位置」。
 * 为什么静态解析而不是 import AppModule：见 module-graph.ts 头注释（求值期副作用）。
 *
 * K1 新增 phase 断言：RealmGuard 必须在 `authentication` 之后、`post-auth` 的第一个
 * Risk/CAP 之前（`admission` 阶段）。阶段登记表是 `auth-pipeline.registry.ts`。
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

  it('13 条 APP_GUARD 的 useClass 序列逐位等于黄金表', () => {
    expect(flattenedGuards.map((guard) => guard.className)).toEqual(GOLDEN_APP_GUARD_SEQUENCE)
  })

  it('第 13 位 Throttler 来自 tech.module.ts —— 证明「顺序跨模块」这条 C1 前提仍成立', () => {
    const last = flattenedGuards[flattenedGuards.length - 1]
    expect(last?.className).toBe('WalnutAdminGuardThrottler')
    expect(last?.file).toBe('apps/api/src/modules/techniques/tech.module.ts')

    // 反证：只看 app.module.ts 一个文件只能数到 12 条，第 13 条必然漏
    const rootOnly = moduleGraph
      .filter((node) => node.file === APP_MODULE_ENTRY)
      .flatMap((node) => node.guardClasses)
    expect(rootOnly).toHaveLength(12)
    expect(rootOnly).not.toContain('WalnutAdminGuardThrottler')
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

  it('节流守卫是最后一个（throttling 阶段）', () => {
    const lastEntry = AUTH_PIPELINE_GUARD_SEQUENCE[AUTH_PIPELINE_GUARD_SEQUENCE.length - 1]

    expect(lastEntry?.className).toBe('WalnutAdminGuardThrottler')
    expect(lastEntry?.phase).toBe('throttling')
  })
})
