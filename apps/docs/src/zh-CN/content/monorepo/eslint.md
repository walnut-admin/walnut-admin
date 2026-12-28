---
docType: reference
owner: monorepo
stability: iterating
stabilityReason: ESLint 配置随工具链调整，页内含轮次与日期注记，待收口后转稳定
---

# ESLint 配置

## 概述

Walnut Admin 使用 **ESLint 10.3 flat config** + `@antfu/eslint-config` 作为统一的代码检查方案。配置通过 `@walnut/eslint-config` 共享包分发给所有 workspace 成员。**格式化已从 ESLint 拆出**，由 oxfmt 承担（见第 4 节）。

## 我们做了什么

### 1. Flat Config 迁移

ESLint v9+ 默认只支持 flat config（`eslint.config.ts`）。旧的 `.eslintrc.*` 格式已被废弃。项目已完成全量迁移：

```ts
// root eslint.config.ts — 全仓库入口
import baseConfig from '@walnut/eslint-config/base'

export default baseConfig()
```

> ⚠️ 这个文件的作用域**不止根目录**：大多数包没有自己的 `eslint.config.ts`，ESLint 会
> **向上查到本文件** —— 它们全是 TS-only（零 `.vue`），`base` 正是它们该用的预设。
> 自带配置的例外都有理由（清单见下方第 2 节，不在这里抄）：server 用 nest 预设、
> admin / docs / `packages/platform-web/ui` 用 vue 预设，其余自带配置的包用 `base` + 各自的 `ignores`。
> 2026-09-23 之前根入口用的是 `vue` 预设，等于给无配置的包白装了 vue / unocss 插件。

> 2026-09-23 起，仓库里**没有任何 `.mjs` / `.cjs` 文件**：所有包级 `eslint.config.ts`、`eslint-config` 的预设与本地规则插件、commitlint 配置与 config 包、`@walnut/scripts` 的 `bin/` 脚本、contract 的 `build-barrel` 脚本全部改成 `.ts`（数量随增删而变，以各包 `package.json` / 目录为准）。ESLint 加载 `eslint.config.ts` 需要 **`jiti`**（ESLint 官方的 TS 配置加载器），因此根 `devDependencies` 新增了它。详见 [ADR-0019](/content/adr/0019-tsconfig-presets-and-no-mjs)。

### 2. 共享 ESLint Config 包

