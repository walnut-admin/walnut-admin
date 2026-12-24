/**
 * 第 4–5 步的步骤体：总览确认 → 提交 / 门禁 / release PR 合并 / 打标 / 推 tag。
 *
 * 不可逆动作（commit / 推分支 / 建 PR / 合并 / tag / push）的守卫必须挨着动作写：未消费意图、
 * HEAD 版本、tag 指向、提交后干净、**门禁在一切远端写入之前**。main 受分支保护 ⇒ release 提交
 * 先推到 `release/vX.Y.Z` 临时分支，经 CI 检查后合并，再把 tag 打在合并提交上并只推 tag。
 * 失败口径一律经 `ui.die` 交给 CLI；不消费意图、不算版本号、不写 changelog。
 */

import type { ReleaseArgs, SkipGates } from './args.ts'
import type { GithubClient, GithubPullRequest, GithubRepo } from './github.ts'
import type { Intent } from './intents.ts'
import type { ReleaseUi } from './ui.ts'
import fs from 'node:fs'
import path from 'node:path'
import { runArgs } from '@walnut/scripts/lib/child-run'
import { SKIPPED_EXIT_CODE } from '@walnut/scripts/lib/errors'
import {
  changedFileCount,
  headCommit,
  headSubject,
  porcelain,
  tagCommit,
  tagExistsLocally,
  tagExistsRemotely,
} from '@walnut/scripts/lib/git'
import { assertSafeRef } from '@walnut/scripts/lib/ref-guard'
import { REPO_ROOT } from '@walnut/scripts/lib/repo-root'
import { skipGatesLabel } from './args.ts'
import {
  createPullRequest,
  deleteBranchRef,
  findPullRequestsByHead,
  getPullRequest,
  listCheckRunsForRef,
  mergePullRequest,
} from './github.ts'
import { isAncestor, remoteBranchCommit, revParseCommit } from './release-git.ts'
import {
  buildMergeCommitTitle,
  buildReleasePrBody,
  buildReleasePrTitle,
  RELEASE_PR_POLL_INTERVAL_DEFAULT_MS,
  RELEASE_PR_REQUIRED_CHECKS,
  releaseBranchForVersion,
  releasePrWaitTimeoutMs,
  waitForReleasePr,
} from './release-pr.ts'
import { summaryLines } from './report.ts'
import { unconsumedIntents, versionAtRef } from './workspace.ts'

/**
 * 推送提示（release 分支与 tag 两次 push 共用）。段数**不写数字**：这张表一直在加段，
 * 写死的那个数没有门禁拦得住（判据式措辞才是防腐）。真源是
 * tooling/scripts/src/ci/prepush.ts 的 PREPUSH_GATES，本包不去 import 它的长度。
 */
const PUSH_HINT =
  '远端 pre-receive 之前会先跑本仓的 pre-push 门禁（`pnpm --silent prepush`：' +
  '段表在 tooling/scripts/src/ci/prepush.ts，并行执行、每段报耗时、跳过与通过分开报），' +
  '冷缓存数分钟属预期；心跳会告诉你是「在跑」还是「卡住了」。'

// ── 全量电池（发版前在本地跑 CI 会跑的那些面）────────────────────────────────

interface BatteryStep {
  /** `--skip-gates=<id>` 用的稳定 id */
  id: string
  label: string
  argv: string[]
  /** 非空 = 该条**暂缓**（每次跑都会打 `` 一行，绝不静默少跑） */
  skip?: string
}

/**
 * 全量电池的表。**判据**：`pnpm release` 是净覆盖最广的面，CI 里的质量门禁在这里都要跑一遍。
 *
 * `lint` 走 `turbo run lint`，仓库级文件（根 .ts / .json / .yaml）的 lint 是独立一行
 * `lint:root`，省掉就会静默漏掉根级文件。`build` 默认暂缓：镜像构建由 release.yml 的
 * images job 承担，本地全量 build 分钟级且需要解密后的 env，拦住的多半是环境没配好。
 * 本表必须整表被遍历（改成空数组会让「表还在、命令没人跑」当场发生）。
 */
