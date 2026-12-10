import type { NavigationPermissionPayload } from './menu-projection'

/**
 * R1 动态菜单 demo 的**权限响应 fixture**（不接网络，M4 登录链落地后替换）。
 *
 * 来源：2026-12-10 本地 demo 环境（`apps/server/env-local/.env.development` 指向的
 * `walnut_pg`）按
 * `apps/docs/src/zh-CN/content/industry-research/miniapp-dynamic-menu-research.md` §5
 * 向 `sys_menu` 插入 `MiniApp*` 行后**从数据库导出**：
 *   - 节点字段 `id/type/path/name/component/title/icon` 与 `meta` 拍平列逐列取自
 *     `sys_menu`（meta 按 server `assembleSysMenuMeta` 的键名还原，NULL 列省略）；
 *   - `permissionStrings` 取 demo 元素行（`system:locale:list`，挂在 MiniAppHome 下）；
 *   - `indexMenuName` 是 `MiniAppHome`：真实 root 响应会先命中 web 的 `Homepage`，
 *     这里取 MiniApp 子树是为了演示「默认 tab 由菜单决定」。
 *
 * 与真实响应的差异（有意）：
 *   - `permissionMenuTree` 只截取 **MiniApp 子树**（真实响应顶层还含 Homepage /
 *     Dashboard / Demo 等 web 菜单）；投影对其它 web 菜单只会产生大量 UNKNOWN_PAGE
 *     告警，demo 不需要；
 *   - `MiniAppSettingsTheme` 的 `component=miniapp/settings/theme` 在 R1 没有页面，
 *     保留它是为了验证「未知 pageKey 丢弃 + 告警」规则（§4.4）；
 *   - 真实 server wire 还会带 `pid/createdAt/...` 等拍平列，本 fixture 只保留
 *     `SysMenuDTOTree` 声明的字段（投影的消费面）。
 *
 * TODO(M4)：登录 / device / sign 通道打通后，把 `loadNavigation()` 换成
 * `GET /auth/permissions`（`AuthRoutes.PERMISSIONS`），本文件降级为快照测试语料。
 */
export const PERMISSIONS_DEMO_FIXTURE: NavigationPermissionPayload = {
  permissionMenuTree: [
    {
      id: 'b7bfb213-a2ed-4867-8ad9-b98ec4c91b28',
      type: 'catalog',
      path: 'miniapp',
      name: 'MiniApp',
      component: null,
      title: 'miniapp.menu.root',
      icon: 'ant-design:mobile-outlined',
      meta: {
        order: 1000,
        ternal: 'none',
        show: true,
        cache: true,
        status: true,
        affix: false,
        menuActiveSameTab: false,
        position: false,
        leaveTip: false,
        maskUrl: false,
        hijackRefresh: false,
        transition: 'fade',
      },
      children: [
        {
          id: '2db8c7de-2c23-436d-82f5-6b5de5a95d68',
          type: 'menu',
          path: 'miniapp/tab/home',
          name: 'MiniAppHome',
          component: 'miniapp/home',
          title: 'miniapp.tab.home',
          icon: 'home',
          meta: {
            order: 1,
            ternal: 'none',
            show: true,
            cache: true,
            status: true,
            affix: false,
            menuActiveSameTab: false,
            position: false,
            leaveTip: false,
            maskUrl: false,
            hijackRefresh: false,
            transition: 'fade',
          },
          children: [],
        },
        {
          id: '337d5f3b-2815-48ef-a505-efd92bef790d',
          type: 'menu',
          path: 'miniapp/tab/components',
          name: 'MiniAppComponents',
          component: 'miniapp/components',
          title: 'miniapp.tab.components',
          icon: 'components',
          meta: {
            order: 2,
            ternal: 'none',
            show: true,
            cache: true,
            status: true,
            affix: false,
            menuActiveSameTab: false,
            position: false,
            leaveTip: false,
            maskUrl: false,
            hijackRefresh: false,
            transition: 'fade',
          },
          children: [],
        },
        {
          id: '477efab3-46e3-4d5b-abb4-b676984825a9',
          type: 'menu',
          path: 'miniapp/tab/profile',
          name: 'MiniAppProfile',
          component: 'miniapp/profile',
          title: 'miniapp.tab.profile',
          icon: 'profile',
          meta: {
            order: 3,
            ternal: 'none',
            show: true,
            cache: true,
            status: true,
            affix: false,
            menuActiveSameTab: false,
            position: false,
            leaveTip: false,
            maskUrl: false,
            hijackRefresh: false,
            transition: 'fade',
          },
          children: [],
        },
        {
          id: '53cd5484-c918-4a1b-a66c-0fabf46198af',
          type: 'menu',
          path: 'miniapp/page/about',
          name: 'MiniAppAbout',
          component: 'miniapp/about',
          title: 'sys.menu.about',
          icon: 'info',
          meta: {
            order: 10,
            ternal: 'none',
            show: true,
            cache: false,
            status: true,
            affix: false,
            menuActiveSameTab: false,
            position: false,
            leaveTip: false,
            maskUrl: false,
            hijackRefresh: false,
            transition: 'fade',
          },
          children: [],
        },
        {
          id: '6d134a50-0005-4654-a063-97c9e9cab2d9',
          type: 'catalog',
          path: 'miniapp/page/settings',
          name: 'MiniAppSettings',
          component: null,
          title: 'miniapp.settings',
          icon: 'setting',
          meta: {
            order: 20,
            ternal: 'none',
            show: true,
            cache: false,
            status: true,
            affix: false,
            menuActiveSameTab: false,
            position: false,
            leaveTip: false,
            maskUrl: false,
            hijackRefresh: false,
            transition: 'fade',
          },
          children: [
            {
              id: 'fd905085-8006-4633-ad9d-93cf8f4f2741',
              type: 'menu',
              path: 'miniapp/page/settings/theme',
              name: 'MiniAppSettingsTheme',
              component: 'miniapp/settings/theme',
              title: 'miniapp.settings.theme',
              icon: 'theme',
              meta: {
                order: 1,
                ternal: 'none',
                show: true,
                cache: false,
                status: true,
                affix: false,
                menuActiveSameTab: false,
                position: false,
                leaveTip: false,
                maskUrl: false,
                hijackRefresh: false,
                transition: 'fade',
              },
              children: [],
            },
          ],
        },
      ],
    },
  ],
  permissionStrings: ['system:locale:list'],
  indexMenuName: 'MiniAppHome',
}
