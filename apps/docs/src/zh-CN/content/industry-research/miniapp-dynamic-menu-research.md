# 小程序动态菜单与路由构建调研（2026-12）

> **状态：调研 · 2026-12-10 定版（as-of 快照，不随代码维护）**
>
> **定位**：industry-research 栏目的专项调研——回答「web 那套权限菜单能不能搬到小程序，底部
> tab / 页面入口能不能由接口构建」。配套事实基线见同目录
> [mobile-miniapp-selection-research.md](./mobile-miniapp-selection-research.md)（weapp-vite + wevu
> 形态）与 [miniapp-login-research.md](./miniapp-login-research.md)（登录与安全链，D24 未拍板）。
> 阶段目标与验收判据见 [plans/miniapp-roadmap.md](../plans/miniapp-roadmap.md) 的 R1 / R2 / M3。
>
> **读者**：评审小程序导航方案、准备排期 R1/M3 的仓库所有者与 agent。
>
> **证据口径**：结论来自**读本仓实际代码 + 微信官方文档 + 本机 weapp-vite 7.13.0 最小构建
> spike**（2026-12-10 口径）。官方文档标【官方】，镜像/社区标【社区】；真机行为未验证的
> 一律标注「构建期验证 / 待真机」。本篇是决策输入，不是长期事实库；行号与版本引用前请重核。
>
> **一句话结论**：**页面集合与 tabBar 页面集合都必须在构建期固定，运行期无法新增页面或把
> 非 tab 页变成 tab 页**；接口能驱动的是 tab 的顺序、文案、图标、可见性、徽标，以及二级
> 入口树与按钮权限。推荐「构建期 page registry 定成员、运行期菜单做投影、custom-tab-bar
> 渲染」的混合方案（方案 C）；R1 可以零后端代码先跑通，但**真实 `/auth/permissions` 调用
> 仍被 D24 登录链阻塞**，demo 阶段只能用抓取响应或 mock。

## 概述

### 本仓上下文

web 侧的菜单是「服务端存菜单行 → 登录后拉权限菜单树 → 前端动态注册 vue-router 路由」：

- `GET /auth/permissions` 一次返回菜单树、路由树、权限串、keep-alive 名单、首页菜单名、
  固定 tab、iframe 列表（`apps/server/apps/api/src/modules/auth/auth.controller.ts:34-46`，
  响应 DTO 见 `apps/server/libs/auth/src/dto/auth.dto.ts:66-120`）。
- admin 在登录后/路由守卫里调 `AppCoreFn1`，把 `permissionRouteTree` 经 `buildRoutes`
  转成 vue-router 路由并 `addRoute`（`apps/admin/src/core/index.ts:16-76`、
  `apps/admin/src/router/utils/route.ts:65-121`）。
- 菜单行本身是 `sys_menu` 表：`type` 区分 catalog / menu / element，`component` 是
  相对 `views/` 的文件路径，19 个 meta 字段承载排序、显示、缓存、权限、徽标、过渡等
  （`apps/server/libs/system/src/menu/entity/menu.entity.ts:19-110`，
  契约形状 `packages/platform-any/contract/src/menu.ts:34-54`）。

小程序侧则是另一套约束：`app.json` 的 `pages` / `tabBar.list` 是**编译期清单**，没有
vue-router 那种运行期 `addRoute`。`apps/miniapp/src/app.vue:18-66` 用 `defineAppJson`
写死当前页面集合与原生 tab；`apps/miniapp/src/i18n/app-chrome.ts:19-34` 只能用
`wx.setTabBarItem` 改 tab 文案。路线图的 M3 里程碑希望「插入 demo 菜单数据后，tab/入口
按接口投影渲染，无后端代码改动」（`apps/docs/src/zh-CN/content/plans/miniapp-roadmap.md:31-35,66`），
本篇就是给这一步定边界与方案。

### 调研问题

1. web 菜单数据形状、路由生成与权限下发到底复用了哪些 contract / 组件？
2. 小程序 `app.json`、tabBar、custom-tab-bar、`switchTab` 的硬约束是什么？哪些能运行期改？
3. 在「页面集合编译期固定」的前提下，怎样设计 page registry + 菜单投影，既满足 M3 演示，
   又不给 R2 的小程序专用后端模块挖坑？
4. R1（只插菜单数据、零后端代码）能做到哪一步？哪一步必须等 D24 登录/权限链路？

### 证据口径

- **本仓代码**：路径 + 行号直接可点开核对；只读 `apps/server`，未改后端。
- **官方文档**：微信开放文档的能力声明、参数表与页面路由语义；部分页面正文由 JS 渲染，
  抓取不到时用官方文档的镜像站复述同一段落，并同时给出官方链接。
- **构建期 spike**：在系统临时目录建了一个最小 weapp-vite 项目（`page-registry.ts` +
  `app.vue` + `custom-tab-bar/index.vue`），用本仓 `apps/miniapp` 的 weapp-vite 7.13.0
  实际 `wv build`，验证「registry 生成 pages / tabBar」「custom-tab-bar 自动编译」。
  spike 目录已删除，结论写进 §2.7。**spike 只证明构建产物，不证明真机渲染。**

## 0. 结论先行

1. **页面集合构建期固定，运行期不能新增。** 官方原话：「小程序中新增/减少页面，都需要对
   pages 数组进行修改。」`wx.navigateTo` 只能打开 `app.json` 已注册的页面；分包同样在
   `app.json` 声明，`wx.preloadSubpackage` 只是预下载已声明的分包。
2. **tab 页集合也构建期固定。** `tabBar.list` 只能 2-5 项，`pagePath` 必须在 `pages` 中
   先定义；`wx.setTabBarItem` 的参数只有 `index` / `text` / `iconPath` / `selectedIconPath`，
   **没有 `pagePath`**。任何「运行期换一个 tab 指向新页面」的想法都不成立。
3. **custom-tab-bar 能改渲染，不能改页面集合。** 它能自定义样式、顺序、增删**已声明 tab
   页**的视觉项；`custom: true` 时 `wx.setTabBarItem` 等接口失效。它不会让非 tab 页拥有
   tabBar，也不能把第 6 个页面变成 tab 页。
4. **接口真正能驱动的是**：tab 的顺序 / 文案 / 图标 / 选中态 / 可见性 / 徽标；二级入口树；
   按钮权限串；默认首页；页面 keep-alive 提示。页面与 tab 页的**成员资格**必须由构建期
   registry 决定。
5. **推荐方案 C（混合）**：registry 声明「哪些页面存在、哪些可作 tab、tab 默认顺序」，
   custom-tab-bar 按 registry 的固定成员渲染；菜单只能在固定成员内重排、改文案/图标、
   隐藏/显示，以及声明二级入口。省略的 tab 回落到 registry 默认值，避免服务端一次误配
   把底栏打空。
6. **R1 可以零后端代码**：向 `sys_menu` 插 demo 行 + 客户端 page registry + 投影纯函数 +
   custom-tab-bar；用**抓取的 `/auth/permissions` 响应（fixture）**验证投影。真实网络调用
   **必须等 D24**：该端点没有 `SignFree` / `JwtFree`，小程序当前没有 token / sign / cookie
   通道（`miniapp-login-research.md` 已给出证据）。
7. **R2 再上小程序专用 module/表/接口**：服务端存 `pageKey` 而不是文件路径，接口带版本与
   灰度；迁移期用 `component LIKE 'miniapp/%'` 做兼容映射。contract 只放跨端纯形状与路由
   常量，页面 registry 永远留在小程序端。

## 1. web 侧机制拆解

### 1.1 菜单数据形状与端点

| 层   | 事实                                                                                                                                                                                                                                                                        | 证据                                                                                                                 |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 契约 | `MenuType = catalog / menu / element`；`MenuTernal = external / internal / none`；`CacheKeyStrategy = name / path / custom`                                                                                                                                                 | `packages/platform-any/contract/src/menu.ts:8-26`                                                                    |
| 契约 | `IWalnutAdminMenuMeta` 19 字段：`order`、`ternal`、`url`、`show`、`cache`、`status`、`affix`、`permission`、`menuActiveName`、`menuActiveSameTab`、`badge`、`activeIcon`、`position`、`leaveTip`、`maskUrl`、`hijackRefresh`、`watermark`、`transition`、`cacheKeyStrategy` | `packages/platform-any/contract/src/menu.ts:34-54`                                                                   |
| 表   | `sys_menu` 拍平列：`pid`、`type`、`path`、`name`、`component`、`title`、`icon` + 19 个 meta 拍平列；`uq_menu_name` 全局唯一（name 非空时）                                                                                                                                  | `apps/server/libs/system/src/menu/entity/menu.entity.ts:15-110`                                                      |
| 端点 | `GET /auth/permissions` 返回 `AuthCorePermissionsDTO`：`permissionMenuTree`、`permissionRouteTree`、`permissionStrings`、`keepAliveNames`、`indexMenuName`、`affixedTabs`、`internalIframeList`                                                                             | `apps/server/apps/api/src/modules/auth/auth.controller.ts:34-46`；`apps/server/libs/auth/src/dto/auth.dto.ts:66-120` |
| 组装 | `getCorePermissions(ALL)` 取当前角色可见菜单 → `assembleSysMenu` 把拍平列装回 `meta` → `getMenuTree` 过滤 `element`、按 `meta.order` 排序、非 catalog 清空 children                                                                                                         | `apps/server/libs/system/src/menu/shared/menu.shared.service.ts:129-198`                                             |
| 组装 | `getRouteTree` 在 `meta` 上合并 `title/type/icon` 顶层字段；`getLayoutTabs` 取 `type=menu && meta.affix`；`getIframeList` 取 `ternal=internal && url`                                                                                                                       | `apps/server/libs/system/src/menu/shared/menu.shared.service.ts:249-299`                                             |
| 过滤 | 非 root 用户走角色 populate，只取 `menu.status = true` 的行；root/visitor 取全表                                                                                                                                                                                            | `apps/server/libs/system/src/role/repo/role.repo.service.ts:186-204`；`menu.shared.service.ts:135-142`               |
| wire | 顶层菜单树 = 根 catalog 的 children 按根序拼接（单根部署下顶层即第一层），根节点本身不进树                                                                                                                                                                                  | `menu.shared.service.ts:172-179`；`apps/admin/src/api/types/frontend-shapes.ts:78-81`                                |

