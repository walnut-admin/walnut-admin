# `apps/miniapp` — 微信小程序 · Agent 指引

> 本目录的 agent 指引。仓库级规则见 [`AGENTS.md`](../../AGENTS.md)（唯一真源）。
> 本文件只写**这个 app 特有的、不看就会写错**的东西；用法与发布流程在
> [`README.md`](./README.md)，迁移决策与实测证据在 [`MIGRATION-DECISIONS.md`](./MIGRATION-DECISIONS.md)。

## 技术栈

weapp-vite 7.13.0（Vite 8 编译链）· wevu 7.13.0（严格同版本）· Vue 3 SFC · Wot UI 2.5.1
（自验兼容层）· Tailwind CSS 4（`weapp.tailwindcss` + `rem2rpx`）· axios + `@wevu/web-apis`。

- 开发脚本是 `wv`（weapp-vite 的 bin）：`wv prepare` / `wv dev` / `wv build` / `wv analyze`。
- `wv build` **默认 production mode**（吃 `.env.production` 占位域名）；本地联调用 `wv dev`
  或构建命令上的 `VITE_MINIAPP_API_BASE_URL`。plain `build` 带占位域名是预期行为。
- 产物 `dist/`、类型/缓存 `.weapp-vite/` 都不进仓；DevTools 打开的是 `apps/miniapp`，
  由 `project.config.json` 的 `miniprogramRoot: "dist/"` 找产物（weapp-vite 不复制 project.config）。

## 配置判据：`weapp.*` vs Vite 顶层

- **小程序编译 / 构建器特有的开关**进 `weapp.*`：`srcRoot`、`appPrelude`、
  `uniApp.include`、`autoImportComponents`、`tailwindcss`。
- **解析、别名、产物目录**等 Vite 语义留顶层：`resolve.conditions` / `resolve.alias` /
  `build.outDir`。`build.outDir` 与 `project.config.json` 的 `miniprogramRoot` 必须同步改。
- 不要自己引第三方 `weapp-tailwindcss/vite` 插件：Tailwind 4 走 `weapp.tailwindcss` 内置段。

### `resolve.conditions` 为什么长这样

```ts
conditions: ['source', ...defaultClientConditions]
```

- `source` 让 `@walnut/contract` / `@walnut/types` / `@walnut/utils` 的 `exports` 命中包内
  `src`，**替代** Taro 时代的 `compile.include` + webpack alias 双层 hack。子路径
  `@walnut/utils/sign-raw` 也已实测可解析，不要再加 alias。
- **必须 spread `defaultClientConditions`**：Vite 6+ 显式设置 `conditions` 会整体替换默认值，
  只写 `['source']` 会让 Wot UI / Tailwind 的依赖解析异常。

## Wot UI 2.5.1：自验升级与降级

- 官方 `WotUiResolver` 文档仍只承诺 `@wot-ui/ui@2.3.2`（2026-12-10 复核）；仓库在 2.5.1 上
  自行验收（D22：六个在用组件源码除 wd-tag 一条样式修复外与 2.3.2 字节一致）。再升级仍要先重跑
  `wv build` + DevTools 渲染验收，不能只改 catalog。
- `wd-*` 由 `WotUiResolver` 在构建期登记 `usingComponents`，页面不要 import 组件；
  项目本地组件反过来 —— 显式 `import`（且直引 `index.vue`）+ `definePageJson({ usingComponents })`
  登记，见下。
- **已知限制（D20）**：Wot UI 源码里的对象形式 `v-bind` 会被小程序构建忽略（`wd-button` /
  `wd-switch` 的 `wd-loading`），loading spinner 视觉降级。页面不要依赖该视觉；
  彻底修复等上游，不要 patch 或改 vendored 源码。
- 降级路径：按 D4 换 TDesign（`TDesignResolver`，原生组件库），移除 `WotUiResolver` /
  `weapp.uniApp`，页面标签改 `t-*`；组件演示验收判据不变。

## wevu 实测约束（别重复试错）

- **运行时从 `wevu` import**：`ref` / `computed` / `onMounted` 等一律 `import { … } from 'wevu'`，
  不从 `vue` 拿运行时；`defineAppJson` / `definePageJson` 从 `weapp-vite/json`。
- **显式导入纪律不变**：没有 API 自动导入；`autoImportComponents` 只允许用于 Wot UI 的组件注册。
- **组件注册是构建期 JSON 行为**：页面 `import PageShell from '@/components/PageShell/index.vue'`
  之后仍要 `definePageJson({ usingComponents: { 'page-shell': '/components/PageShell/index' } })`；
  只 import 不登记，页面会静默不渲染组件。