const RELEASE_BATTERY: BatteryStep[] = [
  // 第 0 步：本机的 git 钩子还活着吗。prepush 本身由钩子调用，钩子没装时它保护不了
  // 自己；`pnpm release` 是不经钩子的入口，是唯一能观察到「本机门禁是否静默失效」的
  // 位置。失败语义是「前置条件未满足」（exit 2），不是「查出违规」。
  { id: 'hooks', label: 'git 钩子托管校验（pnpm walnut hooks:check）', argv: ['hooks:check'] },
  { id: 'boundaries', label: '架构边界（turbo boundaries）', argv: ['boundaries'] },
  { id: 'circular', label: '循环依赖（madge，apps/server 的 apps + libs）', argv: ['madge:check'] },
  { id: 'lint', label: 'lint（所有包，不排任何包）', argv: ['exec', 'turbo', 'run', 'lint'] },
  // `types-root` 必须独立一行、经根脚本跑（`pnpm types:check:root`）：它只是根
  // package.json 的脚本，没有 turbo 任务。`lint-root` 则走 `turbo run lint:root`，
  // 根 turbo.json 定义了 `//#lint:root` 根任务，才能缓存。
  {
    id: 'lint-root',
    label: 'lint 根级配置（turbo run //#lint:root）',
    argv: ['exec', 'turbo', 'run', 'lint:root'],
  },
  // oxlint 双轨期的 correctness 兜底（与 prepush 的 lint:oxlint 段同步）。不经 turbo：
  // 根跑一次约 0.1s（2164 文件 / 111ms），发版面没有理由少这一段 —— 它是「明显写错」的
  // 第一道快速通道，而 ESLint 的 affected 面在发版机上是全量重跑。
  { id: 'lint:oxlint', label: 'oxlint 快速检查（correctness 兜底）', argv: ['lint:oxlint'] },
  // 格式的唯一真源是 oxfmt（ESLint 已 `stylistic: false`）。与 prepush 的 format 段同步；
  // 发版面看得见它还有一层意义 —— 发版要构建，而格式漂移在构建里不会报。
  { id: 'format', label: '格式检查（oxfmt --check）', argv: ['format:check'] },
  { id: 'types', label: '类型检查（不排任何包）', argv: ['exec', 'turbo', 'run', 'types:check'] },
  // 根 tsconfig.json（include: ["*.ts"]）覆盖 eslint.config.ts / commitlint.config.ts / knip.config.ts，
  // 这三者不入 turbo 的图。与 lint-root 同理：**独立一行**、经根脚本跑，不能写进上面的 turbo argv。
  {
    id: 'types-root',
    label: '根级配置类型检查（pnpm walnut types:check:root）',
    argv: ['types:check:root'],
  },
  { id: 'test', label: '测试（不排任何包）', argv: ['exec', 'turbo', 'run', 'test'] },
  { id: 'syncpack', label: '依赖一致性（syncpack）', argv: ['syncpack:lint'] },
  // 锁文件去重卫生（与 prepush / CI 同一条命令）：发版面也必须在打 tag 前看见「锁文件又长出
  // 可去重项」。`pnpm dedupe --check` 只读、不写锁文件；输出附信息性重复统计（不是预算阈值）。
  { id: 'dedupe', label: '锁文件去重卫生（pnpm dedupe --check）', argv: ['dedupe:check'] },
  // G1 快照闸（与 prepush / CI 同一条命令）：发版面也必须在打 tag 前看见「新增带洞依赖」。
  // 快照初值由批 7 登记完成后生成；缺失时它是「前置条件未满足」退出 2，不是静默通过。
  { id: 'audit', label: '依赖审计快照（新增 (GHSA, pkg) 即红）', argv: ['audit:check'] },
  // 供应链安装策略防退化（与 prepush / CI 同一条命令）：门槛被静默改松比多个告警更危险。
  { id: 'deps-policy', label: '依赖供应链策略防退化', argv: ['deps:policy'] },
  { id: 'versioning', label: 'workspace 版本锁步（pnpm change check）', argv: ['change', 'check'] },
  { id: 'workflows', label: 'workflow 校验（actionlint）', argv: ['lint:workflows'] },
  // 同上：@walnut/scripts 的 bin。actionlint 只看得见 YAML 与表达式，**看不见 `run:` / `with.script:`
  // 里的 shell 语法**（两次实测：注入步骤的三层嵌套引号、带引号 heredoc 的缩进，
  // 都只能靠发版撞出来）⇒ 逐块 `bash -n`。
  {
    id: 'workflows-shell',
    label: 'workflow shell 语法（逐块 bash -n）',
    argv: ['lint:workflows-shell'],
  },
  // 与上面同理：它是 @walnut/scripts 的 bin（根脚本），**不是** turbo 任务。
  // 活文档正文里引用的包名/仓库路径必须真实存在 —— VitePress 内置只查 markdown 链接。
  {
    id: 'dynamic-imports',
    label: '动态 import 说明符必须是字面量（apps/**）',
    argv: ['lint:dynamic-imports'],
  },
  { id: 'docs-refs', label: '文档引用校验（包名 / 仓库路径）', argv: ['lint:docs-refs'] },
  {
    id: 'docs-home',
    label: '文档之家校验（站外 Markdown 只能豁免或登记待迁移）',
    argv: ['lint:docs-home'],
  },
  // 同上：@walnut/scripts 的 bin。ADR 的形态（编号连续 / Status 在枚举内 / 四个必需小节 /
  // index.md 双向对齐）没有任何现成工具管，见待办 F6。
  { id: 'adr', label: 'ADR 形态校验（编号 / 状态 / 小节）', argv: ['lint:adr'] },
  // 同上。文档里标成 `ts` 的围栏块必须能按 TypeScript 解析（JSON 块不许标成 ts）。
  { id: 'doc-ts', label: '文档代码块校验（ts 块必须能解析）', argv: ['lint:doc-ts'] },
  // 同上。常驻上下文的几个文件（根 AGENTS.md / CLAUDE.md / 包级指引）不许无限膨胀。
  { id: 'doc-budget', label: '文档字数预算（常驻文件不许膨胀）', argv: ['lint:doc-budget'] },
  // 同上。按 docType 判现行 / 冻结；历史字眼 / 文字墙 / 页长 / 可达性，baseline 只挡新增。
  {
    id: 'doc-norm',
    label: '文档规范（docType / 历史字眼 / 文字墙 / 页长 / 可达性）',
    argv: ['lint:doc-norm'],
  },
  // 同上。emoji 在非 UTF-8 代码页下必然乱码，且会污染 diff 与日志；ESLint 那条规则够不着
  // workflow/.gitignore/.toml/.conf 这些文件，所以另有一条跨文件类型的门禁。
  {
    id: 'emoji',
    label: '注释与常驻文档里不许有 emoji（跨所有被跟踪文本文件）',
    argv: ['lint:emoji'],
  },
  // 同上。PowerShell 管道 / 重定向会把 UTF-8 中文写成 GBK / Latin-1 乱码或 UTF-16；发版面
  // 一旦带上编码损坏的提交，changelog / 文档 / 注释会整段不可读，而 lint 与测试都不会报错。
  {
    id: 'encoding',
    label: '文本编码完整性（非法 UTF-8 / BOM / U+FFFD / mojibake）',
    argv: ['lint:encoding'],
  },
  // 同上。验证证据矩阵、docs 媒体引用、策略 key 与 guard 文件是四份会各自漂移的真源；
  // 新增错误码/策略/guard 却没补矩阵或 docs 链接时，lint 与测试都不会报错。
  {
    id: 'evidence',
    label: '验证证据覆盖（错误码矩阵 / 媒体引用与孤儿 / 策略键 / Guard）',
    argv: ['lint:evidence'],
  },
  // 同上。npx 是 npm 的 CLI、pnpm 不接管：npm 11 在 pnpm 的符号链接布局下会把路径解析错
  // （pagefind 实测解析成 apps/pagefind/lib/runner/bin.cjs）。发版面要跑构建 / 冒烟，
  // 脚本里留一条 npx 就可能在打 tag 之后才炸。
  {
    id: 'no-npx',
    label: '脚本里禁止 npx / npm（只许 pnpm exec / pnpm dlx / node）',
    argv: ['lint:no-npx'],
  },
  // 同上。初始化数据（apps/server/db/seed）的形态：私钥/凭证进仓、未裁剪账号被发布、引用被改坏
  // —— 这三种失效都不会报错，只会让装出来的环境少一块或空掉侧边栏。
  {
    id: 'seed',
    label: '初始化数据形态（必需集合 / 禁入集合 / 体积 / 凭据形状 / 引用完整性）',
    argv: ['lint:seed'],
  },
  // 同上（prepush 第 seed 位之后的那段）。OpenAPI 一致性：server DTO ↔ openapi.json ↔
  // @walnut/api-types 生成物三者锁步。要引导 AppModule（PG/Redis 在线）—— 发版机与
  // 本地 prepush 同一套环境，能跑；CI 没有数据库服务，故 gate-wiring 的 CI 侧走豁免表。
  { id: 'openapi', label: 'OpenAPI 一致性（导出 → 生成 → git diff）', argv: ['openapi:check'] },
  // Spectral 是 @walnut/scripts 的 devDependency，`pnpm install` 后必然可用，只读
  // openapi.json、秒级。contract:diff 刻意不进本表：它依赖外部 oasdiff 二进制或 docker，
  // 发版机不保证可用；CI 的 openapi job 是权威触发面。
  {
    id: 'contract-lint',
    label: '契约 lint（Spectral，openapi.json）',
    argv: ['contract:lint'],
  },
  // C12：四条 parity 检查从 server 的 architecture drift spec 迁到 tooling/scripts 的
  // contract:* 命令族（纯 fs 解析、不需要 PG/Redis）。server vitest 已去重，发版面若漏了
  // 它们就再也没有别的触发面 —— 所以整组进电池（秒级）。
  {
    id: 'contract-routes',
    label: '契约路由 parity（controller 路由 ↔ contract 路由常量）',
    argv: ['contract:routes'],
  },
  {
    id: 'contract-coverage',
    label: '契约路由覆盖率（扫描路由 ↔ openapi.json paths）',
    argv: ['contract:coverage'],
  },
  {
    id: 'contract-permissions',
    label: '契约权限码 parity（权限装饰器 ↔ contract 权限码）',
    argv: ['contract:permissions'],
  },
  {
    id: 'contract-i18n',
    label: '契约 i18n parity（JSON ↔ 生成物 ↔ contract 响应码）',
    argv: ['contract:i18n'],
  },
  // 同上。手写的 `.d.ts` 关掉 `skipLibCheck` 查一遍 —— 那些文件里的错平时会静默退化成 any。
  { id: 'dts', label: '手写 .d.ts 检查（关掉 skipLibCheck）', argv: ['lint:dts'] },
  // 同上。turbo.json 写错一个产物目录/依赖边不会报错，只会让 turbo 报 FULL TURBO 却少跑或少产出；
  // 同一个文件里的 tags 写错则会让那个包**静默豁免于整套 boundaries**。
  { id: 'turbo-cache', label: 'turbo 配置不变量（缓存边界 + tags）', argv: ['lint:turbo-cache'] },
  // 同上。UI 目录组的层内禁止面与依赖方向（@/ 别名 / vue-i18n / $t / 深路径 / 跨层方向 /
  // motion 禁 naive-ui / plugin 未声明）：它们在构建期静默通过、换消费方才炸，发版面必须与
  // prepush / CI 同一条判据。
  {
    id: 'ui-layers',
    label:
      'UI 目录组的层内禁止面与依赖方向（@/ 别名 / vue-i18n / $t / 深路径 / 跨层方向 / motion 禁 naive-ui / plugin 未声明）',
    argv: ['lint:ui-layers'],
  },
  // 同上。改 catalog 忘了 `pnpm install` = 本地全绿、CI 死在 install —— 发版面必须也看得见。
  { id: 'lockfile', label: 'catalog 与锁文件锁步', argv: ['lint:lockfile'] },
  // 同上。入口 nginx 的 4 个安全头：`add_header` 是整段替换而不是合并，写漏一条就静默裸奔。
  // 发版面能看见它还有一层意义 —— 部署用的就是这份 `deploy/nginx/conf.d/`。
  { id: 'nginx-headers', label: '入口 nginx 安全响应头（conf.d）', argv: ['lint:nginx-headers'] },
  // 同上。`deploy/post-verify.sh` 的失败分支只有它的行为测试守着（假 docker / curl，不需要
  // Docker）；发版面能看见它还有一层意义 —— 部署之后跑的正是 `post-verify.sh` 本体。
  {
    id: 'post-verify',
    label: '部署后验证脚本的行为测试（deploy/post-verify.test.sh）',
    argv: ['lint:post-verify'],
  },
  // 同上。**必须在这里**：GitHub 的 push protection 在服务端、且先于 CI —— 发版要 push tag，
  // 被它拒掉的话 tag 就推不上去（而那是整条流程里最不该失败的一步）。
  { id: 'secrets', label: '源码密钥形态（凭据形状不许进仓库）', argv: ['lint:secrets'] },
  // 同上。共享包**不构建就被消费**（exports 指 ./src/**）⇒ exports 写错 = 解析到别的入口 / 类型静默丢失。
  {
    id: 'exports',
    label: '包 exports 形态（目标存在 / types 在前 / 与 main 一致）',
    argv: ['lint:exports'],
  },
  // 同上。发版要**构建**，而这条正是「跑 vite 的脚本没接生成步骤」的守卫 —— 它曾把 CI 的
  // `Build admin` 打挂过一次；发版面漏了它，代价是打到一半才发现构建起不来。
  {
    id: 'pre-hooks',
    label: '脚本前置钩子（vite / vue-tsc 前必须先跑生成）',
    argv: ['lint:pre-hooks'],
  },
  {
    id: 'build',
    label: '构建（3 个 app + 共享包）',
    argv: ['build'],
    skip: '镜像由 release.yml 的 images job 真正构建；本地全量 build 是分钟级且需要 setup-env 解密后的 env。要跑就删掉本行的 skip。',
  },
  // 与上面的 `build` 是**一对**：它扫的就是 `apps/admin/dist`，没有构建就没有产物
  // （那时它是"前置条件未满足"退出码 2，而不是静默通过）。解冻时两条一起解冻。
  {
    id: 'dist-secrets',
    label: '产物去密体检（apps/admin/dist）',
    argv: ['lint:dist'],
    skip: '需要 `apps/admin/dist` —— 与上面的 build 同步：本地没构建时它只会报"前置条件未满足"。真跑它请一起解开 build。',
  },
]

