/**
 * 全站页面可达链（E4 的 pages 用例）。
 *
 * 覆盖调研报告（`.tmp-e2e-research/coverage-gap-matrix.md` §1.1）的**侧边栏业务页全集**
 * （页码不写死：新增业务页按同一判据补进对应链）：
 * 之前的 E2E 只在浏览器里真正断言过 `/home` 与 `/system/device`，其余页面（含 `/me` 之外的
 * 所有 system / app 模块）的 DOM 从未被打开过。admin 的路由是**库里的菜单**经
 * `buildRoutes()` 在运行期把 `component` 字段解析成 `import.meta.glob` 里的异步组件 ——
 * 「菜单指向不存在的组件」没有任何静态校验，只有真实导航能证伪（历史真漂移一例：
 */
import type { Page } from '@playwright/test'
import {
  AppRoutes,
  SystemEndpointRoutes,
  SystemRoutes,
  WalnutAdminConstAppResponseCode,
} from '../../lib/protocol/contract.ts'
import {
  captureEnvelopes,
  expectSidebarRendered,
  navigateInApp,
  navigateToRoute,
  waitForEnvelope,
} from '../../lib/ui.ts'
import { expect, test } from '../fixtures.ts'

const SUCCESS = WalnutAdminConstAppResponseCode.SUCCESS

/** 路由解析 / 组件挂载的等待上限：菜单路由都是本地异步 chunk，15s 足够慢环境加载 */
const ROUTE_TIMEOUT_MS = 15_000
/** 首屏请求的单条等待上限（monitor/server 的 8 个面板并行发出，先到的先命中） */
const ENVELOPE_TIMEOUT_MS = 15_000

interface PageDefinition {
  /** 菜单拼出的真实 URL */
  path: string
  /** seed 菜单的 name（布局内容容器 id = `${name}-content`） */
  routeName: string
  /** 页面挂载时必然发出的主数据请求（完整 URL 后缀）；纯静态页缺省 */
  envelopes?: string[]
  /** 已落地的表格 testid（E1 产出：user / role / deleted 三张表） */
  tableTestId?: string
}

/** 一条用例共用的响应采集（`captureEnvelopes` 的可读数组 + 停止函数） */
type PageCapture = ReturnType<typeof captureEnvelopes>

/**
 * 访问一页并逐层断言。
 *
 * `captured` 是整条用例共用的采集对象，`fromIndex` 只匹配本次导航之后到达的响应 ——
 * 同一 URL 的旧响应（例如启动时的同源请求）不会被误当成本页的证据。
 */
async function visitPage(
  page: Page,
  captured: PageCapture,
  definition: PageDefinition,
): Promise<void> {
  await test.step(definition.path, async () => {
    const fromIndex = captured.entries.length

    await navigateToRoute(page, definition.path, definition.routeName)

    // 组件挂载：空组件路由（菜单 component 解析成 undefined）没有元素子节点。
    await expect(
      page.locator(`#${definition.routeName}-content > *`).first(),
      `${definition.path} 的内容容器 #${definition.routeName}-content 没有挂载任何组件` +
        '（菜单 component 指向的 .vue 不存在？）',
    ).toBeVisible({ timeout: ROUTE_TIMEOUT_MS })

    for (const suffix of definition.envelopes ?? []) {
      await waitForEnvelope(
        captured.entries,
        (entry) => entry.url.endsWith(suffix) && entry.code === SUCCESS,
        ENVELOPE_TIMEOUT_MS,
        fromIndex,
      )
    }

    if (definition.tableTestId !== undefined) {
      await expect(
        page.getByTestId(definition.tableTestId),
        `${definition.path} 的表格容器 ${definition.tableTestId} 不可见`,
      ).toBeVisible({ timeout: ROUTE_TIMEOUT_MS })
    }

    // 首屏请求期间若权限守卫把页面踢走，URL 断言在这里收口（不只看刚导航完的一瞬）
    expect(new URL(page.url()).pathname, `${definition.path} 在首屏请求期间被重定向`).toBe(
      definition.path,
    )
  })
}

/** 一条用例的前置：新页面从 worker 登录态启动 → 应用外壳出现（动态路由已生成） */
async function openAuthedPage(page: Page): Promise<PageCapture> {
  const captured = captureEnvelopes(page)
  await page.goto('/')
  await expectSidebarRendered(page)
  return captured
}