- **组件 SFC 的 `<style>` 不产出 wxss（D18）**：组件样式必须放同级 `index.wxss`；
  页面级 SFC `<style>` 正常。改组件样式时先确认产物有没有 `.wxss`。
- **barrel 导入会丢 slot 元数据（D18）**：页面必须直引 `index.vue`，不要 `import … from
  '@/components/PageShell'`；barrel 会让 WXML 缺 `vue-slots`，`<slot />` 收不到内容。
  `index.ts` 只保留为纪律 8 的公共导出面。
- 组件 SFC 内不要用 `v-bind="object"`（同 Wot UI 限制）；小程序模板也不支持任意 Vue 指令。

## `.weapp-vite` 与 tsconfig

- `.weapp-vite/` 是 `wv prepare` 的生成物（gitignored）；`types:check` 已串上 prepare。
- **保留手写 `tsconfig.json` / `tsconfig.node.json`**，只 `include` `.weapp-vite/**/*.d.ts`
  （S5 结论：生成的 solution 带 DOM lib、缺 `noUncheckedIndexedAccess`，不 adopt）。
- `vueCompilerOptions` 只留 `plugins: ['weapp-vite/volar']`；**不要**加 `lib: "wevu"`，
  否则 `<view>` 等原生标签全部 `TS2339`。
- 应用侧 `types` 只列 `miniprogram-api-typings` + `weapp-vite/client`，不引 `@types/node`
  —— `src/**` 出现 `process` / `Buffer` 应当编译失败。

## 请求层接缝与平台边界

- `src/http/http-client.ts` 是**纯逻辑**（`unwrapEnvelope` 信封解包、`MiniAppHttpError`、
  `HttpClient` 结构接口）；`axios-client.ts` 用 `@walnut/http` 的 `Axios` 类建实例，是唯一
  axios 接触点（2026-12-10 上收 platform-any，ADR 0041）。单测不启动真实请求、不加载
  微信全局（`axios-client.test.ts` 断言 `miniappAxiosConfig` 的构造参数与信封拦截器，
  再用 `vi.spyOn(axiosInstance, 'request')` 验证方法映射）；回退 `wx.request` 时只换
  `axios-client.ts`。
- **可依赖 platform-any（含 `@walnut/http`），不可 import 任何 platform-web 包**（如
  `@walnut/client`，连 `import type` 也不要）：`platform-mini` 的 allow 表只有 mini / any，
  `pnpm walnut boundaries` 会判红；`HttpClient` 结构接口在本端本地声明。axios 靠
  `weapp.appPrelude`（`mode: 'usage'`, `webRuntime: true`）在构建期注入 Web API，不写全局。
- base URL 只从 `import.meta.env.VITE_MINIAPP_API_BASE_URL` 读（`src/http/axios-client.ts`），
  页面不得硬编码地址；生产域名与 `urlCheck` 的发布前置见 README。

## 主题 / i18n / 认证

- 页面根节点统一 `<PageShell :class="themeClass">`（`useTheme()`）；`PageShell/index.wxss` 用
  `--app-*` 铺底并给标题上色，否则暗色卡片会配亮色页面底。
- 文案放 `computed`（`t(key, fallback)` 读 wevu ref），缺词条用 `miniapp.*` fallback；tabBar /
  导航栏标题走 `i18n/app-chrome.ts`。token 键用 `WalnutAdminConstAppTokenKey.ACCESS`，只存用户名；
  OPAQUE / RT 阻塞见 D23，**不要降级明文口令**。

## 脚本与测试约定

- `test:runtime` 与 `vitest.runtime.config.ts` **同生命周期**（D18 / D21）：脚本或配置任一缺失
  都会让门禁指向空配置；新增 / 删除时成对改。
- `test` 只收 `src/**/*.test.ts` 的纯逻辑；`test:runtime` 走真实编译 + headless 模拟器；
  `test:weapp` 是 DevTools automator，缺 `dist` / 缺 CLI 时整组优雅 skip（exit 0）。
- 文本断言归 headless，e2e 只断言路由 / 组件挂载 / 页面 data 探针（跨自定义组件的文本查找
  在 automator 下不稳定）；test:runtime 的 mock 响应返回 **JSON 文本**，不要改回对象。
- `build` / `bootstrap:weapp` 必须串主包体积门禁；门禁读 `dist/app.json`，缺产物直接失败。
- 新增纯函数（URL 拼接、信封解包、env 解析）必须补 vitest；不要为测试引入 jsdom / polyfill。