/** 全量电池**会跑**的条数（演练横幅用；跳过的不算） */
export function releaseBatteryCount(): number {
  return RELEASE_BATTERY.filter((step) => step.skip === undefined).length
}

/** 被 `skip` 暂缓的条数 */
export function releaseBatterySkippedCount(): number {
  return RELEASE_BATTERY.filter((step) => step.skip !== undefined).length
}

/** 全量电池**会跑**的 argv 序列（给用例断言「表被整表遍历」，而不是「字面量还在文件里」） */
export function releaseBatteryArgvs(): string[][] {
  return RELEASE_BATTERY.filter((step) => step.skip === undefined).map((step) => [...step.argv])
}

/** 全部电池 id（`--skip-gates=<id>` 的值域） */
export function releaseBatteryIds(): string[] {
  return RELEASE_BATTERY.map((step) => step.id)
}

/**
 * 电池的**收尾结论行**（纯函数：它是「未验证」唯一被报出来的地方，所以值得一条用例钉住）。
 *
 * 口径：有未验证项时**必须分开报**，且不许再说「全绿」—— 只说全绿等于把「没跑过」说成「验过了」，
 * 而那正是 SKIP 四态化要修的那件事。没有未验证项时保持原来那句（形状不变，读者不用重新学）。
 */