test.describe('全站页面可达链', { tag: '@pages' }, () => {
  test('静态入口：/home → /dashboard → /about（about 首屏 /deps 20000）', async ({
    authedPage,
  }) => {
    const captured = await openAuthedPage(authedPage)

    try {
      await visitPage(authedPage, captured, { path: '/home', routeName: 'Homepage' })
      await visitPage(authedPage, captured, { path: '/dashboard', routeName: 'Dashboard' })
      await visitPage(authedPage, captured, {
        path: '/about',
        routeName: 'About',
        envelopes: [AppRoutes.DEPS],
      })
    } finally {
      captured.stop()
    }
  })

  test('system 用户域：/system/user → /system/role → /system/menu', async ({ authedPage }) => {
    const captured = await openAuthedPage(authedPage)

    try {
      await visitPage(authedPage, captured, {
        path: '/system/user',
        routeName: 'User',
        envelopes: [`${SystemRoutes.USER}/list`],
        tableTestId: 'user-list-table',
      })
      await visitPage(authedPage, captured, {
        path: '/system/role',
        routeName: 'Role',
        envelopes: [`${SystemRoutes.ROLE}/list`],
        tableTestId: 'role-list-table',
      })
      await visitPage(authedPage, captured, {
        path: '/system/menu',
        routeName: 'Menu',
        envelopes: [SystemEndpointRoutes.MENU_TREE],
      })
    } finally {
      captured.stop()
    }
  })

  test('system 字典与国际化：/system/dict → /system/lang → /system/locale', async ({
    authedPage,
  }) => {
    const captured = await openAuthedPage(authedPage)

    try {
      await visitPage(authedPage, captured, {
        path: '/system/dict',
        routeName: 'Dict',
        envelopes: [`${SystemRoutes.DICT_TYPE}/list`],
      })
      await visitPage(authedPage, captured, {
        path: '/system/lang',
        routeName: 'Lang',
        envelopes: [`${SystemRoutes.LANG}/list`],
      })
      await visitPage(authedPage, captured, {
        path: '/system/locale',
        routeName: 'Locale',
        envelopes: [`${SystemRoutes.LOCALE}/list`],
      })
    } finally {
      captured.stop()
    }
  })

  test('system 设备与审计：/system/device → /system/deleted → /system/log/auth → /system/log/operate', async ({
    authedPage,
  }) => {
    const captured = await openAuthedPage(authedPage)

    try {
      await visitPage(authedPage, captured, {
        path: '/system/device',
        routeName: 'Device',
        envelopes: [`${SystemRoutes.DEVICE}/list`],
      })
      await visitPage(authedPage, captured, {
        path: '/system/deleted',
        routeName: 'Deleted',
        envelopes: [`${SystemRoutes.DELETED}/list`],
        tableTestId: 'deleted-list-table',
      })
      await visitPage(authedPage, captured, {
        path: '/system/log/auth',
        routeName: 'LogAuth',
        envelopes: [`${SystemRoutes.LOG_AUTH}/list`],
      })
      await visitPage(authedPage, captured, {
        path: '/system/log/operate',
        routeName: 'LogOperate',
        envelopes: [`${SystemRoutes.LOG_OPERATE}/list`],
      })
    } finally {
      captured.stop()
    }
  })

  test('app 域：/app/setting → /app/logger → /app/monitor/cache → /app/monitor/user → /app/monitor/server', async ({
    authedPage,
  }) => {
    const captured = await openAuthedPage(authedPage)

    try {
      await visitPage(authedPage, captured, {
        path: '/app/setting',
        routeName: 'AppSetting',
        envelopes: [`${AppRoutes.SETTING}/list`],
      })
      await visitPage(authedPage, captured, {
        path: '/app/logger',
        routeName: 'AppLogger',
        envelopes: [`${AppRoutes.LOGGER}/list`],
      })
      await visitPage(authedPage, captured, {
        path: '/app/monitor/cache',
        routeName: 'AppMonitorCache',
        envelopes: [`${AppRoutes.MONITOR_CACHE}/list`],
      })
      await visitPage(authedPage, captured, {
        path: '/app/monitor/user',
        routeName: 'AppMonitorUser',
        envelopes: [`${AppRoutes.MONITOR_USER}/list`],
      })
      // 服务器监控没有列表：8 个只读面板各发一条 GET，主数据就是这 8 条
      await visitPage(authedPage, captured, {
        path: '/app/monitor/server',
        routeName: 'AppMonitorServer',
        envelopes: [
          AppRoutes.MONITOR_SERVER_CPU,
          AppRoutes.MONITOR_SERVER_MEM,
          AppRoutes.MONITOR_SERVER_OS,
          AppRoutes.MONITOR_SERVER_SYS,
          AppRoutes.MONITOR_SERVER_DISK,
          AppRoutes.MONITOR_SERVER_BATTERY,
          AppRoutes.MONITOR_SERVER_TIME,
          AppRoutes.MONITOR_SERVER_NETWORK,
        ],
      })
    } finally {
      captured.stop()
    }
  })

  /**
   * demo 抽样（3 页，来自三个不同的 demo 组）：不重复 demo 的组件 showcase，
   * 只证明「菜单 → 组件 → 挂载」这条解析链对演示页同样成立。
   */
  test('demo 抽样：/demo/table/hook → /demo/form → /demo/vendor/echarts', async ({
    authedPage,
  }) => {
    const captured = await openAuthedPage(authedPage)

    try {
      await visitPage(authedPage, captured, { path: '/demo/table/hook', routeName: 'UseTableDemo' })
      await visitPage(authedPage, captured, { path: '/demo/form', routeName: 'DemoForm' })
      await visitPage(authedPage, captured, {
        path: '/demo/vendor/echarts',
        routeName: 'EChartsDemo',
      })
    } finally {
      captured.stop()
    }
  })

  /**
   * 反向断言：`/demo/table/base` 已按「功能废弃」从 seed 删除，导航里不应再有它。
   *
   * 背景：seed 菜单 `/demo/table/base` 的 `component = demo/table/baseTable` 从来没有对应文件
   * （`views/demo/table/` 只有 `index.vue` / `useTable.vue`，`git log --all -S baseTable`
   * 只命中 seed 提交），是上游 Mongo 数据带进来的漂移。语义无法从仓库内确定，用户拍板按
   * 「功能已废弃」处置：删掉 `apps/server/db/seed/sys_menu.json` 的该菜单行（父级 `DemoTable`
   * 还有 `hook` 子项，父级不空、不级联删），路由因此不再注册。
   *
   */
  test('demo/table/base：废弃菜单已删除 → 应用内导航落 404（防止被误加回来）', async ({
    authedPage,
  }) => {
    const captured = await openAuthedPage(authedPage)

    try {
      await navigateInApp(authedPage, '/demo/table/base')
      await expect(
        authedPage.getByRole('heading', { name: /^404/ }),
        'demo/table/base 已从 seed 删除，应用内导航应落 404（菜单行被加回来会先出现组件壳）',
      ).toBeVisible({ timeout: ROUTE_TIMEOUT_MS })
    } finally {
      captured.stop()
    }
  })
})
