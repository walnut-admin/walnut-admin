/**
 * 「推送前门禁」的**唯一门禁表** + 并行执行器。
 *
 * ## 为什么要有这个文件
 *
 * 在这之前，门禁是一条 `a && b && c && …` 的**单行 shell 串**写在根 `package.json` 的
 * `prepush` 里。两件事一起把它变成了维护负担：① 一行 300+ 字符，加一段得在中间找位置；
 * ② 同一份清单被**四处文档各抄一遍**（`AGENTS.md` / `README.md` / `package-scripts.md` /
 * ADR 0018）—— 正是本仓刚立的那条纪律「别在正文里写会腐烂的清单」的典型反例。
 */

import process from 'node:process'
import { ChildRunError, runArgs } from '../lib/child-run.ts'
import { resolveCommandArgv } from '../lib/commands.ts'
import { SKIPPED_EXIT_CODE, ViolationError } from '../lib/errors.ts'
import { err, line, lineErr, out } from '../lib/log.ts'
import { getPnpmBin } from '../lib/pnpm-launcher.ts'
import { REPO_ROOT } from '../lib/repo-root.ts'

export interface PrepushGate {
  /** 稳定标识（出错信息、将来按名跑单段都用它） */
  id: string
  /** 人话标签（表里打印这一列） */
  label: string
  /** 经 `pnpm <argv...>` 执行 */
  argv: string[]
  /**
   * 同一段内的**后续步骤**（同样经 `pnpm <argv...>`，顺序执行，前一步非零即止）。
   *
   * 只给「一条结论必须由两条命令共同判定」的段用 —— 现在只有 `openapi` 段：先把生成物
   * 重新导出（argv），再断言暂存区与 HEAD 一致（followups，见那段注释里的 F-53）。
   */
  followups?: readonly string[][]
  /**
   * 这一段**自己**的预算（毫秒；缺省 = `GATE_BUDGET_MS`，`<= 0` = 不设上限）。
   *
   * 为什么按段给：一度全表共用一个上限，于是「最慢那段需要的号」被迫成为**所有**段的上限 ——
   * 冷缓存下 `lint` 实测 309.5s，为了它把全局抬到 600s，等于让秒级的文档门禁也享受十倍的
   * 误判窗口（真卡住时要干等十分钟才收）；反过来按快段收紧，慢段就被判死并连带伪造失败。
   * `PREPUSH_BUDGET_MS` 仍然**一处**覆盖全表（整台机器都慢的场合），且优先级高于这里的值。
   */
  budgetMs?: number
  /**
   * 重道：**同名**的段互斥（同一时刻只跑一条），不挡别的段。
   *
   * 为什么需要：并发上限数的是「段」，数不到段里面的扇出。`lint` / `types` / `test` 三段都经 turbo
   * 展开成最多 4 路包级任务（`turbo.json` 的 `concurrency`），每路再起自己的子进程（vitest 的
   * forks 工作进程按**整台机器**的核数开，它不知道外面还有几段在跑）。三段同时跑 = 12 路包级任务
   * 加各自的子进程挤在同一台机器上，12 核被抢满 —— 而扇出去的子进程里有**写死的超时**，配置调不到：
   * vitest 等 forks 工作进程启动的 `START_TIMEOUT` 是常量 60s，不读任何配置。
   *
   */
  lane?: string
  /** 为什么它在**推送前**必须跑 —— 这一列是给人看的，也是「凭什么」 */
  why: string
}

/**
 * 经 turbo 扇出的重段所在的重道（见 {@link PrepushGate.lane}）。
 *
 * 判据而不是名单：`argv` 是 `exec turbo run <包级任务>` 的段都在这条道里 —— 包级任务指**有
 * workspace 包声明了这个脚本**（会展开成多路）；只有根任务的 `lint-root`（`turbo run lint:root`
 * 只跑 `//#lint:root`，一路、秒级）不进。由用例机械核对，新加一段 turbo 门禁时漏填会红。
 */
export const TURBO_LANE = 'turbo'

/**
 * 冷跑最慢那两段（`lint` / `test`）的预算：15 分钟。
 *
 * 为什么单独给它们，而不是继续全表一刀切：两个号回答的是两个不同问题 —— `GATE_BUDGET_MS` 是
 * 「一段门禁**该**多久跑完」，本常量是「这两段**实测**要多久」。共用一个上限的代价已经实测到了：
 * 300s 把还在跑的 `lint` 判超时，超时又连带杀掉三条兄弟段 ⇒ **一次误判伪造出四条假红**。
 *
 * 取值口径（实测，不是经验值）—— batch-14 的 r3-review 逐段计时（冷缓存 + 四路并发抢 CPU）：
 * · `lint` 309.5s，而且这个数是**被 300s 预算截断的下界**（15 个包全部 cache miss，真实尾巴未知）；
 */
const SLOW_GATE_BUDGET_MS = 15 * 60_000

/**
 * 推送前门禁表。**改动这张表就是改推送门禁**，所以每条都写清楚「凭什么」。
 *
 * 绝大多数段是**只读**检查；两个例外：`openapi` 段会重写生成物（openapi.json /
 * schema.d.ts —— 同步时逐字节不变，漂移时先写回工作区再红），`change check` 段只读
 * `pnpm-workspace.yaml` 与各 `package.json`（无副作用）。
 */