export function releaseBatterySummary(
  ranCount: number,
  unverifiedIds: readonly string[],
): { ok: string; warning: string | null } {
  if (unverifiedIds.length === 0)
    return { ok: `✅ 发版前全量电池全绿（${ranCount} 条）`, warning: null }
  return {
    ok: `✅ 发版前全量电池：${ranCount} 条真跑通过 / ${unverifiedIds.length} 条跳过（未验证）`,
    warning:
      `未验证的项：${unverifiedIds.join(' / ')} —— 它们**没跑过**（≠ 通过）：` +
      '可能是本机缺工具（子进程退 3），也可能被 --skip-gates 显式跳过。' +
      '要这一面被验过，补齐工具 / 去掉对应的 --skip-gates 后重跑；CI 侧仍有权威闸门。',
  }
}

/** 被 `skip` 暂缓的条目（横幅与用例用） */
export function releaseBatterySkips(): { id: string; skip: string }[] {
  return RELEASE_BATTERY.filter((step) => step.skip !== undefined).map((step) => ({
    id: step.id,
    skip: step.skip!,
  }))
}

/**
 * 电池的**记账口径**（纯函数）：谁没跑、真跑了几条。
 *
 * 这条口径一旦错，错的是发版结论本身：`--skip-gates` 跳过的段若只 `continue`、不记进
 * 未验证，`ranCount` 会把跳过项算成「真跑通过」，收尾行替人担保一件没发生的事。
 */
export function releaseBatteryTally(
  skippedByFlag: Iterable<string>,
  toolMissing: Iterable<string>,
): { ranCount: number; unverifiedIds: string[] } {
  const unverified = new Set<string>([...skippedByFlag, ...toolMissing])
  // 按电池表序输出（与执行顺序一致，便于人对着日志逐行核），只认表里**会跑**的那些
  const unverifiedIds = RELEASE_BATTERY.filter(
    (step) => step.skip === undefined && unverified.has(step.id),
  ).map((step) => step.id)
  return { ranCount: releaseBatteryCount() - unverifiedIds.length, unverifiedIds }
}

/**
 * 一段电池的执行出口（缺省经 `ui.runPnpmStep`）。
 *
 * 为什么抽成参数：记账口径的 bug（`--skip-gates` 跳过的段被算进「真跑通过」）出在**循环里**，
 * 纯函数测试碰不到它 —— 把执行器换掉，用例就能跑真循环、不真起子进程。同 `ci/prepush.ts` 的
 * `GateExecutor`。
 */
export type BatteryExecutor = (argv: string[], hint: string) => Promise<void>

/**
 * 跑全量电池，**逐条**报进度并在任一条失败时收场（`ui.die` ⇒ 此时 tag 还没打，不留本地 tag）。
 *
 * 走 `ui.runPnpmStep`（实况转播）而不是同步执行：分钟级命令会把事件循环钉住（心跳与 SIGINT
 * 回调都轮不到），失败输出超过缓冲上限时还会被误报成「启动失败」。
 */
export async function runReleaseBattery(
  ui: ReleaseUi,
  skippedIds: Set<string>,
  execute: BatteryExecutor = (argv, hint) => ui.runPnpmStep(argv, hint),
): Promise<void> {
  const failures: string[] = []
  /** 子进程报「未验证」（退出码 3）的条目：**不是失败**，但也绝不能算绿 */
  const toolMissing: string[] = []
  for (const step of RELEASE_BATTERY) {
    if (step.skip !== undefined) {
      // 暂缓的条目**响亮跳过**：打一行 + 原因，绝不静默少跑（静默弱化门禁是本仓最想避免的形态）
      ui.log(`⏭️ 跳过 ${step.label}：${step.skip}`)
      continue
    }
    if (skippedIds.has(step.id)) {
      // 不在这里记账 —— 记账的真源是传进来的 `skippedIds` 本身（见下面的 tally 调用）。
      // 「谁知道跳了哪些」只能有一个答案，否则漏记一次就又是一次「跳过算通过」。
      ui.log(`⏭️ 跳过 ${step.label}：--skip-gates=${step.id}（没跑过，不计入真跑通过）`)
      continue
    }
    ui.log(`▶️ ${step.label}`)
    try {
      await execute(step.argv, `pnpm ${step.argv.join(' ')}`)
    } catch (error: any) {
      const exitCode = Number(error?.exitCode ?? 1)
      // 3 = 环境缺失、这一步**没跑**（SkippedError 的映射值，真源在 @walnut/scripts/lib/errors）。
      // 不认它，没装 actionlint / 没装 bash 的发版机就会**因为「跳过」而发版失败** —— 那是把
      // 「未验证」当「失败」的回归：比当通过好一点，但同样是错的（它会逼人去 --skip-gates）。
      if (exitCode === SKIPPED_EXIT_CODE) {
        toolMissing.push(step.id)
        ui.log(`⏭️ 跳过（未验证）${step.label}：本机缺工具，这一条**没跑**（不等于通过）`)
        continue
      }
      const why =
        `发版前全量电池未通过：${step.label} 失败（${error?.message ?? error}）。` +
        '在这里拦住好过推出去才发现（tag 还没打，不留需要手工清理的本地 tag）；' +
        `确实要带病发版请显式加 --skip-gates。`
      if (exitCode === 2) ui.die(2, why)
      failures.push(step.id)
      ui.die(1, `${why}\n   失败的项 id：${step.id}（只想跳它：--skip-gates=${step.id}）`)
    }
  }
  // 汇总里**必须**把「未验证」单列：只报「全绿」的话，发版者会以为这一面被验过了。
  const tally = releaseBatteryTally(skippedIds, toolMissing)
  const summary = releaseBatterySummary(tally.ranCount, tally.unverifiedIds)
  ui.log(summary.ok)
  if (summary.warning !== null) ui.warn(summary.warning)
}

