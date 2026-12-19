# `apps/miniapp` — 微信小程序 · Agent 指引

> 本目录的 agent 指引；仓库级规则见 [`AGENTS.md`](../../AGENTS.md)。这里只写本 app
> 特有的非显然规则，用法 / 发布见 [`README.md`](./README.md)，迁移决策与实测证据见
> [`MIGRATION-DECISIONS.md`](./MIGRATION-DECISIONS.md)。

## 技术栈

weapp-vite 7.13.0（Vite 8 编译链）· wevu 7.13.0（严格同版本）· Vue 3 SFC · Wot UI 2.5.1
（自验兼容层）· Tailwind CSS 4（`weapp.tailwindcss` + `rem2rpx`）· axios + `@wevu/web-apis`。

- `wv` 是 weapp-vite 的 bin（`prepare` / `dev` / `build` / `analyze`）。`wv build` 默认
  production（吃 `.env.production` 占位域名）；本地联调用 `wv dev` 或 env 覆盖，plain build
  带占位域名是预期。`dist/` / `.weapp-vite/` 不进仓；DevTools 打开 `apps/miniapp`，
  由 `project.config.json` 的 `miniprogramRoot: "dist/"` 找产物。

## 配置判据：`weapp.*` vs Vite 顶层

- 小程序编译开关进 `weapp.*`（`srcRoot` / `appPrelude` / `uniApp.include` /
  `autoImportComponents` / `tailwindcss`）；解析、别名、产物目录留 Vite 顶层（`build.outDir`
  必须与 `miniprogramRoot` 同步）。Tailwind 4 走 `weapp.tailwindcss` 内置段，不要引第三方
  `weapp-tailwindcss/vite`。

### `resolve.conditions` 为什么长这样

```ts
conditions: ['source', ...defaultClientConditions]
```

- `source` 让 `@walnut/{contract,types,utils}` 的 exports 命中 `src`（替代 Taro 的
  `compile.include` + alias 双层 hack；子路径也可解析，不要再加 alias）。
- 必须 spread `defaultClientConditions`：Vite 6+ 显式设 `conditions` 会整体替换默认值。

## Wot UI 2.5.1：自验升级与降级

- 仓库在 `@wot-ui/ui@2.5.1` 上自验（官方 resolver 只承诺 2.3.2，D22）；再升级必须重跑
  `wv build` + DevTools 渲染验收，不能只改 catalog。
- `wd-*` 由 `WotUiResolver` 构建期登记，页面不要 import；本地组件要显式 import（直引
  `index.vue`）+ `definePageJson({ usingComponents })`。
- 已知限制（D20）：Wot UI 对象形式 `v-bind` 被构建忽略，loading spinner 视觉降级；不要
  patch vendored 源码，等上游。
- 降级：按 D4 换 TDesign（`TDesignResolver`），移除 `WotUiResolver` / `weapp.uniApp`，
  页面标签改 `t-*`。

## wevu 实测约束（别重复试错）

- **运行时从 `wevu` import**（`ref` / `computed` / 生命周期）；`defineAppJson` /
  `definePageJson` 从 `weapp-vite/json`。没有 API 自动导入；`autoImportComponents` 只用于
  Wot UI 注册。
- **组件注册是构建期 JSON 行为**：页面 import `index.vue` 后仍要
  `definePageJson({ usingComponents: { 'page-shell': '/components/PageShell/index' } })` 登记，
  否则静默不渲染。
- **组件 `<style>` 不产出 wxss（D18）**：组件样式放同级 `index.wxss`（页面级 SFC `<style>`
  正常）；改组件样式先确认产物有没有 `.wxss`。
- **barrel 会丢 slot 元数据**：页面直引 `index.vue`，不要从 `@/components/PageShell` 取；
  `index.ts` 只作公共导出面。
- 组件 SFC 内不要 `v-bind="object"`；模板不支持任意 Vue 指令。

## `.weapp-vite` 与 tsconfig

- `.weapp-vite/` 是 `wv prepare` 生成物（gitignored，`types:check` 已串）。
- 保留手写 `tsconfig.json` / `tsconfig.node.json`，只 include `.weapp-vite/**/*.d.ts`
  （生成的 solution 带 DOM lib、缺 `noUncheckedIndexedAccess`，不 adopt）。
