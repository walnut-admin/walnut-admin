# ADR-0031: 前端工具链 Rust 化：oxfmt / oxlint / tsdown / tsrs / TNB

**Date:** 2026-11-28
**Status:** Accepted

> **与 ADR 0014 的关系**：本篇**取代** [ADR 0014](./0014-eslint-config-strategy.md)
> Decision 3 中「格式化由 ESLint 的 stylistic 规则承担、没有 `eslint-config-prettier`、没有
> `format` / `format:check` 脚本」的口径，以及 Decision 2 中「暂不引入 oxlint」的口径。
> ADR 0014 原文按 ADR 不回溯的惯例**不改**；它关于「共享配置包 + 三预设 + ESLint 负责非格式规则」
> 的结构决定继续有效。ADR 0014 的 `**Status:**` 保持 `Accepted`，其头部已同步加
> `Partially superseded by` 注记、索引「部分取代 / 推进关系」已登记；Decision / Alternatives 原文不改。

## Context

迁移前的四条事实决定了这次换代的形状：

1. **格式化没有独立工具**。`@stylistic` 规则 + antfu 的排版规则 + perfectionist 的 import / export
   排序共同承担「格式」职责，仓库里没有 Prettier，`lint-staged` 只跑 ESLint（ADR 0014 的原口径）。
   于是「格式对不对」与「规则过不过」共用一条退出码，也共用一份缓存。
2. **lint 只有 ESLint 一条轨**。ESLint 10 flat config + `@antfu/eslint-config` 8，三个预设
   （`base` / `vue` / `nest`），另有手写本地规则；`nest` 预设开类型感知 lint 与分层
   `no-restricted-imports`。Vue 模板、UnoCSS 与 `.yml` / `.toml` / `.json` 的覆盖面都在这条轨上。
3. **类型检查是三条 JS 路径**。admin 走 `vue-tsc --noEmit`，server 走独立 tsconfig 的
   `tsc --noEmit`（ADR 0012），其余包走共享预设的 `tsc --noEmit`；catalog 锁 `typescript` 6.0.3。
   任何一条都没有 TS7 路径：裸装 `typescript@7` 会同时打断 nest CLI（`assertProgrammaticApiIsSupported`
   守卫，`nest build` exit 1）与 vue-tsc（`@volar/typescript` 的 peer 是 `typescript < 7`）。
   此外 TS7 把 `baseUrl` 判成 TS5102 硬错误，而迁移前全仓多数 tsconfig 都写着它。
4. **共享包的构建管线是 Vite lib 模式**。`@walnut/contract` 与 `@walnut/utils` 产 CJS，
   `vite-plugin-dts` 产出的 `dist/*.d.ts` 是无人消费的占位，`types` 条件一直指源码；contract 的
   `dist/index.cjs` 由手写 barrel 覆盖，`exports` 是五个条件的手写契约，后端大量 `require` 依赖
   `dist/*.cjs`。

目标架构因此不是「把七个组件一起换」，而是按**职责边界**分四块换实现、按**引擎与外壳**分层升级：
格式交给 oxfmt；lint 由 oxlint 做 correctness 快速通道、ESLint 保留它独有的面；共享包 CJS 构建交给
tsdown；类型检查一侧用 tsrs 做诊断快查、另一侧用 TNB（classic API 外壳 + tsgo 引擎）把
`typescript` 包面整体升到 7.x 引擎。Node 24 原生类型剥离与 `erasableSyntaxOnly` 的边界不变。

## Decision 1: 格式化只有一个真源 —— oxfmt

**格式的唯一真源是 oxfmt**（catalog 精确锁 `0.80.0`），ESLint 退出格式职责：

- 根 `.oxfmtrc.json` 的取值：`semi: false` / `singleQuote: true` / `tabWidth: 2` /
  `printWidth: 100` / `trailingComma: all`。`printWidth` 取 oxfmt 默认值 100（Prettier 是 80），
  首轮全仓重排的一次性大 diff 已接受，且首轮格式化单独成提交、不含逻辑改动。
- **排序（2026-11-28 最终决策，全开）**：`sortPackageJson: true`、`sortImports` 全量开启
  （groups 逐组复刻 antfu / perfectionist 8.2.0 + `newlinesBetween: false` +
  `partitionByNewline: true`）。ESLint 侧相应地只关两处、不移交三样：
  `perfectionist/sort-imports` 关闭（语句级 import 归 oxfmt）；
  `jsonc/sort-keys` 对 `package.json` **窄版保留** —— 只留 `exports` 条件序
  （types → import → require → default）与 `resolutions` / `pnpm.overrides` 的 asc，
  根键序交 oxfmt（oxfmt 不排 exports 子键、也不排 overrides 子键）；
  `sort-named-imports` / `sort-named-exports` / `sort-exports` 留 ESLint
  （oxfmt 的 `sortImports` 只排 import **语句**）。回滚必须成对：`.oxfmtrc.json` 的开关与
  `tooling/eslint-config/sort-ownership.ts` 的关闭，单改一边会互相改回去。
- 三个预设（`base` / `vue` / `nest`）的 `@antfu/eslint-config` 选项统一 `stylistic: false`，
  末尾接 `eslint-config-prettier/flat` 兜底，防止残留格式规则与 oxfmt 互相改回去。
- 门禁：`pnpm walnut format:check`（`oxfmt --check .`）进**推送前门禁表**的 `format` 段、
  发版电池与 CI 的 `Format check (oxfmt)` 步骤；pre-commit 的 `lint-staged`
  顺序固定为 `oxlint --fix` → `eslint --fix` → `oxfmt --write`。
  **格式化器必须收尾**（不是「先格式化再 lint」）：后跑的工具不得改写前跑工具的输出结构 ——
  `eslint --fix` 会拆 / 合并 import 语句（如把 `import { type X }` 拆成 `import type`），
  oxfmt 再按 `sortImports` 重排；顺序反过来时最终文本不满足格式判据，pre-push 的
  `format:check` 直接红（2026-11-28 实测：旧顺序跑完后 `oxfmt --check` exit 1）。