/**
 * 打 tag 与推 release 分支 **之前**跑的门禁。release 自己不跑门禁时完全依赖 push 触发的
 * pre-push 钩子，而 push 发生在打 tag 之后 —— 「本地全绿、发版成功、CI verify 却红」是可达的，
 * 那时远端已有指向坏提交的 tag/PR。调用点在所有远端写入（推分支 / 建 PR / 合并 / tag / 推 tag）
 * 之前：失败不留本地 tag、不产生远端 release 分支或 PR，改完重跑即可。
 */
async function runReleaseGates(ui: ReleaseUi, target: string, skipGates: SkipGates): Promise<void> {
  if (skipGates === 'all') {
    ui.log('⚠️ --skip-gates：跳过了发版前全量电池（本次发版不会在本地验 CI 会跑的那些项）')
    return
  }

  const pool = releaseBatteryIds()
  const skippedIds = new Set<string>()
  if (skipGates !== null) {
    const unknown = skipGates.filter((id) => !pool.includes(id))
    if (unknown.length > 0)
      ui.die(2, `--skip-gates 里有未知的 id：${unknown.join(' / ')}（可选：${pool.join(' / ')}）`)
    for (const id of skipGates) skippedIds.add(id)
    ui.log(`⚠️ --skip-gates：跳过 ${skipGates.join(' / ')}，其余项照跑`)
  }

  ui.log(`跑发版前全量电池（${releaseBatteryCount()} 条，分钟级；失败则拒绝打 tag ${target}）...`)
  await runReleaseBattery(ui, skippedIds)
}

// ── 第 4 步：总览 + 确认 ──────────────────────────────────────────────────

export interface SummaryInput {
  entries: Intent[]
  oldVersion: string
  newVersion: string
  bump: string
  baseTag: string | null
  branch: string
  unrelated: string[]
  tokenMasked: string | null
}

export async function confirmSummary(
  ui: ReleaseUi,
  args: ReleaseArgs,
  input: SummaryInput,
): Promise<void> {
  ui.banner(
    summaryLines({
      entries: input.entries,
      oldVersion: input.oldVersion,
      newVersion: input.newVersion,
      bump: input.bump,
      baseTag: input.baseTag,
      branch: input.branch,
      changedCount: changedFileCount(),
      unrelated: input.unrelated,
      batteryCount: releaseBatteryCount(),
      batterySkipped: releaseBatterySkippedCount(),
      tokenMasked: input.tokenMasked,
    }),
  )

  if (args.yes) {
    ui.log('--yes：跳过总览确认，直接执行')
    return
  }
  if (!ui.isInteractive())
    ui.die(2, '非交互环境必须显式确认：加 --yes（只想看计划用 --plan；想零写盘演练用 --dry-run）')

  if (input.unrelated.length > 0 && !args.allowDirty)
    ui.warn('上面列出的「无关改动」会被一起提交；确认继续请输入 y，或先 stash 后重跑')

  const answer = (await ui.ask('  确认执行? [Y/n]: ')).trim().toLowerCase()
  if (answer === '' || answer === 'y' || answer === 'yes') {
    ui.log('已确认，继续')
    return
  }
  ui.die(
    2,
    `已取消（版本号已 bump 到 v${input.newVersion}，尚未提交）。` +
      '重跑 pnpm release 会回到这一步；彻底放弃执行：git checkout -- . && git clean -fd .changeset',
  )
}

// ── 第 5 步：提交 / 打标 / 推送 ───────────────────────────────────────────

export interface CommitTagPushOptions {
  /** 版本改动是否还没提交（`versionConsumed`）。false = 续跑，**不许** `git add -A` */
  commit: boolean
  skipGates: SkipGates
  /** 写权限 GitHub 凭据与仓库坐标（进入本步前已校验 token 存在） */
  github: { token: string; repo: GithubRepo }
  /** PR 正文里的版本跃迁 / 基线 tag */
  baseTag: string | null
  fromVersion: string | null
  baseBranch: string
}

export interface StepCommitResult {
  tag: string
  prNumber: number | null
  prUrl: string | null
  mergeCommitSha: string | null
  tagPushed: boolean
}

/** release 分支推送 argv：首次创建 / force-with-lease 更新（分支是 throwaway，但 lease 仍保安全） */
export function buildReleaseBranchPushArgs(
  releaseBranch: string,
  leaseSha: string | null,
): string[] {
  const safe = assertSafeRef(releaseBranch, '分支名')
  const refspec = `HEAD:refs/heads/${safe}`
  if (leaseSha === null) return ['-C', REPO_ROOT, 'push', 'origin', refspec]
  if (!/^[0-9a-f]{40,64}$/.test(leaseSha)) {
    throw new Error(`--force-with-lease 需要完整 commit sha，收到：${leaseSha.slice(0, 20)}`)
  }
  return [
    '-C',
    REPO_ROOT,
    'push',
    `--force-with-lease=refs/heads/${safe}:${leaseSha}`,
    'origin',
    refspec,
  ]
}

/** 只推 tag 的 argv（不推 main；tag 推送触发 release.yml） */
export function buildTagPushArgs(tag: string): string[] {
  return ['-C', REPO_ROOT, 'push', 'origin', assertSafeRef(tag, 'tag 名')]
}

async function fetchOriginMain(ui: ReleaseUi): Promise<void> {
  ui.log('拉取 origin/main（确认 release 提交是否已合并 / 取远端最新合并提交）...')
  try {
    await runArgs('git', ['-C', REPO_ROOT, 'fetch', 'origin', 'main'], {
      hint: 'fetch origin main：只更新远端跟踪引用，不推 main',
      ...ui.childOptions(),
    })
  } catch (error: any) {
    ui.die(1, `git fetch origin main 失败：${error?.message ?? error}`)
  }
}

async function fastForwardLocalMain(ui: ReleaseUi): Promise<void> {
  const originMain = revParseCommit('origin/main')
  ui.log(`把本地 main fast-forward 到 origin/main（${originMain.slice(0, 12)}）...`)
  try {
    await runArgs('git', ['-C', REPO_ROOT, 'merge', '--ff-only', 'origin/main'], {
      hint: 'fast-forward 本地 main 到远端合并提交（不改写历史）',
      ...ui.childOptions(),
    })
  } catch (error: any) {
    ui.die(1, `无法把本地 main fast-forward 到 origin/main：${error?.message ?? error}`)
  }
}

async function findPrsOrDie(
  ui: ReleaseUi,
  client: GithubClient,
  headBranch: string,
  state: 'open' | 'all',
): Promise<GithubPullRequest[]> {
  try {
    return await findPullRequestsByHead(client, headBranch, state)
  } catch (error: any) {
    ui.die(1, `查询 release 分支 ${headBranch} 的 PR 失败：${error?.message ?? error}`)
  }
}