export const PREPUSH_GATES: readonly PrepushGate[] = [
  {
    id: 'boundaries',
    label: '架构边界（turbo boundaries）',
    argv: ['boundaries'],
    why: '包之间的依赖方向由 tags 声明。违规一旦合并进去，纠正成本远高于拦在推送前。',
  },
  {
    id: 'circular',
    label: '循环依赖（madge，apps/server 的 apps + libs）',
    // 经根 package.json 的 `madge:check` 转发到 apps/server 的 `madge` 脚本
    // （= madge --circular --ts-config tsconfig.json apps/api/src libs --extensions js,ts,tsx）。
    argv: ['madge:check'],
    why: '**环是唯一没有任何其它闸看得见的失效面**：boundaries 只看包与 tag 的方向（同一 app 内的 lib ↔ lib 不在它视野里）、ESLint 的分层规则只看**单条边的方向**（A→B 合法、B→A 也合法，两条同时存在就成环）、tsc 对环完全不报错。2026-11-02 实测成本：**10.3s / 1050 个文件**，与本表里 knip 量级相当，与最慢的 lint / types 并行跑不会顶高总时长。此前这条命令**只存在于 apps/server 的 scripts 里、没有任何闸在跑它** —— 留着一条没人跑的命令比没有更糟：它是「0 环」这个结论的唯一来源。',
  },
  {
    id: 'cycles',
    label: '前端循环依赖（apps/admin + platform-web，运行时 value 静态边）',
    // 与上一条同族：后端由 madge 看 apps + libs，前端由 check-cycles 的 TS 图看
    // admin/src + platform-web/{client,http}。后者认 @/* ~/*、SFC script 块与 import.meta.glob
    // ——这三样 madge 都不认（实证）。type-only / lazy（非 eager glob）边只进输出、不判红；
    argv: ['lint:cycles'],
    why: '**前端这一面此前没有任何闸**：madge 不认无 baseUrl 的 paths（本仓 tsconfig 没有 baseUrl）、不认 `.vue` 的 script 块、不展开 `import.meta.glob` ⇒ 图会静默变空。而 store ↔ hook / store ↔ 工具模块的互引是 admin 里真实存在的架构债（P4 审计确认 2 个运行时 SCC / 6 对互引）：它们不报错、只让初始化顺序与 HMR 变脆。这道闸把既有债钉成基线，新增即红。',
  },
  {
    id: 'lint',
    label: 'lint 各包（turbo run lint，不排任何包）',
    argv: ['exec', 'turbo', 'run', 'lint'],
    // 冷缓存实测 309.5s（15 包全 cache miss），**且是被 300s 预算截断的下界** ⇒ 15 分钟，实测表见 SLOW_GATE_BUDGET_MS
    budgetMs: SLOW_GATE_BUDGET_MS,
    lane: TURBO_LANE,
    why: '**这一段的缺位被实测抓到过**（留档 V14）：`prepush` 原先只有 `lint:root`，而 `lint-staged` 的 glob 是 `*.{ts,vue,js}` ⇒ **纯 JSON / 非 TS 文件**的 lint 问题在推送前**没有任何一段看得见**，只在 CI 的 `Lint (affected)` 现形（当时改的是 `tsconfig.dts.json`，本地 18 段全绿、CI 会红）。发版电池里一直有这一段，prepush 漏了；走的也是 turbo，所以没改动的包命中缓存、冷跑才是全量。',
  },
  {
    id: 'lint-root',
    label: 'lint 根级配置（turbo run //#lint:root）',
    // 走 turbo 而不是直接 `pnpm walnut lint:root`：根任务有精确的 inputs（就是命令表里那三个 glob），
    // 没改根级文件时命中缓存 —— 实测冷跑 3.8s / 热跑 0.1s（以前每次 push 都真跑 12s 上下）。
    // 前提是根 `package.json` 里有 `lint:root` 脚本（`//#lint:root` 要跑根上同名脚本，缺了它就是空转）。
    argv: ['exec', 'turbo', 'run', 'lint:root'],
    why: '根级文件（`eslint.config.ts` / `knip.config.ts` / `package.json` / `pnpm-workspace.yaml`）**不在任何包的 lint 范围里**（它们不进 turbo 的包图），所以必须单独一段。',
  },
  {
    id: 'lint:oxlint',
    label: 'oxlint 快速检查（correctness 兜底 + server 类型感知）',
    // 不经 turbo：oxlint 在根跑一次（命令表 `exec oxlint`），改 `oxlint.config.ts` 立刻生效。
    // 类型感知走 tsrs 后端（server 的 19 条规则从 ESLint 移入）；不带 `--quiet` 保留
    // no-unsafe-* 警告的可见性且不判红。口径与实测见 ADR 0031 Decision 2。
    argv: ['lint:oxlint'],
    why: 'oxlint 双轨期的 correctness 兜底 + server 类型感知（约 3.4s）：Vue 模板、本地规则、nest 分层禁令仍归 ESLint，但「明显写错」与 server 的类型感知 lint 不能只在 CI 里跑 —— 推送前几秒就能拿到结论，没必要等 CI 的 `Lint (affected)`。',
  },
  {
    id: 'format',
    label: '格式检查（oxfmt --check）',
    argv: ['format:check'],
    why: '格式的唯一真源已从 ESLint 拆到 oxfmt（stylistic: false）；缺这一段时唯一能看见格式漂移的是 CI',
  },
  {
    id: 'types',
    label: '类型检查（不排任何包）',
    argv: ['exec', 'turbo', 'run', 'types:check'],
    lane: TURBO_LANE,
    why: '最重的一段。它必须**不排包**地跑 —— 排包会让「被改动的包依赖的包」漏检。server 的 types:check 自 2026-12-28 起是 `oxlint --type-check`（同时跑类型感知 lint，tsrs 后端）；Vue 包仍 vue-tsc，其余 tsrs。',
  },
  {
    id: 'types-root',
    label: '根级配置类型检查（pnpm walnut types:check:root）',
    argv: ['types:check:root'],
    why: '与 `lint:root` 同理：根 `tsconfig.json` 覆盖的那几个配置**不入 turbo 的图**，没有这一段就没人检查它们的类型。',
  },
  {
    id: 'test',
    label: '测试（turbo run test，不排任何包）',
    // 位置上跟发版电池（steps.ts 的 RELEASE_BATTERY）对齐：都在 types-root 之后。
    argv: ['exec', 'turbo', 'run', 'test'],
    // 冷缓存实测 241.5s 也是**下界**（那次是被 lint 段的「杀全部」连带收掉的）⇒ 同一档 15 分钟，实测表见 SLOW_GATE_BUDGET_MS
    budgetMs: SLOW_GATE_BUDGET_MS,
    lane: TURBO_LANE,
    why: '**这一段的缺位被实测抓到过**（2026-11 · 批次 2 R3）：`@walnut/release` 的电池表加了 circular 行，而 fixture 与 release.md 电池表没同步 ⇒ 2 个用例红 —— 这类失败**只有 test 段看得见**，而 prepush 当时 25 段里没有它，于是红着照样推得出去（发版电池里一直有这一段，prepush 漏了）。走的也是 turbo，所以没改动的包命中缓存、冷跑才是全量。**它只跑包级单测**：`test:integration` / `test:security` / `test:server:e2e` 不在这张表里，prepush 绿不能当作 T2 或合并前的矩阵证据。',
  },
  {
    id: 'syncpack',
    label: '依赖一致性（syncpack）',
    argv: ['syncpack:lint'],
    why: 'workspace 内部引用必须是 `workspace:*`、版本必须走 catalog。版本漂移在发版时才炸，代价高。',
  },
  {
    id: 'workflows',
    label: 'workflow 校验（actionlint）',
    argv: ['lint:workflows'],
    why: '`.github/workflows` 只被 GitHub 在**真正触发时**校验 —— 一个非法表达式能让整条流水线「启动即失败、0 个 job」，本地不拦就只能在 push 后发现。',
  },
  {
    id: 'workflows-shell',
    label: 'workflow shell 语法（逐块 bash -n）',
    argv: ['lint:workflows-shell'],
    why: 'actionlint 只看 YAML 与表达式，**看不见字符串里的 shell 语法**：2026-09-30 两次实测（注入步骤的三层嵌套引号、以及带引号 heredoc 的缩进）都只能靠发版撞出来。这道闸把 shell 块的语法错提前到推送前。本机没有 bash 时明确 SKIP。',
  },
  {
    id: 'dynamic-imports',
    label: '动态 import 说明符必须是字面量（apps/**）',
    argv: ['lint:dynamic-imports'],
    why: '拼出来的模块说明符（模板插值 / 非字面量）在 tsc 与 vite build 里都不报错，只在运行期抛 Unknown variable dynamic import —— 2026-11 那次 @walnut/ui 抽包留下的 Base:Switch 静默不渲染就是这么来的。静态扫描能在推送前毫秒级发现它。',
  },
  {
    id: 'docs-refs',
    label: '文档引用校验（包名 / 仓库路径）',
    argv: ['lint:docs-refs'],
    why: '活文档正文里引用的包名与仓库路径必须真实存在。VitePress 内置只查 markdown 链接语法，反引号里的引用它看不见。',
  },
  {
    id: 'docs-home',
    label: '文档之家校验（站外 Markdown 只能豁免或登记待迁移）',
    argv: ['lint:docs-home'],
    why: '文档站是唯一产品文档真源。站外只允许工具必需的豁免文件与有明确去向的待迁移清单；新散落的产品 / 测试 / 迁移 Markdown 会在这里被拦下，避免再出现两套互相漂移的手册。',
  },
  {
    id: 'adr',
    label: 'ADR 形态校验（编号 / 状态 / 小节）',
    argv: ['lint:adr'],
    why: 'ADR 的编号连续、`Status` 在枚举内、四个必需小节齐备、`index.md` 双向对齐 —— 没有任何现成工具管这件事。',
  },
  {
    id: 'doc-ts',
    label: '文档代码块校验（ts 块必须能解析）',
    argv: ['lint:doc-ts'],
    why: '标成 `ts` 的围栏块必须能按 TypeScript 解析（JSON 别标成 `ts`、别截断/乱码）。这类块坏掉时读者看到的语法高亮全错，但构建不会报。',
  },
  {
    id: 'doc-budget',
    label: '文档字数预算（常驻文件不许膨胀）',
    argv: ['lint:doc-budget'],
    why: '根 `AGENTS.md` / `CLAUDE.md` / 包级指引是**每次会话都进上下文**的常驻内容，膨胀了会挤掉别的东西；预算用不到一半同样算失败（那种预算已经失效）。',
  },
  {
    id: 'doc-norm',
    label: '文档规范（docType / 历史字眼 / 文字墙 / 页长 / 可达性，baseline 棘轮）',
    argv: ['lint:doc-norm'],
    why: '前四道 docs 闸只管「形态与真实性」：没人拦现行页里的 Round 追记、千字段落、巨表与孤儿页。这一条按 `docType` 判现行 / 冻结，只挡**新增**违规（存量在 baseline 里，收紧后用 `--write-baseline` 更新）。',
  },
  {
    id: 'emoji',
    label: '注释与常驻文档里不许有 emoji（跨所有被跟踪文本文件）',
    argv: ['lint:emoji'],
    why: 'emoji 在非 UTF-8 代码页的终端里**必然**显示成乱码（中文有稳定双字节表示、emoji 没有：`⚠️` 是基础字符 + 变体选择符，`🚀` 之类更是代理对），也会污染 diff 与日志。ESLint 那条本地规则只覆盖 ESLint 能 lint 的文件，`.github/workflows/*.yml` / `.gitignore` / `cliff.toml` / `deploy/nginx/*.conf` / `lefthook.yml` 全在覆盖面之外（实测漏掉过 20 处），所以用一段跨文件类型的门禁兜住；常驻上下文文档走更严的一档（任意位置，不只注释）。',
  },
  {
    id: 'encoding',
    label: '文本编码完整性（非法 UTF-8 / BOM / U+FFFD / mojibake）',
    argv: ['lint:encoding'],
    why: 'PowerShell 管道 / 重定向会把 UTF-8 中文写成 GBK / Latin-1 乱码或 UTF-16，提交后 diff、检索与终端显示都会坏。这类损坏不报错，也不会被 lint / 测试发现；按字节扫 tracked ∪ untracked 文本文件，push 之前就能拦住（未跟踪的新文件也扫）。',
  },
  {
    id: 'evidence',
    label: '验证证据覆盖（错误码矩阵 / 媒体引用与孤儿 / 策略键 / Guard）',
    argv: ['lint:evidence'],
    why: '验证证据矩阵与 docs 实际引用会随迭代漂移：新增错误码 / 策略族 / guard 文件不更新 TSV 与矩阵、截图没链进 docs、补链后状态仍写 index-only，lint 与测试全都发现不了。push 前机械对账，防止「文档说有证据」与仓库实际不一致。',
  },
  {
    id: 'no-npx',
    label: '脚本里禁止 npx / npm（只许 pnpm exec / pnpm dlx / node）',
    argv: ['lint:no-npx'],
    why: 'npx 是 npm 的 CLI、pnpm 不接管它：npm 11 在 pnpm 的符号链接布局下会把路径解析错（pagefind 实测解析成 apps/pagefind/lib/runner/bin.cjs，而 pnpm install 是 up to date）。这类调用在本地可能碰巧能跑、在干净检出或 CI 上静默解析到别处，所以必须在推送前拦。',
  },
  {
    id: 'seed',
    label:
      '初始化数据形态（必需集合 / 禁入集合 / 体积 / 凭据形状 / 引用完整性 / 权限·字典 parity / 菜单↔视图）',
    argv: ['lint:seed'],
    why: '这份数据**随仓库发布、并被 `db:seed` 直接灌进库**，失效方式全是静默的：有人把 `app_key`（真私钥 PEM、AES keyB64）或凭证表手工导进来 = 私钥进公开仓；有人塞 `shared_area` = 89MB 进 git 历史；有人直接 dump 未裁剪的 `sys_user` = 开发者本人账号被发布（原始导出里就有）；引用被改坏（角色指向不存在的菜单）= 登录后侧边栏空掉且不报错。C4 起还覆盖「菜单 component 在 admin 视图里不存在 = 空白页」「菜单 name 与 defineOptions 不一致 = keep-alive 静默失效」「字典 label 缺双语翻译 / 同值重复行」。判据全落在数据与源码文本上、不需要数据库，所以能进这道闸。',
  },
  {
    id: 'openapi',
    label: 'OpenAPI 一致性（导出 → 生成 → git diff + git diff --cached）',
    // 经根 package.json 的 `openapi:check` 转发到 apps/server 的同名脚本；那里是**两段**：
    //   段① `openapi:check:export` —— 引导 AppModule 重导 openapi.json（要 PG/Redis + env）
    //   段② `openapi:check:schema` —— openapi.json → @walnut/api-types 的 schema.d.ts（**不要 AppModule**）
    argv: ['openapi:check'],
    // F-53（DOC-18）边界①：`git diff --exit-code` 只比**工作区 vs 暂存区** —— 生成物一旦
    // 已经 `git add` 进暂存区，重导出后工作区与暂存区逐字节一致，这道闸直接绿；而真正会被
    // 推送出去的是 **index vs HEAD**（那个 commit 里躺着的是旧生成物）。所以补第二条命令：
    followups: [
      [
        'exec',
        'git',
        'diff',
        '--cached',
        '--exit-code',
        '--stat',
        '--',
        'apps/server/openapi.json',
        'packages/generated/api-types/src/schema.d.ts',
      ],
    ],
    // 剩下的边界面（F-53）：
    // 边界②：GitHub CI 的 openapi job 只跑不需要数据库 / secret 的段②（openapi:check:schema）；
    //   段①（重导出，要引导 AppModule 连 PG/Redis + 解密 env）不在 GitHub CI 跑，触发面就是这里的 pre-push。
    why: '前端类型真源是 server 装饰器反射出的 openapi.json（`@walnut/api-types` 的 schema.d.ts 从它生成）。server DTO 改了而生成物没跟着重导出时，前端类型就在静默说谎，且没有任何编译错误——只有这里重跑「导出+生成+diff」能看见。注意：导出要引导 AppModule，本地需要 `pnpm setup-env` 解密出的 env-local 与 WSL 容器（PG 5432 / Redis 6379）在线，环境不在时这一段必然失败——修好环境再推，不许为此摘闸。',
  },
  {
    id: 'contract-lint',
    label: '契约 lint（Spectral：operationId / summary|description / 200 schema / 唯一性）',
    // 规则集 + allowlist 在 tooling/scripts/contract/；Spectral 是 @walnut/scripts 的 devDependency，
    // 正常 pnpm install 之后必然可用（sources 见 contract-lint.ts 头注释）。
    argv: ['contract:lint'],
    why: 'openapi.json 是前端类型的真源，但 operationId 改名、200 响应丢 schema、重复 operationId 都不影响 server 编译与单测，也不被 openapi 的「导出 → 生成 → git diff」发现 —— 那一份只保证生成物与当前导出锁步，不评价文档形态。规则为「summary ∨ description 至少其一」（196 个存量端点只有 summary，Nest 的 @ApiOperation({ summary }) 即承载端点语义）；当前 allowlist 只剩 2 条 PascalCase 方法名 + 2 条 OAS 3.0 的 type:null，新增违规直接红。',
  },
  {
    id: 'contract-diff',
    label: '契约 breaking diff（oasdiff，基线 origin/main，fail-on WARN）',
    // 本机没有 oasdiff 二进制、也没有 docker daemon 时子进程退 3（SkippedError），本段显示
    // 「跳过未验证」而不判红；CI 的 openapi job 装了 oasdiff，是权威闸门（workflow 见 ci.yml）。
    argv: ['contract:diff'],
    why: '破坏性契约变更只有在合并进 main **之前**拦得住：合并之后 main 与自己的基线不再有 diff。本地这一段是提前量（按 oasdiff / docker 可用性降级），CI 的 openapi job 才是权威闸门。档位是 fail-on WARN（C12 起）：当前分支相对 main 的已批准 ERR / WARN 逐条记在 contract/ 的两份一次性账本里，同端点新增的**不同** breaking（ERR 或 WARN）仍会红。',
  },
  {
    id: 'contract-routes',
    label: '契约路由 parity（controller 路由 ↔ contract 路由常量）',
    // C12 从 server 的 architecture drift spec 迁入（纯 fs 解析、不 import server 运行时），
    // 与 contract-lint / contract-diff 同住 contract:* 命令族。
    argv: ['contract:routes'],
    why: '前缀缺常量、路由没被覆盖、contract 值没有执行点（孤儿）、占位名漂移（contract `{id}` vs 路由 `:idd`）全是静默失效：消费面按名字填参，路由改了不红直到运行期 404。迁移后 server vitest 不再跑同一份检查（去重），这里就是唯一触发面。',
  },
  {
    id: 'contract-coverage',
    label: '契约路由覆盖率（扫描路由 ↔ openapi.json paths）',
    argv: ['contract:coverage'],
    why: 'openapi.json 是前端类型真源：新增路由忘写 swagger 装饰器 / 被 @ApiExcludeEndpoint / 路由形态反射不到，端点会从文档里静默消失（前端类型与 e2e 桥都缺）。openapi 段只保证导出物与提交物一致，不保证导出物完整 —— 本段双向 + 基数对账补这一面。',
  },
  {
    id: 'contract-permissions',
    label: '契约权限码 parity（权限装饰器 ↔ contract 权限码）',
    argv: ['contract:permissions'],
    why: '权限串拼错、新端点忘登记、contract 里有死权限都不影响编译与单测。本段双向锚定 + 唯一性/形态检查；demo / error 演练端点的排除前缀只许出现在那两个 controller —— 把真权限藏进排除名单会在这里红。',
  },
  {
    id: 'contract-i18n',
    label: '契约 i18n parity（JSON ↔ i18n.generated.d.ts ↔ contract 响应码）',
    argv: ['contract:i18n'],
    why: "生成物是 I18nPath 的唯一真源且此前零守卫：改完 JSON 忘重新生成，`t('response.40402')` 就在类型层面消失，运行期直接回 key 原文。本段双向全等（两种语言各自比）+ response 覆盖 contract 全部业务码（两边同时缺一个码只有这里看得见）。",
  },
  {
    id: 'dts',
    label: '手写 .d.ts 检查（关掉 skipLibCheck，只报仓库内文件）',
    argv: ['lint:dts'],
    why: '`skipLibCheck: true` 跳过的是**全部** `.d.ts`，含我们自己写的那十几份 ⇒ 手写 `.d.ts` 里解析不了的写法会**静默退化成 any**，错误只在消费方漏出来（移除 auto-import 时就是这样：`types.d.ts` 借的全局 `Ref` 一走，报出来的却是 `user-scroll.ts` 里一句「参数隐式 any」）。首跑抓到 16 处诊断 / 6 个文件（含两处 PWA 残留、一个从未存在的模型引用、两处 `@types/gtag.js` 误用）。',
  },
  {
    id: 'turbo-cache',
    label: 'turbo 配置不变量（缓存边界 + tags）',
    argv: ['lint:turbo-cache'],
    why: 'turbo.json 里漏一个产物目录、少挂一条依赖边、tags 写错一个字符，症状全是**静默的** —— `FULL TURBO` + exit 0，但门禁回放了旧结论，或那个包**根本没被 boundaries 检查**。2026-09-23 实测到前者（`pnpm build:stage` 报成功却一个文件都没产出）。',
  },
  {
    id: 'ui-layers',
    label:
      'UI 目录组的层内禁止面与依赖方向（@/ 别名 / vue-i18n / $t / 深路径 / 跨层方向 / motion 禁 naive-ui / plugin 未声明）',
    argv: ['lint:ui-layers'],
    why: '包边界挡不住这些写法：`@/` 别名靠 Vite 兜底、`vue-i18n` 会让同 program 内所有 `$t` 变合法（分层探针失效）、模板 `$t` 依赖宿主全局注入、`@walnut/ui*/src/...` 深路径绕过 exports、跨层反向依赖让层级图反向、motion 的 peer 只有 vue、plugin 的裸 import 可能未登记。扫描面是 UI 组各子包的 `src/`（外加 admin 对 UI 包的深路径）；四个已知层缺失 / src 为空 / 未登记子包都会报，否则规则会静默缩小扫描面。',
  },
  {
    id: 'lockfile',
    label: 'catalog 与锁文件锁步（catalog ↔ pnpm-lock）',
    argv: ['lint:lockfile'],
    why: '「升级依赖」在本仓 = 改 catalog 一行，而改了声明忘了 `pnpm install` 时**本地必然全绿**（所有门禁都用既有 node_modules）、**CI 必然红**（`--frozen-lockfile`），连打 tag 的发版面一起炸。这是唯一看得见它的地方。',
  },
  {
    id: 'deps-policy',
    label:
      '依赖供应链策略防退化（strictDepBuilds / 冷却期 / trustPolicy / 例外精确 / allowBuilds 逐版本）',
    argv: ['deps:policy'],
    why: '安全设置与例外登记都是文本：`strictDepBuilds: false`、`minimumReleaseAge: 0`、宽泛 exclude、裸名 `allowBuilds: true`、陈旧豁免或 packageManager 与 lock 脱节都能把防护无声放松，而 audit:check 只管装完后的漏洞，看不见策略退化。',
  },
  {
    id: 'dedupe',
    label: '锁文件去重（pnpm dedupe --check + 重复统计）',
    // `pnpm dedupe --check` 不写锁文件、有可去重项即非零退出；信息性统计由
    // `walnut-dedupe-check` 在跑 check 之前只读打印（resolved components / duplicated names /
    // excess instances / multi-major names）。严格预算阈值待基线稳定后另开（见该模块 TODO）。
    argv: ['dedupe:check'],
    why: 'pnpm 12 的 `autoDedupe` 只在**非 frozen** 安装时合并兼容版本；CI 的 `--frozen-lockfile` 不会主动 dedupe。一次手工 install / 升级就可能把重复副本悄悄带回来，而重复副本里可能带着已修的旧版本 —— 这是唯一在推送前看见「锁文件又长出可去重项」的地方。它是卫生门禁，不是安全门禁：不能替代升级 / 替换 / 补丁。',
  },
  {
    id: 'audit',
    label: '依赖审计快照（新增 (GHSA, pkg) 即红）',
    // 快照文件与初值由批 7 登记完成后生成（`pnpm walnut audit:baseline`）；在它生成之前
    // 本段以「前置条件未满足」退出 2 并打印生成指引 —— 这是门禁先落地的预期状态，不是 crash。
    argv: ['audit:check'],
    why: '存量漏洞不阻塞推送，但**新增**一条带洞依赖必须在推送前红，而不是等下一轮 Dependabot 扫描再积出几百条。dependency-exceptions.yaml 例外登记挡已判不可达的条目（audit:check 先扣除），快照兜真实可达但暂未修的存量（只减不增，清一条删一条）。',
  },
  {
    id: 'nginx-headers',
    label: '入口 nginx 安全响应头（conf.d）',
    argv: ['lint:nginx-headers'],
    why: 'nginx 的 `add_header` 是**整段替换**不是合并：某个 location 自己写了一条，就把 server 级的 4 个安全头全吃掉；两个并列的 `server` 块之间也不互相继承（2026-09-23 实测 `api.conf` 一个头都没有）。本机没有 Docker ⇒ `nginx -t` 都跑不了，这是唯一在推送前能看见它的地方。',
  },
  {
    id: 'post-verify',
    label: '部署后验证脚本的行为测试（deploy/post-verify.test.sh）',
    argv: ['lint:post-verify'],
    why: '`deploy/post-verify.sh` 是部署之后唯一证明「服务真的在工作」的一步（容器/重启次数、镜像 tag、后端日志、5xx、端到端、安全头、/health 挡板），而它的各条失败分支只有这个行为测试能证明还会红（假 docker / curl，不需要 Docker）。改判据时写错一行的症状不是报错，而是**该失败的分支静默通过** —— 那时镜像已经上线。这一段有适用范围：只有改了部署脚本、它的行为测试或入口 nginx 配置时才真跑（Windows 上约 3 分钟），与之无关的推送不付这笔时间；CI 上每次都跑。',
  },
  {
    id: 'exports',
    label: '包 exports 形态（目标存在 / types 在前 / 与 main 一致）',
    argv: ['lint:exports'],
    why: '本仓共享包**不构建就被消费**（`exports` 指 `./src/**`）⇒ 写错一个字符的症状不是报错，而是解析到别的入口或**类型静默丢失**，往往在下游才炸；而这一面此前零判据（15 个包的 `exports` 全靠人工对齐）。',
  },
  {
    id: 'secrets',
    label: '源码密钥形态（凭据形状不许进仓库）',
    argv: ['lint:secrets'],
    why: '**服务端那道闸在 CI 之前**：GitHub 的 push protection 只认形状、分不出样本与真货，命中就拒掉整条 push。2026-09-23 实测被它拦下一次（一个测试夹具里写了云厂商样本 SecretId），而当时那段门禁表**全绿** —— 只在 CI 里拦等于没有，必须在推送前。',
  },
  {
    id: 'pre-hooks',
    label: '脚本前置钩子（vite / vue-tsc 前必须先跑生成）',
    argv: ['lint:pre-hooks'],
    why: '生成物移出跟踪面之后，**干净检出里没有它们**，而 vite 的检查器可能在生成之前就读 ⇒ 2026-09-24 实测把 CI 的 `Build admin` 打挂过（一串 `Cannot find name …`）。这一面的判据是一条命令就能核对的（读 package.json），拦在推送前的成本几乎为零，而漏到 CI 的代价是一整轮红灯 + 一次"改了东边坏了西边"。',
  },
  {
    id: 'versioning',
    label: 'workspace 版本锁步（pnpm change check）',
    argv: ['change', 'check'],
    why: '单一 fixed 组的成员必须**恒等于**「有 version 的包数」。新增包忘了加进组，会让发版在打 tag 之前失败。',
  },
]