- ignore 面与「机器写的文件」同口径：构建产物、`env-local/`、lockfile、`openapi.json`、
  `packages/generated/api-types/src/schema.d.ts`（只忽略那一个生成物，包内手写文件照常受检）、
  admin 的生成声明、`.changeset/ledger.yaml`、`.vscode/settings-dev.schema.json`、
  第三方 vendor 资产，以及**首轮不碰 `*.md` / `*.hbs`**（VitePress 的自定义块与 Handlebars 的
  模板语义风险高，markdown 另开一轮单独验证；`.hbs` 走 oxfmt 的 Glimmer 路径会删 DOCTYPE，
  模板语言一律不进格式化面）。
- 0.x 纪律：精确锁版本；出问题**回退版本号**，不是撤门禁；升级单独成批、逐 key 对照当版文档。

## Decision 2: lint 双轨 —— oxlint 做 correctness 兜底，ESLint 保留独有面

两轨的分工是**规则所有权**，不是「谁快谁上」：

- oxlint（catalog 精确锁 `1.95.0`，与 `eslint-plugin-oxlint` 锁步）用
  `.oxlintrc.json` 的 `categories: { correctness: 'error' }` 兜底，只加少量显式增量规则；
  不手抄几百条规则。每条被关掉的规则都在文件里写明理由（ESLint 侧未启用、选项口径不一致，
  或该规则已有 `eslint-disable` 豁免）。
- **留在 ESLint 的面**：Vue 模板（oxlint 官方兼容矩阵明示只 lint `.vue` 的 script 块）、
  本地规则（`tooling/eslint-config/` 的 `comment-rules.ts` / `script-rules.ts` /
  `nest-local-rules.ts`，含 `walnut-comment/no-emoji`、`walnut-comment/no-temporary-comment`、
  `walnut-comment/comment-max-lines`、`walnut-script/script-header`、
  `walnut-script/script-exit-code`、`local/sort-nestjs-decorators`、
  `local/no-cross-lib-relative-import`、`local/no-native-swagger-dto-types`），以及 nest 的分层禁令
  （`FlatConfigComposer.append()` 叠加的 fail-closed `no-restricted-imports` 没有对应物）。
  `local/no-native-swagger-dto-types` 只查 `*.dto.ts` 中对 `@nestjs/swagger` 原生 `PickType` /
  `PartialType` 的导入，要求改用 `@walnut-server/utils/dto` 的 `RealPickType` / `RealPartialType`；
  wrapper 自身（`apps/server/libs/utils/src/dto.ts`）不在范围内。
  **2026-12-28 更新**：nest 的**类型感知**部分已从「留在 ESLint」改为迁入 Oxlint + tsrs，见
  Decision 2.1；分层禁令仍留在 ESLint。
- **去重是两段式**：三个预设经 `eslint-plugin-oxlint` 的 `buildFromOxlintConfigFile('.oxlintrc.json')`
  取同一份配置 —— ignores 段并进 flat config 最前的 `ignores`，rules 段放在各包配置之后、
  prettier 兜底**之前**的最后一层。**只关规则、不摘插件注册**（否则历史指令会报 unknown rule）。
- **`eslint-disable` 归属约定**：一条规则只有一个 owner，豁免注释必须写给 owner。
  oxlint 拥有的规则（含 2026-12-28 起 server 的类型感知规则）写 `oxlint-disable-next-line`；
  ESLint 拥有的规则（Vue 模板、本地规则、分层禁令、语法级 `ts/*` 变体、`unused-imports/*`）仍写 `eslint-disable*`。反向写法会让
  owner 那侧看不到豁免、而非 owner 侧把指令判成 unused 并被 `--fix` 删掉。当前有三条规则
  （`no-control-regex` / `no-empty-pattern` / `no-misleading-character-class`）因此**刻意留在
  ESLint**：ESLint 侧已有带理由的 `eslint-disable-next-line`，把 owner 换到 oxlint 会让 ESLint
  先删指令、oxlint 随即报红 —— 这是双轨期唯一会「自动修复反而制造失败」的组合。
- 接线与缓存：`lint:oxlint` 在 CI（`--quiet --format=github`）、lint-staged 与 **prepush 门禁表的
  `lint:oxlint` 段**里跑（2026-11-28 批次 9B 进表）；门禁只认 `--quiet` 不带 fix 的形态
  （`--fix` 的退出码不可信，有「修完仍有错却退出 0」的实录）。`.oxlintrc.json` 登记进根
  `turbo.json` 的 `globalDependencies`（ESLint 侧会读它，不登记就会出现「改了配置、缓存回放旧结论」的假绿）。
- **覆盖面收窄一处（`**/*.d.ts`）**：`**/*.d.ts` 在 oxlint 与 ESLint 的共享 ignore 段里，
  两边都**不 lint 任何手写 d.ts**（迁移前 ESLint 是查的）。这是有意的取舍：oxlint 的
  correctness 对声明文件只产生噪音，而手写 d.ts 的类型正确性由 `tsrs` / `vue-tsc` /
  `types:check` 与 `lint:dts`（`check-handwritten-dts`）门禁承接，emoji 检查由 `lint:emoji`
  按扩展名兜住 —— 覆盖面收窄但不失守。要恢复风格检查，就在 `.oxlintrc.json` 与各预设里
  同时去掉这条 ignore（两边必须成对）。
- **owner 空档一处（`no-empty-pattern` @ `apps/server`）**：该规则在 nest 预设迁移前就是 `off`
  （`--print-config` 实测），oxlint 侧同样 `off` ⇒ **server 上这条规则无 owner**。这是迁移前的
  既有状态，不是本批制造的空档；要启用就同时改 `.oxlintrc.json` 的 `apps/server/**` override 与
  nest 预设，并给现有豁免注释换 owner。

### 2.1 2026-12-28 更新：server 的类型感知 lint 与 typeCheck 迁入 Oxlint（tsrs 后端）