/** `openapi.json` 里 `info.version` 的纯解析（文件缺失 / 坏 JSON 返回 null） */
export function parseOpenapiVersion(jsonText: string): string | null {
  try {
    const parsed: unknown = JSON.parse(jsonText)
    const version = (parsed as { info?: { version?: unknown } } | null)?.info?.version
    return typeof version === 'string' ? version : null
  } catch {
    return null
  }
}

/** `--skip-gates` 是否已经免掉了 openapi 这一段（免了就不该再依赖 PG/Redis 去导出） */
export function openapiSyncSkipped(skip: SkipGates): boolean {
  return skip === 'all' || (Array.isArray(skip) && skip.includes('openapi'))
}

/**
 * 把版本号带进 OpenAPI 生成物，**必须在 `git add -A` + commit 之前**跑。
 *
 * `openapi.json` 的 `info.version` 从 apps/server/package.json 反射而来，`pnpm version -r`
 * 之后立刻过期；而电池的 openapi 门禁是「重导 → git diff --exit-code」，提交后再重导
 */
async function syncOpenapiArtifacts(
  ui: ReleaseUi,
  version: string,
  skip: SkipGates,
): Promise<void> {
  if (openapiSyncSkipped(skip)) return
  const file = path.join(REPO_ROOT, 'apps/server/openapi.json')
  let current: string | null = null
  try {
    current = parseOpenapiVersion(fs.readFileSync(file, 'utf8'))
  } catch {
    current = null
  }
  if (current === version) return
  ui.log(
    `openapi.json 的 info.version 是 ${current ?? '(读不到)'} ⇒ 提交前重导为 ${version}` +
      '（否则 openapi 门禁必然是红的）...',
  )
  // 用不带 `git diff --exit-code` 的导出 / 生成命令：这里要的是**产物**，
  // 校验仍由电池里的 `openapi:check` 做。
  await ui.runPnpmStep(
    ['-C', 'apps/server', 'openapi:export'],
    'pnpm -C apps/server openapi:export',
  )
  await ui.runPnpmStep(
    ['-C', 'apps/server', 'openapi:generate'],
    'pnpm -C apps/server openapi:generate',
  )
}

/**
 * 提交 → 门禁 → 推 release 分支 / 建或复用 PR → 等检查 → API 合并 → fast-forward 本地 main
 * → 在合并提交打 tag → 只推 tag。`options.commit` 只在「版本改动还没提交」时为真：
 * 续跑时工作区里的东西与本次发版无关，`git add -A` 会把它们卷进假的 release commit。
 */
