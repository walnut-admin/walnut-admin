/**
 * **通用** git 只读访问面：一条命令行一个具名函数，argv 直传，cwd 固定仓库根，读不到返回 null / 空集。
 *
 * 为什么是 argv 而不是整条命令行：ref / 分支名要拼进命令，而 git 允许 ref 名含 `$ ( ) { } > "`
 * ⇒ 一个被污染的值就能做命令替换；cwd 也随运行目录漂移。argv + `cwd: REPO_ROOT` 把两类一起收掉
 * （ref 另有 `lib/ref-guard.ts` 把关）。
 * 失败口径：读不到就返回 null / 空数组（由调用方决定怎么办）；**值不合法抛** `PreconditionError`
 * （→ 退出码 2）；`lsFilesStrict` 连「git 跑不动」也抛 —— 「扫描面未知」绝不能静默变成「空集」。
 * 不做什么：**零业务语义**（不认识「发版」「包」「意图」），不打印、不决定退出码、不写盘。
 *
 * 环境：这里的子进程用 `process.env`（**不做凭据剥离**）。理由是本模块只跑只读查询
 * （rev-parse / describe / log / show / ls-files / status / ls-remote / rev-list / diff-tree），
 * 它们不触发任何仓库钩子、也不执行仓库里的代码；`GIT_TERMINAL_PROMPT=0` 仍然强制 ——
 * 否则凭据缺失时 git 会**挂在交互提示上**，在 CI 里表现为「卡死」而不是「失败」。
 * 会触发钩子的动作（commit / tag / push / pnpm）一律走 lib/child-run.ts。
 */

import { execFileSync } from 'node:child_process'
import process from 'node:process'
import { PreconditionError } from './errors.ts'
import { assertSafeRef } from './ref-guard.ts'
import { REPO_ROOT } from './repo-root.ts'

/** 短命令的兜底预算（git 查询不该挂死；真正的长命令走 lib/child-run.ts 的预算体系） */
const GIT_TIMEOUT_MS = 5 * 60_000

/**
 * 跑 git：argv 直传、不经 shell、cwd 固定仓库根、时间有界。**读不到把 stderr 正文带回来**（不抛）。
 *
 * 刻意不导出：对外只有下面那些具名只读查询 —— 这样「只读」不是一句承诺，而是没有别的写法。
 */
function runGit(args: string[]): { ok: true; out: string } | { ok: false; detail: string } {
  return runGitInternal(args, true)
}

/**
 * 与 `runGit` 同形，但**不 trim 聚合输出**。
 *
 * 为什么必须单独有一条：`git status --porcelain` 是**定宽**格式（每行前两列状态位、第三列空格）。
 * 整段 `.trim()` 会吃掉**第一行**的前导空格 ⇒ 按「状态位 + 空格」切路径时首行少一个字符，
 * 路径判据（`.changeset/` 之类）静默失效。
 */
function runGitRaw(args: string[]): { ok: true; out: string } | { ok: false; detail: string } {
  return runGitInternal(args, false)
}

function runGitInternal(
  args: string[],
  trim: boolean,
): { ok: true; out: string } | { ok: false; detail: string } {
  try {
    const raw = execFileSync('git', args, {
      stdio: 'pipe',
      cwd: REPO_ROOT,
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }).toString()
    return { ok: true, out: trim ? raw.trim() : raw }
  } catch (error) {
    const e = error as { stderr?: unknown; stdout?: unknown; message?: unknown }
    const detail = [e.stderr?.toString().trim(), e.stdout?.toString().trim()]
      .filter(Boolean)
      .join('\n')
    return { ok: false, detail: detail || String(e.message ?? 'git 失败') }
  }
}

/** 读不到返回 null（调用方决定怎么办） */
function tryGit(args: string[]): string | null {
  const result = runGit(args)
  return result.ok ? result.out : null
}

/** 断言版：失败时抛 `PreconditionError` 并带上 stderr 正文（读不到的原因才是排查需要的） */
function git(args: string[]): string {
  const result = runGit(args)
  if (!result.ok) throw new PreconditionError(result.detail)
  return result.out
}

// ── 仓库与分支 ────────────────────────────────────────────────────────────
export function currentBranch(): string {
  return git(['rev-parse', '--abbrev-ref', 'HEAD'])
}