/** 有界并发：门禁多是秒级的读盘活，但 `types:check` 会吃满 CPU，开太多只会互相拖。 */
const DEFAULT_CONCURRENCY = 4

/**
 * 单段预算的默认值（毫秒）。
 *
 * **为什么是 600 而不是 300**：300s 是按「门禁多是分钟以内的活」定的，而那个判断的前提是
 * **热缓存**。实测（冷缓存 + `PREPUSH_CONCURRENCY=4` 四路并发）：`lint` 段
 * （`pnpm lint` → turbo 逐包 ESLint）超过 300s 就被判超时 —— 而它**并没有卡住，只是还在跑**。
 * 冷缓存下 turbo 缓存全 miss、每个包都要重新解析一遍类型信息，再与另外三路抢 CPU，
 * 同一段的耗时从「分钟以内」涨到「五分钟以上」。
 *
 */
export const GATE_BUDGET_MS = 10 * 60_000

/**
 * 覆盖单段预算的环境变量（毫秒；`<= 0` = 不设上限）。
 *
 * 为什么不沿用 `lib/child-run.ts` 的缺省名 `CMD_TIMEOUT_MS`：那个名字是全仓通用的子进程兜底，
 * 而这里的号是按**门禁段的实测耗时**定的 —— 两个口径混用，会让「我在 CI 上放宽一次」
 * 顺带改掉别的命令的超时。本文件是它唯一的读者，也由本文件在超时提示行里念给用户。
 */
