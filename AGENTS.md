# AGENTS.md - Walnut Admin Monorepo

> **本仓 agent 指引的唯一真源。** 用的是跨工具的开放格式
> （[agents.md](https://agents.md/)，60k+ 项目在用；Codex / Cursor / Copilot / Gemini CLI 等都读）。
>
> 根 [`CLAUDE.md`](./CLAUDE.md) **只有一行 `@AGENTS.md` 导入**，别往它里面写内容 ——
> Claude Code 在两者并存时**默认只读 `CLAUDE.md`**，那行导入是它拿到本文件的唯一路径。

## 技术栈与版本

| 目录 | 包 | 技术栈 |
|------|----|--------|
| `apps/admin/` | `@walnut/admin` | Vue 3 + Vite 8 + Naive UI + UnoCSS（前端 SPA，默认端口 3100） |
| `apps/server/` | `@walnut/server` | NestJS 12 + SWC + TypeORM + PostgreSQL + Redis（**自有内部 Nest monorepo**） |
| `apps/docs/` | `@walnut/docs` | VitePress 文档站（端口 8886） |
| `apps/desktop/` | `@walnut/desktop` | Electron 45 + electron-vite（桌面壳：loopback 承载 admin dist + 反代后端） |
| `apps/miniapp/` | `@walnut/miniapp` | weapp-vite 7 + wevu + Vue 3 SFC + Wot UI 2.3.2 + Tailwind 4（微信小程序，产物手动上传微信后台） |

Node >= 24.24.0 ｜ pnpm >= 12.30.1 ｜ TypeScript TNB（6.0.3 外壳 + tsgo 7.0.2 引擎）｜ Turbo 2.11.2

## 仓库结构

```
# 各 app 的包名与技术栈见上面「技术栈与版本」表，这里不重复
packages/platform-any/   contract · types · utils-core · http · sdk/{sign,crypto,storage,auth}  ← 平台无关（机制层 / SDK 目录组）
packages/business/       request                              ← 业务封装层（与 platform-any/web 同级；跨端业务编排、不含 UI；判据见其 README；@walnut/request）
packages/platform-web/   client · hoc · ui                    ← 浏览器/Vue（源码直消费，不构建）
packages/generated/      api-types                        ← 生成物（openapi-typescript 从 server 的 openapi.json 产出，零手写）
tooling/                 ← 工具链（判据「给仓库自己用、不随业务发布」，见 pnpm-workspace.yaml）
                           tsconfig（纯 JSON 预设 base/ts/vue）· eslint-config · commitlint-config ·
                           vitest-config（共享测试预设）· vite-config（Vite 插件表 / 代理 / env schema）·
                           scripts（lib/ci/env + bin，清单见其 package.json）·
                           release（发版编排，bin walnut-release）
```

- 前端包 scope `@walnut/*`（ESM、pnpm workspace、Vite 编译）；后端内部 lib 的 scope 与构建形态见
  [`apps/server/AGENTS.md`](./apps/server/AGENTS.md)。
- 全仓的 workspace 包按**目录组**分成 apps / platform-any / business / platform-web / generated / tooling
  六组（包数以 `pnpm-workspace.yaml` 的 `packages` 字段为判据），同属
  `pnpm-workspace.yaml` 的单一 `versioning.fixed` 组 —— 组长必须恒等于「有 version 的包数」，
  由 `versioning-config.test.ts` 机械拦。
- `apps/server/` 内部另有**按六层组织的 NestJS 内部库**（完整清单以 `apps/server/libs/` 目录为准；
  分层与组合根形态见 [ADR 0022](./apps/docs/src/zh-CN/content/adr/0022-backend-lib-layering-and-composition-roots.md)）—— 它们**不是**
  workspace 包，规则见包级指引。
- 模块边界由 Turbo boundaries 强制（tags 声明在各包 workspace 级 `turbo.json`），
  `pnpm walnut boundaries` / pre-push / CI 三道闸。
- tsconfig 走 `@walnut/tsconfig/*.json` 预设（`vue.json` 浏览器/Vue、`ts.json` Node 原生执行的代码、
  `base.json` 由 jiti / commitlint loader 加载的根配置）；**`apps/server/tsconfig.json` 不 extends 任何预设**（ADR 0012）。

## 包级指引

按 agents.md「最近的赢」约定，有**非显然规则**的目录各有一份指引；其余包继承本文件：

| 目录 | 指引 | 里面写了什么规则 |
|------|------|------------------|
| `apps/server/` | [`apps/server/AGENTS.md`](./apps/server/AGENTS.md) | 内部 Nest monorepo 的形态、`@walnut-server/*` 命名空间策略、必须从本目录运行的命令、Repository / Shared Service 与 DTO 规则、**Guard 顺序**（全部后端规矩） |
| `apps/admin/` | [`apps/admin/AGENTS.md`](./apps/admin/AGENTS.md) | `@/*` 别名、**禁止隐式全局**、组件与 store 的约定 |
| `apps/docs/` | [`apps/docs/AGENTS.md`](./apps/docs/AGENTS.md) | VitePress 结构、**死链校验与 `${{ }}` 两个坑**、新增页面要改侧边栏 |
| `apps/e2e/` | [`apps/e2e/AGENTS.md`](./apps/e2e/AGENTS.md) | 全链路 E2E 的编排顺序（锁 → preflight → 重建库 → playwright）、端口与安全闸、**必须保持的不变量**（UA 只一份、XFF 只加 `/api/`、不 FLUSH Redis、一台机器一个全量 run）、**单标签页与浏览器生命周期**（硬规则见该文件）与排障 |
| `apps/miniapp/` | [`apps/miniapp/AGENTS.md`](./apps/miniapp/AGENTS.md) | weapp-vite 配置判据（`weapp.*` vs Vite 顶层）、wevu 实测约束（组件样式 / barrel slot）、Wot UI 钉版与降级、请求层接缝与 `platform-mini` 边界 |

`packages/**` 目前没有包级指引 —— 有非显然规则时再加，**不要为凑数而写**。各 app 的具体规则只在
对应那份文件里，本文件**不重复**。

## 常用命令

```bash
pnpm install          # 安装（pnpm 专用，由 packageManager 字段 + corepack 强制）
pnpm walnut           # 仓库级命令入口：不带参数进多选，带 id 直接执行，--list 查全部
pnpm dev              # 前端 + 后端（前端 3100；后端需 PostgreSQL + Redis）
pnpm build            # 全量构建（packages → apps）
pnpm lint / lint:fix  # ESLint（只查不格式化；格式化归 oxfmt，见纪律 12）
pnpm lint:root        # 只 lint 根级配置（`turbo run lint:root` 的根任务要跑根上这个脚本）
pnpm types:check      # 全仓类型检查（Vue 用 vue-tsc/TNB；server 用 Oxlint typeCheck；其余 TS 包用 tsrs）
pnpm test             # vitest（哪些包有 test 任务以各包 package.json 为准）
pnpm check            # 完成前自检（ESLint/类型/测试/oxlint/格式）；失败即非零，门禁退出码 3 = 未验证；推送前 pnpm prepush
pnpm prepush          # 推送前门禁表（tooling/scripts/src/ci/prepush.ts，并行跑、每段报耗时）
pnpm release          # 发版（pnpm 原生 release management + git-cliff，详见 docs 的 release.md）
pnpm setup-env        # 解密 env-encrypted/ → env-local/（需根 .env.keys）
```

其余仓库级命令（`lint:adr` / `boundaries` / `db:seed:pg` / `ci:local` …）都住在命令表
（`tooling/scripts/src/lib/commands.ts`）：`pnpm walnut <id>` 直接执行，`pnpm walnut --list` 列全部，
`pnpm walnut --json` 给 agent 读。

## 环境配置

- `apps/server/env-encrypted/` 密文随仓库提交（dotenvx，文件内注释即模板）；`pnpm setup-env` 解密到
  gitignored 的 `apps/server/env-local/`；私钥 `.env.keys` 经 1Password 共享。
- CI 用 GitHub Secret `ENV_KEYS`（= `.env.keys` 全文）解密并启用 admin 构建（`DOTENVX_KEYS_FILE` 已废弃）。
  **workflow 里禁止把 `secrets` 写进 step/job 的 `if`**（会被判 `Invalid workflow file`、启动即
  失败 0 个 job）—— 写法与理由见 [`apps/docs/src/zh-CN/content/monorepo/env-management.md`](./apps/docs/src/zh-CN/content/monorepo/env-management.md)。
- 后端必须从 `apps/server/` 目录运行（ConfigModule 用 `process.cwd()` 定位 env）。
- 数据库连接在后端 env 的 `DATABASE_PG_*` 一组（host/port/user/pass/name，与工具链的 seed/export
  通道同源）：`pnpm walnut db:seed:pg` 播初始化数据、`pnpm walnut db:export:pg` 反向导出，
  口径见 [`apps/docs/src/zh-CN/content/backend/postgresql.md`](./apps/docs/src/zh-CN/content/backend/postgresql.md)。

## 关键纪律

1. **依赖**：只用 pnpm；新依赖一律走 `catalog:`（`pnpm-workspace.yaml`，strict 模式强制）；workspace 内部引用用 `workspace:*`（syncpack 强制）。
2. **提交**：conventional commits，scope 必填，且必须是 workspace 包名（如 `feat(admin): …`、`fix(contract): …`）或基础设施 scope（`docker` / `deploy` / `pnpm` / `release` —— `release` 只给发版记账提交 `chore(release): vX.Y.Z` 用，工具链包的改动走 `tooling`）。发版归属**路径优先、scope 兜底、否则挂到载体包 `@walnut/scripts`**（只动仓库级/基建文件的提交按 type 正常参与版本升级，见 release.md —— 2026-09-30 改的口径，别再退回"基建不产生意图"；载体必须是**真实包名**，自造名字会被 `pnpm change` 拒）。pre-push = `pnpm prepush`（**门禁表只有一处**：`tooling/scripts/src/ci/prepush.ts`，含 fixed 组锁步段）；钩子由 lefthook 托管（根 `lefthook.yml`，ADR 0018），装没装上用 `pnpm walnut hooks:check` 机械核对。
3. **导入**：admin 用 `@/*` → `apps/admin/src/*`；server 用 `@/*` → `apps/api/src/*`、`@walnut-server/*` → `libs/*/src`。跨模块禁止相对路径。
4. **显式导入（不许隐式全局）**：admin 的 `unplugin-auto-import` 已于 2026-09-29 **移除**（ADR 0020）—— vue / vue-router / `@vueuse/core` / `src/{const,locales,router,store/modules,hooks,socket}` 以及 `useForm`/`useTable`/`useCRUD` 这些全部要显式 import。**别把它加回来**：隐式全局在大型项目里是灾难（读代码时看不出依赖、删文件不报错、`tsc` 之外的工具看不见）。`vue-tsc` 是这条纪律的机械守卫 —— 漏了 import 会直接红。`packages/**` 同理（那两处从来不在扫描范围内）。
5. **共享契约**：跨端常量只改 `@walnut/contract`（前后端直接消费，无包装层，ADR 0004）；contract 有快照测试守护，改动会触发快照 diff。
6. **测试**：新增纯函数/工具必须补测试（现有模式见 `packages/platform-any/utils-core/src/**/*.test.ts`）。
7. **注释**：`// LINK` 引用资料、`// TODO`/`// FIXME` 待办；中英混用可接受，文档以中文为主。
8. **组件**：`ComponentName/index.ts`（导出）+ `ComponentName/index.vue`（实现）；API 函数以 `API` 结尾。
9. **存储迁移**：改动持久化结构时同步 `src/utils/persistent/migrate.ts`（admin 侧）。
10. **不许新建 `.mjs` / `.cjs`**：配置、ESLint 预设、bin、构建脚本一律 `.ts`；所有 `.ts` 入口都由 Node 24 原生类型剥离执行（**仓库内已无任何 `tsx` 依赖** —— 连 `apps/admin` 的 `predev` 也改走 `node`），该约束由 `ts.json` 的 `erasableSyntaxOnly` 在编译期保证（ADR 0019）。
11. **改文档要过门禁**：`pnpm walnut lint:docs-refs` 校验正文里引用的包名与仓库路径；`pnpm walnut lint:adr` 校验 ADR 形态（形状约定见 [`adr/index.md`](./apps/docs/src/zh-CN/content/adr/index.md)）；`pnpm walnut lint:doc-ts` 校验标成 `ts` 的代码块能按 TypeScript 解析（**JSON 别标成 `ts`**，有意伪代码写 `// @pseudo`）；`pnpm walnut lint:doc-budget` 校验常驻文件没膨胀；`pnpm walnut build:docs` 会因死链失败。**别在正文里写原始 `${{ }}`**（VitePress 当 Vue 插值，构建直接炸 —— 见 [`apps/docs/AGENTS.md`](./apps/docs/AGENTS.md)）。**也别写会腐烂的计数**（包数 / bin 数 / 依赖条目数）—— 那类数字没有门禁拦得住；优先写判据。细节见同一个文件的重要约定 8 / 9。
12. **格式化**：唯一真源是 oxfmt（配置在根 `.oxfmtrc.json`，门禁 `pnpm walnut format:check`；排序也归它：`sortPackageJson` / `sortImports`）；ESLint 已 `stylistic: false`、只用 `eslint-config-prettier` 兜底。lint-staged 顺序 `oxlint --fix` → `eslint --fix` → `oxfmt --write`（**格式化器收尾**：后跑的工具不得改写前跑工具的输出结构）。别加回 Prettier，别手改格式。
13. **依赖安全三档处置**：漏洞告警按「升级（catalog）→ override 钉版 → 例外登记（`dependency-exceptions.yaml`：判据 + owner/review-by）」三档走，判据与门禁见文档站 dependency-security 页；不许绕过 `audit:check` 快照闸新增欠账（prepush / CI 各一道）。

## 资源

- 演示：https://www.walnut-admin.com ｜ 文档：https://walnut-admin-doc.netlify.app
- 四端验证与手工闭环（Web / 桌面 / 小程序 / Mobile；操作逻辑 + 日志 + 截图三件套、隔离栈与证据地图）：[真机与真实运行时验证](./apps/docs/src/zh-CN/content/testing/real-device.md) ｜ [验证证据地图与复现手册](./apps/docs/src/zh-CN/content/testing/verification-evidence.md)