用户批准在**不引入 Vite+**、**不升级 TypeScript**、**不删除 ESLint** 的前提下启用 Oxlint 的类型感知。
实际安装的 Oxlint 1.99.0 原生支持 `--type-aware` / `--type-check` 与配置
`options.typeAware` / `options.typeCheck`；根 `devDependencies` 的 `tsrs`（本批新增，catalog 精确锁
`7.1.0`）提供 `tsrs-lint` 后端（Oxlint 1.92+ 自动探测；实测 `oxlint --type-aware` 在 server 上可用）。
**无需安装 `oxlint-tsgolint`，也无需升级 Oxlint / TypeScript；但本批并非零依赖变更**：根新增
`tsrs`，`catalog` / lockfile 还随 `@cloudflare/oxlint-config` 与 Browser Mode 依赖
（`playwright` / `@vitest/browser-playwright` / `vitest-browser-vue`）更新，`@walnut/eslint-config`
新增 `jiti` 依赖（catalog 已有）。

- **配置**：`.oxlintrc.json` 打开 `options.typeAware: true`，在 `apps/server/**` override 里显式启用
  原 antfu `tsconfigPath` 段的 19 条规则（14 条 error + 5 条 `no-unsafe-*` warn，选项与 severity
  逐条对齐：含 `dot-notation` 的五个开关、`return-await: in-try-catch`、
  `strict-boolean-expressions: { allowNullableBoolean: true, allowNullableObject: true }`）。
  打开 `typeAware` 后 `correctness` 类别会**自动**再多开 15 条类型感知规则；其中 9 条本仓 ESLint
  从未启用（全仓实测多 351 条 finding、server 37 条），因此在该子批次的根规则段显式 `off`，只让
  server override 接管原有集合 —— 该子批次是**换引擎与所有权，不换规则集合**（2.2 的预设白名单
  后来启用了这 9 条中的部分规则，最终以 `oxlint.config.ts` 为准）。
- **ESLint 侧**：`eslint-plugin-oxlint` 读取同一份 `.oxlintrc.json`（`options.typeAware: true` 时也会
  翻译类型感知规则），把 server 的 `ts/*` 类型感知规则关掉；`nest.ts` 同时移除
  `typescript.tsconfigPath`、`ts/no-unsafe-*` 的 warn 声明，并显式关掉回落的 core `dot-notation` /
  `no-implied-eval`。ESLint 不再启动 TypeScript project service；仍保有语法规则、Vue 模板、本地
  规则、`no-restricted-imports` / `no-restricted-syntax` 分层禁令。`no-unsafe-*` 的 121 条 warning
  由 Oxlint 复现（逐条文件 / 行 / 规则一致）；`lint:oxlint` 去掉 `--quiet` 以保留 warning 可见性且不判红。
- **typeCheck**：只有 `apps/server` 的 `types:check` 改为 `oxlint --type-check --quiet`（同一次 tsrs
  分析同时给出类型诊断与类型感知 lint）；Vue 包仍 `vue-tsc`、其余 TS 包仍 `tsrs`。**没有**在根
  `.oxlintrc.json` 设 `options.typeCheck: true`：实测全仓 `--type-check` 多出 150 条编译诊断，全部来自
  tsrs 不认 `.vue` 的项目（TS2307/TS2591 等）与 SDK 的 `tsdown.config.ts` / `vitest.config.ts`
  （不在 tsconfig `include` 内导致 TS2769/TS2353）；`OxlintOverride` schema 没有 `options`，无法按目录
  关 typeCheck。**因此在 parity 之前不能用它替换 `vue-tsc` / 其余 `types:check`。**
- **替代前的 coverage / 诊断 parity**：server 的 `tsrs --listFilesOnly` 1743 个文件 vs Oxlint
  `--debug=files` 1708 个；差的 35 个是 25 个手写 `.d.ts`（共享 ignore；server `skipLibCheck: true`
  无诊断损失，另有 `lint:dts` 门禁）与 10 个 `dist-stage` 构建产物（共享 ignore，不是源码）。一次性
  探针：TS2322 新旧同位置（tsrs exit 2 / Oxlint exit 1）；floating promise、async callback where
  void expected 旧 ESLint 与新 Oxlint 同规则命中、exit 1；两个探针文件已删除。
- **实测（本机 Windows，2026-12-28）**：无缓存全量 `turbo run lint` 9m55s / 峰值约 11.9GB（33 包，
  0 errors / 121 warnings）→ 迁移后 server 单包 ESLint 58.4s（无类型感知）、根 `oxlint` 3.4s
  （4002 文件；`typeAware` 是根级全局选项，admin 等 `.ts` 也参与根规则里启用的类型感知规则，
  `.vue` script 块因 tsrs 不解析 `.vue` 是盲区；迁入的 19 条类型感知规则与 `typeCheck` 只在
  server 打开）；server `types:check` 2.8s（旧 `tsrs --noEmit` 2.7s）。
  净收益来自 ESLint 类型感知阶段的移除；代价是 `types:check` 与 `lint:oxlint` 各跑一次 server 的
  类型感知分析（合计仍远低于原 ESLint 单段）。

### 2.2 2026-12-28 更新：试用 @cloudflare/oxlint-config@0.4.0（AI 代码护栏）

用户批准 Ask first「Put guardrails on AI-written code」。本节起 Oxlint 配置迁到根
`oxlint.config.ts`；上文提到的 `.oxlintrc.json` 均指迁移前形态。试用的预设是
`@cloudflare/oxlint-config@0.4.0`（依赖 `@nkzw/oxlint-config@4.2.1`）。

**兼容性与安装**：预设 peer 为 `oxlint ^1.94.0`（可选）、`tsrs ^7.1.0`（可选）、`vite-plus >=1.7.0`
（可选）；本仓实装 Oxlint `1.99.0`、tsrs `7.1.0`，**不安装 Vite+、不升级 TypeScript / Oxlint**。
预设 0.4.0 发布于 2026-12-23，满足 `minimumReleaseAge: 1440`；按仓库依赖纪律写入
`pnpm-workspace.yaml` catalog 精确版与根 `devDependencies`（`@cloudflare/oxlint-config: 0.4.0`），
`pnpm install` 通过 `blockExoticSubdeps` / `minimumReleaseAge` / `trustPolicy: no-downgrade`，
未新增例外或 override。`pnpm walnut audit:check` 通过（无新增漏洞条目）。

**接入形态**：

- 根 `.oxlintrc.json` 删除，改为官方 standalone 的 `oxlint.config.ts`：
  `extends: [cloudflare]`，并按 README 把预设 `env`（browser / builtin / es2024 / node）与
  `ignorePatterns`（`**/node_modules/**`）合并进根配置；项目原有 17 条 ignore、globals 语义与
  override 保留。`turbo.json` 的 `globalDependencies` 由 `.oxlintrc.json` 改为 `oxlint.config.ts`。