export const PREPUSH_BUDGET_ENV = 'PREPUSH_BUDGET_MS'

/**
 * 这一段该用多大预算：段表里的 `budgetMs` 优先，缺省回落到全局 {@link GATE_BUDGET_MS}。
 *
 * 纯函数（只读入参、不读 `process.env`）：`PREPUSH_BUDGET_MS` 的覆盖发生在
 * `lib/child-run.ts` 的 `budgetMsOf`，且**高于**这里的返回值 —— 那是「整台机器都慢」的
 */
export function gateBudgetMs(gate: PrepushGate): number {
  return gate.budgetMs ?? GATE_BUDGET_MS
}

/** 一段门禁的**三种**结局：跑过且过了 / 跑过且没过 / **压根没跑**（环境缺失，未验证） */
export type GateStatus = 'ok' | 'failed' | 'skipped'

export interface GateResult {
  gate: PrepushGate
  /**
   * 一字段表达三态。**刻意不再另留一个 `ok: boolean`** —— 两个字段一旦并存就是两个真源，
   * 「跳过」迟早被写成 `ok: true`（那正是这次要修的 bug 形态）。
   */
  status: GateStatus
  ms: number
  /** 捕获到的完整输出（并行下不直接转播，避免多路输出交织） */
  output: string
  /**
   * 这一段是否因**原生崩溃**（0xC0000005）被自动重试过。
   *
   * 它不是第四态：三态仍然只由第二次尝试的结果决定。单独记这一位是因为「先崩后过」与
   * 「一次就过」在门禁结论上同形、在环境健康上完全不同 —— 前者的机器在告诉你它不稳。
   */
  retried?: boolean
}

