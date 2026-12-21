---
docType: reference
owner: monorepo
---

# Worktree 环境初始化

> 一句话：`git worktree add` 出来的新目录不共享 `node_modules`，也不共享 gitignored 的
> `.env.keys` 与 server 侧的 `env-local/` 目录。进新 worktree 先跑 `pnpm walnut worktree:init`，
> 再 `pnpm install`。

## 什么时候用 worktree

- 发版夜在 `main` 上跑门禁，同时还要改文档 / 修 bug：两边各自一个工作区，不用来回切分支，
  也不会把工作区里的本地改动带进发版。
- 并行验证两条互斥的改动（例如两个都改 `apps/server/package.json` 的 PR）。
- 让 agent 在隔离目录里干活，失败时整目录删掉即可。

worktree 共享同一份 git 历史与对象库，但**工作区文件是各自的一份**：`node_modules`、`dist`、
`.env.keys`、`env-local` 都不共享。

## 建一个 worktree 并初始化

```bash
git worktree add -b fix/xxx D:/walnut-admin/wt-xxx main
cd D:/walnut-admin/wt-xxx
pnpm walnut worktree:init   # 先链接本地产物（不需要 node_modules）
pnpm install                # 再装依赖（node_modules 不共享）
pnpm build                  # 需要 workspace 包 dist 时（openapi / 后端构建）
```

`worktree:init` 做三件事：

1. 用 `git rev-parse --path-format=absolute --git-common-dir` 定位主仓库。linked worktree 里
   这个值仍指向主仓库的 `.git`，它的父目录就是主仓库根；与当前工作区根不同才算 worktree。
2. 把主仓库根的 `.env.keys` 与 server 侧的 `env-local/` 目录链接进当前 worktree。
   Windows 目录用 junction、文件优先用 symlink（没有符号链接权限时退化为硬链接），
   POSIX 用 symlink。链接指向主仓库的同一份文件，换密钥或改 env 后自动跟随。
3. 目标已存在则跳过并提示，不覆盖已经准备好的文件。`--copy` 是跨盘 / 文件系统不支持链接时的
   降级：改成一次性拷贝，之后**不会**跟随主区变化。

> 命令本身只依赖 `node:*` 内置模块，不需要先装依赖；但 pnpm 若开启
> `verifyDepsBeforeRun`（缺 `node_modules` 时会先自动 install），你会先看到一次安装输出。
> 链接完成后仍建议按上面的顺序显式跑一次 `pnpm install`。

链接方式保证密钥与 env 内容不会被打印，也不会被复制进提交；`git status` 里也看不到它们
（两者都在 ignore 名单里）。

## 两个坑的根因

### 1. pathspec 越界：`../../packages/...` 依赖 cwd

`openapi:check:schema` 在 `apps/server` 目录里跑。原写法是：

```bash
git diff --exit-code -- ../../packages/generated/api-types/src/schema.d.ts
```

这条 pathspec 是**相对 cwd** 解析的。正常情况下 git 会先找到工作区根，再把 `../../packages/...`
折成 `packages/...`；但在 linked worktree 里，如果 git 的工作区根被判成 `apps/server`
（例如从 Git 钩子 / 发版电池继承了 `GIT_DIR`，或其它让 git 以 cwd 为工作区的环境），
`..` 就真的越出了仓库：

```text
fatal: ../../packages/generated/api-types/src/schema.d.ts: '...' is outside repository at '.../apps/server'
```

主目录同命令全绿，是因为那里的工作区根恰好是 git 推导出的主仓库根。

修法是把「导航」与「pathspec」分开：

```bash
git -C ../.. diff --exit-code -- packages/generated/api-types/src/schema.d.ts
```

`-C ../..` 先做**纯文件系统导航**到仓库根，pathspec 变成根相对；cmd 与 sh 双兼容，主目录与
worktree 行为一致。`openapi:check:export` 的 `git diff -- openapi.json` 不动：它只读 cwd 下的
`openapi.json`，没有越界面。

### 2. 新 worktree 缺 gitignored 本地产物

`.env.keys` 与 server 的 `env-local/` 都是 gitignored 的本地产物，`git worktree add` 不会带过来。
缺前者时 `pnpm setup-env` 直接失败；缺后者时 openapi 导出要引导 AppModule，启动就因配置缺失挂掉：

```text
[config] 缺少 DATABASE_PG_APP_USER / DATABASE_PG_APP_PASS ...
```

所以 `worktree:init` 必须在任何需要 env 的门禁前跑。它只建链接、不动主仓库，也不复制内容；
主仓库那份仍然是唯一真源。

## 验证清单（在 worktree 里）

```bash
pnpm walnut worktree:init
pnpm install
pnpm -C apps/server openapi:check
pnpm prepush
pnpm --filter @walnut/desktop dev:smoke
pnpm --filter @walnut/mobile-app dev:smoke
pnpm --filter @walnut/miniapp bootstrap:weapp
```

`openapi:check` 的导出段需要 PG / Redis 在线（与主目录同一套容器）。`prepush` 是推送前门禁表，
失败时按它自己的回放逐段修，不要为此摘闸。三端冒烟只验启动 / 编译链路，不替代 E2E。