/** HEAD 的完整 sha（与已有 tag 比对时要用完整值：tag 必须指向 HEAD） */
export function headCommit(): string | null {
  return tryGit(['rev-parse', 'HEAD'])
}

export function headSubject(): string | null {
  return tryGit(['log', '-1', '--format=%s'])
}

export function gitRemoteUrl(): string | null {
  return tryGit(['remote', 'get-url', 'origin'])
}

/** 某个 ref 指向的 commit 的短 sha（先把 `^` 与 `..` 挡在 argv 之外，见 lib/ref-guard.ts） */
export function shortCommit(ref: string): string | null {
  return tryGit(['rev-parse', '--short', `${assertSafeRef(ref, 'ref')}^{commit}`])
}

// ── tag ───────────────────────────────────────────────────────────────────
/** 最近的 tag（`git describe --tags --abbrev=0`）；仓库里一个 tag 都没有时返回 null */
export function lastTag(): string | null {
  return tryGit(['describe', '--tags', '--abbrev=0'])
}

/**
 * 全部 tag，按 `-v:refname`（语义版本序）降序；一个都没有时返回空数组。
 *
 * 为什么不用 GitHub 的 tags 接口：那个接口按提交时间倒序，不是版本序 —— 「最新 tag」会取错。
 * 本机 tag 顺序由 git 的版本排序给出，判据稳定且不依赖网络。
 */
export function tagsByVersion(): string[] {
  return (tryGit(['tag', '--sort=-v:refname']) ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

export function tagExistsLocally(tag: string): boolean {
  return (
    tryGit(['rev-parse', '-q', '--verify', `refs/tags/${assertSafeRef(tag, 'tag 名')}`]) !== null
  )
}

export function tagExistsRemotely(tag: string): boolean {
  return (tryGit(['ls-remote', '--tags', 'origin', assertSafeRef(tag, 'tag 名')]) ?? '') !== ''
}

/** tag 指向的 commit（打标前与 HEAD 一致性复核、Release 的 target） */
export function tagCommit(tag: string): string | null {
  return tryGit(['rev-parse', `${assertSafeRef(tag, 'tag 名')}^{commit}`])
}

// ── 提交 ──────────────────────────────────────────────────────────────────
/**
 * 自某个基线以来的提交（`{ hash, subject }`）—— 区间是 `<tag>..HEAD`，没有基线就是整个 `HEAD`。
 *
 * 分隔符用 `%x1f`（US，ASCII 控制字符）而不是 `||` / 空格：后两者在摘要里常见，会被内容误伤。
 */
export function commitsSince(tag: string | null): { hash: string; subject: string }[] {
  const out = tryGit(['log', '--no-merges', '--format=%h%x1f%s', rangeSince(tag)]) ?? ''
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash = '', subject = ''] = line.split('\u001F')
      return { hash, subject }
    })
}

/**
 * 自某个基线以来的提交**条数**。
 *
 * 与 `commitsSince` 共用同一个区间与 `--no-merges` 口径 —— 两条查询必须能对上账
 * （`commitCount(t) === commitsSince(t).length`），否则「还剩几条没发」会与列表长度不一致。
 */
export function commitCount(tag: string | null): number {
  const count = tryGit(['rev-list', '--no-merges', '--count', rangeSince(tag)])
  return count === null ? 0 : Number(count)
}

/** 区间口径的唯一来源：有基线是 `<tag>..HEAD`，没有就是整个 `HEAD` */
function rangeSince(tag: string | null): string {
  return tag === null || tag === '' ? 'HEAD' : `${assertSafeRef(tag, '基线 tag')}..HEAD`
}

/**
 * 某个提交改动的文件（`--root`：首个提交也要能列出，否则「第一版」的改动永远是空集）。
 *
 * hash 走 `assertSafeRef` 而不是「十六进制白名单」：既能挡 `--output=<文件>` 这类**选项形态**的
 * 注入（以 `-` 开头即拒），又允许调用方传 `HEAD` 这种正常 ref。
 */
export function commitFiles(hash: string): string[] {
  return (
    tryGit([
      'diff-tree',
      '--no-commit-id',
      '--name-only',
      '-r',
      '--root',
      assertSafeRef(hash, '提交 hash'),
    ]) ?? ''
  )
    .split('\n')
    .filter(Boolean)
}