/**
 * 一段门禁的执行出口：抛异常 = 没通过（`ChildRunError.exitCode` 区分 3 = 未验证），正常返回 = 通过。
 *
 * 为什么可注入：三态里的「跳过」只有在**子进程真的报 3**时才出现，而现场卸载 actionlint 不现实。
 * 注入执行器之后，那条分支才有真用例（见 `__tests__/prepush.test.ts` 的 runGates 段）。
 */
export type GateExecutor = (gate: PrepushGate, write: (text: string) => void) => Promise<void>

export interface GateExecutorOptions {
  /**
   * 覆盖可执行文件（缺省 {@link getPnpmBin} 找到的那个 pnpm）。
   *
   * 为什么留这个缝：用例要跑**真的** `runArgs` —— 超时杀树、逐段预算、兄弟段隔离三条都在
   * `runArgs` 与 `lib/child-tree.ts` 里；注入一个假执行器就把它们全绕开了（测到的只是
   * 「runGates 会不会调我」）。可真跑一遍全仓 `turbo run lint` 是分钟级、还要和别人抢 CPU。
   * 注入 `process.execPath` 之后，一段门禁就是一条毫秒级的 `node -e` 命令，生产路径一行不改。
   * CLI 不传它：缺省永远是本机 pnpm。
   */
  bin?: string
}