- ESLint 侧去重（`tooling/eslint-config/base.ts`）原先用 `buildFromOxlintConfigFile` 读 JSONC；
  `eslint-plugin-oxlint@1.99.0` 的 JSONC `extends` 不支持 JS/TS 配置、`buildFromConfigFile` 是异步的，
  而各包 `eslint.config.ts` 是同步调用预设工厂。因此改用 `buildFromOxlintConfig` + `jiti` 同步加载
  同一份 `oxlint.config.ts`（`jiti` 加进 `@walnut/eslint-config` 的 dependencies，catalog 已有）。
  插件对每条 override 各自从空表翻译，预设 TS override 生成的 `prefer-rest-params` /
  `prefer-spread` `off` 不会被后置的项目 catch-all override 撤回；`toFinalOwnershipConfig` 因此
  不再把会被 catch-all 整表重置的预设 overrides 交给插件，只保留最终根规则表与项目自有 override。
  `--print-config` 实测：新采纳的 `ts/await-thenable`、`ts/no-misused-spread`、
  `ts/use-unknown-in-catch-callback-variable`、`promise/no-multiple-resolved` 在 ESLint 侧为 `0`，
  原本归 ESLint 的 `no-control-regex` 仍为 `2`，`prefer-rest-params` / `prefer-spread` 恢复为 `2`，
  既有 `no-console` 仍为 `0`（回归测试 `tooling/eslint-config/oxlint-dedupe.test.ts`）。
- **预设默认值的项目覆写**：预设把 `categories.correctness` 关掉（`off`）、`options.typeCheck`
  打开（`true`）、`reportUnusedDisableDirectives` 设为 `error`；项目侧恢复 `correctness: error`、
  `typeCheck: false`（全仓 typeCheck 会多 150 条 tsrs 对 `.vue` / SDK 配置的误报，见 2.1）、
  `reportUnusedDisableDirectives: 'allow'`（迁移前未开启，既有 `eslint-disable*` 归 ESLint 持有）。
- **预设的插件扩张**：`plugins` 从基线 3 个（unicorn / typescript / oxc）扩到 8 个
  （+ import / vitest / jsx-a11y / react / promise），且 Oxlint 的插件是并集、项目侧 `plugins`
  收不回去。`correctness: error` 会顺带启用新插件的 correctness 规则（`--print-config` 实测
  多 60+ 条；其中 vitest 规则全仓一次报 3700+ 条，主要是 `require-mock-type-parameters` 等与
  本仓测试写法不符）。本项目把这些规则逐条显式 `off`，只保留白名单里的 `promise` 三条；
  `jsPlugins`（预设的 @nkzw / quality / no-only-tests）因未采纳任何规则仍会加载（`jsPlugins: []`
  被 extends 并集忽略）；整次 `oxlint` 实测开销 +0.7–1.0s（3.2s vs 2.2s），未对单个因素做归因。
- **预设 override 与既有规则的冲突**：预设的 TS override 把一批 core / TypeScript 规则（`constructor-super` /
  `getter-return` / `no-undef` / `no-unreachable` 等）关掉、test override 又把 `no-explicit-any`
  等按测试放宽。项目侧在根规则与 catch-all override 末尾各写一遍 `finalOverrideRules`：
  迁移前的显式规则与选项（`baselineRules`）＋旧 `correctness` 展开出的 core / oxc / typescript /
  unicorn 规则（`baselineCorrectnessRules`）＋白名单 `ADOPTED_PRESET_RULES`；其余预设规则
  （含预设 override 里的别名）一律显式 `off`，server 另有 `serverRules` override。**对账判据是
  `oxlint --print-config <file>` 的根规则表按文件合并各 override 后的有效规则表**，不看旧配置的
  手写条数：
  - 根级非类型感知基线全部保留（级别与选项不变）；
  - `typeAware` 是根级全局选项，旧 `correctness` 自动给出的类型感知集合不再全量继承：根级最终
    显式 `off` 的是 `no-base-to-string` / `no-floating-promises` / `no-implied-eval` /
    `no-meaningless-void-operator` / `no-redundant-type-constituents` /
    `no-useless-default-assignment` / `require-array-sort-compare` /
    `restrict-template-expressions` / `unbound-method`；server override 按旧 antfu 集合启用
    19 条类型感知规则，其中 `no-floating-promises` / `no-implied-eval` /
    `restrict-template-expressions` / `unbound-method` 在根级是 `off`，只在 server 打开；
  - 相对迁移前，根级新增启用的规则只有：`typescript/use-unknown-in-catch-callback-variable`、
    `promise/no-multiple-resolved`、`promise/no-return-in-finally`、`promise/no-new-statics`、
    `no-warning-comments`（白名单里其余采纳项原本已在旧 `correctness` 的类型感知集合内）。

**本批启用 / 关闭与实测 findings**（rules 逐条以 `oxlint -D <rule>` 或临时配置试跑后决定）：