// ── 分支与上游 ────────────────────────────────────────────────────────────
/** 分支是否已与上游同步（无未推送提交）；没有上游时退化成与 `origin/<分支>` 比 */
export function branchIsPushed(branch: string): boolean {
  const safe = assertSafeRef(branch, '分支名')
  const upstream = tryGit(['rev-parse', '--abbrev-ref', `${safe}@{upstream}`]) ?? `origin/${safe}`
  const ahead = tryGit(['rev-list', '--count', `${assertSafeRef(upstream, '上游分支名')}..${safe}`])
  return ahead !== null && Number(ahead) === 0
}

/**
 * 本地分支**落后上游**多少提交（0 = 不落后）；没有上游时按 `origin/<分支>` 比，比不出来算 0。
 *
 * 为什么需要它：`git push origin <分支> <tag>` 里两条 ref 是**独立**处理的 —— 分支因
 * non-fast-forward 被拒时，tag 照样会推上去。于是「发版期间远端前进」会留下一个棘手的中间态：
 * 远端多了一个指向**未推送提交**的 tag，而分支还在旧位置。所以这条判据必须前置到动仓库之前。
 */
export function branchBehind(branch: string): number {
  const safe = assertSafeRef(branch, '分支名')
  const upstream = tryGit(['rev-parse', '--abbrev-ref', `${safe}@{upstream}`]) ?? `origin/${safe}`
  const behind = tryGit([
    'rev-list',
    '--count',
    `${safe}..${assertSafeRef(upstream, '上游分支名')}`,
  ])
  return behind === null ? 0 : Number(behind)
}

/**
 * 当前分支的上游名（如 `origin/main`）。没有上游（新分支还没 `-u`、游离 HEAD）或 git 读不到时返回 null。
 *
 * 与上面两条不同，这里**不**回退到 `origin/<分支>`：调用方要的是「拿得到一个真实存在的上游」
 * 这个事实本身 —— 回退出来的名字可能根本不是这个分支的上游，拿它算改动面会算出一批假改动。
 */
export function upstreamRef(): string | null {
  return tryGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
}

/**
 * 工作区相对上游改动过的文件（仓库相对、正斜杠）：已提交的、已暂存的、未暂存的**都算** ——
 * 推送前门禁守的是「推上去会变成什么样」，而不是「已经提交了什么」。
 *
 * 返回 null 表示**判不出改动面**（没有上游，或那个上游的提交本地还没有）。调用方应当把 null
 * 当成「适用」：不知道有没有改，就按改了处理，宁可多跑一次也不能漏。
 */
export function changedFilesSinceUpstream(): string[] | null {
  const upstream = upstreamRef()
  if (upstream === null) return null
  const out = tryGit([
    '-c',
    'core.quotePath=false',
    'diff',
    '--name-only',
    assertSafeRef(upstream, '上游名'),
  ])
  return out === null ? null : out.split('\n').filter(Boolean)
}

// ── 文件与工作区 ──────────────────────────────────────────────────────────
/**
 * `git ls-files` 的**安静**版：git 跑不动时与「一个文件都没有」同形（返回 `[]`）。
 *
 * `-c core.quotePath=false` 不能省：默认值把非 ASCII 路径按 C 风格转义并**加引号**
 * （`"apps/admin/src/\344\270\200.md"`），于是路径前缀判断全部失效。
 */