/**
 * 缺省执行出口：经 `pnpm <argv…>` 跑本段，每段一条**自己的**进程树。
 *
 * 为什么是工厂而不是常量函数：`getPnpmBin()` 要摸盘，一次 runGates 只该摸一次。
 * Windows 上也不能直接 `spawn('pnpm', …)`：PATH 上是 `pnpm.cmd`，而 `shell: false` 下 Node 24
 */
export function createPnpmGateExecutor(options: GateExecutorOptions = {}): GateExecutor {
  // 注入方多半用 node 跑假命令 —— 别让「本机没装 pnpm」把用例挡在门外，故只在缺省时摸盘
  const bin = options.bin ?? getPnpmBin()
  return async (gate, write) => {
    // argv + followups 是同一段的**一条结论**：顺序执行，任一步非零就整段失败（不继续下一步）
    for (const argv of [gate.argv, ...(gate.followups ?? [])]) {
      // 表里的 argv 写在**可执行的名字**上（`lint:adr` / `madge:check` / 保留的根脚本名）：
      // 由命令表解析成真正要跑的 argv，表与逐字钉着它的用例都不必跟着根脚本瘦身改一遍。
      await runArgs(bin, resolveCommandArgv(argv), {
        // cwd 必须是**仓库根**：从子目录跑时 `pnpm <脚本>` 会解析到最近那个包的脚本
        cwd: REPO_ROOT,
        // 并行下不转播子进程输出（多路交织会糊成一片）；收进缓冲，失败时整段回放
        output: { write },
        // 探针（`$ pnpm …` 与心跳）也静音 —— 执行器自己会打印一行结果
        note: () => {},
        heartbeatMs: 0,
        // 逐段预算：段表里的 budgetMs 优先，缺省 GATE_BUDGET_MS（映射只有 gateBudgetMs 一处）
        budgetDefaultMs: gateBudgetMs(gate),
        // 机器差异走环境变量，别改号：它覆盖**全表**的预算（prepush 专属名，见常量注释）
        budgetEnv: PREPUSH_BUDGET_ENV,
      })
    }
  }
}

/**
 * `runGates` 的可注入口径。现在只有一项：平台。
 *
 * 为什么平台要可注入：崩溃重试**只在 Windows 上**生效，而用例要能在任何平台（含 Linux CI）
 * 上同时验证「Windows 会重试」与「Linux 不重试」两侧。读 `process.platform` 会让后一条
 * 在 Linux 上变成空转（永远为真），前一条在 Linux 上跑不了。
 */
export interface RunGatesOptions {
  /** 平台（缺省 `process.platform`） */
  platform?: NodeJS.Platform
}

/**
 * 有解并发地跑门禁表，**按完成顺序**回调（并行下没有「表里的顺序」可言）。
 * 返回全部结果（仍然按表里的顺序排列，便于断言与汇总）。
 *
 * 并发的前提是**互不牵连**：一段超时只该收它自己的进程树（隔离落在 `runArgs` /
 */
export async function runGates(
  gates: readonly PrepushGate[],
  onDone: (result: GateResult) => void,
  concurrency: number = DEFAULT_CONCURRENCY,
  execute: GateExecutor = createPnpmGateExecutor(),
  options: RunGatesOptions = {},
): Promise<GateResult[]> {
  const platform = options.platform ?? process.platform
  const results = new Map<string, GateResult>()
  /** 还没被领走的段（保持表序；领走即移除） */
  const pending = [...gates]
  /** 正在跑的重道（见 {@link PrepushGate.lane}） */
  const busyLanes = new Set<string>()
  /** 等重道腾出来的 worker；任意一段结束就全部叫醒 */
  const waiting = new Set<() => void>()

  /** 领下一段可领的段；没有可领的返回 `null`（表空了，或都被重道挡着） */
  function take(): PrepushGate | null {
    const index = pending.findIndex((gate) => gate.lane === undefined || !busyLanes.has(gate.lane))
    const gate = index === -1 ? undefined : pending[index]
    if (gate === undefined) return null
    pending.splice(index, 1)
    if (gate.lane !== undefined) busyLanes.add(gate.lane)
    return gate
  }

  async function worker(): Promise<void> {
    for (;;) {
      const gate = take()
      if (gate === null) {
        if (pending.length === 0) return
        await new Promise<void>((resolve) => waiting.add(resolve))
        continue
      }
      const started = Date.now()
      const chunks: string[] = []
      let status: GateStatus = 'ok'
      let retried = false
      const write = (text: string): void => {
        chunks.push(text)
      }
      /** 四态退出码 → 三态：只有 3（环境缺失、这一步没跑）是跳过，其余非零都算失败 */
      const classify = (error: unknown): GateStatus =>
        error instanceof ChildRunError && error.exitCode === SKIPPED_EXIT_CODE
          ? 'skipped'
          : 'failed'
      try {
        await execute(gate, write)
      } catch (error) {
        // 原生崩溃不是检查结论（没有输出、没有 JS 栈），重跑与「第一次没跑」等价 —— 但它只
        // 在 turbo 重道与 win32 上重试一次（判据与证据见 isNativeCrashFailure；普通失败绝不重试）。
        if (gate.lane === TURBO_LANE && isNativeCrashFailure(error, chunks.join(''), platform)) {
          // 重试要重跑整段（最坏 2 × 段预算 = 15 分钟），必须**当场**让人看见，不能等回放：
          // 静默重试会让人以为门禁卡死。走 `out()`（stdout，立即写）而不是写进 chunks
          // （chunks 只在段失败时回放，成功时随结果丢弃 —— 那就等于没打）。
          out(`[prepush] ${gate.id}：检测到原生崩溃，自动重试一次（普通失败不重试）`)
          retried = true
          chunks.push(`\n${crashRetryNotice(error)}\n`)
          try {
            await execute(gate, write)
          } catch (retryError) {
            status = classify(retryError)
            chunks.push(retryError instanceof Error ? retryError.message : String(retryError))
          }
        } else {
          // 子进程按**四态**退出码回报（lib/errors.ts）：3 = 环境缺失、这一步没跑。不认 3 的话，
          // 跳过与失败在汇总里同形 —— 而这正是本文件这次要修的那件事。
          status = classify(error)
          chunks.push(error instanceof Error ? error.message : String(error))
        }
      } finally {
        // 无论这一段怎么结束（通过 / 失败 / 跳过 / 重试）重道都要腾出来：漏腾一次，同道的后一段
        // 永远不跑 = 静默少跑一道闸。先腾道、后报结果 —— 叫醒的 worker 要等本轮同步代码跑完才会动
        if (gate.lane !== undefined) busyLanes.delete(gate.lane)
        for (const wake of waiting) wake()
        waiting.clear()
      }
      const result: GateResult = {
        gate,
        status,
        ms: Date.now() - started,
        output: chunks.join(''),
        ...(retried ? { retried } : {}),
      }
      results.set(gate.id, result)
      onDone(result)
    }
  }

  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(concurrency, gates.length)) }, () => worker()),
  )
  return gates.map((gate) => results.get(gate.id)!).filter(Boolean)
}