- `vueCompilerOptions` 只留 `plugins: ['weapp-vite/volar']`，**不要**加 `lib: "wevu"`
  （原生标签会 `TS2339`）。
- 应用 `types` 只列 `miniprogram-api-typings` + `weapp-vite/client`；`src/**` 出现
  `process` / `Buffer` 应当编译失败。

## 请求层接缝与平台边界

- `http-client.ts` 只留纯逻辑（`unwrapEnvelope` / `MiniAppHttpError` / `HttpClient`）；
  `axios-client.ts` 是唯一 axios 接触点（`@walnut/http`，ADR 0041），单测断言配置与拦截器、
  不启动真实请求；回退 `wx.request` 只换这个文件。
- **业务请求层已接（默认）**：`http/business/layer.ts` 用 `@walnut/request` 的 `createBusinessRuntime`
  接管码策略 / 重放预算 / 单飞 endSession / 陈旧守卫 / 错误归一；`@walnut/http` 实例、CAP raw、wx 存储、
  设备 RSA 握手 / browser-style `X-Sign`（`api/sign-handshake.ts` / `api/browser-sign.ts`）、导航文案仍是端侧 ports（`business/*`）。改码行为先改 shared canonical 或
  `business/overrides.ts`，别往 `axios-client.ts` 堆分支；`MiniAppHttpError` 继承 `BusinessRequestError`。
- **唯一管线**：旧拦截器 / `USE_LEGACY_INTERCEPTORS` 回滚已删除（Round7）；回滚只能 `git revert`；细节见 README。
- **可依赖 platform-any（含 `@walnut/http`），不可 import 任何 platform-web 包**（含
  `import type`）：否则 boundaries 判红；`HttpClient` 在本端声明。axios 靠
  `appPrelude`（`usage` + `webRuntime`）构建期注入，不写全局。
- base URL 只从 `VITE_MINIAPP_API_BASE_URL` 读；生产域名与 `urlCheck` 见 README。

## 主题 / i18n / 认证

- 页面根统一 `<PageShell :class="themeClass">`（`useTheme()`），`--app-*` 铺底；否则暗色
  卡片配亮底。
- 文案放 `computed`（`t(key, fallback)` 读 wevu ref），缺词条用 `miniapp.*` fallback；
  tabBar / 导航栏标题走 `i18n/app-chrome.ts`。token 键用
  `WalnutAdminConstAppTokenKey.ACCESS`，只存用户名；OPAQUE / RT 见 D23 / D24，**不要降级
  明文口令**。

## 脚本与测试约定

- `test:runtime` 与 `vitest.runtime.config.ts` 同生命周期（D18 / D21），增删成对改。
- `test` 只收纯逻辑；`test:runtime` 走真实编译 + headless；`test:weapp` 是 automator，
  缺 dist / CLI 时整组优雅 skip（exit 0）。文本断言归 headless，e2e 只断言路由 / 组件挂载 /
  data 探针；`test:runtime` 的 mock 响应返回 **JSON 文本**，不要改回对象。
- `build` / `bootstrap:weapp` 必须串主包体积门禁（读 `dist/app.json`）。新增纯函数必须补
  vitest，不引 jsdom / polyfill。

## 动态菜单 / custom-tab-bar（方案 C）

- `src/app-page-registry.ts` 是构建期页面 / tab 成员真源：`defineAppJson` 必须**相对导入**
  （宏求值由 Node 执行，`@/` 会 `UNRESOLVED_IMPORT`）；registry 零副作用。增删页面同时改
  registry 与 `src/pages/**/index.vue`（测试双向校验，tab 2–5 项）。投影只能在固定成员内
  重排 / 改文案 / 隐藏，不能运行期注册页面。
- `custom-tab-bar/` 由 `tabBar.custom` 按目录约定发现，不要 import；每个 tab 页 `onShow`
  调 `syncCustomTabBar()`，custom 模式 `wx.setTabBarItem` 失效。隐藏 tab 仍可 switchTab
  （不是权限）；keep-alive 清理由 `clearAuthSession()` / `reLaunchToLogin()` 负责。
