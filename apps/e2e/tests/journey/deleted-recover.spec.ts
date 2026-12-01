import type { Page } from '@playwright/test'
import type { CapturedEnvelope } from '../../lib/ui.ts'
import { randomBytes } from 'node:crypto'
import {
  countDeletedRows,
  deleteUserByUserName,
  findDeletedRowByDeletedId,
  findRoleIdByName,
  withPg,
} from '../../lib/pg.ts'
import {
  RequestHeaders,
  Role,
  SystemEndpointRoutes,
  SystemRoutes,
  WalnutAdminConstAppResponseCode,
} from '../../lib/protocol/contract.ts'
import { rootClient } from '../../lib/protocol/root-client.ts'
import {
  captureEnvelopes,
  describeFailureContext,
  expectSidebarRendered,
  navigateToRoute,
  waitForEnvelope,
} from '../../lib/ui.ts'
import { budgetStep, startWaitBudget } from '../../lib/wait-budget.ts'
import { expect, test } from '../fixtures.ts'

/**
 * J9 回收站闭环：删业务行 → 回收站按快照内容搜到 → 恢复回业务表 → 再删后真删（不可恢复）。
 *
 * 服务端真源：
 * - 用户删除是**软删**：`DELETE /system/user/:id` 把行快照写进 `sys_deleted`
 *   （`content` = 原行 jsonb，`model_name` = 恢复路由键，`deleted_by` = 操作者，`deleted_at`）；
 * - 回收站 list 的 `content` 过滤是 jsonb `::text` 的 ILIKE（`SysDeletedBasicRepository`），
 *   所以能按**被删行的字段值**（这里用唯一 userName）检索 —— 这正是「服务端生成的快照」用途；
 * - 恢复 `POST /system/deleted/recover` 按 `id + deletedId` 双键定位（管理端 root/admin），
 *   原行插回 + 删快照行（同一事务）；真删 `DELETE /system/deleted/deleteMany/:ids` 只删快照，
 *   原表不回来 —— 之后的 recover 必须 40401。
 *
 * 为什么用用户行：它是真实业务实体、软删可逆、且唯一名天然可检索（E1 已给回收站表格与
 * 恢复按钮加 testid：`deleted-list-table` / `deleted-recover-btn`）。UI 只做「搜 + 恢复」，
 * 真删走真实端点（批量删除按钮的交互是表格选择态，不是本旅程的判据）。
 *
 * ── C14 负载敏感加固（2026-11-29）──────────────────────────────────────────────
 *
 * B05 的失败不是代码回归，是**等待判据**的问题：default 全量 run 里本用例两次红在
 * `locator.fill: Target page, context or browser has been closed`（229 次轮询），失败窗口
 * 都伴随服务端限流（`current=137, threshold=120`）。机制是：
 *
 * 1. `locator.fill` / `locator.click` 的默认 action timeout 是 **0**（= 跟随用例超时），
 *    元素一直不可见 / 不可编辑时它们会静默轮询到全局 120s，然后被 teardown 关页 ——
 *    报错只剩「Target page … closed」，URL / 请求 / 行数一并丢失；
 * 2. 限流（42900 `TOO_MANY_REQUESTS` / 40603 `NOT_ACCEPTABLE_IP_BLOCKED`）时前端**不留原地**：
 *    response 拦截器按 `notAllowedErrorCodeMap` 统一 `router.replace('/not-allowed?type=…')`
 *    （apps/admin/src/utils/axios/interceptors/response/interceptor.ts），控件从 DOM 消失 ——
 *    再怎么等也不会回来。
 *
 * 因此本文件的等待改成三层，全部显式：
 * - **每一步 web-first 断言**（`expect(locator).toBeVisible/toBeEditable/toHaveCount`，
 *   Playwright 自动重试）先于动作，替代裸 `fill` / `click` 的隐式无限等待；
 * - **UI 段总预算**（{@link UI_SEGMENT_BUDGET_MS}）+ 每步上限（{@link budgetStep} 取
 *   `min(步骤上限, 剩余预算)`），预算耗尽时点名「即将开始的步骤」失败；
 * - **失败即带现场**（{@link describeRecycleBin}：当前 URL / 是否被踢到 `/not-allowed` /
 *   表格行数 / 最近 12 条业务响应）—— 不再等 teardown。
 *
 * 不许用 `test.retry` 掩盖：重跑次数仍是 0（playwright.config.ts），这里改的是「怎么等」。
 */