/**
 * 结果表格里的一行（纯函数，便于用例断言）。
 *
 * 三种标记**刻意用 ASCII 字形**（对勾 / 叉 / 短横）：表格靠 `padStart` 对齐，而 emoji 是**双宽**字符，
 * 混进去整列会歪（同一条理由见 `lib/log.ts` 的 `MARK` 注释）。
 */
export function formatLine(result: GateResult): string {
  const mark = result.status === 'ok' ? '✓' : result.status === 'failed' ? '✗' : '-'
  const secs = `${(result.ms / 1000).toFixed(1)}s`
  const skipped = result.status === 'skipped' ? '  [SKIP 未验证]' : ''
  // 「先崩后过」与「一次就过」在标记上同形，所以必须在行尾说出来：门禁不判红，但环境不健康
  const retried = result.retried === true ? '  [崩溃后重试]' : ''
  return `  ${mark} ${secs.padStart(7)}  ${result.gate.label}${skipped}${retried}`
}

/**
 * 严格开关：`PREPUSH_STRICT=1` ⇒ 有跳过就判红。
 *
 * 为什么用环境变量而不是 argv：pre-push 由 lefthook 起（`pnpm --silent prepush`），
 * **传不了参数**；同族的 `PREPUSH_CONCURRENCY` 已经证明这条路通。
 * 默认关：没装 actionlint 的机器不该被门禁挡住推送 —— 但「没验过」必须看得见。
 */
const STRICT_ENV = 'PREPUSH_STRICT'

function isStrict(): boolean {
  const value = (process.env[STRICT_ENV] ?? '').trim().toLowerCase()
  return value === '1' || value === 'true'
}

/**
 * 严格模式下「有跳过」该判红的理由；不该判红时返回 `null`。
 *
 * 纯函数（读入参，不读 `process.env`）：它是「未验证是否算失败」这条口径的**唯一一句**，
 * 而口径这种东西必须有用例钉住 —— main() 会真跑整张表，用例碰不到。
 */
export function strictFailureMessage(
  strict: boolean,
  skippedIds: readonly string[],
): string | null {
  if (!strict || skippedIds.length === 0) return null
  return (
    `${STRICT_ENV}=1：有 ${skippedIds.length} 段跳过（未验证）—— ${skippedIds.join(', ')}。` +
    '装上对应的工具后重跑，或去掉这个环境变量（它默认关，只为「谁都不许把未验证当通过」的场景拧开）'
  )
}

/** 一次 prepush 的**结论**（三态报数 + 跳过名单 + 重试名单 + 严格开关的判决） */
export interface RunSummary {
  /** 三态报数行（真跑通过 / 跳过未验证）；永远存在，没有跳过时也不含跳过字样 */
  okLine: string
  /** 跳过单列行（没有跳过时为 `null`）：段名 + 「跳过不等于通过」+ 权威闸门指向 */
  skippedLine: string | null
  /**
   * 「原生崩溃后重试通过」的段（没有时为 `null`）。
   *
   * 为什么要单列：这种段在结果表里与一次就过同形，但它说明**机器不稳** —— 同一份仓库、
   * 同一份命令，第一次是 0xC0000005。把它藏起来等于让下一个人再排查一遍「为什么偶发红」。
   */
  retriedPassedLine: string | null
  /** 严格模式下该判红的理由（非严格 / 无跳过 ⇒ `null`） */
  strictMessage: string | null
  failed: GateResult[]
  skipped: GateResult[]
}

/**
 * 把「跑完的那张表」变成「推给用户的那几行 + 一个判决」。
 *
 * 为什么抽成纯函数：**跳过必须单列**这条口径只在成功汇总里看得见，而 main() 会真跑整张表
 * （分钟级、还依赖本机环境），用例碰不到。抽出来之后这条口径有真用例钉住，
 */
export function summarizeRun(
  results: readonly GateResult[],
  totalSeconds: string,
  strict: boolean,
): RunSummary {
  const failed = results.filter((result) => result.status === 'failed')
  const skipped = results.filter((result) => result.status === 'skipped')
  const retriedPassed = results.filter(
    (result) => result.retried === true && result.status === 'ok',
  )
  const passed = results.length - failed.length - skipped.length
  const skippedIds = skipped.map((result) => result.gate.id)
  // 有跳过时才追加那一段 —— 没有跳过时「0 段跳过」只是噪音；但只要**有**，它就必须出现在汇总里
  const skippedNote = skipped.length === 0 ? '' : ` / ${skipped.length} 段跳过（未验证）`
  return {
    okLine: `${results.length} 段：${passed} 段真跑通过${skippedNote}（总 ${totalSeconds}s）`,
    skippedLine:
      skipped.length === 0
        ? null
        : `未验证的段：${skippedIds.join(', ')}（本机环境缺失，跳过不等于通过；权威闸门见 .github/workflows/）`,
    retriedPassedLine:
      retriedPassed.length === 0
        ? null
        : `原生崩溃后重试通过的段：${retriedPassed.map((result) => result.gate.id).join(', ')}` +
          '（先崩后过不是一次通过：这台机器运行 Node 原生命令不稳，详见 prepush.ts 的崩溃说明）',
    strictMessage: strictFailureMessage(strict, skippedIds),
    failed,
    skipped,
  }
}

/**
 * ── 原生崩溃（Windows 访问冲突）的识别与「只重试一次」策略 ──────────────────────────
 *
 * ## 为什么要有重试
 *
 * 本机三次观察到 Node 原生崩溃退出码 `0xC0000005`（十进制 3221225477 / 有符号 -1073741819），
 * 共同特征是**与机器负载相关、重跑即过、输出里没有任何 JS 栈**：
 * lint-staged 1471 文件、约 30 分块并发跑 `eslint --fix`；
 * `VITE_BUILD_LEGACY=true` 构建（rolldown 的 transforming 阶段）；
 */