export async function stepCommitTagPush(
  ui: ReleaseUi,
  newVersion: string,
  options: CommitTagPushOptions,
): Promise<StepCommitResult> {
  const tag = `v${newVersion}`
  const releaseBranch = releaseBranchForVersion(newVersion)
  const client: GithubClient = { token: options.github.token, repo: options.github.repo }

  // 防线 ①：走到提交时不得还有**未消费**意图（否则说明阶梯与流程错位 —— 绝不能提交一个没 bump 的 release commit）
  const stale = unconsumedIntents()
  if (stale.length > 0) {
    ui.die(
      1,
      `流程错位：仍有 ${stale.length} 个未消费意图（${stale.join(', ')}），拒绝提交 release commit。` +
        '请把这条日志给我。',
    )
  }

  // 生成物先跟上版本号，再提交 —— 否则 `openapi` 门禁（它在提交之后才重导）永远红。
  // 只在真的要提交时做：`commit === false` 的续跑不许改动工作区。
  if (options.commit) await syncOpenapiArtifacts(ui, newVersion, options.skipGates)

  if (!options.commit) {
    ui.log(`版本变更已提交过，跳过提交（HEAD: ${headSubject() ?? '?'}）`)
  } else {
    const dirty = porcelain(true).join('\n').trim()
    if (dirty === '') {
      ui.log(`工作区干净，跳过提交（HEAD: ${headSubject() ?? '?'}）`)
    } else {
      ui.log('提交版本变更...')
      // `-C REPO_ROOT`：`git add .` 只覆盖 **cwd** 子树，从子目录跑会漏掉版本改动
      await runArgs('git', ['-C', REPO_ROOT, 'add', '-A'], ui.childOptions())
      // 提交失败必须当场中断，不能被 catch 吞成「没有需要提交的变更」：流程会照常打 tag、
      // push，远端得到一个不含版本号的 tag，而人被告知发版完成。提交信息必须带 scope
      //（`release` 是保留的基础设施 scope），否则 commitlint 的 `scope-empty: never` 会拒。
      await runArgs(
        'git',
        ['-C', REPO_ROOT, 'commit', '-m', `chore(release): v${newVersion}`],
        ui.childOptions(),
      )
    }
  }

  // 防线 ②：提交后不变式 —— 走过 `git add -A` + commit 之后工作区必须干净。
  // 不干净说明有东西没进提交（预提交钩子改了文件却没重暂存 / 别的进程在写 / 提交被跳过），
  // 而接下来的 tag 会指向那个提交。
  if (options.commit) {
    const leftover = porcelain(true)
    if (leftover.length > 0) {
      ui.log('❌ 提交后工作区仍有改动：')
      for (const line of leftover.slice(0, 8)) ui.log(`   ${line}`)
      ui.die(
        1,
        `拒绝打标：release 提交之后工作区仍有 ${leftover.length} 个改动（tag 会指向一个不完整的提交）。先查清再重跑`,
      )
    }
  }

  // 防线 ③：打标前的独立复核 —— **不可回退的不变量**是「HEAD 必须带着本次版本号」。
  // 上面两个跳过分支各有各的前提（`!commit` = 早先已提交；工作区已干净），前提错了就会打出错 tag，
  // 而 tag 与 push 都不可回退。故不看「我们以为做过什么」，只看 HEAD 上实际是什么。
  const headVersion = versionAtRef('HEAD')
  if (headVersion !== newVersion) {
    ui.die(
      1,
      `拒绝打标：HEAD 上的 apps/admin 版本是 ${headVersion ?? '(读不到)'}，而本次要发 ${newVersion}。` +
        '说明 release commit 没落到 HEAD（预提交钩子拒绝 / 提交被跳过 / 早先的提交不完整）。' +
        `HEAD: ${headSubject() ?? '?'}。` +
        '请先查清再重跑；若要放弃本次发版：git checkout -- . && git clean -fd .changeset',
    )
  }

  // ── 打标前门禁：在任何远端写入（推 release 分支 / 建 PR / 合并 / tag / 推 tag）之前 ──
  await runReleaseGates(ui, tag, options.skipGates)

  // ── Release PR 流程 ──────────────────────────────────────────────────────
  // 先 fetch origin/main：本地 release 提交若已在远端 main 历史里，说明之前已合并（中断续跑）。
  await fetchOriginMain(ui)
  const localHead = headCommit()
  if (!localHead) ui.die(1, '读不到 HEAD 提交，无法继续 release 发布流程')

  if (isAncestor(localHead, 'origin/main')) {
    ui.log(
      'release 提交已在 origin/main 历史里（之前已合并）—— 跳过创建 PR，对齐本地 main 后打标/推 tag',
    )
    return completeMergedRelease(ui, {
      newVersion,
      tag,
      skipGates: options.skipGates,
      client,
      releaseBranch,
      mergeSha: null,
      prNumber: null,
      prUrl: null,
    })
  }

  if (tagExistsRemotely(tag)) {
    ui.log(`标签 ${tag} 已在远端，跳过 release PR / 合并 / 推送（无需再发）`)
    return { tag, prNumber: null, prUrl: null, mergeCommitSha: null, tagPushed: false }
  }

  // 已有 PR：已合并的走合并路径；打开的直接复用；closed 未合并的继续建新 PR。
  const existingPrs = await findPrsOrDie(ui, client, releaseBranch, 'all')
  const mergedPr = existingPrs
    .filter((item) => item.merged)
    .sort((left, right) => right.number - left.number)[0]
  if (mergedPr) {
    ui.log(`发现 release 分支 ${releaseBranch} 已有合并的 PR #${mergedPr.number}，按已合并路径继续`)
    return completeMergedRelease(ui, {
      newVersion,
      tag,
      skipGates: options.skipGates,
      client,
      releaseBranch,
      mergeSha: mergedPr.mergeCommitSha,
      prNumber: mergedPr.number,
      prUrl: mergedPr.htmlUrl,
    })
  }

  // 推 release 分支（不存在则创建；同 tag 未合并且指向别的提交时用 force-with-lease 更新）
  const remoteSha = remoteBranchCommit(releaseBranch)
  if (remoteSha === localHead) {
    ui.log(
      `远端 release 分支 ${releaseBranch} 已指向本次 release 提交（${localHead.slice(0, 12)}），复用`,
    )
  } else {
    if (remoteSha === null) ui.log(`推送 release 分支 ${releaseBranch}（不推 main）...`)
    else
      ui.log(
        `远端 release 分支 ${releaseBranch} 指向 ${remoteSha.slice(0, 12)}，用 --force-with-lease 更新为 ${localHead.slice(0, 12)}...`,
      )
    await runArgs('git', buildReleaseBranchPushArgs(releaseBranch, remoteSha), {
      ...ui.childOptions(),
      hint: PUSH_HINT,
    })
  }

  let pr = existingPrs.find((item) => item.state === 'open' && !item.merged) ?? null
  if (pr) {
    ui.log(`复用已有 release PR #${pr.number}：${pr.htmlUrl}`)
  } else {
    const title = buildReleasePrTitle(newVersion)
    const body = buildReleasePrBody({
      version: newVersion,
      fromVersion: options.fromVersion,
      baseTag: options.baseTag,
      releaseCommitSha: localHead,
      baseBranch: options.baseBranch,
    })
    ui.log(`创建 release PR：${releaseBranch} → ${options.baseBranch}（${title}）...`)
    try {
      pr = await createPullRequest(client, {
        head: releaseBranch,
        base: options.baseBranch,
        title,
        body,
      })
    } catch (error: any) {
      // 竞态：同名分支的 open PR 刚被创建 → 复用而不是失败
      const raced = await findPullRequestsByHead(client, releaseBranch, 'open').catch(() => [])
      const existing = raced.find((item) => item.state === 'open' && !item.merged) ?? null
      if (existing === null) ui.die(1, `创建 release PR 失败：${error?.message ?? error}`)
      pr = existing
      ui.log(`创建 PR 返回冲突，复用已存在的 release PR #${existing.number}：${existing.htmlUrl}`)
    }
    if (pr === null) ui.die(1, '创建 release PR 后没有拿到 PR 信息')
    ui.log(`release PR 已就绪：#${pr.number} ${pr.htmlUrl}`)
  }

  // 轮询必需检查 + mergeable_state=clean
  const timeoutMs = releasePrWaitTimeoutMs()
  ui.log(
    `等待 release PR #${pr.number} 的必需检查（${RELEASE_PR_REQUIRED_CHECKS.length} 项）与 mergeable_state=clean...` +
      `（每 ${Math.round(RELEASE_PR_POLL_INTERVAL_DEFAULT_MS / 1000)}s 轮询，超时 ${Math.round(timeoutMs / 60000)} 分钟，` +
      '可用 RELEASE_PR_WAIT_TIMEOUT_MS 调整）',
  )
  let waitResult
  try {
    waitResult = await waitForReleasePr({
      prNumber: pr.number,
      timeoutMs,
      pollIntervalMs: RELEASE_PR_POLL_INTERVAL_DEFAULT_MS,
      getPullRequest: (number) => getPullRequest(client, number),
      listCheckRunsForRef: (sha) => listCheckRunsForRef(client, sha),
      log: (message) => ui.log(message),
    })
  } catch (error: any) {
    ui.die(1, `等待 release PR 失败：${error?.message ?? error}`)
  }

  if (waitResult.kind === 'merged') {
    ui.log(`release PR #${waitResult.pr.number} 在等待期间已合并，按已合并路径继续`)
    return completeMergedRelease(ui, {
      newVersion,
      tag,
      skipGates: options.skipGates,
      client,
      releaseBranch,
      mergeSha: waitResult.pr.mergeCommitSha,
      prNumber: waitResult.pr.number,
      prUrl: waitResult.pr.htmlUrl,
    })
  }

  // 合并 PR：merge method 固定 merge（保留 release 提交在历史里，不改写它）
  const mergeTitle = buildMergeCommitTitle({
    prNumber: waitResult.pr.number,
    owner: client.repo.owner,
    headBranch: releaseBranch,
  })
  ui.log(`合并 release PR #${waitResult.pr.number}（merge method=merge）...`)
  let mergeResult
  try {
    mergeResult = await mergePullRequest(client, waitResult.pr.number, {
      title: mergeTitle,
      message: `chore(release): v${newVersion}`,
    })
  } catch (error: any) {
    ui.die(1, `合并 release PR #${waitResult.pr.number} 失败：${error?.message ?? error}`)
  }
  if (!mergeResult.merged) {
    ui.die(
      1,
      `GitHub 未确认合并 release PR #${waitResult.pr.number}（merged=false）；请到 PR 页面查看状态：${waitResult.pr.htmlUrl}`,
    )
  }
  let mergeSha = mergeResult.sha
  if (mergeSha === null) {
    const after = await getPullRequest(client, waitResult.pr.number).catch(() => null)
    mergeSha = after?.mergeCommitSha ?? null
  }
  if (mergeSha === null) {
    ui.die(
      1,
      `release PR #${waitResult.pr.number} 合并成功但拿不到合并提交 sha，拒绝继续打 tag。请到 PR 页面确认：${waitResult.pr.htmlUrl}`,
    )
  }
  ui.log(`release PR #${waitResult.pr.number} 已合并，合并提交 ${mergeSha.slice(0, 12)}`)

  return completeMergedRelease(ui, {
    newVersion,
    tag,
    skipGates: options.skipGates,
    client,
    releaseBranch,
    mergeSha,
    prNumber: waitResult.pr.number,
    prUrl: waitResult.pr.htmlUrl,
  })
}