/**
 * UI 段（进页 → 搜索 → 恢复成功）的总预算。
 *
 * 依据（实测，不要凭感觉改大）：
 * - default profile 单跑 J9 = **28.6s**（B05 记录，3/3 绿）；journey 专属 profile 13 例整套 2.7m；
 * - 服务端限流是 **120 次 / 60s per realIp**（`APP_THROTTLE_TTL=60` / `APP_THROTTLE_LIMIT=120`，
 *   `apps/server/libs/throttle/src/throttler.service.ts`），打满后的恢复单位是一个 60s 窗口；
 * - 90s ≈ 单跑 28.6s 的 3 倍，够一次 60s 限流窗口 + 页面重挂，同时把失败关在本段内
 *   （全局 120s 只作兜底，见下面的用例级预算）。
 */
const UI_SEGMENT_BUDGET_MS = 90_000
/**
 * 用例级预算（`test.setTimeout`）。数值 = UI 段 90s + 三段 DB 轮询上限 3×10s（+）协议调用
 * 与收尾（~15s）≈ 135s，取 150s 留 15s 余量。
 *
 * 为什么比全局 120s **宽**：加固后的失败点都在步骤级（≤30s），150s 只是为了让「带现场的
 * 失败」一定先于 teardown 落地 —— 若沿用 120s，最坏路径（UI 90s + 三段轮询 30s）会正好
 * 撞上全局超时，现场又只剩 `Target page … closed`。
 */
const TEST_BUDGET_MS = 150_000
/** 单次动作（点击 / 输入）上限：慢环境的 actionability 等待远用不到 10s，超过就是不健康 */
const STEP_ACTION_MS = 10_000
/** 一次业务响应（list / recover）的上限：后端在本栈是本地进程，20s 已很宽松 */
const STEP_RESPONSE_MS = 20_000
/**
 * DB 轮询间隔。`expect.poll` 默认 100ms，而 `withPg` 每次轮询都新建一条 PG 连接 ——
 * 10s 的最长等待会开 ~100 条连接，正是全量 run 里不该再叠的负载。
 */
const PG_POLL_INTERVALS = [250, 500, 1_000]

/** 一次性用户名（列表按 like 命中唯一一条） */
function uniqueUserName(prefix: string): string {
  return `${prefix}-${Date.now()}-${randomBytes(3).toString('hex')}`
}

/**
 * 前端 notAllowedErrorCodeMap 的落点：`/not-allowed?type=…`（42900 → `tooManyRequests`，
 * 40603 → `ip`）。返回 null 表示页面还在应用内。
 */
function kickedReason(page: Page): string | null {
  const url = new URL(page.url())
  return url.pathname === '/not-allowed' ? (url.searchParams.get('type') ?? 'unknown') : null
}

/**
 * 失败现场（只在失败路径调用）：URL / 标题 / CAP / 设备 id（来自 `describeFailureContext`，
 * 它自带 5s 采集预算）＋ 是否被踢到 `/not-allowed?type=…` ＋ 表格行数 ＋ 最近 12 条业务响应。
 *
 * 「被踢」单列一行：这是 42900/40603 的统一跳转，不是业务断言失败 —— 看到它就不用再去猜
 * 「元素为什么等不到」。
 */
async function describeRecycleBin(page: Page, entries: CapturedEnvelope[]): Promise<string> {
  const lines = [await describeFailureContext(page, entries)]
  const kicked = kickedReason(page)
  if (kicked !== null) {
    lines.push(
      `页面被前端踢到 /not-allowed?type=${kicked}（42900/40603 的统一跳转；等元素不会回来）`,
    )
  }
  try {
    lines.push(`回收站表格行数=${await page.locator('tbody tr').count()}`)
  } catch {
    lines.push('回收站表格行数=<不可读（页面已关闭 / 上下文被销毁）>')
  }
  return lines.join('\n')
}