| 规则                                                                                                          | 处理                                             | 新增 findings      | 说明                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `typescript/await-thenable`                                                                                   | 启用（预设选项 `allowMixedPromiseArrays: true`） | 2                  | admin 两个测试 helper 的 `handler` 声明为同步返回却被 `await`；把返回类型改为同步/ Promise 联合后修复                                                                                                                            |
| `typescript/no-misused-spread`                                                                                | 启用                                             | 5                  | `role.service.ts` 的 `{ ...dto }` 改为显式 8 字段；admin 测试的 Storage 展开改用 `Object.entries`；storage 测试的 Error 展开改用 `Object.assign`；`tooling/scripts/src/lib/prompt.ts` 的字符串展开改 `Array.from`                |
| `typescript/use-unknown-in-catch-callback-variable`                                                           | 启用                                             | 7                  | e2e 5 个脚本、server 集成测试 1 处、`packages/platform-web/client/src/queue.ts`；`.catch((e: unknown) => …)`，测试里的断言类型收窄同步调整                                                                                       |
| `promise/no-multiple-resolved`                                                                                | 启用                                             | 2                  | `download.ts` 的 iOS 分支 reject 后补 `return`（原先会继续执行下载并 resolve）；wechat stub 的 `readJsonBody` 解析移出 try，catch 里 reject + return                                                                             |
| `typescript/no-for-in-array` / `no-array-delete` / `no-duplicate-type-constituents` / `no-unsafe-unary-minus` | 启用                                             | 0                  | 高价值正确性护栏，作常驻防回归                                                                                                                                                                                                   |
| `promise/no-new-statics` / `promise/no-return-in-finally`                                                     | 启用                                             | 0                  | 同上                                                                                                                                                                                                                             |
| `no-warning-comments`（`@nocommit`）                                                                          | 启用                                             | 0                  | 与 ESLint 的 TODO 注释规则互补，专查 AI 遗留的 `@nocommit`                                                                                                                                                                       |
| `typescript/require-array-sort-compare`                                                                       | **关闭**                                         | 14（全在测试）     | 生产源码 0 命中；14 条是测试断言里对 `string[]` / `(string \| undefined)[]` / tuple 数组排序做集合比较。显式 `ignoreStringArrays: true` 仍不能消除（nullable/tuple）；改 comparator 会触碰 10 个测试文件的断言语义，收益不匹配。 |
| `typescript/no-floating-promises`                                                                             | 关闭（server 仍开）                              | 71（server 外）    | server override 继续启用（既有）；全局打开会多 71 条（admin 25、docs 18、miniapp 15、platform-web 8、e2e 5），本批无力逐条确认后修                                                                                               |
| `typescript/no-misused-promises`                                                                              | 关闭（server 仍开）                              | 29                 | admin 19 等；预设还把它从 `checksVoidReturn: true` 放宽为 `false`，与既有选项也不一致                                                                                                                                            |
| `typescript/no-unsafe-type-assertion`                                                                         | 关闭                                             | 4781               | server 2881、e2e 368、admin 276、tooling/scripts 270 等；量级不适合本批                                                                                                                                                          |
| `typescript/no-unsafe-*`（全局）                                                                              | 关闭（server 仍 warn）                           | 约 1020 新增       | assignment 303、member-access 350、call 233、return 68、argument 66；server 的 121 条 warning 原样保留                                                                                                                           |
| `typescript/no-unnecessary-type-assertion`                                                                    | 关闭（server 仍开）                              | 272（server 外）   | 多为可安全移除的断言，但改动面超出本批                                                                                                                                                                                           |
| `typescript/return-await` / `no-base-to-string` / `no-meaningless-void-operator` / `unbound-method`           | 关闭                                             | 99 / 173 / 26 / 21 | 大部分是既有写法的风格化收紧，不是可立即确认的缺陷                                                                                                                                                                               |
| `no-promise-executor-return`                                                                                  | 关闭                                             | 161                | 广泛但多为 `setTimeout` 式 executor 返回值的无害写法                                                                                                                                                                             |
| `unicorn/prefer-set-has`（全局）等规则                                                                        | 关闭                                             | 13 等              | 性能风格类；server 的该规则仍开                                                                                                                                                                                                  |

**实测读数（本机 Windows，2026-12-28，无缓存）**：

- 基线：`oxlint` exit 0，`Found 121 warnings and 0 errors`，`Finished in 2.2s on 4003 files with
  111 rules using 12 threads`（整命令 wall 2.52s；`--debug=files` 4002 个源文件：.ts 3612 /
  .vue 386 / .tsx 4，另 1 行为汇总）。
- 迁移 + 修复后：exit 0，121 warnings / 0 errors，`3.2s on 4005 files with 124 rules`
  （3 次 3.13–3.26s；较基线多出的是 `oxlint.config.ts` 与新增的回归测试等文件）；`--print-config`
  输出根规则表与各 override（含显式 off 的预设规则），**按文件合并后的有效规则表**才是对账口径；
  `lint:oxlint` 与 prepush/CI 命令同为该配置。
- 一次性探针（临时文件，已删除）：`for (const key in values)`（数组）与未标注 `: unknown` 的
  `.catch((error) => …)` 在旧 `.oxlintrc.json` 下 `Found 0 warnings and 0 errors`（exit 0），
  在新 `pnpm walnut lint:oxlint` 下 exit 1，`typescript(no-for-in-array)` 于
  `packages/platform-any/utils-core/src/__oxlint_guard_probe__.ts:3:28`、
  `typescript(use-unknown-in-catch-callback-variable)` 于同文件 9:19，各 1 条；
  `oxlint.probe-old.json` 与探针文件均已删除，清理后 `pnpm walnut lint:oxlint` exit 0。
- 结论：**以前没发现的问题确实存在**——已修 16 条真实 findings（含 iOS 下载的重复 settle、
  DTO 展开丢原型、e2e/server 未标注 unknown 的 catch 回调），另有 71 floating promise 等
  高量规则留作下一批；预设最危险的部分（关掉 `correctness`、打开全仓 `typeCheck`、扩插件）
  都被项目侧显式覆写并逐条对账，没有伪绿。

## Decision 3: 共享包 CJS 构建交给 tsdown，对外契约手写不动

`@walnut/contract` 与 `@walnut/utils` 的构建从「Vite lib 模式 + `vite-plugin-dts` + 手写 barrel」
换成 tsdown（catalog 精确锁 `0.23.7`），两支 `tsdown.config.ts` 共享同一组决定：

- `format: ['cjs']`，`minify: false` —— CJS 产物**不开压缩**：压缩后的 re-export 对
  cjs-module-lexer 不可见，ESM 侧具名导入会静默丢失。
- `dts: false` —— `types` 条件指源码，`dist` 的 d.ts 没有消费者；顺带绕开 rolldown-plugin-dts
  的已知坑。
- `exports: false` —— 五条件 `exports`（`source` / `types` / `import` 指源码，`require` / `default`
  指 CJS）的形状生成器表达不了，**手写不动**，也不交给 tsdown 生成。
- **barrel 保留**：contract 的 `build` 是 `tsdown && node scripts/build-barrel.ts`，手写
  `dist/index.cjs` 的语义继续由该脚本承担；`entries.drift.test.ts` 改成解析 `tsdown.config.ts`
  的 entry 表，继续把「entry ⇄ `src` 文件 ⇄ barrel ⇄ `exports` 键」的缺口变成红测试。
