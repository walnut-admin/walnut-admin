# `apps/admin` — 前端 SPA · Agent 指引

> 本目录的 agent 指引。仓库级规则见 [`AGENTS.md`](../../AGENTS.md)（唯一真源）。
> 本文件只写**这个 app 特有的、不看就会写错**的东西。

## 技术栈

Vue 3（Composition API + `<script setup>`）· Vite 8 · Naive UI（自动注册）· UnoCSS（Wind preset，
Tailwind v3 兼容）· Pinia · Vue Router（web history）· Vue I18n

- 开发端口 **3100**，`/api` 代理到 `http://127.0.0.1:3000/w/v1`
- 构建：`pnpm build`（Vite 8；可选混淆 / CDN / Sentry / CSP）。PWA 已于 2026-08-08 移除

## 别名与导入

| 别名 | 指向 |
|------|------|
| `@/*` | `apps/admin/src/*` |

- 跨模块**禁止相对路径**。
- **不许隐式全局**：`unplugin-auto-import` 已于 2026-09-29 **移除**（ADR 0020）—— vue / vue-router /
  `@vueuse/core`、`src/{const,locales,router,store/modules,hooks,socket}`、`useForm`/`useTable`/`useCRUD`
  统统要显式 import。漏了 `vue-tsc` 会直接红，**别再把插件加回来**。
- 只剩一个隐式机制：`unplugin-vue-components` 的**组件**自动注册（`<WXxx>` / `<NButton>` 不用 import）。
  它**没有类型安全网**：tsconfig 未开 `vueCompilerOptions.strictTemplates`，组件名写错时
  `vue-tsc` 不报错，只有运行时才发现 —— 别指望编译器帮你验组件名存在。

## 组件与 store 约定

- 组件一律 `ComponentName/index.ts`（导出）+ `ComponentName/index.vue`（实现）。
- **新增组件按来源分两种**：
  ① **包内组件**（`@walnut/ui*`）→ `apps/admin/vite.config.ts` 的 `UI_PACKAGE_COMPONENTS` 加一行
  （说明符带 `/index`）+ 若是 Form 表单项再加 `componentMap` + `pnpm --filter @walnut/admin build`
  重生成 dts + 手动冒烟；
  ② **admin 本地组件** → 只按目录约定放 `index.ts` / `index.vue`，`types/generated/components.d.ts`
  由 build 生成、**不手改**。
  d.ts 缺失只影响类型 / IDE；**真正影响渲染的是 resolver 与 componentMap** —— 漏一处的症状是
  构建全绿、页面静默不渲染，只有冒烟能抓。
- API 函数以 `API` 结尾。
- **`apps/admin/build/` 只剩 app 专属的构建脚本与常量**（codegen、路径）——
  Vite 插件表 / 开发代理 / env schema 已抽到 [`@walnut/vite-config`](../../tooling/vite-config/)；
  改它等于改构建，别在里面写业务逻辑。
- store 一律手写 `defineStore` + inside / outside 访问器（现状模式）；`createWalnutStore()`
  工厂已于 2026-12 退役（全仓 0 消费），新 store 别再找它。

## 三个容易踩的生成物

- **`unplugin-vue-components` 的 dts（`types/generated/components.d.ts`）**：**提交进仓**，由插件在真实
  dev / build 期间写出，组件集合变了就跟代码一起提交；跑 `vite`/`vue-tsc` 的脚本必须有 `pre` 钩子
  （`pnpm walnut lint:pre-hooks` 守）。
- **`genJSONSchemas` 会从 `src/store/types.d.ts` 的 `IStoreSetting.Dev` 生成
  `.vscode/settings-dev.schema.json`**（它在仓库里、生成结果确定）；改了 store 的 setting 类型
  要跟着重新生成 —— 它也在上面那个统一入口里跑。

## 持久化结构改动

改动持久化结构时必须同步 `src/utils/persistent/migrate.ts`，否则老用户的本地数据读不回来。

## 安全相关

OPAQUE 口令 / WebAuthn(FIDO2) / MFA·OTP / RSA 加密 / 设备指纹。**不要**在前端硬编码任何
`*_API_KEY`（历史上有一版 `deepseek.ts` 硬编码过 key —— 该文件已删除，见
[`src/components/Global/AI/docs/REVIEW.md`](./src/components/Global/AI/docs/REVIEW.md) 的 A1）。