/** 一段 UI 失败 → 带现场重抛（原始错误挂 `cause`，label 点名卡在哪一步） */
async function withDiagnostics<T>(
  page: Page,
  entries: CapturedEnvelope[],
  label: string,
  action: () => Promise<T>,
): Promise<T> {
  try {
    return await action()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(
      `[J9/${label}] ${message}\n[e2e/journey] 失败现场：\n${await describeRecycleBin(page, entries)}`,
      { cause: error },
    )
  }
}

/**
 * 回收站页按 userName 搜一次，返回命中的快照行（列表行不含 `content`，按 `deletedId` 认领）。
 *
 * `content` 的模糊检索是服务端 jsonb `::text` 的 ILIKE（不在列表行回显）——「搜到」的证据是
 * `total === 1` 且该行 `deletedId` 等于被删主键，而不是行里出现 userName。
 *
 * C14：`fill` / `click` 前一律先 web-first 断言（可见 / 可编辑），并给每个动作显式上限 ——
 * 裸 `fill` 的默认 timeout=0 是本用例两次超时拆页的直接原因。
 */
async function searchRecycleBin(
  page: Page,
  userName: string,
  expectedDeletedId: string,
  step: (label: string, capMs: number) => number,
): Promise<void> {
  const queryInput = page.getByTestId('table-query-form').locator('input').first()
  await expect(queryInput, '回收站查询表单没出现（content 筛选框）').toBeVisible({
    timeout: step('回收站查询框可见', 20_000),
  })
  await expect(queryInput, '回收站查询表单不可编辑（列表仍在 loading？）').toBeEditable({
    timeout: step('回收站查询框可编辑', 10_000),
  })
  await queryInput.fill(userName, { timeout: step('填 content 搜索词', STEP_ACTION_MS) })

  const listResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().includes(`/api${SystemRoutes.DELETED}/list`),
    { timeout: step('等回收站 list 响应', STEP_RESPONSE_MS) },
  )
  // 下面若先失败（click 抛错），这个 promise 会一直挂到超时并变成未处理的 rejection ——
  // 吞掉它的副本；真正的失败由 await 或外层 withDiagnostics 抛出。
  void listResponse.catch(() => {})

  await expect(page.getByTestId('table-query-search'), '搜索按钮没出现').toBeVisible({
    timeout: step('搜索按钮可见', STEP_ACTION_MS),
  })
  await page.getByTestId('table-query-search').click({ timeout: step('点搜索', STEP_ACTION_MS) })

  const body = (await (await listResponse).json()) as {
    code: number
    data: { total: number; data: Array<{ id: string; deletedId: string }> }
  }
  expect(body.code, '回收站 list 失败').toBe(WalnutAdminConstAppResponseCode.SUCCESS)
  expect(body.data.total, '按唯一 userName 的 content 搜索应只命中 1 条快照').toBe(1)
  expect(body.data.data[0]!.deletedId, '命中的快照行不是被删的那一行').toBe(expectedDeletedId)
}

/** 用 root 建一条**只有主行**的用户（不设口令：删除/恢复都不需要登录能力） */
async function createDeletableUser(
  root: Awaited<ReturnType<typeof rootClient>>,
): Promise<{ id: string; userName: string }> {
  const userName = uniqueUserName('e2e-recycle')
  const visitorRoleId = await withPg((pg) => findRoleIdByName(pg, Role.VISITOR))
  const created = await root.root<{ id: string }>('POST', SystemRoutes.USER, {
    userName,
    status: true,
    roles: [visitorRoleId],
  })
  return { id: created.id, userName }
}