- `outputOptions` 显式 `exports: 'named'` / `esModule: true` / `strict: true`
  （rolldown 默认的 `if-default-prop` 不会给纯具名导出入口带 `__esModule`）；
  `deps.neverBundle` 保持 `easy-fns-ts` external；`publint` / `attw` 关闭
  （`exports` 指 `.ts` 时两者必然假阳性）。
- 0.x 纪律：精确锁版本，升级单独成批并跑完全套验收（CJS 在 tsdown 里是维护模式，靠实测不靠承诺）。

## Decision 4: 类型检查拆成「诊断快查」与「引擎升级」两条，互不替代

### 4.1 诊断侧：tsrs 已整批转正（`7.1.0`，精确锁）

tsrs 是 tsc 的 Rust 移植、也是独立的检查 CLI；它自带编译器，不读 `typescript` 包。

- **锁精确版本、禁用范围**：`tsrsN` 的版本文本排序最多到 tsrs9，registry 也没有 `next` tag，
  写范围会在跨 N 时排序错乱。catalog 现锁 `tsrs: 7.1.0`（2026-12-21 由 `7.1.0-beta.tsrs5`
  升级）；beta 期该包改用 GitHub Actions OIDC 发布，pnpm 的 `no-downgrade` 把「发布者从个人
  账号换成 OIDC」判成 possible package takeover，曾逐版本登记 `trustPolicyExclude`；7.1.0 起
  该豁免已移除，策略本身不关。同一张表里其余条目是 2019-2024 年发布、provenance 机制尚未普及
  的历史版本，同样**逐条豁免而非整体关闭策略**。
- **已整批转正（2026-11-28，`6e0e68db`）**：所有非 Vue 的 TS 包 `types:check` 主脚本就是
  `tsrs --noEmit --pretty` —— server、e2e、api-types、contract、utils-core、client、http、
  scripts、release、vite-config、vitest-config、eslint-config，以及后补的
  `packages/platform-any/types`、`@walnut/commitlint-config`；根 `types:check:root` 同为
  `tsrs -p tsconfig.json`。影子期的 `types:check:tsrs` 脚本、turbo 影子任务、CI 的
  `continue-on-error` 步骤与命令表条目全部退役；**转正只换检查命令**，回滚是一行：把命令指回 tsc。
  **2026-12-28 更新**：server 的 `types:check` 已换成 `oxlint --type-check --quiet`（与类型感知
  lint 合跑在同一次 tsrs 分析里，见 Decision 2.1）；其余非 Vue TS 包仍为 `tsrs --noEmit --pretty`，
  根 `types:check:root` 仍为 `tsrs -p tsconfig.json`。
- **缓存分离**：server 的 `tsBuildInfoFile` 指向 `node_modules/.cache/tsrs/` —— tsrs 写 Go 格式
  的 buildinfo，不能与 TS6 的 buildinfo 共用路径；本地 `typecheck:watch` 仍由 tsc 承担。
- **随机失败按「记录、不加门禁」处理**：issue #1114 记录约 1% 的随机失败，影子期只跟踪、
  不加同 commit 双跑门禁；转正后若出现可复现的失败模式再复评。本地 `typecheck:watch`
  **永久留 tsc**（Windows 上 tsrs 的 watch 是 NotImplemented、退出码 5，且缺 fswatch 后端与
  LSP watchdog）。

### 4.2 引擎侧：`typescript` 包面换成 TNB，引擎全面 7.x

TNB（typescript-native-bridge）对外是 classic 6.0.3 API 外壳，对内是进程内 Go tsgo 7.0.2 引擎；
消费者继续 `require('typescript')`，拿到的却是 7.x 引擎。接入方式是 **catalog + overrides 双改**：
只改 catalog 时，未在 `package.json` 直接声明 `typescript` 的包仍会解析到 stock TS，而 nest CLI
从仓库根解析，必须拿到同一包面。版本 `6.0.3-bridge.19.tsgo.7.0.2` 精确锁（桥接串自带 tsgo 版本，
写范围会在跨 N 时误升到另一版 tsgo）。

- **nest-on-TNB PoC 五项全绿**（2026-11-28 实测）：`nest build` 通过（SWC 编译产物与
  `verify-build-assets` 均正常）、`nest start --watch` 成功启动、`createProgram` 路径可用、
  tsc 产物 `design:paramtypes` 与 SWC 逐文件比对无缺失 / 无多余条目（SWC 对 interface 与
  type 别名发出求值为 `Object` 的受保护引用，是既有形态，不是元数据丢失）、
  `openapi:check:export` 导出零 diff（schema 数量随代码变化，判据是 diff 不是常数）。
  HTTP 冒烟无 500、日志无 undefined 错误。
- **project mode 是「使用形态约束」，不是引擎缺陷（2026-11-28 复核）**：设置 `configFilePath`
  后，`program.getSourceFiles()` 返回共享薄桩（`statements` 为空），读 AST 前需要对每个文件调用
  `program.getSourceFile(name)` 物化；`program.emit()` 在 **`createProgram` 没传 host 且 `emit`
  没传 `writeFile`** 时会静默写 0 个文件（`emitSkipped:false`、零诊断）—— 因为 tsgo 分支不构造
  默认 host，写入端只认 `host.writeFile` / `emit(writeFile)`。绕法已验证：①classic 风格（解析时
  不传 `configFileName`，`options.configFilePath` 不存在）——本仓自己写的运行时消费者全部走这条
  （第三方工具链自带 host，见执行计划 §6（D02）的审计表）；
  ②project 语义 + 显式 `ts.createCompilerHost(options)`（或给 `emit` 传 `writeFile`）+ 读 AST 前
  逐文件物化 —— 配置语义（`include` / `exclude` / `paths` / `types` / `lib` / `sourceMap` /
  `rootDir`）在 fixture 上逐项验证；checker 图与 emit 文本（含 `.js.map`）与 classic 逐字节一致，
  真实包的语义诊断数也与 classic 相同。**用户决定不提上游 issue
  （2026-11-28）**，英文草稿不再维护；完整复现矩阵与消费面审计见执行计划 §6（D02）。