注意两个容易误解的点：

- **`icon` 是顶层字段，不在 meta 里**（`menu.entity.ts:44`）；`activeIcon` 才在 meta。
  `getRouteTree` 把 `title/type/icon` 合并进 meta，所以路由侧能看到，但菜单侧仍读
  `node.icon`（`apps/admin/src/layout/default/TheAside/src/menu.vue:56-59`）。
- **`show` 不是服务端过滤条件**。非 root 用户只按角色取 `status=true` 的行；`element`
  在树组装时被过滤；`show=false` 的行仍会进菜单树与路由树，由前端决定是否渲染。admin
  把 `meta.show` 直接传给 naive-ui 菜单项（`menu.vue:66`），典型用途是详情页「有路由但
  不进菜单」。

### 1.2 菜单 → vue-router

admin 的路由生成是三步：

1. **拉数据**：`AppCoreFn1` 调 `getPermissionsAPI()`，拿到 `AuthPermissions` 变换形态
   （`apps/admin/src/core/index.ts:26-34`；`apps/admin/src/api/auth.ts:27-32`；
   `apps/admin/src/api/types/frontend-shapes.ts:23-31`）。
2. **存 store**：`permissionMenuTree` 进 `app-menu`，`keepAliveNames` 拼上 `Layout`，
   `indexMenuName` 作为根重定向目标（`apps/admin/src/store/modules/app/app-menu.ts:38-58`）。
3. **建路由**：`buildRoutes(permissionRouteTree)`：
   - catalog → 生成一个带 `name` 的壳组件（`TheContent`）；
   - `ternal=internal` → iframe faker；
   - `ternal=external` → 额外注册 `/external-link` 路由；
   - 普通 menu → `resolveViewModules(component)`，在
     `import.meta.glob('../../views/**/*.vue')` 的键里找「去掉 `views/` 与 `.vue` 后相等」
     的模块（`apps/admin/src/router/utils/route.ts:42-60`）；
   - 树拍平成两级，最后追加 404/500（`route.ts:107-161`）。
4. **挂载**：`addRoute(layoutConst.root.name, route)`，根路由 `redirect` 指向
   `indexMenuName`（`apps/admin/src/core/index.ts:59-73`）。

**关键机制**：admin 的「页面目录」是**隐式的 `import.meta.glob`**，`component` 字符串
命中不到时 `resolveViewModules` 返回 `undefined`，路由会缺组件（router 警告），没有显式
的未知项告警。小程序不能照抄这一点：小程序的页面必须在 `app.json` 里，未知页面应该在
构建期/投影期**显式丢弃并告警**，否则问题会拖到运行期才暴露。

### 1.3 权限模型

| 层级        | web 做法                                                                                                                                                                                                                                             | 证据                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 路由级      | 服务端只返回当前角色有权的菜单/路由；无权的路由根本不会被 `addRoute`，按 name 导航会 404                                                                                                                                                             | `menu.shared.service.ts:129-198`；`apps/admin/src/core/index.ts:59-66`                         |
| 菜单级      | 菜单树直接按 `meta.order` 渲染；`meta.show` 控制是否出现在侧栏；`meta.permission` 是菜单行自己的权限串（通常 catalog 为空）                                                                                                                          | `menu.vue:47-69`                                                                               |
| 按钮/元素级 | `element` 行不进菜单树，只把 `meta.permission` 汇总进 `permissionStrings`；前端 `hasPermission(code)` 判断                                                                                                                                           | `menu.shared.service.ts:200-203`；`apps/admin/src/store/modules/user/user-permission.ts:33-37` |
| 组件级      | `<AppAuthorize :value="code">` 内部就是 `hasPermission(value)`                                                                                                                                                                                       | `apps/admin/src/components/App/AppAuthorize/index.vue:38`                                      |
| 权限码      | `SystemPermissions` / `AppPermissions` / `MePermissions` 是封闭联合类型，contract 侧有「每个值都被真实装饰器锚定」的门禁（**2026-12-16 追记**：自服务权限 `MePermissions` 已随偏好 / 改密去权限点移除，现仅 `SystemPermissions` / `AppPermissions`） | `packages/platform-any/contract/src/permissions.ts:28-250`                                     |

**对小程序的意义**：web 的路由级权限是「路由不存在」；小程序所有页面都已编译进包，不能
靠「不存在」拦人。必须把「菜单树 → 允许访问的 pageKey 集合」投影出来，在每个页面的
`onShow` 做客户端守卫（真正的安全仍由服务端接口权限保证）。这是两者最大的模型差异。

### 1.4 哪些能直接复用，哪些不能

| web 资产                                                                | 小程序能否复用      | 说明                                                                                                       |
| ----------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `MenuType` / `MenuTernal` / `CacheKeyStrategy` / `IWalnutAdminMenuMeta` | **能**              | 纯常量/纯类型，contract 已允许 platform-mini 消费                                                          |
| `SystemMenu` / `SystemMenuTree` / `AuthCorePermissionsDTO`              | **能（类型）**      | `@walnut/api-types` 是生成物，小程序已经依赖；R1 用它标注 fixture                                          |
| `permissionMenuTree` / `permissionStrings` / `indexMenuName`            | **能（数据）**      | 菜单树与权限串正是小程序导航投影需要的输入                                                                 |
| `permissionRouteTree`                                                   | **不该用**          | 里面是 vue-router 的 `path` / `component` / `name` 语义；小程序应按自己的 page registry 解析，不消费这份树 |
| `keepAliveNames` / `affixedTabs` / `internalIframeList`                 | **部分**            | `keepAliveNames` 可映射到本地缓存策略；affixedTabs / iframe 是 web 布局概念，忽略                          |
| `buildRoutes` / `import.meta.glob`                                      | **不能**            | 小程序没有运行期路由表；页面清单必须在 `app.json`                                                          |
| `wx.setTabBarItem` 改文案                                               | **仅在原生 tabBar** | `custom: true` 后该接口失效（官方原文），custom-tab-bar 内部自己渲染                                       |
| `hasPermission` 按钮权限                                                | **能**              | 自己实现一个 `usePermission()`，数据源是 `permissionStrings`                                               |

## 2. 小程序侧硬约束

### 2.1 `app.json` 的 pages 必须在构建期声明