test.describe('回收站闭环 journey', { tag: '@journey' }, () => {
  test('J9 删除进 sys_deleted → 按快照名搜到 → 恢复回业务表 → 再删后真删不可恢复', async ({
    authedPage,
  }) => {
    // C14：用例级预算，依据见文件头 TEST_BUDGET_MS 注释（默认 120s 不够「带现场失败」）
    test.setTimeout(TEST_BUDGET_MS)

    const root = await rootClient()
    const user = await createDeletableUser(root)

    try {
      // 1. 软删：进 sys_deleted，快照里就是被删行
      await root.root('DELETE', `${SystemRoutes.USER}/${user.id}`)
      await expect
        .poll(() => withPg((pg) => countDeletedRows(pg, user.id)), {
          timeout: 10_000,
          intervals: PG_POLL_INTERVALS,
        })
        .toBe(1)

      const snapshot = await withPg((pg) => findDeletedRowByDeletedId(pg, user.id))
      expect(snapshot, 'sys_deleted 没有该行的快照').not.toBeNull()
      // 恢复路由键沿用 Mongo 时代的模型名（`WalnutModelName.SYS_USER = 'SysUser'`），
      // 不是 PG 表名 —— registry 按它路由 recoverer
      expect(snapshot!.modelName, '恢复路由键应为 SysUser').toBe('SysUser')
      expect(snapshot!.content.userName, '快照 content 里应是被删行的 userName').toBe(user.userName)
      expect(snapshot!.content.id, '快照 content 里应是被删行的 id').toBe(user.id)
      expect(snapshot!.deletedBy, '快照应记录删除者 uuid').toMatch(/^[0-9a-f-]{36}$/)
      expect(snapshot!.deletedAt, '快照应记录删除时间').not.toBeNull()

      // 2. 回收站页：按唯一 userName 搜到快照行，点恢复（confirm → 确认）
      const captured = captureEnvelopes(authedPage)
      // UI 段总预算：所有步骤共用这一份，`budgetStep` 取 min(步骤上限, 剩余)
      const uiBudget = startWaitBudget(UI_SEGMENT_BUDGET_MS)
      const step = (label: string, capMs: number): number => budgetStep(uiBudget, label, capMs)
      try {
        // 2a. 进页：外壳 → 回收站路由 → 表格挂载（`fromIndex` 在导航前取，跳过首页的响应）
        const fromIndex = captured.entries.length
        await withDiagnostics(authedPage, captured.entries, '进入回收站页', async () => {
          await authedPage.goto('/', { timeout: step('打开首页', 30_000) })
          await expectSidebarRendered(authedPage)
          await navigateToRoute(
            authedPage,
            '/system/deleted',
            'Deleted',
            step('路由到回收站', 20_000),
          )
          await expect(
            authedPage.getByTestId('deleted-list-table'),
            '回收站表格没挂载',
          ).toBeVisible({
            timeout: step('回收站表格可见', 30_000),
          })
        })

        // 2b. 页面挂载时自己发的 list 必须成功（失败就是 429 / 401 一类，带现场红）
        await withDiagnostics(authedPage, captured.entries, '回收站首次 list', () =>
          waitForEnvelope(
            captured.entries,
            (entry) =>
              entry.url.includes(`${SystemRoutes.DELETED}/list`) &&
              entry.code === WalnutAdminConstAppResponseCode.SUCCESS,
            step('等 list 成功', STEP_RESPONSE_MS),
            fromIndex,
          ),
        )

        // 2c. 搜：唯一命中 ⇒ 表格只剩这一行（列表行不带 content，用行数 + 该行的恢复按钮定位）
        await withDiagnostics(authedPage, captured.entries, '按快照名搜索', () =>
          searchRecycleBin(authedPage, user.userName, user.id, step),
        )
        const row = authedPage.locator('tbody tr').first()
        await withDiagnostics(authedPage, captured.entries, '搜索后的表格状态', async () => {
          await expect(
            authedPage.locator('tbody tr'),
            '按唯一 userName 搜索后表格应只剩这一条快照',
          ).toHaveCount(1, { timeout: step('唯一命中行', 20_000) })
          await expect(row.getByTestId('deleted-recover-btn'), '快照行缺恢复按钮').toBeVisible({
            timeout: step('恢复按钮可见', 20_000),
          })
        })

        // 2d. 恢复：点行内按钮 → popconfirm 确认（与 lock J3 的 reset-lock 同一个组件）
        await withDiagnostics(authedPage, captured.entries, '恢复快照行', async () => {
          const recoverResponse = authedPage.waitForResponse(
            (response) =>
              response.request().method() === 'POST' &&
              response.url().endsWith(`/api${SystemEndpointRoutes.DELETED_RECOVER}`),
            { timeout: step('等恢复响应', STEP_RESPONSE_MS) },
          )
          void recoverResponse.catch(() => {})

          await row
            .getByTestId('deleted-recover-btn')
            .click({ timeout: step('点恢复', STEP_ACTION_MS) })
          const confirm = authedPage.getByRole('button', { name: '确认' })
          await expect(confirm, '恢复的 popconfirm 没弹出「确认」按钮').toBeVisible({
            timeout: step('确认按钮可见', STEP_ACTION_MS),
          })
          await confirm.click({ force: true, timeout: step('点确认', STEP_ACTION_MS) })

          const recoverBody = (await (await recoverResponse).json()) as {
            code: number
            data: boolean
            msg?: string
          }
          expect(recoverBody.code, `恢复失败：${recoverBody.msg ?? ''}`).toBe(
            WalnutAdminConstAppResponseCode.SUCCESS,
          )
          expect(recoverBody.data).toBe(true)
        })
      } finally {
        captured.stop()
      }

      // 3. 恢复后：快照行消失，业务行回来了
      await expect
        .poll(() => withPg((pg) => countDeletedRows(pg, user.id)), {
          timeout: 10_000,
          intervals: PG_POLL_INTERVALS,
        })
        .toBe(0)
      const restored = await root.root<{ id: string; userName: string }>(
        'GET',
        `${SystemRoutes.USER}/${user.id}`,
      )
      expect(restored.userName).toBe(user.userName)

      // 4. 再删 → 真删快照行（deleteMany 的 :ids 是快照行 id，不是被删行 id）
      await root.root('DELETE', `${SystemRoutes.USER}/${user.id}`)
      await expect
        .poll(() => withPg((pg) => countDeletedRows(pg, user.id)), {
          timeout: 10_000,
          intervals: PG_POLL_INTERVALS,
        })
        .toBe(1)
      const second = await withPg((pg) => findDeletedRowByDeletedId(pg, user.id))
      expect(second).not.toBeNull()

      const deleted = await root.root<Array<{ id: string }>>(
        'DELETE',
        `${SystemRoutes.DELETED}/deleteMany/${second!.id}`,
      )
      expect(
        deleted.map((item) => item.id),
        '真删应返回被删的快照行 id',
      ).toEqual([second!.id])
      expect(
        await withPg((pg) => countDeletedRows(pg, user.id)),
        '真删后 sys_deleted 行应消失',
      ).toBe(0)

      // 5. 真删不可恢复：业务行仍在回收站外（40401），用旧双键 recover 也必须 40401
      // requestFree 不会自动带 Authorization（只有 root() 会）—— 显式带 root 的 AT
      const authorization = {
        [RequestHeaders.AUTHORIZATION]: `Bearer ${root.tokens!.accessToken}`,
      }
      const gone = await root.requestFree<{ code: number }>(
        'GET',
        `${SystemRoutes.USER}/${user.id}`,
        { headers: authorization },
      )
      expect(gone.code, '真删后原表不应回来').toBe(
        WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND,
      )

      const recoverAgain = await root.requestFree<{ code: number }>(
        'POST',
        SystemEndpointRoutes.DELETED_RECOVER,
        {
          headers: authorization,
          body: { id: second!.id, deletedId: second!.deletedId },
        },
      )
      expect(recoverAgain.code, '快照行已真删，再 recover 必须 40401').toBe(
        WalnutAdminConstAppResponseCode.NOT_FOUND_DATA_NOT_FOUND,
      )
    } finally {
      // 用户行可能已被真删；按 name 兜底（软删状态下删不到行也不报错）
      await withPg((pg) => deleteUserByUserName(pg, user.userName)).catch(() => {})
    }
  })
})