export function lsFiles(pattern: string): string[] {
  return (tryGit(['-c', 'core.quotePath=false', 'ls-files', '--full-name', pattern]) ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * `git ls-files` 的**响亮**版：git 跑不动（不在检出内 / 不在 PATH / 权限）就抛 `PreconditionError`，
 * 绝不返回 `[]`。
 *
 * 为什么必须有它：`lsFiles()` 把「git 失败」与「一个文件都没有」都收敛成 `[]`，而 `[]` **正是**
 * 各门禁都在挡的「空扫描面渲染成绿灯」。「空集算不算失败」留给调用方（各自口径不同）。
 */
export function lsFilesStrict(pattern: string): string[] {
  return git(['-c', 'core.quotePath=false', 'ls-files', '--full-name', pattern])
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * 一次问 git：这批路径里哪些**被 gitignore**。
 *
 * 为什么一次问一批：`check-ignore` 每次都要起进程，逐条 spawn 会把全仓扫描拖到超时。
 *
 * 为什么调用方要喂**两种形态**（带 / 不带尾斜杠）：`.gitignore` 里的 `dist/` 是**目录**模式，而 git
 * 对一个**不在盘上**的路径判断不出它是不是目录 ⇒ 少了带尾斜杠那份就问不出结果。补的那份在返回
 * 集合里统一去掉。
 *
 * 读不到（git 失败 / 不在检出内）返回**空集** —— 调用方按"没被忽略"处理，宁可报出来也不静默放过。
 */
export function ignoredPaths(paths: Iterable<string>): Set<string> {
  const list = [...paths]
  if (list.length === 0) return new Set()
  const input = `${[...list, ...list.map((p) => `${p}/`)].join('\0')}\0`
  try {
    const out = execFileSync('git', ['check-ignore', '-z', '--stdin'], {
      cwd: REPO_ROOT,
      input,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
    }).toString()
    return new Set(
      out
        .split('\0')
        .filter(Boolean)
        .map((p) => p.replace(/\/$/, '')),
    )
  } catch {
    // 「一个都没被忽略」时 git 的退出码是 1 —— 对我们要的语义来说就是空集
    return new Set()
  }
}

/**
 * 跟踪面 **∪ 未跟踪但未被忽略** 的文件。
 *
 * 为什么需要第三档（前两档是 lsFiles / lsFilesStrict）：**包清单要按盘上实际有什么算**，不是按
 * 「已经提交了什么」—— pnpm 解析 workspace 读的是盘上的 `package.json`。新增包还没提交就发版时，
 * 只看跟踪面会把它判成「不存在」，`versioning.fixed` 的审计随即报假警。
 *
 * `--exclude-standard` 仍然生效 ⇒ 被忽略的目录不会被卷进来。
 */
export function lsFilesWithUntracked(pattern: string): string[] {
  return git([
    '-c',
    'core.quotePath=false',
    'ls-files',
    '--full-name',
    '--cached',
    '--others',
    '--exclude-standard',
    pattern,
  ])
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * `git status --porcelain` 的原始行（未跟踪文件可选；缺省包含）。
 *
 * 走 `runGitRaw`（不 trim）：本格式是**定宽**的，整段 trim 会吃掉第一行的前导空格，
 * 于是下面按「状态位 + 空格」切路径的写法在首行错位一位（详见 `runGitRaw` 的注释）。
 */
export function porcelain(includeUntracked = true): string[] {
  // `-c core.quotePath=false` 与 ls-files 同口径：默认值把非 ASCII 路径按 C 风格转义并加引号，
  // 于是路径前缀判断（`.changeset/`、`apps/admin/`）全部失效。
  const args = ['-c', 'core.quotePath=false', 'status', '--porcelain']
  if (!includeUntracked) args.push('--untracked-files=no')
  const result = runGitRaw(args)
  if (!result.ok) return []
  return result.out.split('\n').filter((line) => line.length > 0)
}

/**
 * 已跟踪且被改动的文件（未跟踪文件不算：调用方通常要判断「谁改了我认识的东西」）。
 *
 * 解析用「两列状态位 + 一个空格」（porcelain v1 的定宽前缀），而不是 `slice(3)`：
 * 后者依赖调用方没对输出做过 trim —— 那是个只在**首行**成立的隐形前提。
 */
export function trackedDirtyFiles(): string[] {
  return porcelain(false)
    .map((line) => {
      const matchedPath = /^.{2}\s(.*)$/.exec(line)?.[1]
      const path = (matchedPath ?? line).trim()
      // 仍然可能被 git 加引号（路径含 `"` 或 `\`）—— 剥掉外层成对引号
      return path.length > 1 && path.startsWith('"') && path.endsWith('"')
        ? path.slice(1, -1)
        : path
    })
    .filter(Boolean)
}

/** 工作区改动条数（`git status --porcelain` 的行数，含未跟踪） */
export function changedFileCount(): number {
  return porcelain().length
}

/**
 * 某个 ref 处某文件的内容（读历史版本的文件）。
 *
 * 结果是**已 trim** 的（共用执行器统一 trim）：用来做文本对账足够，需要逐字节还原时不要用它。
 */
export function fileAtRef(ref: string, path: string): string | null {
  return tryGit(['show', `${assertSafeRef(ref, 'ref')}:${path}`])
}