/**
 * 工具输出里的崩溃退出码只认**带上下文**的写法，不认裸数字：日志里碰巧出现这个数的概率不为零，
 * 认错了提示就是一条误导（用例里有正反两面样本）。
 *
 * turbo 打的是 `… exited (-1073741819)`，pnpm 打的是 `exit code -1073741819`，npm 打的是
 * `Exit code 3221225477` / `Exit code: 3221225477`；十六进制 `exit code 0xC0000005` 也一并认
 * （任务管理器 / 事件日志口径）。冒号是可选的：工具之间不一致，两种样本都进用例。
 */
const NATIVE_CRASH_EXIT =
  /exited \((?:-?1073741819|3221225477|0xC0000005)\)|exit code:?\s*(?:-?1073741819|3221225477|0xC0000005)\b/i

/** 直接以崩溃码退出的子进程（不经过 turbo / pnpm 转述时）：32 位无符号与有符号两种写法 */
const NATIVE_CRASH_CODES: ReadonlySet<number> = new Set([0xc0000005, -1073741819])

/** 崩溃转述要落在输出最后几行内（见 {@link hasNativeCrashSignature}） */
const NATIVE_CRASH_TAIL_LINES = 5

/** 普通失败摘要的标记（vitest 的失败十字 U+2715、turbo / pnpm 的 failed / FAIL） */
const FAILURE_SUMMARY = /\u2715|\bfailed\b|\bFAIL(?:ED)?\b/

/**
 * 输出里是否认得出「Node 进程的原生崩溃」——**收敛后的文本判据**（{@link isNativeCrashFailure}
 * 与 {@link nativeCrashNote} 共用，两处不能各判一套）。
 *
 * 为什么不能只看崩溃码正则：本仓的测试断言里**就含崩溃码字面量**（例如「崩溃码是 3221225477」
 */
export function hasNativeCrashSignature(output: string): boolean {
  if (!NATIVE_CRASH_EXIT.test(output)) return false
  if (!FAILURE_SUMMARY.test(output)) return true
  const tail = output.trimEnd().split(/\r?\n/).slice(-NATIVE_CRASH_TAIL_LINES).join('\n')
  return NATIVE_CRASH_EXIT.test(tail)
}

/**
 * 这个异常是否意味着「进程以 Windows 访问冲突死掉」，而不是「命令给出了否定结论」。
 *
 * 判据的三条边（每条都有用例）：
 * ① 平台必须是 win32 —— Linux / macOS 上这条路径永远不生效；
 */
export function isNativeCrashFailure(
  error: unknown,
  output: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'win32') return false
  if (!(error instanceof ChildRunError)) return false
  if (error.exitCode === 2 || error.exitCode === SKIPPED_EXIT_CODE) return false
  return NATIVE_CRASH_CODES.has(error.exitCode) || hasNativeCrashSignature(output)
}

/** 重试那一次开始前写进捕获输出的分界线（只在失败回放里被人看到，成功时随结果丢弃） */
function crashRetryNotice(error: unknown): string {
  const code = error instanceof ChildRunError ? error.exitCode : 1
  return (
    `[prepush] 检测到 Node 原生崩溃（访问冲突 0xC0000005，本段命令退出码 ${code}）：` +
    '崩溃不是检查结论，同一次运行内自动重试一次（普通失败不重试）。'
  )
}

/**
 * 一段的输出里认得出「Node 进程的原生崩溃」时给出一句提示；否则 `null`。
 *
 * 为什么需要：这样退出的子进程**不留任何报错** —— 没有 JS 栈、没有 stderr，只剩上游工具转述的退出码。
 * 把它当一条普通的门禁失败去读，读到的是一屏 turbo 日志，看不出「重跑一次」是有依据的下一步。
 */
export function nativeCrashNote(
  output: string,
  retried = false,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform !== 'win32') return null
  if (!hasNativeCrashSignature(output)) return null
  const head =
    '这一段里有进程以访问冲突退出（0xC0000005）：Node 进程的原生崩溃，不是这条命令查出了问题，输出里不会有成因。'
  return retried
    ? `${head}本次已在崩溃后自动重试一次，这一段最终仍未通过：先看回放末尾的第二次输出（那才是结论）；若第二次仍是访问冲突，说明这不是一次调度事故 —— 重跑整段，再考虑抓崩溃转储。`
    : `${head}本机实测它与机器负载相关，重跑一次通常就过；反复出现时再抓崩溃转储排查。`
}

export async function main(): Promise<void> {
  const concurrency = Math.max(1, Number(process.env.PREPUSH_CONCURRENCY) || DEFAULT_CONCURRENCY)
  const started = Date.now()
  out(
    `推送前门禁：${PREPUSH_GATES.length} 段，最多并行 ${concurrency} 路（表在 tooling/scripts/src/ci/prepush.ts）`,
  )

  const results = await runGates(PREPUSH_GATES, (result) => out(formatLine(result)), concurrency)
  const total = ((Date.now() - started) / 1000).toFixed(1)
  const summary = summarizeRun(results, total, isStrict())

  if (summary.failed.length === 0) {
    // 三段式报数：真跑通过 / 跳过未验证（+ 跳过的段名）。**不再说「全部通过」** —— 那是谎。
    line('ok', summary.okLine)
    // 「先崩后过」不判红，但必须在成功汇总里留名 —— 否则同一台机器上的下一次偶发红又得从头查
    if (summary.retriedPassedLine !== null) line('warning', summary.retriedPassedLine)
    if (summary.skippedLine !== null) {
      line('skipped', summary.skippedLine)
      if (summary.strictMessage !== null) throw new ViolationError(summary.strictMessage)
    }
    return
  }

  // 失败才回放输出：成功时那些输出没人看，失败时它是唯一线索
  for (const result of summary.failed) {
    err(
      `\n${'─'.repeat(20)} ${result.gate.label} 失败（${(result.ms / 1000).toFixed(1)}s） ${'─'.repeat(20)}`,
    )
    err(`为什么必须有这一段：${result.gate.why}`)
    err(result.output.trimEnd() || '（这一段没有输出，只有非零退出码）')
    // 原生崩溃与「查出了问题」同形（都是非零退出码），但下一步完全不同：先说清是哪一种。
    // 已自动重试过的段要换一句话 —— 「重跑一次通常就过」已经被机制执行过了。
    const crashNote = nativeCrashNote(result.output, result.retried === true)
    if (crashNote !== null) lineErr('warning', crashNote)
  }
  // 这一行是**明细**（哪几段、各自耗时），不带标记 —— 唯一那句结论由 `runCli` 打
  err(
    `${summary.failed.length}/${results.length} 段失败：${summary.failed.map((r) => r.gate.id).join(', ')}（总 ${total}s）`,
  )
  // 已有失败时结论早就红了，但「有段先崩后过」仍是环境信号，照实说
  if (summary.retriedPassedLine !== null) err(summary.retriedPassedLine)
  // 已经有失败时结论早就红了，但「还有几段没验过」仍要说 —— 严格口径在这里也只多一行，不改退出码
  if (summary.skippedLine !== null) {
    err(summary.skippedLine)
    if (summary.strictMessage !== null) err(summary.strictMessage)
  }
  throw new ViolationError(`${summary.failed.length} 段推送前门禁失败（明细见上）`)
}