- **约束条款（给后来者，限定「`createProgram` + `emit` / 读 AST」这一形态）**：任何新引入的
  `typescript` API 消费者必须默认用 classic 风格调用（不要把 `configFilePath` 带进 `options`）；
  确需 project 语义时，必须显式传 `ts.createCompilerHost(options)`，并在读 `statements` 前对每个
  文件调用 `program.getSourceFile(name)`；**禁止**「`createProgram` 不传 host + `emit()` 不传
  `writeFile`」这一组合 —— 它是唯一会静默丢产物的形态。**范围限定**：只调 `createSourceFile` /
  `parseJsonText` / checker（不建 program、不 emit）的消费者不受约束，classic 解析器在这些路径上
  没有薄桩问题（消费面审计见执行计划 §6）。
- **生成器的绕行方式**：admin 的 `.vscode/settings-dev.schema.json` 生成器改为 `tsrs/sync` 的
  checker 直接读类型图（TS 7.1 形状的 JS API），产物与迁移前基线**逐字节一致**（同一 hash，
  换生成器不允许出现任何 schema 变化）。这是 admin 的**第二条 typescript 链**：vue-tsc / ESLint
  走 TNB 各自带 host 的调用形态，生成器走 tsrs 的 7.1 API。
- **admin 的 vue-tsc 已升到 3.3.14**（2026-11-28，`25cd245c`）：升之前先修掉 3.3.14 在
  **stock TS6 下也会**多出的 1 条真实诊断（`JSONEditor/index.vue` 的 TS2322，与 TNB 无关）；
  同一基线仍是 0 诊断。迁移期 3.2.8 的对照读数是换 TNB 后暖跑 1.7x、冷跑 2.2x。
- **裸装 `typescript@7` 仍是红线**：nest CLI 守卫 exit 1、vue-tsc 的 peer `<7` 两个断点都还没解；
  TNB 外壳是当前唯一合法形态。tsrs 也不能当 vue-tsc / Nest 的后端（它的 API 是 7.1 形状、
  没有 `createProgram`）。

## Decision 5: Node 24 原生剥离与 `erasableSyntaxOnly` 的边界不变

本轮换的是工具实现，不改运行形态：仓库里仍无 `.mjs` / `.cjs`，所有 `.ts` 入口由 Node 24 原生
类型剥离执行，`@walnut/tsconfig` 的 `ts.json` 继续用 `erasableSyntaxOnly` 在编译期守住
「只剥离 erasable 语法」这条边界（装饰器 / enum / 参数属性 / `.tsx` 不支持，server 仍走 SWC）。
tsrs 与 TNB 都只替换检查引擎，不改变「哪些代码能直接被 Node 执行」的判据；新增依赖也不改变
`pnpm install` 的 native 构建策略（`allowBuilds` 仍逐包显式声明）。

## Alternatives considered

- **继续让 ESLint 的 stylistic 规则承担格式化（ADR 0014 Decision 3 的原口径）** —— 否决：
  格式与规则共用一条退出码与一份缓存，且「格式只有一个真源」无法机械核对；等 oxfmt 1.0 的代价
  也没有依据（0.x 的配置 key 会跨版本改名，锁精确版本 + 升级逐 key 对照即可控）。
- **继续纯 ESLint、不引入 oxlint（ADR 0014 Decision 2 的原口径）** —— 否决：oxlint 可以做
  correctness 的**前置快速通道**，而 Vue 模板 / 本地规则 / 类型感知分层留在 ESLint 意味着双轨是
  终点而不是过渡态；不引入等于放弃这一层。
- **全仓打开 `options.typeCheck` 并用它替换 `types:check`（2026-12-28 评估）** —— 否决：实测全仓
  `oxlint --type-check` 产生 150 条 tsrs 对 `.vue` / miniapp / SDK 配置文件的编译诊断（TS2307 /
  TS2591 / TS2769 等），`OxlintOverride` 不能按目录关闭 typeCheck；Vue 包仍必须由 `vue-tsc` 承担。
  只在 server 的 `types:check` 打开，经 coverage / 诊断 parity 后才替换。
- **打开 typeAware 后接受 `correctness` 自动附带的 9 条新类型感知规则（2026-12-28 评估）** ——
  否决：全仓多 351 条 finding（server 37 条，集中在 `no-base-to-string` /
  `no-meaningless-void-operator` 等原本未启用的规则），属于「换规则」而非本批的「换引擎」；
  另开一轮逐条确认收益后再启用（2.2 试用预设时逐条复评，最终根级只启用了其中 `no-array-delete` /
  `no-duplicate-type-constituents` / `no-misused-spread` / `no-unsafe-unary-minus` 这 4 条）。
- **用 oxlint / biome 全量替换 ESLint** —— 否决：Vue 模板、本地规则、nest 的类型感知分层
  三项里至少有一项接不住；biome 同样没有 Vue SFC 与自定义规则支持。
- **catalog 双别名方案（TS6 与 TS7 并存两套包名）** —— 作废：TNB 把 `typescript` 包面整体换成
  classic 外壳 + tsgo 引擎后，双别名失去意义，只剩「裸装 `typescript@7`」一条等上游。
- **裸装 `typescript@7`** —— 禁止：nest CLI 守卫 exit 1、vue-tsc peer `<7`，会同时打断后端
  构建与 admin 检查；这与「tsc 能诊断」无关。
- **让 tsrs 当 vue-tsc / Nest 的后端** —— 不可行：tsrs 的 API 是 7.1 形状、没有 `createProgram`，
  Vue 侧要等官方 content-mapper v4（取消独立 vue-tsc 二进制），Nest 侧需要 nest-cli 自己支持。
- **共享包继续用 Vite lib + `vite-plugin-dts`** —— 否决：`dist` 的 d.ts 是无人消费的占位，
  `types` 一直指源码；tsdown 的产物名同为 `dist/*.cjs`，迁移不改变后端 `require` 消费面，
  却去掉一条只为占位产物存在的管线。

## Consequences

**收益（迁移批次回报的实测读数，2026-11-27 至 11-28，本机 Windows；绝对耗时随机器与代码增长
会变，引用时看倍数与判据）**：