[`@walnut/eslint-config`](https://github.com/walnut-admin/walnut-admin/tree/main/tooling/eslint-config) 提供三种预设：

| 预设 | 文件 | 适用场景 |
|------|------|---------|
| `vue` | `vue.ts` | `apps/admin`、`apps/docs`、`packages/platform-web/ui`——Vue 3 + TypeScript（+ UnoCSS） |
| `nest` | `nest.ts` | `apps/server`——NestJS + ESM + decorators（带后端本地规则 `nest-local-rules.ts`；`ts/consistent-type-imports` 刻意关闭，理由见 [ADR 0033](../adr/0033-server-esm-migration.md) Decision 3） |
| `base` | `base.ts` | **根 `eslint.config.ts`**、`apps/e2e`、`packages/generated/api-types`，以及没有自己配置的包（platform-any/* 与 SDK 目录组 platform-any/sdk/*、platform-web 的 client / hoc、tooling/*）—— 纯平台无关基线（不开 Vue / UnoCSS）+ 两条脚本入口规则 `script-rules.ts` |

各消费者在包根写一行 `eslint.config.ts`：

```ts
// apps/server/eslint.config.ts
import nestConfig from '@walnut/eslint-config/nest'

export default nestConfig()
```

目前有本地 `eslint.config.ts` 的是：根、`apps/admin`、`apps/desktop`、`apps/docs`、`apps/e2e`、`apps/miniapp`、`apps/mobile-app`、`apps/server`、`packages/generated/api-types`，以及 UI 目录组内的四个子包（`packages/platform-web/ui/{base,composite,motion,plugin}`）。admin / docs / miniapp / mobile-app / 四个 UI 子包用 `vue`，server 用 `nest`，desktop / e2e / api-types 与根入口用 `base`；自带 `ignores` 的配置在文件顶部写了理由。没有本地配置的包（platform-any/* 与 SDK 目录组 platform-any/sdk/*、platform-web 的 client / hoc、tooling/*）在 `pnpm lint` 时向上回溯到**根配置**（= `base` 预设）—— 也就是说 `base.ts` 的改动会直接改这些包的 lint 行为。

`types:check` 在本包是真正的类型检查（此前是空跑的 `echo`；现在与全仓其余包一致走 `tsrs --noEmit --pretty`）——预设本身是 TS 源码，写错类型会在 `pnpm types:check` 当场报错。

### 两条本地规则：脚本入口的形态（`script-rules.ts`）

本仓有两条**成文却没有判据**的约定，2026-09-23 把它们做成了本地规则（只在 `**/bin/*.ts` 上生效）：

| 规则 | 判据 | 为什么值得一条规则 |
|------|------|-------------------|
| `walnut-script/script-header` | 第一个语句之前必须有注释（shebang 不算 —— 它每份都一样） | 2026-09-23 立项时实测：当时的 bin 里就有**连文件头都没有**的（那是「约定没有判据」的直接证据）。⚠️ 它只保证「有一段文件头」，**不保证写得好**（bin 里那段模板能过），别当成文档质量门禁 |
| `walnut-script/script-exit-code` | 退出码只能 **0 / 1 / 2 / 3**（四态：通过 / 查出违规 / 前置未满足 / **未验证**） | 这条约定写在多份文档里，此前**没有任何东西在查**。判据落在两个真正的退出口：`process.exit(<数字>)` 与**名为 `main` 的函数**里的 `return <数字>`。3（未验证 = 这一步压根没跑）的规范产生方式是抛 `SkippedError`，`lib/errors.ts` 里的 `SKIPPED_EXIT_CODE` 是唯一真源 |

刻意**不查**的两处（宁可漏报不可误报）：`process.exit(变量)`（判不出取值，而本仓 bin 全是 `process.exit(main())`）、`process.exitCode = N`（那是 `runCli` 的落点 —— 3 就是从这儿出去的，也是合法的信号码出口，比如 SIGINT 会写 130）。`main()` 里**嵌套箭头函数**返回 `-1` 也不算违规 —— 近邻函数判定只看最近的一层。

接这两条规则时顺带补了本包的**第一套测试**（`script-rules.test.ts`，RuleTester 正反语料）：本地规则的失效模式是「悄悄不再命中」，而 lint 全绿看起来永远是对的。

注释面的三条规则（`walnut-comment/no-emoji`、`walnut-comment/no-temporary-comment`、
`walnut-comment/comment-max-lines`）单独成页：[注释规范](./comment-conventions)。规则实现与
RuleTester 用例在 `comment-rules.ts` 与 `comment-policy.test.ts`；三条注释规则均为 `error`。

`nest` 预设的本地规则在 `nest-local-rules.ts`：`local/sort-nestjs-decorators`（装饰器 / 参数顺序）、
`local/no-cross-lib-relative-import`（`libs/<name>/` 内禁止相对路径跨 lib 逃逸）、
`local/no-native-swagger-dto-types`（只查 `*.dto.ts`：禁止导入 `@nestjs/swagger` 原生
`PickType` / `PartialType`，改用 `@walnut-server/utils/dto` 的 `RealPickType` / `RealPartialType`；
wrapper 自身 `apps/server/libs/utils/src/dto.ts` 不在范围内）。

### 3. NestJS 类型感知规则移交 Oxlint

ESLint 的类型感知规则（`ts/no-unsafe-*`）原本在 NestJS 中做了降级处理（`error` → `warn`）。原因：pnpm workspace symlink 下，TypeScript 的 ESLint 插件无法解析 `@walnut/contract` 中 `as const` 对象的字面类型。`tsc --noEmit` 本身零报错——这些 ESLint 告警是已知误报，见 [ADR-0012](/content/adr/0012-toolchain-divergence.md)。这批规则连同 server 其余类型感知规则已整体移交 Oxlint + tsrs 后端；根 `oxlint.config.ts` 的 `apps/server/**` override 保留 warn 降级，ESLint 侧不再配置，详见第 5 节与 [ADR 0031](/content/adr/0031-rust-toolchain-migration.md) Decision 2。

### 4. 格式化由 oxfmt 承担（ESLint 退出格式职责）

**格式的唯一真源是 oxfmt**（catalog 精确锁；当前版本与联动关系见 [Oxc 与 Rolldown 工具链](/content/dependencies/oxc-rolldown)），ESLint 只留非格式规则：

- 三个预设（`base` / `vue` / `nest`）的 `@antfu/eslint-config` 选项都是 `stylistic: false`，末尾再接 `eslint-config-prettier`（`eslint-config-prettier/flat`）兜底 —— 防止任何残留的格式类规则与 oxfmt 打架。决定沿革见 [ADR 0031](/content/adr/0031-rust-toolchain-migration)（取代 [ADR 0014](/content/adr/0014-eslint-config-strategy) 的格式条款）。
- oxfmt 配置在根 [`.oxfmtrc.json`](https://github.com/walnut-admin/walnut-admin/blob/main/.oxfmtrc.json)：`semi: false` / `singleQuote: true` / `tabWidth: 2` / `printWidth: 100` / `trailingComma: 'all'`。**排序也在这里**（2026-11-28 最终决策）：`sortPackageJson: true`、`sortImports` 全量开启（groups 复刻 antfu 的 perfectionist 配置 + `newlinesBetween: false` + `partitionByNewline: true`）。ESLint 侧因此只关 `perfectionist/sort-imports`，并保留 oxfmt 做不到的三样（`sort-named-imports` / `sort-named-exports` / `sort-exports`）与 `package.json` 的**窄版** `jsonc/sort-keys`（`exports` 条件序 + `resolutions` / `pnpm.overrides` asc；根键序归 oxfmt）。回滚必须成对（`.oxfmtrc.json` 与 `tooling/eslint-config/sort-ownership.ts`）。`*.md` / `*.hbs` 与生成物（`openapi.json` / `packages/generated/api-types/src/schema.d.ts` / `.changeset/ledger.yaml` 等）在 `ignorePatterns` 里不碰。
- 命令：`pnpm walnut format:check`（`oxfmt --check .`）进推送前门禁表的 `format` 段与 CI；本地改完用 `pnpm walnut format:fix`（`oxfmt --write .`），改完仍要再跑一次 check。
- lint-staged 顺序固定为 `oxlint --fix` → `eslint --fix` → `oxfmt --write`：**格式化器收尾**（后跑的工具不得改写前跑工具的输出结构）。`eslint --fix` 会拆 / 合并 import 语句，oxfmt 再按 `sortImports` 重排；反过来（先格式化）时最终文本不满足格式判据，pre-push 的 `format:check` 会红（2026-11-28 实测）。
- **`pnpm lint` 只是 ESLint 一条轨**。完整本地检查 = `pnpm check`（ESLint 轨 + 类型 + 测试 + oxlint 轨 + 格式；= `walnut-check` 的三步表）或 `pnpm prepush`（再多出架构边界、依赖一致性、锁步等）。

没有 `.prettierrc`，也没有独立的 prettier 依赖；`prettier` 不在 catalog（历史上仅作为 `@changesets/cli` 的传递依赖存在，该依赖已随 pnpm 原生发版迁移移除）。

### 5. server 的类型感知 lint 与 typeCheck：Oxlint + tsrs 后端（常驻门禁）

server 的 19 条 typescript-eslint 类型感知规则（14 条 error + 5 条 warn）整体从 ESLint
移到根 `oxlint.config.ts` 的 `apps/server/**` override。`options.typeAware: true` 是**根级全局选项**：
admin 等包的 `.ts` 也参与根规则里启用的类型感知规则（如白名单里的 `await-thenable` /
`no-misused-spread`）；`.vue` script 块才是盲区（tsrs 不解析 `.vue`，SFC 类型面仍由 `vue-tsc` 守）。
根 `devDependencies` 的 `tsrs`（本批新增，catalog 精确锁 7.1.0）提供 `tsrs-lint` 后端（Oxlint 1.92+
自动探测）——**不需要** `oxlint-tsgolint`，也没有升级 Oxlint / TypeScript。本批并非零依赖变更：
根新增 `tsrs`，catalog / lockfile 随 `@cloudflare/oxlint-config` 等依赖更新。

- **显式规则集合**：14 条 error（`await-thenable` / `dot-notation` / `no-floating-promises` /
  `no-for-in-array` / `no-implied-eval` / `no-misused-promises` / `no-unnecessary-type-assertion` /
  `promise-function-async` / `restrict-plus-operands` / `restrict-template-expressions` / `return-await` /
  `strict-boolean-expressions` / `switch-exhaustiveness-check` / `unbound-method`）+ 5 条 `no-unsafe-*`
  warn，options / severity 与原 antfu `tsconfigPath` 段逐项对齐。`typeAware` 是全局选项，但不代表
  所有类型感知规则都对全仓生效：`correctness` 自动附带的类型感知规则里，只有 `ADOPTED_PRESET_RULES`
  白名单采纳的规则在根级启用，其余在根规则段显式 `off`（最终清单见
  [ADR 0031](/content/adr/0031-rust-toolchain-migration.md) Decision 2.2）；server override 另按旧
  antfu 集合接管这 19 条。
- **ESLint 侧去重**：`eslint-plugin-oxlint` 读取同一份配置（`options.typeAware` 为 true 时也翻译类型
  感知规则），server 的 `ts/*` 类型感知规则全部关闭；`nest.ts` 同时去掉 `typescript.tsconfigPath`
  与 `no-unsafe-*` 的 warn 声明，不再启动 TypeScript project service。ESLint 仍负责语法规则、Vue
  模板、本地规则与 `no-restricted-imports` / `no-restricted-syntax` 分层禁令。**`.vue` script 块是
  type-aware 盲区**：tsrs 不解析 `.vue`，Oxlint 只 lint script 块，类型感知规则在那里只会假阴性；
  SFC 完整类型面仍由 vue-tsc 守。admin 等包的 `.ts` 照常参与根规则里启用的类型感知规则。
- **typeCheck 只在 server 与类型感知 lint 合跑**：`apps/server` 的 `types:check` 是
  `oxlint --type-check --quiet`，同一次 tsrs 分析同时给出类型诊断与类型感知 lint，失败即非零。
  **不能**在根 `oxlint.config.ts` 打开 `options.typeCheck`：实测全仓 `--type-check` 多出 150 条来自
  tsrs 不认 `.vue` / miniapp / SDK 配置文件的编译诊断（TS2307 / TS2591 / TS2769 等），且 overrides
  不能按目录关 typeCheck；Vue 包仍用 vue-tsc、其余 TS 包仍用 tsrs，`types:check:root` 保持 tsrs。
- **合跑前的 parity**：server 的 `tsrs --listFilesOnly` 1743 个文件 vs Oxlint `--debug=files` 1708 个；
  差的 35 个是 25 个手写 `.d.ts`（共享 ignore；`skipLibCheck: true` 下无诊断损失，另有 `lint:dts` 门禁）
  与 10 个 `dist-stage` 构建产物（共享 ignore，不是源码）。一次性探针（临时文件，已删除）：TS2322
  新旧同为 17:14（tsrs 退出 2 / Oxlint 退出 1）；floating promise 与 async callback where void expected
  在旧 ESLint 与新 Oxlint 下同规则命中、退出 1，列号只是规则归因点不同、行相同。
- **诊断对齐**：迁移前 server ESLint 有 121 条 warning（全部 `no-unsafe-*`）、`strict-boolean-expressions`
  0 命中；Oxlint 首跑同样 121 条（文件 / 行 / 规则逐条一致），另多 1 条 `pg` rows 的 any 赋值（已用泛型
  修复）与 1 条泛型 `T | null` 的 strict-boolean（保留原语义，按 owner 写 `oxlint-disable-next-line`）。
  `lint:oxlint` 去掉 `--quiet`：121 条 warning 保持原 ESLint 的可见性且不判红。
- **接线与实测**（本机 Windows）：`lint:oxlint`（prepush / CI / `pnpm check`）同时跑类型感知 lint
  （根级类型感知规则覆盖 `.ts`，server override 另含迁入的 19 条；4002 文件 / 3.4s）；`pnpm lint`
  仍是 ESLint 一条轨，server 的 `types:check` 由
  `pnpm types:check` / CI `Type check (affected)` / prepush `types` 段覆盖。无缓存全量 `turbo run lint`
  9m55s / 峰值约 11.9GB、server ESLint 由多分钟降到 58.4s（已无类型感知）；server `types:check`
  2.8s（旧的 `tsrs --noEmit` 为 2.7s）。绝对耗时随机器与代码变动，引用看判据与倍数。

### 5.1 Cloudflare Oxlint 预设试用

根配置从 `.oxlintrc.json` 迁到 `oxlint.config.ts`（官方 standalone 形态，无 Vite+），
`extends: [cloudflare]` 接 `@cloudflare/oxlint-config@0.4.0`（依赖 `@nkzw/oxlint-config@4.2.1`）。
预设的 peer 是 `oxlint ^1.94.0` / `tsrs ^7.1.0` / 可选 `vite-plus`：本仓实装 `1.99.0` / `7.1.0`，
**不升级 TypeScript、不引入 Vite+**；catalog 精确锁 + 根 devDependency + lockfile，安装通过
`minimumReleaseAge` / `trustPolicy` 供应链策略。`eslint-plugin-oxlint` 的去重段改用 jiti 同步加载
同一份 TS 配置（`buildFromOxlintConfig`），单一真源；`turbo.json` 的 `globalDependencies` 同步改名。
传给插件前会去掉会被项目 catch-all override 整表重置的预设 overrides（`toFinalOwnershipConfig`），
避免插件按 override 逐条翻译时把 ESLint 持有的 `prefer-rest-params` / `prefer-spread` 误关；
回归见 `tooling/eslint-config/oxlint-dedupe.test.ts`。

**项目侧必须覆写的预设默认值**（否则会缩窄 / 扩大既有检查）：

- 预设把 `categories.correctness` 设为 `off`、`options.typeCheck` 设为 `true`、
  `reportUnusedDisableDirectives` 设为 `error`；本仓恢复 `correctness: error`、保持 `typeCheck: false`
  （全仓 typeCheck 的 150 条误报见上），`reportUnusedDisableDirectives: allow`（既有指令归属 ESLint）。
- 预设把插件从基线 3 个扩到 8 个且 `plugins` 是并集；`correctness` 会顺带打开 import / vitest /
  jsx-a11y / react / promise 的 60+ 条规则（vitest 一组实测 3700+ 条）。这些规则在配置里逐条显式
  `off`，只保留白名单里的 `promise` 三条。
- 预设的 TS/test override 会关掉一批基线 core 规则（`constructor-super` / `no-undef` /
  `no-unreachable` 等），test override 还会放宽 `no-explicit-any` 等；项目侧在根规则与 catch-all
  override 末尾钉回「迁移前有效规则快照 + 白名单」，其余预设规则一律显式 `off`。对账判据是按文件
  合并 `oxlint --print-config` 的根规则与各 override 后的有效规则表：**非类型感知基线完整保留**；
  根级最终显式关闭 9 条类型感知规则（清单见
  [ADR 0031](/content/adr/0031-rust-toolchain-migration.md) Decision 2.2），server override 按旧 antfu
  集合接管 19 条；相对迁移前新增启用的是白名单里原本不在旧 `correctness` 类型感知集合内的规则：
  `typescript/use-unknown-in-catch-callback-variable`、`promise/no-multiple-resolved`、
  `promise/no-return-in-finally`、`promise/no-new-statics`、`no-warning-comments`。

**白名单采纳的预设规则**（`ADOPTED_PRESET_RULES`）：

- 实测命中并修源码：`typescript/await-thenable`（2 条，测试里对非 Promise 值 `await`）、
  `typescript/no-misused-spread`（5 条：`role.service` 的 DTO 展开改为显式 8 字段、两处测试里
  Storage / Error 实例展开、`prompt.ts` 字符串展开）、
  `typescript/use-unknown-in-catch-callback-variable`（7 条，`.catch((e: unknown))`）、
  `promise/no-multiple-resolved`（2 条：iOS 下载拒绝后未 `return` 会继续执行下载；
  wechat 测试的 `readJsonBody` 把 resolve 移出 try 并在 catch 里 return）。
- 零命中、作常驻护栏：`typescript/no-for-in-array`、`typescript/no-array-delete`、
  `typescript/no-duplicate-type-constituents`、`typescript/no-unsafe-unary-minus`、
  `promise/no-new-statics`、`promise/no-return-in-finally`、`no-warning-comments`（`@nocommit`）。
- **保留关闭**：`typescript/require-array-sort-compare` 实测 14 条全在测试断言里（`string[]` /
  可空字符串 / tuple 排序做集合比较，生产源码 0 条）；显式 `ignoreStringArrays: true` 也不能消除
  nullable/tuple 命中，改成 comparator 要动 10 个测试文件的断言排序语义，本批不做。
- 其余预设规则因「命中量超出本批可安全修复范围」保持关闭（明细与计数见
  [ADR 0031](/content/adr/0031-rust-toolchain-migration.md) Decision 2.2）：`no-floating-promises`
  71 条（server 已有，新增全在前端/包）、`no-misused-promises` 29 条、`no-unsafe-type-assertion`
  4781 条、全局 `no-unsafe-*` 约 1020 条、`no-promise-executor-return` 161 条等。

**实测（本机 Windows，无缓存）**：`oxlint` 由 `2.2s / 111 rules / 121 warnings / 0 errors` 变为
`3.2s / 124 rules / 121 warnings / 0 errors`（文件数随新增配置与测试增长；121 条 warning 全为
server `no-unsafe-*`，原样保留）。一次性探针
（后已删除）：`for...in` 数组与未标注 `: unknown` 的 `.catch` 回调在旧 `.oxlintrc.json` 下
**exit 0**，新 `pnpm walnut lint:oxlint` **exit 1**（`typescript(no-for-in-array)` 与
`typescript(use-unknown-in-catch-callback-variable)` 各 1 条）。

### 6. Git Hooks 门禁

钩子内容的唯一真源是根 `lefthook.yml`（2026-09-23 起由 lefthook 托管，替代 `simple-git-hooks`，见 [ADR 0018](/content/adr/0018-git-hooks-lefthook)）：

```yaml
# lefthook.yml —— 钩子内容进仓库，可被单测审计
pre-commit:
  jobs:
    - name: lint-staged
      run: pnpm exec lint-staged
commit-msg:
  jobs:
    - name: commitlint
      run: pnpm exec commitlint --edit {1}
pre-push:
  jobs:
    - name: prepush-gates
      run: pnpm --silent prepush        # 推送前门禁表（并行），见下
```

staged 文件的匹配规则仍在根 `package.json` 的 `lint-staged` 块（数组形态，**顺序即语义**：**格式化器收尾** —— 后跑的工具不得改写前跑工具的输出结构）。代码与数据文件分成两个**不相交**的 glob（lint-staged 的多个 glob 条目**并行**执行；重叠会 race，同一批 `.ts` 让两个会改文件的工具同时写）：

```jsonc
// package.json
{
  "lint-staged": {
    "*.{ts,tsx,vue,js}": [
      "oxlint --fix",
      "eslint --fix --concurrency=4",
      "oxfmt --write"
    ],
    "*.{json,yml,yaml}": [
      "eslint --fix --concurrency=4",
      "oxfmt --write"
    ]
  }
}
```

`.css` / `.scss` / `.html` 刻意不在 pre-commit 里：没有 fix 链路（postcss / html 无自动修复），由 pre-push 的 `format:check` 兜底。

> 2026-08-08 起：pre-push 增加了 `turbo boundaries`（tag 架构边界检查）；lint-staged 移除了无效的 `*.md` 条目（ESLint preset 关闭 markdown 处理器后该条目静默无效）。
> 2026-09-23 起：钩子改由 lefthook 托管，pre-push 收敛为单条 `pnpm --silent prepush`，并新增 `pnpm walnut hooks:check` 机械核对钩子是否真的装上。
> 2026-09-23 起：仓库级文件全部 `.mjs` → `.ts`，`prepush` 增加 `pnpm walnut lint:root`（glob 从 `*.mjs *.json *.yaml` 改为 `*.ts *.json *.yaml`）——根级配置此前不被任何门禁覆盖；lint-staged 的模式同步改为 `*.{ts,vue,js}`。
> 2026-11-27 起：格式化职责从 ESLint 拆到 oxfmt（三预设 `stylistic: false` + `eslint-config-prettier` 兜底）；推送前门禁表新增 `format` 段（`pnpm walnut format:check`）。
> 2026-11-28 起（R7 收口）：lint-staged 的**顺序改为 `oxlint --fix` → `eslint --fix` → `oxfmt --write`**（原先的「先格式化」会让 `eslint --fix` 的 import 改写逃过格式检查，pre-push 的 `format:check` 红）；glob 扩到 `.tsx` / `.json` / `.yml` / `.yaml`（JSON/YAML 只走 ESLint + oxfmt）。

分层策略：

| 时机 | 做什么 | 耗时 |
|------|--------|------|
| pre-commit | `oxlint --fix` → `eslint --fix` → `oxfmt --write` on staged files | 秒级 |
| commit-msg | commitlint 提交信息规范检查 | 秒级 |
| pre-push | 架构边界 + 根级文件 lint（`pnpm walnut lint:root`）+ 格式检查（`format` 段，`oxfmt --check`）+ 全仓库类型检查 + syncpack 依赖一致性 + actionlint + `pnpm change check`（fixed 组锁步） | 十秒级 |
| CI | boundaries + affected lint/typecheck/test + affected 自检 + syncpack + `pnpm change check` + build | 分钟级 |

## 没做什么 / 为什么

### oxlint / biome 的边界

oxlint 与 biome（Rust 写的极速 linter）对 Vue SFC（`.vue`）的支持仍不完整，所以**都不可能取代 ESLint**。本仓的用法是双轨：**oxlint 进 lint-staged 做第一道快速扫描**（位次在最前，紧跟 `eslint --fix` 与 `oxfmt --write`），Vue 模板、本地规则（`comment-rules` / `nest-local-rules` / `script-rules`）与 nest 的分层禁令继续留在 ESLint；server 的类型感知规则已移交 Oxlint + tsrs（见第 5 节）。biome 不用。配置形态见迁移评估文档。

#### `eslint-disable` 归属约定

双轨期一条规则**只有一个 owner**（Kibana 的原话是 "each rule runs in exactly one linter"）：
oxlint 已覆盖、ESLint 侧被 `off` 掉的规则，豁免注释写 `oxlint-disable-next-line`；
ESLint 独占的规则（Vue 模板、本地规则、nest 的分层禁令、`ts/*` 变体、`unused-imports/*`）
继续写 `eslint-disable*`。写反的后果不是「两边都不报」，而是**非 owner 那侧把指令判成未使用** ——
`eslint --fix` 会直接删掉它，删完 oxlint 立刻报红。

当前有三条规则**刻意留在 ESLint**：`no-control-regex`、`no-empty-pattern`、
`no-misleading-character-class`。现有代码里它们已有带理由的 `eslint-disable-next-line`
（`apps/e2e/tests/fixtures.ts`、`apps/server/apps/api/test/integration/helpers/seed-layer.ts`、
`tooling/eslint-config/comment-rules.ts`）；把 owner 换到 oxlint 会让 ESLint 先删指令、oxlint
随即报红 —— 这是双轨期唯一会「自动修复反而制造失败」的组合。同理，`no-unused-expressions` 与
`no-unused-vars` 的 owner 是 ESLint：它的 `ts/*` / `unused-imports/*` 变体看得见 TS 语义与
`.vue` 模板里的引用，oxlint 只 lint script 块。

### 不用 legacy `.eslintrc`

已全量迁移到 flat config。ESLint v10 将彻底移除对旧格式的支持。

---

## 关键文件

| 文件 | 作用 |
|------|------|
| [eslint.config.ts](https://github.com/walnut-admin/walnut-admin/blob/main/eslint.config.ts) | 根入口，委托给 `@walnut/eslint-config/base`；**同时是没有自己配置的包的生效配置**（ESLint 向上查找；包数以 `pnpm-workspace.yaml` 为准，不在这里抄） |
| [tooling/eslint-config/vue.ts](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/eslint-config/vue.ts) | 浏览器 + Vue 预设（admin / docs / ui） |
| [tooling/eslint-config/nest.ts](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/eslint-config/nest.ts) | 后端 NestJS 预设 |
| [tooling/eslint-config/nest-local-rules.ts](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/eslint-config/nest-local-rules.ts) | NestJS 装饰器排序等本地规则插件 |
| [tooling/eslint-config/script-rules.ts](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/eslint-config/script-rules.ts) | 脚本入口的两条本地规则（文件头 / 退出码四态），只作用于 `**/bin/*.ts` |
| [tooling/eslint-config/sort-ownership.ts](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/eslint-config/sort-ownership.ts) | 排序所有权（三个预设共用）：关 `perfectionist/sort-imports`、`package.json` 的窄版 `jsonc/sort-keys` |
| [tooling/eslint-config/base.ts](https://github.com/walnut-admin/walnut-admin/blob/main/tooling/eslint-config/base.ts) | 平台无关基线预设（根入口 + 其余 TS-only 包）；显式开 `pnpm: true` 以保住 catalog 规则 |
| [.oxfmtrc.json](https://github.com/walnut-admin/walnut-admin/blob/main/.oxfmtrc.json) | oxfmt 配置（格式与排序的唯一真源：缩进 / 引号 / 打印宽度 / 尾逗号 / `sortPackageJson` / `sortImports` + `ignorePatterns`） |
| [lefthook.yml](https://github.com/walnut-admin/walnut-admin/blob/main/lefthook.yml) | git 钩子唯一真源（pre-commit / commit-msg / pre-push） |