interface CompleteMergedReleaseInput {
  newVersion: string
  tag: string
  skipGates: SkipGates
  client: GithubClient
  releaseBranch: string
  mergeSha: string | null
  prNumber: number | null
  prUrl: string | null
}

/**
 * PR 合并后的收尾：fetch + fast-forward 本地 main 到远端合并提交 → 校验 HEAD 版本 →
 * 在合并提交打 annotated tag → 只推 tag（不推 main）→ best-effort 清理 release 分支。
 */
async function completeMergedRelease(
  ui: ReleaseUi,
  input: CompleteMergedReleaseInput,
): Promise<StepCommitResult> {
  const { newVersion, tag, releaseBranch, client } = input

  await fetchOriginMain(ui)
  const originMainSha = revParseCommit('origin/main')
  const headBefore = headCommit()
  if (!headBefore) ui.die(1, '读不到 HEAD 提交，无法对齐本地 main')

  if (input.mergeSha !== null && !isAncestor(input.mergeSha, 'origin/main')) {
    ui.die(
      1,
      `合并提交 ${input.mergeSha.slice(0, 12)} 不在 origin/main 历史里（PR 可能被 squash/rebase 合并或远端尚未同步）。` +
        '拒绝在未知提交上打 tag；请先查清远端 main 状态再重跑。',
    )
  }

  if (headBefore !== originMainSha) {
    if (!isAncestor(headBefore, 'origin/main')) {
      ui.die(
        1,
        `本地 HEAD ${headBefore.slice(0, 12)} 不在 origin/main 历史里，无法 fast-forward 到 ${originMainSha.slice(0, 12)}。` +
          '本地 release 提交可能已被 squash/rebase 合并或本地 main 分歧；请先核对远端 main 与本地状态再手工同步后重跑。',
      )
    }
    await fastForwardLocalMain(ui)
  } else {
    ui.log(`本地 main 已在 origin/main（${originMainSha.slice(0, 12)}），无需 fast-forward`)
  }

  // 防线 ③（续）：合并后 HEAD 必须带着本次版本号
  const headAfter = headCommit()
  const headVersion = versionAtRef('HEAD')
  if (headVersion !== newVersion) {
    ui.die(
      1,
      `合并后 HEAD 上的 apps/admin 版本是 ${headVersion ?? '(读不到)'}，而本次要发 ${newVersion}。` +
        `HEAD: ${headSubject() ?? '?'}（${headAfter?.slice(0, 12) ?? '?'}）。` +
        '说明 origin/main 的合并提交不包含本次 release 提交，请先查清远端状态再重跑。',
    )
  }

  if (tagExistsLocally(tag)) {
    // 「本地已有这个 tag」不等于「它是上次运行打在 HEAD 上的」：别人的 tag / 早先失败的运行 /
    // 被 amend 过的提交都会让它指向**别的 commit**，而 push 出去的就是那个 commit（不可回退）。
    const pointed = tagCommit(tag)
    const head = headCommit()
    if (!pointed || !head || pointed !== head) {
      ui.die(
        1,
        `标签 ${tag} 已存在，但它指向 ${pointed?.slice(0, 12) ?? '(读不到)'}，而 HEAD 是 ${head?.slice(0, 12) ?? '(读不到)'}。\n` +
          `   推它等于把一个**别的 commit** 发布成 ${tag}（tag 应打在合并提交上）。请先查清这个 tag 是谁打的；确认要重打：git tag -d ${tag} 后重跑。`,
      )
    }
    ui.log(`标签 ${tag} 已存在且指向合并提交 HEAD，跳过打标`)
  } else {
    ui.log(`创建标签: ${tag}（指向合并提交 ${headAfter?.slice(0, 12) ?? 'HEAD'}）`)
    // 跳过门禁要**留在 tag annotation 里**（事后可审计）：tag 是这条发版线的永久凭据，
    // 光在终端打一行警告，几个月后没人说得出「这一版有没有跑门禁」。多条 `-m` 在 git 里是多段正文。
    const skipNote = skipGatesLabel(input.skipGates)
    await runArgs(
      'git',
      [
        '-C',
        REPO_ROOT,
        'tag',
        '-a',
        assertSafeRef(tag, 'tag 名'),
        '-m',
        tag,
        ...(skipNote === '' ? [] : ['-m', skipNote]),
      ],
      ui.childOptions(),
    )
  }

  let tagPushed = false
  if (tagExistsRemotely(tag)) {
    ui.log(`标签 ${tag} 已在远端，跳过推送`)
  } else {
    ui.log(`推送标签 ${tag}（只推 tag，不推 main）...`)
    await runArgs('git', buildTagPushArgs(tag), {
      ...ui.childOptions(),
      hint: PUSH_HINT,
    })
    tagPushed = true
  }

  // release 分支是 throwaway：合并后 best-effort 清理（失败忽略，不影响发版结论）
  try {
    await deleteBranchRef(client, releaseBranch)
    ui.log(`已删除远端 release 分支 ${releaseBranch}`)
  } catch {
    // 分支可能已被删除 / 权限限制；清理不是发版成功的前提
  }

  return {
    tag,
    prNumber: input.prNumber,
    prUrl: input.prUrl,
    mergeCommitSha: input.mergeSha ?? headAfter ?? originMainSha,
    tagPushed,
  }
}