- **全量构建 -49%**（`pnpm build`，Sentry 开启口径 2m44s → 1m24s；批次 2 的 P1 收尾读数）。
- **server `tsc --noEmit` 4.3–4.8x**（冷 23.6s → 5.5s、暖 14.1s → 2.9s，TNB 引擎）。
- **admin `vue-tsc --noEmit` 1.7x**（暖跑 9.9s → 5.8s；冷跑 2.2x），诊断数不变（0）。
- **tsrs 包级 2.3–5.7x**（批次 7 影子期读数；全仓冷跑 60.3s → 3.2s 不可直接对比 —— 影子只跑
  声明了 `types:check:tsrs` 的包，admin / docs 不在其中；2026-11-28 已整批转正为非 Vue TS 包的
  `types:check` 主脚本，根 `types:check:root` 同为 tsrs）。
- **产物不变**：nest 构建产物与 `verify-build-assets` 通过，`openapi.json` 导出零 diff，
  admin 的 schema 生成物与 HEAD 基线逐字节一致（hash 同值）；批次 8 回归时全仓测试绿，
  syncpack / lockfile / `install --frozen-lockfile` 等门禁绿。收尾提交把生成链换成 tsrs checker 后，
  admin 的 `predev` / `prebuild` / `pretypes:check` 不再被 project mode 的薄 AST 形态挡住。
- **格式与 lint 各有一个可机械核对的真源**：`oxfmt --check` 判格式，oxlint 的 correctness 兜底
  在 CI 与 pre-commit 先跑；两份配置（`.oxfmtrc.json` / `oxlint.config.ts`）与各自的 ignore 面
  是唯一需要维护的清单。

**已知代价**：

- **admin 有两条 typescript 链**（TNB 外壳 + tsrs 的 7.1 API）。两条链的版本语义不同，
  生成器的产物必须与基线逐字节对齐。project mode 已有可用形态（显式 host + 逐文件物化），但
  `ts-json-schema-generator` 是外部库、不会主动物化 `getSourceFiles()` 的薄桩，所以生成器继续走
  tsrs；将来若要合并，按上面的约束条款做同一字节基线。
- **project mode 的静默形态是已知约束**：`createProgram` 不传 host 且 `emit()` 不传 `writeFile`
  时，产物会被静默丢弃（`emitSkipped:false`、零诊断；打开 `listEmittedFiles` 还会列出未写盘的
  路径）。排查时先确认「有没有产物」，不要只看 `emitSkipped`；按约束条款传 host / writeFile 即可。
  TNB 是第三方桥接包、不是官方发行版；Alpine / musl 不可用，Node RSS 约 1.4x。
- **不提上游 issue（2026-11-28 用户决策）**：本地解法空间已挖透，project mode 的两条绕法都过了
  复现矩阵与同一字节基线；后续不主动追上游，等其自行修复再复评。
- **oxlint 已进 prepush（2026-11-28 批次 9B）**：双轨期仍要观察误报；`--fix` 的退出码不能当判据；
  规则所有权表（`oxlint.config.ts` 的逐条关闭理由 + ESLint 侧的 `oxlintRules` 段）需要人维护。
- **类型感知的边界（2026-12-28）**：`options.typeAware` 是根级全局选项，admin 等包的 `.ts` 也参与
  根规则里启用的类型感知规则；tsrs 不解析 `.vue`，`.vue` script 块是盲区，SFC 类型面仍由 `vue-tsc`
  守。迁入的 19 条类型感知规则只在 server override 启用，`typeCheck` 也只有 server 的 `types:check`
  打开；`options.typeCheck` 不放进根配置（全仓会多 150 条 Vue/SDK 误报），`oxlint-tsgolint` 不安装。
  server 的 `no-unsafe-*` 仍以 121 条 warn 形式输出（不判红），`lint:oxlint` 因此不带 `--quiet`；
  `types:check` 与 `lint:oxlint` 都会做一次 server 的类型感知分析（重复一次但远低于原 ESLint 耗时）；
  根与 server 的 `package.json` 都声明 `tsrs` devDependency：根供 Oxlint 自动探测 `tsrs-lint`，
  server 当前脚本不再直接调用它，保留作工具链解析与回滚用。
- **tsrs 锁精确版本（catalog `7.1.0`）**：已整批转正为非 Vue TS 包的 `types:check` 主脚本与根
  `types:check:root`；Windows 无 watch，本地 `typecheck:watch` 永久留 tsc；`--pretty` 的输出字节
  与 tsc 不同（CRLF / 末尾空行），脚本解析要注意。
- **vue-tsc 已到 3.3.14**：3.3.14 多出的 1 条诊断是真问题，已先修源码（`JSONEditor` 的 TS2322）
  再升级。
- **oxfmt / tsdown 都是 0.x**：精确锁版本、升级单独成批；CJS 在 tsdown 里是维护模式；
  markdown 首轮不格式化，格式面还留着一个后续步骤。
- **裸装 `typescript@7` 仍未解禁**：等 nest-cli 与 vue-tsc 的上游支持；在此之前 TNB 外壳是
  唯一合法形态，每季度复核一次上游 issue。

## Related

- [ADR 0014](./0014-eslint-config-strategy.md)：ESLint 配置策略（本篇取代其 Decision 2 / 3 的
  部分口径，原文不改）
- [ADR 0005](./0005-jit-vs-build.md)：前端 JIT、共享包 CJS 构建（Decision 3 换实现，不变这条分工）
- [ADR 0012](./0012-toolchain-divergence.md)：前后端工具链分歧（server 自有 tsconfig / SWC）
- [ADR 0019](./0019-tsconfig-presets-and-no-mjs.md)：共享 tsconfig 预设与「无 `.mjs`」约束
- [ADR 0023](./0023-contract-uplift-and-route-parity-gates.md)：契约上收与路由 parity 门禁
  （Decision 3 的 `exports` 契约与这份门禁的口径一致）
- [迁移考量与风险评估](../industry-research/rust-toolchain-migration-assessment.md)：逐项判定、
  实测与风险清单（冻结快照）
- [阶段性迁移计划](../plans/rust-toolchain-migration-plan.md) 与
  [执行计划](../plans/rust-toolchain-migration-execution.md)：阶段划分、批次作业单与执行结果
