/**
 * `pnpm walnut contract:routes` —— 路由目录 parity 门禁（controller 路由 ↔ `@walnut/contract`
 * 路由常量），C12 从 server 的 `apps/api/test/architecture/route-catalog.drift.spec.ts` 迁入。
 *
 * 迁入判据：这条检查只读源码文本（fs + 正则、零装载），不 import server 任何运行时 —
 * 所以它能与 Spectral / oasdiff 同住 `tooling/scripts` 的 `contract:*` 命令族。迁入是**等价搬迁**：
 * 扫描器（`route-scan.ts`）与判定逻辑逐行保留，只把运行形态从 vitest spec 改成
 * 「check 脚本 + vitest 用例」，并把 `process.cwd()` 换成显式 `repoRoot`（bin 从任意目录调用都成立）。
 * 计划内未落地路由走 `PLANNED_CONTRACT_ROUTES` 的逐条时间盒豁免（过期 / 出现执行点即红）。
 */

import type { IContractEntry, IControllerCatalogEntry, ILoadedRouteCatalog } from './route-scan.ts'
import { ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'
import {
  collectContractOrphanProblems,
  collectGroupStructureProblems,
  collectPrefixProblems,
  collectRouteCoverageProblems,
  CONTRACT_ROUTES_FILE,
  controllerPrefixOf,
  loadRouteCatalog,
  RouteScanError,
} from './route-scan.ts'

export interface IRouteParityFinding {
  file: string
  detail: string
}

/** 扫描侧产出的一条路由（与 spec 的 `${verb} ${fullPath}` 口径一致） */
function routeKey(verb: string, fullPath: string): string {
  return `${verb} ${fullPath}`
}

/** 计划内未落地路由的登记条目（时间盒豁免；过期或出现执行点都会变红） */
export interface IPlannedContractRoute {
  /** contract/routes.ts 的常量全名 `Group.KEY`（**精确匹配**，不支持前缀 / 通配） */
  key: string
  /** 责任批次 / 模块 —— 到期或 stale 时由它负责删除登记 */
  owner: string
  /** 为什么允许暂时没有 controller 执行点 */
  reason: string
  /** 到期日（ISO `YYYY-MM-DD`，UTC 当天内有效）；过期即红，续期必须重新评审 */
  expiresAt: string
}

const PLANNED_ROUTE_REASON = '端点批次未落地，路由/错误码先冻结'
const PLANNED_ROUTE_EXPIRES_AT = '2027-06-30'

/** 登记一条计划内未落地路由；统一 reason / 到期日在此收口，避免逐条字面量漂移 */
function plannedRoute(
  key: string,
  owner: string,
  expiresAt = PLANNED_ROUTE_EXPIRES_AT,
): IPlannedContractRoute {
  return { key, owner, reason: PLANNED_ROUTE_REASON, expiresAt }
}

/**
 * H0 提前冻结、端点批次才落地的路由常量（`packages/platform-any/contract/src/routes.ts`）。
 *
 * contract 先冻结、controller 执行点后落地时，反孤儿判据会暂时报 orphan —— 这是**计划内缺口**，
 * 不是漂移。豁免必须逐条精确、可审计：只有 `Group.KEY` 精确命中才生效；owner / reason /
 * expiresAt 缺一即红、过期即红、出现执行点即 stale；登记不存在的常量同样红。
 * 落地批次见 `apps/docs/src/zh-CN/content/plans/self-built-qr-device-login-plan.md` §7.7 / §9.1。
 */
export const PLANNED_CONTRACT_ROUTES: readonly IPlannedContractRoute[] = [
  // H0 冻结的 QR 登录端点（ticket / status / scan / confirm / cancel / exchange / events）
  plannedRoute('AuthRoutes.QR_TICKET', 'auth-kernel/Q1'),
  plannedRoute('AuthRoutes.QR_STATUS', 'auth-kernel/Q1'),
  plannedRoute('AuthRoutes.QR_SCAN', 'auth-kernel/Q1'),
  plannedRoute('AuthRoutes.QR_CONFIRM', 'auth-kernel/Q1'),
  plannedRoute('AuthRoutes.QR_CANCEL', 'auth-kernel/Q1'),
  plannedRoute('AuthRoutes.QR_EXCHANGE', 'auth-kernel/Q1'),
  plannedRoute('AuthRoutes.QR_EVENTS', 'auth-kernel/Q1'),
  // H0 冻结的 device intent 端点（创建 / status / summary / detail / attach / approve / deny / claim）
  plannedRoute('AuthRoutes.DEVICE_INTENT', 'auth-kernel/D0'),
  plannedRoute('AuthRoutes.DEVICE_INTENT_STATUS', 'auth-kernel/D0'),
  plannedRoute('AuthRoutes.DEVICE_INTENT_SUMMARY', 'auth-kernel/D0'),
  plannedRoute('AuthRoutes.DEVICE_INTENT_DETAIL', 'auth-kernel/D0'),
  plannedRoute('AuthRoutes.DEVICE_INTENT_ATTACH', 'auth-kernel/D0'),
  plannedRoute('AuthRoutes.DEVICE_INTENT_APPROVE', 'auth-kernel/D0'),
  plannedRoute('AuthRoutes.DEVICE_INTENT_DENY', 'auth-kernel/D0'),
  plannedRoute('AuthRoutes.DEVICE_INTENT_CLAIM', 'auth-kernel/D0'),
  // H0 冻结的设备密钥端点（注册 / 轮换 / 吊销 / 列表）
  plannedRoute('AuthRoutes.DEVICE_KEY', 'auth-kernel/D1'),
  plannedRoute('AuthRoutes.DEVICE_KEY_ROTATE', 'auth-kernel/D1'),
  plannedRoute('AuthRoutes.DEVICE_KEY_REVOKE', 'auth-kernel/D1'),
  plannedRoute('AuthRoutes.DEVICE_KEY_LIST', 'auth-kernel/D1'),
]

/**
 * 「计划路由已经有执行点」判据：controller 前缀或路由完整路径**精确相等**。
 *
 * 不复用反孤儿的分段前缀口径：`/auth/device/intent` 与子路由 `/auth/device/intent/status`
 * 是不同端点，子路由落地不代表根端点已实现 —— 分段前缀会提前判 stale。
 */
function isPlannedRouteImplemented(
  value: string,
  controllerPrefixes: ReadonlySet<string>,
  routeFullPaths: readonly string[],
): boolean {
  return controllerPrefixes.has(value) || routeFullPaths.includes(value)
}

export interface IPlannedRouteEvaluation {
  /** 登记表自身的问题（不存在的常量 / 缺字段 / 过期 / 已实现仍登记 / 重复） */
  findings: IRouteParityFinding[]
  /** 本轮真正生效的豁免（`Group.KEY`）：只有元数据完整、未过期、且尚无执行点的登记 */
  exemptKeys: ReadonlySet<string>
}

/**
 * 校验登记表并算出本轮可用的豁免集合。
 *
 * 失败即**不豁免**（fail closed）：缺 owner / 过期 / 已实现 / 常量不存在时，对应 orphan
 * 照常由反孤儿判据报出来 —— 元数据不全的豁免不能悄悄把门禁变绿。
 */
export function evaluatePlannedContractRoutes(
  plannedRoutes: readonly IPlannedContractRoute[],
  contractEntries: readonly IContractEntry[],
  catalog: readonly IControllerCatalogEntry[],
  now: Date = new Date(),
): IPlannedRouteEvaluation {
  const findings: IRouteParityFinding[] = []
  const add = (detail: string): void => {
    findings.push({ file: CONTRACT_ROUTES_FILE, detail })
  }
  const exemptKeys = new Set<string>()
  const entriesByKey = new Map(
    contractEntries.map((entry) => [`${entry.group}.${entry.key}`, entry]),
  )
  const controllerPrefixes = new Set(catalog.map(controllerPrefixOf))
  const routeFullPaths = catalog.flatMap((entry) => entry.routes.map((route) => route.fullPath))
  const seen = new Set<string>()

  for (const planned of plannedRoutes) {
    const key = planned.key.trim()
    if (key === '') {
      add('PLANNED_CONTRACT_ROUTES 里有空 key 的条目（豁免必须挂到 `Group.KEY`）')
      continue
    }
    if (seen.has(key)) {
      add(`PLANNED_CONTRACT_ROUTES 里 ${key} 重复登记（同一常量只能有一条豁免）`)
      continue
    }
    seen.add(key)

    let usable = true
    const owner = planned.owner.trim()
    const reason = planned.reason.trim()
    const expiresAt = planned.expiresAt.trim()

    if (owner === '') {
      add(`PLANNED_CONTRACT_ROUTES 的 ${key} 缺少 owner（豁免必须有人负责删除）`)
      usable = false
    }
    if (reason === '') {
      add(`PLANNED_CONTRACT_ROUTES 的 ${key} 缺少 reason（必须说明为什么可以暂时没有端点）`)
      usable = false
    }

    if (expiresAt === '') {
      add(`PLANNED_CONTRACT_ROUTES 的 ${key} 缺少 expiresAt（不允许无期限豁免）`)
      usable = false
    } else {
      const expiryTime = /^\d{4}-\d{2}-\d{2}$/.test(expiresAt)
        ? Date.parse(`${expiresAt}T23:59:59.999Z`)
        : Date.parse(expiresAt)
      if (Number.isNaN(expiryTime)) {
        add(
          `PLANNED_CONTRACT_ROUTES 的 ${key} 的 expiresAt=${JSON.stringify(expiresAt)} ` +
            '不是可解析的 ISO 日期（YYYY-MM-DD）',
        )
        usable = false
      } else if (now.getTime() > expiryTime) {
        add(
          `PLANNED_CONTRACT_ROUTES 的 ${key} 已于 ${expiresAt} 过期（owner: ${owner || '缺失'}）—— ` +
            '端点该落地了；续期必须重新评审并写明新的落地批次，不许把日期往后一推了事',
        )
        usable = false
      }
    }

    const contractEntry = entriesByKey.get(key)
    if (contractEntry === undefined) {
      add(
        `PLANNED_CONTRACT_ROUTES 登记了 contract/routes.ts 中不存在的常量 ${key}` +
          '（豁免只能挂在真实常量上；删改契约常量时同步删登记）',
      )
      usable = false
    } else if (isPlannedRouteImplemented(contractEntry.value, controllerPrefixes, routeFullPaths)) {
      add(
        `stale planned route：${key}=${contractEntry.value} 已存在 controller 执行点` +
          '（前缀或完整路由），豁免已失效 —— 从 PLANNED_CONTRACT_ROUTES 删除这条登记',
      )
      usable = false
    }

    if (usable) exemptKeys.add(key)
  }

  return { findings, exemptKeys }
}

export interface IRouteParityOptions {
  /** 固定「现在」以便用例构造过期 / 未过期；生产调用不传 */
  now?: Date
  /** 覆盖计划内路由登记表（用例专用；生产用 `PLANNED_CONTRACT_ROUTES`） */
  plannedRoutes?: readonly IPlannedContractRoute[]
}

/**
 * 收集全部问题（纯函数式：给个仓库根就能跑，便于用例拿临时目录构造反例）。
 *
 * `repoRoot` 缺省为真实仓库根；`loaded` 缺省现扫（`main` 与用例可复用同一份扫描结果，
 * 避免一次运行里把 controller 树扫三遍）。
 */
export function collectFindings(
  repoRoot = REPO_ROOT,
  loaded: ILoadedRouteCatalog = loadRouteCatalog(repoRoot),
  options: IRouteParityOptions = {},
): IRouteParityFinding[] {
  const { entries, groups, catalog } = loaded
  const findings: IRouteParityFinding[] = []
  const add = (file: string, detail: string): void => {
    findings.push({ file, detail })
  }
  const planned = evaluatePlannedContractRoutes(
    options.plannedRoutes ?? PLANNED_CONTRACT_ROUTES,
    entries,
    catalog,
    options.now,
  )

  const routeCount = catalog.reduce((total, entry) => total + entry.routes.length, 0)
  const scanRoot = 'apps/server/apps/api/src + apps/server/libs/*/src'

  // ① 基础面非空（扫描面为空 / 解析全漏时，本守卫必须报警而不是静默通过）
  if (catalog.length === 0)
    add(scanRoot, '扫描到的 controller 文件数为 0 —— 扫描面为空时本门禁必须报警，不能静默通过')
  if (routeCount === 0)
    add(scanRoot, '扫描到的方法路由数为 0（字面量 + CRUD 展开都没有）—— 解析器失效了？')
  if (entries.length === 0) add(CONTRACT_ROUTES_FILE, 'contract/routes.ts 解析到的常量数为 0')

  const prefixes = catalog.map(controllerPrefixOf)
  const duplicated = [
    ...new Set(prefixes.filter((prefix, index) => prefixes.indexOf(prefix) !== index)),
  ]
  for (const prefix of duplicated)
    add(scanRoot, `controller 前缀 ${prefix} 重复（Nest 路由冲突，且「前缀常量」二义）`)

  // ② 前缀级补缺（U2a 的机械判据）
  for (const problem of collectPrefixProblems(catalog, entries)) add(CONTRACT_ROUTES_FILE, problem)
  // ③ 路由覆盖（精确相等或段前缀）
  for (const problem of collectRouteCoverageProblems(catalog, entries)) add(scanRoot, problem)
  // ④ 计划内未落地路由的时间盒豁免：登记表自身必须可审计（真实常量 / 字段齐全 / 未过期 / 未实现）
  findings.push(...planned.findings)
  // ⑤ 反孤儿（计划内未落地路由按 `Group.KEY` 精确豁免，其余照常报）
  const outsidePlan = entries.filter(
    (entry) => !planned.exemptKeys.has(`${entry.group}.${entry.key}`),
  )
  for (const problem of collectContractOrphanProblems(catalog, outsidePlan))
    add(CONTRACT_ROUTES_FILE, problem)
  // ⑥ 分组结构抽查
  for (const problem of collectGroupStructureProblems(groups)) add(CONTRACT_ROUTES_FILE, problem)

  // ⑦ 复合 CRUD 装饰器展开面（C4；展开为空 = 「消掉盲区」只是句空话）
  const compositeControllers = catalog.filter((entry) => entry.compositeDecorators.length > 0)
  if (compositeControllers.length === 0)
    add(scanRoot, '没有检测到任何复合装饰器 controller —— CRUD 展开面为空')

  const generatedRoutes = compositeControllers.flatMap((entry) =>
    entry.routes.filter((route) => route.generatedBy !== undefined),
  )
  if (generatedRoutes.length <= compositeControllers.length)
    add(scanRoot, `CRUD 展开出的路由数（${generatedRoutes.length}）必须大于复合 controller 数`)

  for (const entry of compositeControllers) {
    const literal = new Set(
      entry.routes
        .filter((route) => route.generatedBy === undefined)
        .map((route) => routeKey(route.verb, route.fullPath)),
    )
    for (const route of entry.routes.filter((item) => item.generatedBy !== undefined)) {
      if (literal.has(routeKey(route.verb, route.fullPath)))
        add(entry.file, `CRUD 展开的 ${route.verb} ${route.fullPath} 与字面量路由重复`)
    }

    if (!entry.routes.some((route) => route.generatedBy === 'WalnutAdminDecoratorList'))
      add(entry.file, '复合 controller 未展开出 list 路由（六个成员里最不可能缺席的那个）')
  }

  // field 实参影响展开路径（C4；locale 的 delete/deleteMany 是非 id 字段）
  const locale = catalog.find((entry) => entry.file.endsWith('locale.controller.ts'))
  if (locale === undefined) add(scanRoot, '未扫描到 locale.controller.ts（field 实参判据失去样本）')
  else {
    const paths = locale.routes
      .filter((route) => route.generatedBy !== undefined)
      .map((route) => routeKey(route.verb, route.fullPath))
    for (const expected of ['Delete /system/locale/:key', 'Delete /system/locale/deleteMany/:keys'])
      if (!paths.includes(expected)) add(locale.file, `CRUD 展开缺少 field 实参路由 ${expected}`)
  }

  const cache = catalog.find((entry) => entry.file.endsWith('cache.controller.ts'))
  if (cache === undefined) add(scanRoot, '未扫描到 cache.controller.ts（field 实参判据失去样本）')
  else if (
    !cache.routes.some(
      (route) => route.generatedBy !== undefined && route.fullPath === '/app/monitor/cache/:key',
    )
  )
    add(cache.file, 'cache 的单条删除应展开成 /app/monitor/cache/:key')

  return findings
}

export function main(): void {
  const repoRoot = REPO_ROOT
  out('路由目录对账：controller 路由 ↔ @walnut/contract 路由常量（纯 fs + 正则）')

  let loaded: ILoadedRouteCatalog
  let findings: IRouteParityFinding[]
  try {
    loaded = loadRouteCatalog(repoRoot)
    findings = collectFindings(repoRoot, loaded)
  } catch (error) {
    if (error instanceof RouteScanError)
      throw new ViolationError(`路由扫描器无法解析输入（改代码 / 扩展扫描器）：${error.message}`)
    throw error
  }

  const routeCount = loaded.catalog.reduce((total, entry) => total + entry.routes.length, 0)
  const generated = loaded.catalog.reduce(
    (total, entry) =>
      total + entry.routes.filter((route) => route.generatedBy !== undefined).length,
    0,
  )
  const planned = evaluatePlannedContractRoutes(
    PLANNED_CONTRACT_ROUTES,
    loaded.entries,
    loaded.catalog,
  )
  out(
    `  扫描 ${loaded.catalog.length} 个 controller / ${routeCount} 条路由（其中 CRUD 展开 ${generated} 条）/ ` +
      `contract 常量 ${loaded.entries.length} 条`,
  )
  if (planned.exemptKeys.size > 0)
    out(
      `  计划内未落地路由豁免 ${planned.exemptKeys.size} 条（PLANNED_CONTRACT_ROUTES；` +
        '过期或出现执行点即红，不续命）',
    )

  if (findings.length === 0) {
    line(
      'ok',
      '路由目录与 contract 全量对齐：前缀精确常量、每条路由被覆盖、每个常量有真实执行点（含占位名逐段同名）、分组域名/唯一性正确、CRUD 展开面非空',
    )
    return
  }

  for (const finding of findings) lineErr('violation', `${finding.file}\n    ${finding.detail}`)
  err(
    '\ncontroller 路由与 contract 常量是两侧真源：路由改了要补常量，常量写了要有端点；' +
      '扫描器不支持的形态（数组路径 / 计算路径 / import 别名）要扩展扫描器，不许绕过。',
  )
  throw new ViolationError(`路由目录对账有 ${findings.length} 处问题（明细见上）`)
}