【官方】[全局配置](https://developers.weixin.qq.com/miniprogram/dev/reference/configuration/app.html)：

- `pages` 是**必填**的「页面路径列表」，每项是「路径（含文件名）」；
- 未配置 `entryPagePath` 时，数组第一项是首页；
- 原话：**「小程序中新增/减少页面，都需要对 pages 数组进行修改。」**（镜像站复述同一段：
  <https://www.w3cschool.cn/weixinapp/weixinapp-v8zf38qf.html>）

【本仓】weapp-vite 从 `src/app.vue` 的 `defineAppJson` 生成 `dist/app.json`：

- 当前 `pages: ['pages/home/index', 'pages/components/index', 'pages/profile/index',
  'pages/login/index']`（`apps/miniapp/src/app.vue:18-21`）；
- 产物 `apps/miniapp/dist/app.json` 的 `pages` 与源码清单对应，`subPackages: []`。

构建期 spike（§2.7）进一步确认：`defineAppJson` 的 `pages` 可以由**同目录相对导入**的
registry 生成；但 `@/` 别名在宏求值阶段解析不了（`UNRESOLVED_IMPORT`），这是实现细节，
后文 §4.2 给处置。

**运行期能不能新增页面？不能。** 没有 `wx.registerPage` / `wx.addRoute` 之类的 API。
`wx.navigateTo` 的 `url` 必须是已注册页面；未注册路径直接失败（`page not found`）。
唯一「近似动态」的逃生口是 `web-view` 里加载 H5——那仍然是一个已声明的页，不是原生页面。

### 2.2 分包 `subPackages` 不是例外

【官方】[分包加载](https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages/basic.html)：
分包结构在 `app.json` 的 `subPackages`（大小写均可）里声明，字段是 `root` / `name` /
`pages` / `independent` / `entry`。它是构建期配置：

- `wx.preloadSubpackage` 只能预下载**已声明**的分包；
- 分包异步化只放宽跨包引用，不新增包；
- tabBar 页面必须在主包内（官方分包文档的约束），不能把 tab 页放进分包；
- `independent` 分包仍要在 `app.json` 声明，只是启动时不依赖主包。

所以「接口返回一个新页面，小程序运行期加载」在原生页面层面不成立；如果业务真的需要
远程页面，只能走 `web-view`（另见登录调研 §6 的主体/域名限制）或发版更新 `pages`。

### 2.3 tabBar 数量、pagePath 与 `wx.setTabBarItem`

【官方】全局配置的 tabBar：

- `list` 必填，**「只能配置最少 2 个、最多 5 个 tab」**，按数组顺序排序；
- 每项 `pagePath` 必填，**「必须在 pages 中先定义」**；`text` 必填；
- `custom` 为 boolean，默认 false，最低基础库 2.5.0。

【官方】[`wx.setTabBarItem`](https://developers.weixin.qq.com/miniprogram/dev/api/ui/tab-bar/wx.setTabBarItem.html)
的参数只有：

```text
index / text / iconPath / selectedIconPath / success / fail / complete
```

**没有 `pagePath`。** 本仓 `miniprogram-api-typings@5.3.1` 的
`types/wx/lib.wx.api.d.ts:12028-12043` 也是同一组字段。因此：

- 能改：某一项的文案、普通图标、选中图标；
- 不能改：某一项指向的页面、tab 数量、tab 的顺序（顺序由 `list` 决定，接口没有重排能力）；
- 也不能新增/删除 tab 项。

### 2.4 custom-tab-bar 的能力与限制

【官方】[自定义 tabBar](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/custom-tabbar.html)
（基础库 2.5.0+）原文要点：

- 「为了保证低版本兼容以及区分哪些页面是 tab 页，**tabBar 的相关配置项需完整声明**，
  但这些字段不会作用于自定义 tabBar 的渲染。」→ `list` 仍然要写、仍然 2-5 项，
  它决定**哪些页面是 tab 页**；
- 「此时需要开发者提供一个自定义组件来渲染 tabBar，所有 tabBar 的样式都由该自定义组件
  渲染。推荐用 fixed 在底部的 cover-view + cover-image 组件渲染样式。」
- 「**与 tabBar 样式相关的接口，如 wx.setTabBarItem 等将失效。**」
- 「每个 tab 页下的自定义 tabBar 组件实例是不同的，可通过自定义组件下的 `getTabBar`
  接口获取当前页面的自定义 tabBar 组件实例。」
- 「要在当前页面下，通过 `getTabBar` 接口获取组件实例，并调用 `setData` 更新选中态。」

`miniprogram-api-typings@5.3.1` 的 `types/wx/lib.wx.component.d.ts:342-352` 补充了
`getTabBar` 的时序：实例已创建就返回，否则返回 `null`；传 callback 时 exparser 下会等
实例创建后异步回调，**glass-easel 下不会回调**。所以「页面 onShow 里 `getTabBar()` 可能
拿到 null」是正常情况，必须有重试/兜底。

**能力边界**：

| 想做                                   | custom-tab-bar 能否做到 | 说明                                                                                                                                            |
| -------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 改 tab 文案 / 图标 / 选中态            | **能**                  | 组件内部自己渲染                                                                                                                                |
| 改 tab 顺序                            | **能**                  | 组件内部按投影结果排序                                                                                                                          |
| 隐藏某些 tab                           | **能（视觉上）**        | 组件不渲染该项；但该页仍是 tab 页，仍可被 `switchTab` 打开                                                                                      |
| 新增第 6 个 tab 页                     | **不能**                | `list` 最多 5，且页面必须已在 `pages`                                                                                                           |
| 把非 tab 页变成 tab 页                 | **不能**                | 是否 tab 页由 `list.pagePath` 决定，构建期固定                                                                                                  |
| 在非 tab 页显示 tabBar                 | **不能（原生意义上）**  | `custom-tab-bar` 是 tab 页的组件；`navigateTo` 到普通页后没有 tabBar。要在普通页保留底栏，只能自己封装一个普通组件并每页手动引入，那不是 tabBar |
| 用 `wx.setTabBarItem` 改 custom tabBar | **不能**                | 官方明确接口失效                                                                                                                                |

**结论**：custom-tab-bar 是「可换皮的固定 tab 集合」；它能承载运行期投影，但不能突破
「tab 页集合构建期固定」这条线。

### 2.5 `switchTab` 与页面栈

【官方】[页面路由](https://developers.weixin.qq.com/miniprogram/dev/framework/app-service/route.html)
与 [`wx.switchTab`](https://developers.weixin.qq.com/miniprogram/dev/api/route/wx.switchTab.html)：

- 「跳转到 tabBar 页面，并关闭其他所有非 tabBar 页面」；
- `url`「需要跳转的 tabBar 页面的路径（代码包路径）（需在 app.json 的 tabBar 字段定义的
  页面），路径后不能带参数」；
- tabBar 页面必定在栈底；框架保证任一 tabBar 页面最多同时存在一个实例；
- 切走的 tab 页成为「悬垂页面」（detached page），再次切回触发 `onShow` 而不是
  `onLoad`——这正好是 tab 级 keep-alive 的官方语义。

[`wx.navigateTo`](https://developers.weixin.qq.com/miniprogram/dev/api/route/wx.navigateTo.html)：
「保留当前页面，跳转到应用内的某个页面。但是不能跳到 tabbar 页面。」

对设计的直接影响：

- tab 页之间的切换会**销毁所有非 tab 页**；二级页返回用 `navigateBack`，不要试图用 tabBar
  在二级页之间跳转。
- tab 页实例常驻，所以 tab 页里的数据刷新要靠 `onShow` / 共享 store，不要假设每次重建。
- 隐藏的 tab（custom-tab-bar 不渲染但仍在 `list` 里）仍可通过 `switchTab` 或深链进入；
  页面级守卫必须能拦住它。

### 2.6 结论表：接口可驱动 vs 构建期固定

| 能力                                         | 谁决定                                       | 依据                                                       |
| -------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------- |
| 页面是否存在                                 | **构建期**（`app.json.pages`）               | 官方 pages 声明；无运行期注册 API                          |
| 哪些页面是 tab 页                            | **构建期**（`tabBar.list.pagePath`，2-5 项） | 官方 tabBar / switchTab                                    |
| tab 总数上限                                 | **平台**（5）                                | 官方 tabBar list                                           |
| tab 顺序 / 文案 / 图标 / 选中图标 / 徽标     | **接口可驱动**（custom-tab-bar 渲染）        | 官方 custom-tab-bar                                        |
| tab 可见性                                   | **接口可驱动（视觉）**                       | custom-tab-bar 条件渲染；页面仍存在                        |
| 二级入口树（分组、排序、文案、图标、可见性） | **接口可驱动**                               | 页面是普通页，`navigateTo` 只要求已注册                    |
| 按钮/元素权限                                | **接口可驱动**                               | `permissionStrings`                                        |
| 页面是否需要登录                             | **构建期 registry + 运行期 token**           | 小程序无路由表，必须页面 onShow 守卫                       |
| 页面 keep-alive / 缓存                       | **registry + 接口提示**                      | `meta.cache` / `keepAliveNames` 可映射，但实例语义由平台定 |
| 页面转场动画                                 | **构建期/本地**                              | 无 vue-router transition；`meta.transition` 不能直接消费   |
| 外部链接                                     | **构建期 web-view 页 + 接口 URL**            | 小程序不能直接开浏览器；web-view 需业务域名                |

### 2.7 构建期 spike（weapp-vite 7.13.0）

在临时目录建最小工程，`weapp-vite.config.ts` 只保留 `srcRoot` / `outDir` / `@` 别名，
用本仓 `apps/miniapp/node_modules/weapp-vite` 的 CLI 实际构建。结果：

| 探针                                                                        | 结果                                                                                             | 证据                       |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------- |
| `defineAppJson({ pages: PAGES.map(...) })`，`PAGES` 来自相对导入的 registry | **通过**：`dist/app.json.pages` 与 registry 顺序一致                                             | 本机 spike `dist/app.json` |
| `tabBar.list` 由 registry 过滤生成，`custom: true`                          | **通过**：`dist/app.json.tabBar` 保留 custom + list                                              | 同上                       |
| `custom-tab-bar/index.vue` 是否自动成为组件入口                             | **通过**：产物生成 `dist/custom-tab-bar/index.{js,json,wxml,wxss}`，json 为 `{"component":true}` | 同上                       |
| registry 用 `@/page-registry` 别名导入                                      | **失败**：宏求值阶段 `UNRESOLVED_IMPORT`，构建失败                                               | 同一次 spike 的第一次构建  |
| registry 用 `./page-registry` 相对导入                                      | **通过**                                                                                         | 同上                       |

源码侧也能对上：weapp-vite 在分析 `app.json` 时，`tabBar.custom` 为真会把
`custom-tab-bar/index` 加进组件入口（`weapp-vite@7.13.0`
`dist/createCompilerContextInstance-*.mjs:25879`），构建输入阶段同样把它作为 `component`
候选（同文件 `:57573`）。

**没有验证的**：真机/DevTools 里 custom-tab-bar 的选中态、`getTabBar` 时序、样式层级、
`cover-view` 兼容性。这些必须在 M3 实施时用 automator + 真机补。

## 3. 候选方案

三个方案共用同一套输入：`GET /auth/permissions` 的 `permissionMenuTree` /
`permissionStrings` / `indexMenuName`，以及小程序构建期的 page registry。差异在
**tab 成员资格归谁、custom-tab-bar 用不用、二级入口怎么来**。

### 3.1 方案 A：全量菜单投影（menu-authoritative tabs）

**做法**：registry 只声明「页面存在、且该页可作 tab」；菜单行才是 tab 成员资格的唯一
来源。所有 `type=menu`、映射到 `tabCandidate` 页面的菜单行，按 `meta.order` 排序后
取前 5 个作为 tab；`show=false` 或权限不满足的隐藏。custom-tab-bar 完全按投影结果渲染。

**复用**：`MenuType` / `IWalnutAdminMenuMeta` / `SystemMenu` / `AuthCorePermissionsDTO` /
`permissionStrings`；`component` 作为 registry key。

**需要新增的共享形状**：

- R1：只在小程序本地加 `MiniAppPageEntry` / `ProjectedTab` / `ProjectedEntry`，**不进
  contract**；投影是端侧语义，服务端不需要知道。
- R2：若服务端要校验 tab 数量/页面 key，可在 contract 加纯接口
  `IMiniAppNavNode` / `IMiniAppNavigationPayload`，服务端 DTO `implements` 它；路由常量
  加 `MiniAppRoutes.NAVIGATION`。页面 registry 仍留在小程序端，不进 contract。

**后端改动**：

| 阶段 | 改动                                                                         | 成本                    |
| ---- | ---------------------------------------------------------------------------- | ----------------------- |
| R1   | 无代码；只插 `sys_menu` demo 行（§5）                                        | 0.5 人日（数据+验证）   |
| R2   | 新 module + 表 + `GET /miniapp/navigation` + 角色过滤 + 版本/灰度 + 迁移映射 | 15-21 人日（详见 §6.2） |

**与 D24 登录的依赖**：强依赖。tab 成员按用户/角色变化，必须先有身份；真实菜单接口
也要过 JWT + sign。没有 D24 只能 mock。

**风险**：

- 服务端误配（删一行、`show=false` 写错、只给 1 个 tab）会直接把底栏打空/打残；必须有
  「少于 2 个可见 tab 就回落 registry 默认」的兜底。
- 管理员以为「加一行菜单就多一个 tab」，但页面不在构建包内，仍会被丢弃——预期管理成本高。
- 隐藏 tab 仍可通过 `switchTab`/深链访问，页面守卫必须逐页覆盖。
- 菜单行与 registry key 的拼写漂移会导致整组 tab 消失，需要显式告警与监控。

**适合**：多租户/多角色确实需要**不同 tab 集合**，且团队接受服务端配置成为发布风险源。

### 3.2 方案 B：固定 3 tab + 接口驱动二级菜单

**做法**：原生 tabBar 固定三页（首页/组件/我的），继续用 `wx.setTabBarItem` 做运行期
文案本地化；接口只驱动「首页宫格 / 我的菜单」这类**二级入口**，点击用 `navigateTo`
打开已注册的普通页。菜单树的下钻就是分组 → 入口。

**复用**：`permissionMenuTree` / `permissionStrings` / `SystemMenu` / `hasPermission`；
不需要 custom-tab-bar。

**需要新增的共享形状**：无 contract 改动；本地 `MiniAppNavEntry` + 投影函数。

**后端改动**：R1 无；R2 可选（如果只是二级入口，甚至可以先不做专用接口，继续用
`/auth/permissions` 过滤）。

**与 D24 登录的依赖**：中。tab 固定不依赖身份；二级菜单要真实数据仍要登录。

**风险**：

- tab 的顺序/可见性/数量都不能由接口改，产品上只能叫「动态二级菜单」，不能叫「动态
  tab」；如果路线图 M3 的验收要求 tab 由接口投影，B 不满足。
- 原生 tabBar 在暗色/多语言下仍要逐项 `setTabBarItem`，现有 `app-chrome.ts` 的
  三格硬编码要跟着页面数量维护。

**成本**：2-3 人日（客户端投影 + 二级页 + 测试），是时间盒最紧时的降级方案。

**适合**：M3 只想验证「菜单树能驱动页面入口」，不准备承担 custom-tab-bar 的复杂度。

### 3.3 方案 C：混合（registry-authoritative tabs + 菜单投影）——推荐

**做法**：

- **registry 是 tab 成员资格的权威**：构建期声明 `kind: 'tab' | 'page' | 'hidden'` 与
  默认顺序；`kind='tab'` 的集合就是 `tabBar.list`（2-5 项）。
- **菜单是投影层**：按 `component`（registry key）匹配 tab 行，允许改 `meta.order`
  （重排）、`title`（文案）、`icon`/`meta.activeIcon`（图标）、`meta.badge`（徽标）、
  `meta.show`（隐藏/显示）。**菜单里缺失的 tab 行回落到 registry 默认项**，不会消失。
- **二级入口**：`type=menu` 且 registry `kind='page'` 的行，按树形分组渲染为入口；
  catalog 只作分组标题，不生成页面。
- **custom-tab-bar** 渲染投影后的固定成员；每个 tab 页 `onShow` 调
  `getTabBar()?.setData({ selected })` 同步选中态。
- **未知项**：菜单行 `component` 不在 registry → 丢弃 + `console.warn`（开发期可见），
  不阻塞其它项。

**复用**：与 A 相同；`component` 作为 registry key，`path` 只作为稳定标识/深链约定，
不参与成员判断。

**需要新增的共享形状**：

- R1：本地 `MiniAppPageEntry` / `ProjectedTab` / `ProjectedEntry` / `projectMenu()`；
  纯函数，vitest 覆盖。
- R2：contract 增加 `MiniAppNavKind`（tab/page/hidden）与 `IMiniAppNavNode` 纯接口、
  `MiniAppRoutes.NAVIGATION`；生成 `@walnut/api-types` 后小程序直接用生成 DTO。
  `platform-any/utils-core` **暂不放投影算法**——它依赖小程序 registry 语义，等 R3
  多端统一再上收（避免为单一端提前造共享抽象）。

**后端改动**：

| 阶段 | 改动                                                             | 成本       |
| ---- | ---------------------------------------------------------------- | ---------- |
| R1   | 无代码；demo 行 + 抓取 fixture                                   | 0.5 人日   |
| R2   | 小程序专用 module/表/接口；`pageKey` + 版本 + 角色过滤；迁移映射 | 15-21 人日 |

**与 D24 登录的依赖**：强（真实菜单/角色过滤）。但**UI 与投影逻辑可以先于登录完成**，
用 fixture 跑通；D24 落地后只替换数据源。

**风险**：

- custom-tab-bar 的实例/选中态/层级问题（§2.4），需要 automator + 真机验收。
- 隐藏 tab 仍是 tab 页，深链守卫要逐页覆盖。
- 图标从 iconify 字符串映射到本地资源/`wd-icon` 名称，需要一份小映射表；未知图标回落。
- 管理员不能新增 tab 页，只能重排/改文案/隐藏——这是**有意的产品约束**，要写进文案。

**为什么推荐 C**：

1. 它承认平台事实：tab 成员构建期固定，不把「接口能加页面」的错觉写进产品。
2. 它保留 M3 要的「顺序/文案/图标/可见性由接口投影」，且服务端误配时有 registry 兜底。
3. 它把风险集中在 custom-tab-bar 一个组件里，投影是纯函数、可单测，不污染页面代码。
4. 它为 R2 留了清晰升级路径：服务端从「覆盖 registry 默认值」升级为「独立导航模型」，
   客户端投影接口不变。

### 3.4 对比表

| 维度                      | A 全量菜单投影               | B 固定 tab + 二级菜单       | C 混合（推荐）                  |
| ------------------------- | ---------------------------- | --------------------------- | ------------------------------- |
| tab 成员资格              | 菜单（registry 只定候选）    | 代码固定 3 个               | **registry 固定，菜单只能覆盖** |
| tab 顺序/文案/图标/可见性 | 全部接口驱动                 | 仅文案/图标（原生 tabBar）  | **接口驱动（custom-tab-bar）**  |
| 二级入口                  | 菜单树                       | 菜单树                      | **菜单树**                      |
| 需要 custom-tab-bar       | 是                           | 否                          | **是**                          |
| 平台契合度                | 中（仍受 2-5 限制）          | 高                          | **高**                          |
| 服务端误配的爆炸半径      | 大（tab 可能消失/只剩 1 个） | 无（tab 固定）              | **小（registry 兜底）**         |
| 客户端成本                | 6-9 人日                     | 2-3 人日                    | **5-7 人日**                    |
| R2 后端成本               | 15-21 人日                   | 0-8 人日（可复用 web 菜单） | **15-21 人日**                  |
| 登录依赖                  | 强                           | 中                          | **强（真实数据）/弱（UI）**     |
| 适用阶段                  | R2/R3 多租户                 | M3 时间盒降级               | **R1/M3 首选**                  |

### 3.5 推荐

**R1/M3 用 C；把 A 作为 R2/R3 的候选，把 B 作为时间盒不足时的降级。**

- 如果产品明确要「不同角色看到不同 tab 集合」，C 通过 `show=false` 已经能表达「隐藏」，
  但「新增一个 tab 页」仍要发版；这时再升级到 A（服务端决定成员），并接受 §3.1 的风险。
- 如果 M3 只剩 2 天，先做 B 的二级菜单投影，custom-tab-bar 留到下一迭代；不要为了
  「动态 tab」的演示效果牺牲稳定性。

## 4. page registry 与菜单投影设计

### 4.1 registry 形状

放在小程序端 `apps/miniapp/src/app-page-registry.ts`（实现阶段新增），**只依赖类型，
不 import 任何 Vue / wx / 组件**——因为 `defineAppJson` 的宏求值会在 Node 里执行它
（§2.7）。

```ts
import type { Permission } from '@walnut/contract'

export type MiniAppPageKind = 'tab' | 'page' | 'hidden'

export interface MiniAppPageEntry {
  /** 菜单行的 component 字段匹配这个 key */
  key: string
  /** app.json 的页面路径，不带前导斜杠 */
  route: string
  kind: MiniAppPageKind
  /** 未登录是否允许进入（登录页唯一 false） */
  requiresAuth: boolean
  /** 页面级权限码；空表示只要求登录 */
  permission?: Permission | string
  /** 菜单 title 缺失/语言包缺词条时的兜底文案 */
  fallbackTitle: string
  /** 默认顺序（菜单 meta.order 覆盖它） */
  order: number
  /** 本地 tab 图标；custom-tab-bar 用 */
  tabIcon?: { normal: string; active: string }
  /** 页面级 keep-alive 策略；v1 只落 cache boolean */
  keepAlive?: 'instance' | 'storage' | false
  /** 预留：未来从菜单 meta.transition 下发时的映射键 */
  transition?: string
}

export const APP_PAGE_REGISTRY: readonly MiniAppPageEntry[] = [
  {
    key: 'miniapp/home',
    route: 'pages/home/index',
    kind: 'tab',
    requiresAuth: true,
    fallbackTitle: '首页',
    order: 1,
    tabIcon: { normal: 'static/tabbar/home.png', active: 'static/tabbar/home-active.png' },
    keepAlive: 'instance',
  },
  {
    key: 'miniapp/components',
    route: 'pages/components/index',
    kind: 'tab',
    requiresAuth: true,
    fallbackTitle: '组件',
    order: 2,
    tabIcon: {
      normal: 'static/tabbar/components.png',
      active: 'static/tabbar/components-active.png',
    },
    keepAlive: 'instance',
  },
  {
    key: 'miniapp/profile',
    route: 'pages/profile/index',
    kind: 'tab',
    requiresAuth: true,
    fallbackTitle: '我的',
    order: 3,
    tabIcon: { normal: 'static/tabbar/profile.png', active: 'static/tabbar/profile-active.png' },
    keepAlive: 'instance',
  },
  {
    key: 'miniapp/login',
    route: 'pages/login/index',
    kind: 'hidden',
    requiresAuth: false,
    fallbackTitle: '登录',
    order: 99,
  },
]
```

实现期还应加一个 `demo` 页（如 `miniapp/about`）来演示二级入口；本篇不新增业务代码。

### 4.2 构建期生成 pages / tabBar

`app.vue` 用 registry 生成 `defineAppJson` 的 `pages` 与 `tabBar.list`：

```ts
import { defineAppJson } from 'weapp-vite/json'
import { APP_PAGE_REGISTRY } from './app-page-registry'

const TAB_PAGES = APP_PAGE_REGISTRY.filter((page) => page.kind === 'tab')

defineAppJson({
  pages: APP_PAGE_REGISTRY.map((page) => page.route),
  tabBar: {
    custom: true,
    color: '@tabBarColor',
    selectedColor: '@tabBarSelectedColor',
    backgroundColor: '@tabBarBgColor',
    borderStyle: 'black',
    list: TAB_PAGES.map((page) => ({
      pagePath: page.route,
      text: page.fallbackTitle,
      iconPath: page.tabIcon?.normal,
      selectedIconPath: page.tabIcon?.active,
    })),
  },
})
```

**spike 已验证**这种写法能生成正确的 `dist/app.json` 与 `custom-tab-bar` 产物。两个
实现注意：

1. **必须用相对导入**（`./app-page-registry`），不能用 `@/`。`defineAppJson` 的宏求值是
   `@wevu/compiler` 把宏脚本 bundle 后在 Node 里执行，`@` 别名不在求值器的解析面里；
   实测报 `UNRESOLVED_IMPORT`。把 registry 放在 `src/app-page-registry.ts`（app.vue
   的同级）可以让相对导入看起来自然，也避免跨目录。
2. registry 必须**无副作用、Node 可执行**：不能读 `wx`、不能 import Vue 组件、不能有
   顶层网络/存储调用。类型用 `import type`，会被擦除；值只放常量。
3. custom-tab-bar 文件放 `src/custom-tab-bar/index.vue`；`tabBar.custom: true` 时
   weapp-vite 会自动把它作为组件入口（§2.7 的 spike 与源码证据）。若组件里用 `wd-icon` /
   `wd-badge`，`wd-*` 由 `WotUiResolver` 登记；本地组件仍要 `defineComponentJson` 显式
   写 `usingComponents`。样式按本仓 D18 放同级 `index.wxss`，不要只依赖 SFC `<style>`。

> weapp-vite 另提供 `autoRoutes`（扫描 `srcRoot` 下的页面入口自动生成 pages，见其
> `dist/docs/weapp-config.md` 的 `autoRoutes` 段）。它能把「页面文件 → pages」自动化，
> 但 tab 成员/kind/顺序仍要另一份 manifest，且会把登录页等基础设施页一起扫进来；
> 当前仓库用 `defineAppJson` 显式清单是刻意选择，R1 不切换。若以后页面数量显著增长，
> 再评估 `autoRoutes` + manifest 的组合。

构建期还要加一条机械守卫（vitest 或 `scripts/` 下的检查）：

- `APP_PAGE_REGISTRY` 的 `route` 唯一、`key` 唯一；
- `kind='tab'` 的数量在 2-5 之间；
- 每个 `route` 对应 `src/<route>.vue` 真实存在；
- `src/pages/**/index.vue` 除 `login`/demo 外都在 registry 里（防漏登记）；
- `custom-tab-bar` 不在 `pages` 里。

### 4.3 菜单投影算法（方案 C）

```ts
import type { SystemMenuTree } from '@walnut/api-types'
import type { MiniAppPageEntry, ProjectedEntry, ProjectedTab } from './types'

export interface ProjectionInput {
  menuTree: SystemMenuTree[]
  /** null = 权限数据还没到（mock/未登录）；[] = 已加载但用户没有任何元素权限 */
  permissionStrings: string[] | null
  registry: readonly MiniAppPageEntry[]
}

export interface ProjectionResult {
  tabs: ProjectedTab[]
  entries: ProjectedEntry[]
  dropped: Array<{ name: string; component: string; reason: string }>
}
```

投影规则（纯函数，不读写 wx）：

1. **建索引**：`registryByKey = new Map(registry.map(p => [p.key, p]))`。
2. **遍历菜单树**（catalog 递归）：catalog 只作为二级入口的分组，不作为页面。
3. **`type='element'`**：忽略，不参与导航；权限串已由服务端汇总。
4. **`type='menu'`**：
   - `component` 不在 registry → `dropped.push(...)`，开发期 `console.warn`；
   - registry `kind='tab'` → 作为 tab 覆盖项；
   - registry `kind='page'` → 作为二级入口；
   - registry `kind='hidden'` → 永不渲染（但可用于深链白名单）。
5. **tab 覆盖**：以 registry 的 tab 默认集合为骨架，按 `component` 合并菜单行：
   - `meta.order` → 覆盖 `order`；
   - `title` → 覆盖文案（`t(title, fallbackTitle)`）；
   - `icon` / `meta.activeIcon` → 映射到本地 tab 图标；
   - `meta.badge` → 徽标；
   - `meta.show === false` → 从渲染集合移除（但页面仍是 tab 页，守卫要拦）；
   - 菜单里没有对应行 → 保留 registry 默认项。
6. **兜底**：合并后可见 tab 少于 2 个 → 回落到 registry 全部 tab，并记录一条告警；
   多于 5 个（理论上 registry 已限制）→ 截断并告警。
7. **二级入口**：`kind='page'` 的行按 catalog 分组、按 `meta.order` 排序；`meta.show=false`
   或权限不满足则不渲染。
8. **排序**：tab 按 `order` 升序（相同 order 按 registry 默认顺序）；入口按
   `order` 升序、catalog 在前。
9. **权限**：`permissionStrings === null`（mock/未登录）时只做 registry 的 `requiresAuth`；
   `[]` 时按「已加载但无权限」处理——菜单行 `meta.permission` 非空即视为不满足；有权限串
   时按 `includes` 判断。元素按钮用同一个 `hasPermission()`。
10. **首页**：`indexMenuName` 命中某个 tab 的 `name` → 该 tab 为默认；否则用 registry
    第一个 tab。`wx.switchTab` 不接受 query，所以首页参数要靠 storage/store 传。

**输出形状**：

```ts
export interface ProjectedTab {
  key: string
  route: string
  text: string
  icon: { normal: string; active: string }
  badge?: string
  order: number
  visible: boolean
}

export interface ProjectedEntry {
  key: string
  route: string
  title: string
  icon?: string
  badge?: string
  group?: string
  order: number
}
```

### 4.4 未知项与降级

| 情况                                  | 行为                                      | 告警                                                                                              |
| ------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 菜单 `component` 不在 registry        | 丢弃该项；其它项继续                      | `console.warn('[miniapp-menu] unknown page', { name, component })`，同一次投影内按 component 去重 |
| 菜单 `type='menu'` 但 `kind='hidden'` | 不渲染入口                                | 可选 debug 日志                                                                                   |
| tab 覆盖后可见 < 2                    | 回落 registry 全部 tab                    | `console.warn('[miniapp-menu] tab fallback', ...)`                                                |
| tab 覆盖后 > 5                        | 截断到前 5                                | 同上                                                                                              |
| 菜单树为空 / 接口失败                 | 用 registry 默认 tab + 空入口；页面仍可用 | 页面级错误态/重试，不阻塞 tab                                                                     |
| icon 字符串无法映射                   | 用 registry 默认图标                      | 构建期/开发期告警；生产静默                                                                       |

**为什么「菜单缺失的 tab 回落到默认」**：`/auth/permissions` 的菜单树是按角色/权限过滤的；
如果用户的角色没有某行，C 的语义是「这项 tab 仍存在，但可能没权限」——是否隐藏由
`meta.show` 或页面级权限决定。这样不会因为一次角色配置把底栏打空。A 的语义则是「没有行
就没有 tab」，必须在服务端保证每个角色至少 2 个 tab，风险更高。

### 4.5 扩展点：keep-alive 与 transition

- **keep-alive**：小程序没有 `<keep-alive>`。tab 页实例常驻（§2.5），已经是 tab 级保活；
  非 tab 页用 `useKeepAliveData` 的模块级缓存跨实例恢复（现有
  `apps/miniapp/src/composables/useKeepAlive.ts:5-19`）。菜单 `meta.cache` 可映射为
  `revalidateOnShow` 的默认值；`keepAliveNames` 可作为第二批输入。v1 先只读
  registry 的 `keepAlive`，菜单 `cache` 仅作提示，避免把 web 的 keep-alive 语义硬套。
- **transition**：web 的 `meta.transition` 是 vue transition 名称，小程序没有路由级过渡。
  v1 忽略；将来若要 tab 内容切换动画，应在 tab 页内部做（例如对页面内容包一层
  `WTransition`），映射键保留在 registry 的 `transition` 字段，菜单下发时再消费。
- **badge**：custom-tab-bar 可以用 `wd-badge` 或 `cover-view` 自绘；`meta.badge` 是字符串，
  直接渲染。
- **权限**：`meta.permission` 与 `permissionStrings` 已够用；R2 如果做页面级权限，服务端
  应在导航接口里过滤，客户端只做 UX 兜底。

## 5. R1 demo 数据集（零后端代码）

### 5.1 插入哪些行

前提：demo 环境可以写 `sys_menu`；**不要写进 `apps/server/db/seed/sys_menu.json`**
（seed 是生产基线，`pnpm walnut db:seed:pg` 会重放，且 `check-seed` 会做权限子集断言）。
用 SQL 或 admin「菜单管理」插入，验证完按 name 前缀删除。

建议在根 catalog 下新建一个小程序 catalog（方便整组清理；它会在 demo 的 admin 侧栏出现，
可接受；不想污染侧栏就挂到现有 `Demo` catalog 下）：

| 层级     | type    | name                   | path                          | component                | title                    | icon                         | meta.order | meta.show | meta.cache | permission           |
| -------- | ------- | ---------------------- | ----------------------------- | ------------------------ | ------------------------ | ---------------------------- | ---------- | --------- | ---------- | -------------------- |
| 父       | catalog | `MiniApp`              | `miniapp`                     | null                     | `miniapp.menu.root`      | `ant-design:mobile-outlined` | 1000       | true      | false      | null                 |
| tab      | menu    | `MiniAppHome`          | `miniapp/tab/home`            | `miniapp/home`           | `miniapp.tab.home`       | `home`                       | 1          | true      | true       | null                 |
| tab      | menu    | `MiniAppComponents`    | `miniapp/tab/components`      | `miniapp/components`     | `miniapp.tab.components` | `components`                 | 2          | true      | true       | null                 |
| tab      | menu    | `MiniAppProfile`       | `miniapp/tab/profile`         | `miniapp/profile`        | `miniapp.tab.profile`    | `profile`                    | 3          | true      | true       | null                 |
| 二级     | menu    | `MiniAppAbout`         | `miniapp/page/about`          | `miniapp/about`          | `sys.menu.about`         | `info`                       | 10         | true      | false      | null                 |
| 二级分组 | catalog | `MiniAppSettings`      | `miniapp/page/settings`       | null                     | `miniapp.settings`       | `setting`                    | 20         | true      | false      | null                 |
| 二级     | menu    | `MiniAppSettingsTheme` | `miniapp/page/settings/theme` | `miniapp/settings/theme` | `miniapp.settings.theme` | `theme`                      | 1          | true      | false      | null                 |
| 元素     | element | null                   | null                          | null                     | null                     | null                         | 1          | true      | true       | `system:locale:list` |

说明：

- `MiniAppAbout` / `MiniAppSettingsTheme` 对应的页面在 R1 还不存在，投影会**按设计丢弃并
  告警**；等 M3 实施加 demo 页后自动生效。这正好验证 §4.4 的未知项规则。
- 元素行借用真实权限码 `system:locale:list`（contract 里有真实执行点；首页的公开语言包
  端点本身不校验它，这里只用于演示 `permissionStrings`），不要引入 `miniapp:demo:*` 这类
  假权限——contract 的权限门禁只认真实执行点，假串会制造噪音。
- `title` 优先用已有语言包键：`sys.menu.about` 已在 `sys_locale` 种子里；`miniapp.tab.*`
  目前没有词条，客户端走 `fallbackTitle`。如果想让 demo 完全走服务端文案，可在
  `sys_locale` 补 `miniapp.tab.*` / `miniapp.menu.root` 两组行（数据插入，不是代码）。

**SQL 骨架**（PostgreSQL；demo 环境执行，按需重复子行）：

```sql
-- 1) 父 catalog：挂到现有根节点
INSERT INTO sys_menu (pid, type, path, name, title, icon, sort_order, ternal, is_show, cache, status, transition)
SELECT id, 'catalog', 'miniapp', 'MiniApp', 'miniapp.menu.root', 'ant-design:mobile-outlined',
       1000, 'none', true, true, true, 'fade'
FROM sys_menu
WHERE pid IS NULL
  AND NOT EXISTS (SELECT 1 FROM sys_menu WHERE name = 'MiniApp')
ORDER BY sort_order
LIMIT 1;

-- 2) 三个 tab 行
INSERT INTO sys_menu (pid, type, path, name, component, title, icon, sort_order, is_show, cache, status, transition)
SELECT p.id, v.type, v.path, v.name, v.component, v.title, v.icon, v.sort_order, v.is_show, v.cache, true, 'fade'
FROM (SELECT id FROM sys_menu WHERE name = 'MiniApp') AS p
CROSS JOIN (VALUES
  ('menu', 'miniapp/tab/home',       'MiniAppHome',       'miniapp/home',       'miniapp.tab.home',       'home',       1, true,  true),
  ('menu', 'miniapp/tab/components', 'MiniAppComponents', 'miniapp/components', 'miniapp.tab.components', 'components', 2, true,  true),
  ('menu', 'miniapp/tab/profile',    'MiniAppProfile',    'miniapp/profile',    'miniapp.tab.profile',    'profile',    3, true,  true)
) AS v(type, path, name, component, title, icon, sort_order, is_show, cache)
WHERE NOT EXISTS (SELECT 1 FROM sys_menu WHERE name = v.name);

-- 3) 元素权限：挂在首页下，只为演示 permissionStrings
INSERT INTO sys_menu (pid, type, sort_order, is_show, cache, status, permission, transition)
SELECT p.id, 'element', 1, true, true, true, 'system:locale:list', 'fade'
FROM (SELECT id FROM sys_menu WHERE name = 'MiniAppHome') AS p
WHERE NOT EXISTS (
  SELECT 1 FROM sys_menu WHERE pid = p.id AND permission = 'system:locale:list'
);
```

**非 root 用户**还要把 demo 行加入该角色的 `sys_role_menu`（`sys_role_menu.role_id` +
`menu_id`）。demo 建议直接用 root/admin 账号，省掉这一步；同时提醒：root 的
`getCorePermissions` 走全表，不看 `sys_role_menu`。

**清理**：`sys_menu.pid` 是 `ON DELETE RESTRICT`，不能在同一条语句里父子混删。按层级
从叶子往上删（下面的父行在 `MiniAppSettings` 还有子行时要先删子行），或者直接用 admin
菜单管理逐项删除：

```sql
-- 1) 先删二级分组的子行
DELETE FROM sys_menu
WHERE pid IN (SELECT id FROM sys_menu WHERE name = 'MiniAppSettings');

-- 2) 再删 MiniApp 的直接子行（含 MiniAppSettings 本身）
DELETE FROM sys_menu
WHERE pid IN (SELECT id FROM sys_menu WHERE name = 'MiniApp');

-- 3) 最后删父行
DELETE FROM sys_menu WHERE name = 'MiniApp';
```

### 5.2 小程序如何筛选「tab 候选」与「二级入口」

**不要用 `path` 前缀做判据**。`path` 是 web 路由语义，管理员可改；判据必须是构建期
registry：

| 菜单行                                      | registry `kind` | 投影结果                                 |
| ------------------------------------------- | --------------- | ---------------------------------------- |
| `type='menu'` + `component='miniapp/home'`  | `tab`           | tab 覆盖项（顺序/文案/图标/徽标/可见性） |
| `type='menu'` + `component='miniapp/about'` | `page`          | 二级入口                                 |
| `type='catalog'`                            | —               | 二级入口分组，不生成页面                 |
| `type='menu'` + `component` 未知            | —               | 丢弃 + 告警                              |
| `type='element'`                            | —               | 只进 `permissionStrings`                 |

`path` 前缀（`miniapp/tab/` vs `miniapp/page/`）只作为**人和日志的可读约定**，不参与
逻辑判断。这样即使管理员把 `path` 从 `miniapp/tab/home` 改成 `home`，投影仍然正确。

### 5.3 web 菜单模型没有的字段：借用与忽略

| 小程序需要                 | web 字段                                              | 处置                                                                       |
| -------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------- |
| tab 成员资格               | **没有**                                              | registry `kind='tab'`；菜单不能决定成员                                    |
| tab 顺序                   | `meta.order`                                          | 直接用                                                                     |
| tab 文案                   | `title`（i18n key）                                   | `t(title, fallbackTitle)`；语言包缺词条走 fallback                         |
| tab 图标                   | `icon` / `meta.activeIcon`（iconify 字符串）          | registry `tabIcon` 映射；未知回落默认。不能直接把 iconify 名喂给自定义组件 |
| tab 徽标                   | `meta.badge`                                          | 直接渲染                                                                   |
| tab 可见性                 | `meta.show`                                           | `false` → 不渲染；页面仍是 tab 页，守卫拦                                  |
| 页面权限                   | `meta.permission`（菜单行） / `element` 行            | 路由行用 `meta.permission`；按钮用 `permissionStrings`                     |
| keep-alive                 | `meta.cache` / `keepAliveNames`                       | v1 只作提示；registry `keepAlive` 为准                                     |
| 页面转场                   | `meta.transition`                                     | **忽略**（小程序无路由 transition）；registry 预留映射键                   |
| tabBar 样式                | **没有**                                              | `theme.json` / 全局主题；菜单不承载                                        |
| 外部链接                   | `meta.ternal` / `meta.url`                            | v1 忽略；将来用一个已注册 web-view 页 + URL query                          |
| 滚动位置记忆               | `meta.position`                                       | **忽略**（小程序页面栈/滚动由平台管）                                      |
| 离开确认                   | `meta.leaveTip`                                       | 将来可映射 `wx.enableAlertBeforeUnload`；v1 忽略                           |
| URL 遮罩 / 刷新劫持 / 水印 | `meta.maskUrl` / `hijackRefresh` / `watermark`        | **忽略**，web-only                                                         |
| 固定页签 / 同页签激活      | `meta.affix` / `menuActiveName` / `menuActiveSameTab` | **忽略**，web tab 系统概念                                                 |
| 多角色菜单                 | 角色/`sys_role_menu`                                  | R2 复用角色过滤；R1 用 root                                                |

**没有但可以借的**：`component` 借作 registry key；`path` 借作稳定标识/深链约定；
`name` 借作 `indexMenuName` 的映射键。**不要借 `watermark` jsonb 塞小程序专属配置**——
它会让配置不可发现、不可校验；R2 应加正式列。

### 5.4 R1 如何验证（不改后端代码）

真实 `/auth/permissions` 调不通，原因是硬性的：

- 该端点只标了普通 guards，没有 `@WalnutAdminGuardSignFree()` / `@WalnutAdminGuardJwtFree()`
  （`apps/server/apps/api/src/modules/auth/auth.controller.ts:34-46`）；
- 全局 APP_GUARD 链是 `IP → Security → Device → Risk → Cap → JWT → Risk → Cap → MFA →
  Sign → Lock`（见 `miniapp-login-research.md` §4.1 的证据），小程序当前没有 device cookie、
  CAP、sign、JWT 任一通道；
- 微信小程序的 UA 固定，不能像 Postman 那样走 dev 的 `isPostman` 绕过
  （`apps/server/apps/api/src/middleware/src/user-agent.middleware.ts:75-77`，且该绕过只在
  dev + UA 含 `PostmanRuntime` 时生效）。

所以 R1 的验证分两段：

1. **投影/UI 验证（不依赖后端）**：客户端放一份 `permissions.demo.ts` fixture，类型标注为
   `AuthCorePermissionsDTO`（或只取 `Pick<..., 'permissionMenuTree' | 'permissionStrings' |
   'indexMenuName'>`），跑投影纯函数单测 + DevTools 渲染。
2. **真实形状验证（只读后端）**：用 admin 登录态在 Postman/浏览器抓一份
   `GET /auth/permissions` 的响应，脱敏后存成 fixture/snapshot；对比 demo 行插入前后的
   菜单树，确认 `component` / `title` / `meta.order` / `show` / `element` 都与投影假设一致。
   这一步不改后端，只是读。

**如果一定要在 M3 让小程序直接调真实接口**，必须动后端（不属于 R1）：给小程序开一个
受限的导航端点，或在 dev 环境对 `GET /auth/permissions` 加一条受控放行。前者是 R2 的
范围，后者是安全评审项，不要在 R1 偷跑。

### 5.5 不影响 web 的注意事项

- demo 行 `status=true`、`is_show=true` 会进 root 的 web 侧栏（root 取全表）；如果 demo
  环境同时给人演示 admin，建议挂到 `Demo` catalog 下，或演示前临时 `is_show=false`
  （但小程序投影会用 `show=false` 隐藏 tab，别在演示时这么做）。
- `name` 全局唯一（`uq_menu_name`），用 `MiniApp*` 前缀避免和现有种子菜单的 name 冲突。
- 删除顺序：先删子行再删父行（`pid` FK 是 `ON DELETE RESTRICT`），或用 §5.1 的递归 CTE。
- 不要改 `sys_menu` 的既有行来「试」；插新行、按前缀清理，回滚面最小。

## 6. 后端改动清单（R1 零代码 / R2 设计）

### 6.1 R1：零后端代码

| 事项          | 内容                                                                          | 成本                         |
| ------------- | ----------------------------------------------------------------------------- | ---------------------------- |
| demo 菜单数据 | §5.1 的 `sys_menu` 行（+ 可选 `sys_locale` 词条、非 root 的 `sys_role_menu`） | 0.5 人日                     |
| 抓取 fixture  | 用 admin 登录态只读抓 `/auth/permissions`，脱敏存快照                         | 0.5 人日                     |
| 后端代码      | **无**                                                                        | 0                            |
| 迁移/表结构   | **无**                                                                        | 0                            |
| 风险          | 真实接口仍不可由小程序调用；fixture 可能漂移                                  | 用快照对比 + R2 接口契约兜底 |

### 6.2 R2：小程序专用 module/表/接口（只列设计，不实施）

**目标**：导航/菜单从「借用 web `sys_menu`」升级为小程序自己的模型，支持角色、版本、
灰度，并与 admin 菜单解耦。

**建议形状**：

| 层        | 设计                                                                                                                                                                                                                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| module    | `apps/server/apps/api/src/modules/miniapp/` + `apps/server/libs/miniapp/`（按 ADR 0022 六层；controller 在 apps/api，实体/repo/service 在 libs）                                                                                                    |
| 表 1      | `sys_miniapp_nav`：`id`、`pid`、`kind`（catalog/tab/page/action）、`page_key`、`title_key`、`icon`、`active_icon`、`badge`、`sort_order`、`visible`、`permission`、`min_client_version`、`status`、`meta jsonb`                                     |
| 表 2      | `sys_miniapp_release`：`version`、`payload jsonb`（快照）、`client_range`、`gray_percent`、`status`、`published_at`                                                                                                                                 |
| 关联      | `sys_miniapp_role_nav`（role_id + nav_id）或复用 `sys_role` + `sys_user_role`；权限仍以 admin 权限码为真源，避免两套 RBAC                                                                                                                           |
| 端点      | `GET /miniapp/navigation`：返回 `{ version, tabs, entries, permissions, indexKey }`；`ETag` + `If-None-Match`；按 JWT 用户/角色过滤；Redis 缓存 + 版本键                                                                                            |
| 契约      | `packages/platform-any/contract/src/miniapp-navigation.ts`：`MiniAppNavKind` 常量 + `IMiniAppNavNode` / `IMiniAppNavigationPayload` 纯接口；`routes.ts` 加 `MiniAppRoutes.NAVIGATION`；服务端 DTO `implements` 纯接口；重新生成 `@walnut/api-types` |
| 页面目录  | 服务端只存 `page_key`，不存文件路径；客户端 registry 是页面存在性的唯一真源。CI 加一条「服务端 seed 的 page_key ⊆ 客户端 registry」的对齐测试（跨包读取 registry 的纯数据文件）                                                                     |
| 版本/灰度 | 客户端带 `clientVersion` / `platform`；服务端按 `min_client_version` 过滤，按 `gray_percent` 选 release；响应带 `version` 供客户端缓存与回滚                                                                                                        |
| 兼容迁移  | 第一阶段：ETL `sys_menu WHERE component LIKE 'miniapp/%'` → `sys_miniapp_nav`；读路径双读（新表优先，空则回落 web 菜单）由配置开关控制；写路径只写新表。第二阶段：demo/线上都切新接口后删除兼容分支                                                 |

**后端改动清单与成本**：

| 工作项                                   | 人日      |
| ---------------------------------------- | --------- |
| migration + entity + repo（两表 + 关联） | 3-4       |
| module/service/controller/DTO + openapi  | 3-4       |
| 角色过滤 + 权限映射 + 缓存               | 2-3       |
| 版本/灰度/ETag + 客户端版本协商          | 3-4       |
| ETL + 双读兼容 + 回滚开关                | 2-3       |
| 测试（单测/集成/openapi parity）+ 文档   | 2-3       |
| **合计**                                 | **15-21** |

不含登录/安全链（D24）与客户端改动。

**不要做什么**：

- 不要给 `GET /auth/permissions` 加小程序专用 `SignFree` 来图省事——那会把 web 的权限
  端点降级；R2 应该有自己的端点并复用同一套 guard。
- 不要把页面文件路径存进服务端表；页面集合是客户端构建事实，服务端只认 `page_key`。
- 不要让 contract 依赖小程序 registry 的值；contract 只放跨端纯形状/常量。

## 7. 与登录（D24）的依赖

| 能力                                        | 无 D24          | D24 落地后                                                |
| ------------------------------------------- | --------------- | --------------------------------------------------------- |
| page registry / custom-tab-bar / 投影纯函数 | **可以**        | 不变                                                      |
| mock/fixture 菜单渲染                       | **可以**        | 可换成真实快照                                            |
| 真实 `GET /auth/permissions`                | **不可以**      | 需要 token + sign + device/CAP/cookie 通道（按 D24 选型） |
| 按角色过滤菜单                              | 不可以          | 可以                                                      |
| `permissionStrings` 按钮权限                | 只能用 fixture  | 可以                                                      |
| `indexMenuName` 默认首页个性化              | 可以（fixture） | 可以                                                      |
| R2 `GET /miniapp/navigation`                | —               | 仍要过同一套 guard；D24 是前置                            |
| 多角色切换                                  | 不可以          | R2/R3 再设计                                              |

结论：**UI 与投影可以先做，真实数据必须等 D24**。路线图 M3 如果要求「按接口投影」的
演示，应该明确它是「fixture/抓取响应的接口形状投影」，不是「小程序已能登录调接口」；
否则会把 M4 的依赖误报成 M3 已完成。

## 8. 落地顺序建议

| 步骤 | 内容                                                             | 依赖                 | 产出/判据                                                          |
| ---- | ---------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------ |
| 1    | page registry + `projectMenu()` 纯函数 + vitest                  | 无                   | registry 约束测试、投影用例（未知项/少于 2 tab/隐藏 tab/元素权限） |
| 2    | `permissions.demo.ts` fixture（按生成 DTO 标注）                 | 无                   | DevTools 能渲染 3 tab + 入口；不接网络                             |
| 3    | custom-tab-bar（Vue SFC）+ 每页 `getTabBar().setData` + 图标映射 | 步骤 1-2             | automator：三 tab 切换、选中态、隐藏 tab 守卫；真机补验            |
| 4    | 插 demo 菜单行 + 抓真实响应 snapshot                             | 步骤 1；只读后端     | 投影与真实形状对齐；admin 菜单无回归                               |
| 5    | 把 fixture 数据源切成 `GET /auth/permissions`                    | **D24**              | 登录后菜单/权限串/默认页生效；失败回落 registry                    |
| 6    | R2 module/表/接口 + ETL 双读                                     | D24 + R1 验收        | 新端点上线、web 菜单解耦、版本/灰度可用                            |
| 7    | R3 多端统一 contract                                             | R2 + mobile-app 进度 | 三端共享纯形状、各自投影                                           |

**建议先做 1-2，不碰 app.json 的 `custom`**：先用现有原生 tabBar 验证投影输出（文案/
顺序/图标映射），把「数据 → 投影」跑通；第 3 步再切 `custom: true`。这样如果
custom-tab-bar 在 DevTools/真机出问题，可以单独回退 `custom`，不影响投影逻辑。

## 9. 风险与止损

| 风险                                          | 严重度 | 说明                                                           | 处置                                                                                                  |
| --------------------------------------------- | ------ | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 把「接口能加 tab/页面」写进产品预期           | 高     | 平台根本不支持；后期需求会撞墙                                 | 方案 C 的文案明确「只能重排/改文案/隐藏」；A 也只允许在已编译页面里选                                 |
| custom-tab-bar 选中态/层级问题                | 中高   | 每个 tab 页独立实例；`getTabBar()` 可能 null；iOS/Android 差异 | 每页 onShow 同步；`getTabBar` 回调 + 重试；automator + 真机验收；必要时回退原生 tabBar（方案 B）      |
| 隐藏 tab 仍可深链进入                         | 中高   | `list` 里仍是 tab 页                                           | 页面级 `onShow` 守卫：token + 投影 allowlist；未命中 reLaunch 首页/登录                               |
| 菜单 `component` 拼写漂移                     | 中     | 整组 tab 消失，只有 warn                                       | 构建期 registry 导出 JSON 给 CI；投影告警接入日志；R2 服务端校验 page_key                             |
| 图标映射覆盖不全                              | 中     | iconify 名无法直接渲染                                         | 只支持小图标集（home/components/profile/setting/info），未知回落；R2 服务端存 icon key 而非任意字符串 |
| `/auth/permissions` 不可达被误判为「M3 完成」 | 高     | 端点有 JWT+sign，无 D24 必失败                                 | §5.4/§7 的明确口径；M3 验收写「fixture/抓取形状」                                                     |
| 服务端误配打空底栏                            | 中     | 方案 A 的固有风险                                              | 方案 C 的 registry 兜底；A 若采用，服务端强制 2-5 校验                                                |
| 菜单缓存/权限缓存导致更新延迟                 | 中     | 服务端有权限缓存；客户端可能缓存 fixture                       | 客户端带版本/ETag；刷新入口；R2 版本化                                                                |
| custom-tab-bar 样式与原生组件层级             | 低中   | 视频/地图等原生组件可能盖住 tabBar                             | 官方建议 `cover-view` + `cover-image`；M3 spike 验证                                                  |

**止损判据**：

- 第 3 步 custom-tab-bar 在 DevTools + 一台 iOS + 一台 Android 上无法稳定选中/层级，
  回退方案 B（原生 tabBar + 二级菜单），投影逻辑保留；
- 第 5 步 D24 未拍板前不投入真实接口联调；R2 不启动；
- 任何「运行期新增页面」的需求直接判定为不支持，改用 web-view 或发版。

## 相关文档

- [mobile-app / miniapp 跨端选型调研](./mobile-miniapp-selection-research.md)——weapp-vite +
  wevu 形态与端支持矩阵
- [小程序账号登录方案调研](./miniapp-login-research.md)——登录/安全链与 D24 候选；本篇的
  「真实接口不可达」依赖它
- [小程序（miniapp）路线图](../plans/miniapp-roadmap.md)——R1/R2/R3 与 M3 验收
- [i18n 跨端拆包调研](./i18n-cross-end-research.md)——tabBar/导航栏文案的运行期本地化

## 参考来源

### 微信官方

| 主题                                      | 链接                                                                                    |
| ----------------------------------------- | --------------------------------------------------------------------------------------- |
| 全局配置（pages / tabBar / subPackages）  | <https://developers.weixin.qq.com/miniprogram/dev/reference/configuration/app.html>     |
| 自定义 tabBar                             | <https://developers.weixin.qq.com/miniprogram/dev/framework/ability/custom-tabbar.html> |
| 页面路由（switchTab / 页面栈 / 悬垂页面） | <https://developers.weixin.qq.com/miniprogram/dev/framework/app-service/route.html>     |
| `wx.switchTab`                            | <https://developers.weixin.qq.com/miniprogram/dev/api/route/wx.switchTab.html>          |
| `wx.navigateTo`                           | <https://developers.weixin.qq.com/miniprogram/dev/api/route/wx.navigateTo.html>         |
| `wx.setTabBarItem`                        | <https://developers.weixin.qq.com/miniprogram/dev/api/ui/tab-bar/wx.setTabBarItem.html> |
| 分包加载                                  | <https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages/basic.html>     |

### 第三方 / 社区

| 主题                                  | 链接                                                         |
| ------------------------------------- | ------------------------------------------------------------ |
| 全局配置镜像（pages 段落原文）        | <https://www.w3cschool.cn/weixinapp/weixinapp-v8zf38qf.html> |
| 自定义 tabBar 镜像（custom 段落原文） | <https://m.w3cschool.cn/weixinapp/weixinapp-s2d138su.html>   |

### 仓库内证据

- `packages/platform-any/contract/src/menu.ts:8-54`（MenuType / MenuTernal / meta 19 字段）
- `packages/platform-any/contract/src/permissions.ts:28-250`（权限码封闭集）
- `packages/generated/api-types/src/index.ts:34`（`SystemMenu` 别名）与 `schema.d.ts:4103-4117`
  （`AuthCorePermissionsDTO`）
- `apps/admin/src/api/auth.ts:27-32`（`getPermissionsAPI`）
- `apps/admin/src/api/types/frontend-shapes.ts:23-31`（`AuthPermissions` 变换层）
- `apps/admin/src/core/index.ts:16-76`（`AppCoreFn1`）
- `apps/admin/src/router/utils/route.ts:42-60,65-121,127-161`（`import.meta.glob`、
  `buildRoutes`、两级拍平）
- `apps/admin/src/router/guard/beforeEach.ts:64-79`（守卫触发 `AppCoreFn1`）
- `apps/admin/src/store/modules/app/app-menu.ts:38-58`（菜单/keep-alive/首页 store）
- `apps/admin/src/layout/default/TheAside/src/menu.vue:47-69`（菜单渲染：icon/show/badge）
- `apps/admin/src/store/modules/user/user-permission.ts:33-37`（`hasPermission`）
- `apps/admin/src/components/App/AppAuthorize/index.vue:38`（按钮权限组件）
- `apps/server/apps/api/src/modules/auth/auth.controller.ts:34-46`（`GET /auth/permissions`）
- `apps/server/libs/auth/src/dto/auth.dto.ts:66-120`（响应 DTO）
- `apps/server/libs/system/src/menu/shared/menu.shared.service.ts:129-198,200-203,206-222,249-299`
  （权限菜单/菜单树/路由树/tabs/iframe）
- `apps/server/libs/system/src/menu/dto/menu.dto.ts:326-346,383-433`（meta 拍平映射与组装）
- `apps/server/libs/system/src/menu/entity/menu.entity.ts:15-110`（`sys_menu` 列）
- `apps/server/libs/system/src/role/repo/role.repo.service.ts:186-204`（只取 status=true）
- `apps/server/apps/api/src/middleware/src/user-agent.middleware.ts:75-77`（dev Postman 绕过）
- `apps/miniapp/src/app.vue:18-66`（当前 `defineAppJson` pages/tabBar）
- `apps/miniapp/src/i18n/app-chrome.ts:19-34`（`wx.setTabBarItem` 三格文案）
- `apps/miniapp/src/pages/login/guard.ts:19-30,57-80`（路由常量与页面 onShow 守卫）
- `apps/miniapp/src/composables/useKeepAlive.ts:5-19`（tab 实例常驻 + 跨实例缓存）
- `weapp-vite@7.13.0` `dist/createCompilerContextInstance-*.mjs:25879,57573`
  （`tabBar.custom` → `custom-tab-bar/index` 组件入口）
- `miniprogram-api-typings@5.3.1` `types/wx/lib.wx.api.d.ts:12028-12043`（setTabBarItem 参数）、
  `:13196-13198`（switchTab 约束）、`:26679`（navigateTo 不能跳 tabBar）；
  `types/wx/lib.wx.component.d.ts:342-352`（getTabBar 时序）
- `@weapp-core/schematics@6.3.8` `dist/index.d.ts:109,189-224`（App JSON 的 pages /
  subPackages / tabBar custom + minItems 2 / maxItems 5）
