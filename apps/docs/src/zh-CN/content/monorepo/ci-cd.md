---
docType: reference
owner: monorepo
stability: iterating
stabilityReason: CI/CD 与容器构建仍在演进，页内含轮次与日期注记，待收口后转稳定
---

# CI/CD 与容器构建

> **定位**：本页是基础设施分区的机制深潜，保留「薄镜像怎么构建、镜像仓库怎么管、部署后如何判成功、产物与源码安全门禁为什么这样设计」的取舍与判据。
> **先看 workflow 事实**：workflow 分类、触发矩阵、总览流程图、权限 / 并发 / 密钥 / 产物约定，以及每个 workflow 的单篇，都在 [CI 流程总览](/content/infrastructure/ci/) 与 [基础设施分区首页](/content/infrastructure/)；本页不再维护第二份触发矩阵与单 workflow 步骤。
> **运维操作**：服务器初始化、回滚、证书更换见 `deploy/README.md`；历史设计与实施记录见 [归档文档](/content/archive/2026-09-21-ci-cd-pipeline-plan)。

## 这条流水线的三个锚点

- **commit 与 PR 做质量门与测试**：合并前检查在 [ci.yml](/content/infrastructure/ci/ci) 与 [workflow-lint.yml](/content/infrastructure/ci/workflow-lint) 等单篇里。
- **tag 才构建镜像并发行**：`v*.*.*` 触发 [release.yml](/content/infrastructure/ci/release)，先经 `guard` 校验 ref 类型、tag 形态与 fixed 版本；`images` 与 `verify` 并行，两者都成功后才创建 GitHub Release 并进入部署。
- **部署不再构建**：[deploy.yml](/content/infrastructure/ci/deploy) 只消费已发布镜像并做校验、迁移、seed、readiness 与 post-verify；手动回滚与输入边界见该单篇。

下面从镜像构建开始，进入机制层。

## 容器构建：薄镜像

```
runner（pnpm store 命中，install ≈30s）
  ├─ turbo run build --filter=@walnut/server...      → apps/server/dist
  ├─ turbo run build --filter=@walnut/admin          → apps/admin/dist（含 .br/.gz 预压缩）
  ├─ pnpm deploy --legacy --filter=@walnut/server --prod <stage>/server
  ├─ Stage backend：verify-deploy-stage → 白名单裁剪 → app-overlay + deps/ 分桶 + mtime 归零
  ├─ Stage frontend：dist 拷贝 + frontend-server.conf
  ├─ docker buildx bake --load（targets=nginx，scope=nginx）→ push nginx（timeout + retry）
  ├─ docker buildx bake --load（backend + frontend 并行；scope=backend / frontend）
  └─ push backend / frontend（timeout + retry）→ imagetools inspect 写 digests.json
```

关键点：

1. **镜像内不再 install / 构建**。历史实现把全仓 5800+ 依赖的 `pnpm install`、SWC 构建、`pnpm deploy` 都塞进镜像：单次上线实测 **85 分 07 秒**，其中 backend 镜像构建 **77 分 53 秒**（同一份 Dockerfile 在另一 run 只要 15 分 49 秒）。
2. **每个镜像独立的 buildx 缓存 scope**（见 `docker-bake.hcl`）。三次 build 若共用默认 `scope=buildkit`，会互相覆盖缓存（Docker 官方文档："each build will overwrite the cache of the previous"）→ 第一个构建的 backend 永远是冷缓存，这正是 15 分钟 ~ 78 分钟巨大抖动的原因。
3. **backend 与 frontend 在同一个 bake 里并行构建**；nginx 因为被 frontend 的 `FROM` 依赖，先以独立 bake target（scope=nginx）构建并推送，顺序确定、无隐式依赖。
4. **backend 镜像按变化频率分层**。`apps/server/Dockerfile` 不再 `COPY . .`：staging 只保留运行期需要的 `package.json` + `dist` + `node_modules` + 覆盖清单，把 workspace 包 / `package.json` / `dist` 合并成 `app-overlay/` 小层，第三方依赖按名字哈希分桶到 `deps/`，并把全部 mtime 归零（Docker COPY 层 digest 含 mtime，不归零内容不变也会换 digest）。依赖层跨版本在 registry 命中同一 digest，日常发版只推约 2MB 的 `app-overlay`（历史是每版重传整份 ~42MB 单层）；拆分后的首次发版需要一次性上传约 38MB 依赖桶，之后只推增量。
5. **推送可中断重试**。bake 只 `--load` 到 runner 本地镜像库，不直接 `push`；每个镜像用带 `timeout` 的循环推送（默认 15 分钟 × 2 次，日志明确镜像名 / attempt / 退出码）。超时被杀时已完成的分层 blob 留在 registry，下一次 attempt 只续传未传完的桶；这样跨境链路卡住最多占用 30 分钟，不会再让单个上传挂满一个小时的 job。常规发版只推 ~2MB 应用层；升级基础镜像时新增的大层（如 Node 24.24.0 的 51.31MB base layer）需一次性上传，实测 5 分钟不够（超时日志只剩该层 `Waiting`），故放宽到 15 分钟；该层进 CCR 后后续发版恢复分钟级（仍传不动时，先用 `.github/workflows/warm-registry-base.yml` 在生产服务器侧预暖，见 `deploy/README.md`）。`provenance: false` 与推送后从 registry manifest 读取 digest 的 `digests.json` 流程保持不变。

### 镜像仓库的版本上限与清理策略（2026-09-23 决定）

腾讯云 **TCR 个人版对单个镜像仓库有 100 个版本的上限**。本仓每次发版推两个 tag
（`vX.Y.Z` + 共享基础镜像 `nginx:brotli`），**长期会顶到上限** —— 顶到之后推送开始失败，
而失败发生在 `release.yml` 的 `images` job 里，也就是**打 tag 之后**，属于最难受的时机。

**决定：交给 TCR 控制台的生命周期策略（lifecycle policy），不在 `release.yml` 里加清理步骤。**
理由：清理是仓库侧的运维策略，不是构建流水线的职责；写进 workflow 会多一段需要维护、且只能
在真发版时才能验证的脚本（本机无 Docker，改坏了要等下一次发版才发现）。控制台侧配置一次即可，
且能同时覆盖手工推送的历史镜像。

**配置位置**：TCR 控制台 → 命名空间 → 镜像仓库 → 生命周期策略。建议「保留最近 N 个 tag」
（N 取 20 上下，留足回滚余量），并**排除 `nginx:brotli`** —— 它是被 `frontend` 镜像 `FROM` 的
基础镜像，删掉会让回滚时拉不到基础层。

> ⚠️ 这条**没有机械判据**：控制台配置不在仓库里，`pnpm prepush` / CI 都看不见它。
> 若哪天推送开始报版本数超限，先来这一节。想改成脚本化清理时，落点是 `release.yml` 的
> `images` job（在 bake 之前删旧 tag）。

### 度量基线（本地实测，pnpm 12.5.1）

| 项                                                              | 数值                                                                                                        |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `pnpm install`（store 命中）                                    | 4–8s 本地 / ≈30s CI                                                                                         |
| `pnpm deploy --legacy --prod`                                   | 19–31s（产物 **268.6 MB / 41561 文件**，其中 node_modules 255 MB）                                          |
| admin 生产构建（Vite + brotli/gzip）                            | **178.9s**，dist **12.68 MB**（489 `.br` + 489 `.gz`）                                                      |
| `turbo run types:check`（无 packages 构建产物，模拟全新 clone） | 全仓通过（**2026-11-27 实测**：当时 12 个包跑该任务、41.4s；包数随增包而变，这里看「全绿 + 量级」不看分母） |

## 两条必须记住的硬约束

### 1. workflow 里禁止把 `secrets` 写进 `if`

`jobs.<id>.if` / `steps.*.if` 只暴露 `github / needs / strategy / matrix / job / runner / env / vars / steps / inputs`。需要按 secret 是否存在决定是否执行时，先绑到 job 级 `env`，再用 `env.X != ''` 判断：

```yaml
jobs:
  build:
    env:
      DOTENVX_KEYS: ${{ secrets.ENV_KEYS }} # 先绑定
    steps:
      - name: Decrypt environment files
        if: env.DOTENVX_KEYS != '' # 再用 env 判断
        uses: ./.github/actions/decrypt-env
        with:
          keys: ${{ env.DOTENVX_KEYS }}
```

解密逻辑集中在 `.github/actions/decrypt-env`（`ci.yml`、`release.yml`、`deploy.yml` 共用）；本地重链路（E2E / 全量集成）不在 GitHub Actions 运行，需要本机 `env-local`（`pnpm setup-env`）。密钥用完立即 `rm .env.keys`。

### 2. `pnpm deploy --prod` 必须是 job 里最后一个 pnpm 命令

它会把工作区 `node_modules/.modules.yaml` 标成 `devDependencies: false`，此后**任何** pnpm 命令都会自动按 prod 重装 —— `vite`、`cross-env` 等开发依赖当场被删掉（本地实测：deploy 之后跑 `pnpm exec` 立即触发 prune）。这与 staging 目录位置无关。

配套地，staging 落在**工作区内**的 `build/image`（`IMAGE_STAGE`，已在 `.gitignore` 中）：`docker/bake-action` 用本地 Path context 才能读到它，落在工作区之外会让 bake 找不到 Dockerfile。

## 安全：镜像里不再有明文密钥

`pnpm deploy --prod` 会把 `apps/server/env-local/`（dotenvx 解密出的 `.env.production`，含数据库/Redis 密码与 OPAQUE/MFA/RT 等加密 key）**一起拷进产物**；旧 Dockerfile 直接 `COPY --from=builder /out ./` → 这些明文密钥被烤进了生产镜像。

现在有两层防御：

- `release.yml` 的 staging 步骤：`rm -rf <stage>/server/{env-local,env-encrypted}`
- `apps/server/Dockerfile`：`RUN rm -rf /app/env-local /app/env-encrypted …` 兜底

compose 以 bind mount 注入 `./env/.env.production`，镜像里不需要也不允许存在 env 文件。

## 部署后验证（post-verify）

部署不是“容器起来就算成功”。`deploy.yml` 最后在服务器上执行 `deploy/post-verify.sh 24 5`（默认最多 2 分钟轮询）。完整判据（含 worker 默认纳入、后端就绪与日志、5xx 降噪、健康与指标挡板、双域名安全头、端到端）以 [deploy.yml 单篇](/content/infrastructure/ci/deploy) 与 `deploy/post-verify.sh` 为准；本页只保留三个实现要点：

1. **nginx 日志能进 `docker logs` 是特意做的**：alpine 的 nginx 包默认把日志写进 `/var/log/nginx/*.log`，容器里 `docker logs` 是空的。`deploy/nginx/Dockerfile` 用软链接把 access / error log 接到 stdout / stderr，入口 nginx 与 frontend 共用同一基础镜像，因此都生效。
2. **安全头有两道面，缺一不可**：推送前 `pnpm walnut lint:nginx-headers` 静态查 `deploy/nginx/conf.d/` 的配置有没有写全；`add_header` 是整段替换而不是合并，某个 `location` 自己写一条就会吃掉 server 级的安全头，并列的 `server` 块之间也不互相继承。部署后 post-verify 再查“头真的发出去了没有”。
3. **失败模式写成了可执行测试**：`deploy/post-verify.test.sh` 用假 `docker` / `curl` 逐条覆盖 post-verify 的失败分支（含「只有 API 域名缺头」与安全头取值不同仍通过），不需要 Docker。入口 `pnpm walnut lint:post-verify` 在 prepush 与 CI 的 quality job 跑；本机没有 bash 时报「跳过、未验证」（退出码 3），以 ubuntu runner 为权威，CI 上每次都真跑。

## 源码密钥形态（`pnpm walnut lint:secrets`）

产物侧那道门禁（下一节）看的是**发出去的东西**；这一道看的是**仓库里的文本文件**。它存在的直接原因是 2026-09-23 的一次真实事故：

我在一个**测试夹具**里写了腾讯云文档上那个样本 SecretId（`AKID` + 32 位），当时 **14 段 prepush 门禁 + 300 多个用例全绿** —— 然后 `git push` 被 **GitHub 服务端的 push protection 拒掉**，整条 push 推不上去：

```text
remote:  Push cannot contain secrets
remote:    - commit: …  path: tooling/scripts/src/ci/__tests__/check-dist-secrets.test.ts
remote:       —— Tencent Cloud Secret ID ——
```

三点教训，直接决定了这道门禁的形态：

1. **服务端那道闸在 CI 之前** —— 命中就拒 push，CI 根本轮不到跑。所以它必须在 **`prepush`** 里拦；只在 CI 里拦等于没有（那时 push 已经失败了）。CI 里那一份是补第二道，覆盖"绕过钩子直接推"的情形。
2. **它只认形状，分不出样本与真货**。本仓的规矩因此是：**假样本也不许长成真凭据的形状** —— 夹具请**运行时拼装**（`` `AKIA${'IOSFODNN7EXAMPLE'}` ``、`` `AKID${'x'.repeat(32)}` ``），**不要**往门禁里加白名单：那道服务端的闸不会读我们的白名单。
3. **规则表与产物侧同源**：两边共用 `check-dist-secrets.ts` 的 `scanText`（PEM 私钥要带 base64 正体 / 带凭据的连接串 / JWT 三段 / 云厂商 AK 形状）。源码侧另立一套必然与产物侧漂移。

扫描面是 `git ls-files` **∪ 未跟踪且未被忽略**（所以**刚写下、还没 `git add` 的夹具也会被扫到** —— 这道门禁的价值全在"在 push 之前"）。`.gitignore` 覆盖的东西不在面内：`env-local/` 正是靠这个被排除的（它本来就是明文 env，但**不入库**，不该按"仓库里的凭据"报）。超过 4 MB 的文件跳过，但**跳过哪些会打印出来**（静默跳过是最容易变成假绿的地方）。

判据按实测收窄过一处：连接串的**口令必须"像真口令"（长度 ≥ 8 且含非数字）**。拿同一份规则表扫全仓 2064 个文本文件时，5 处命中里有 4 处是格式说明与本地容器默认口令（`mongodb://u:p@`、bitnami 的 `root:123456@127.0.0.1`）—— 这正是「宁可漏报不可误报」的取舍。

## 产物去密体检（`pnpm walnut lint:dist`）

前端产物是**公开文件**（DevTools 里能看到全部字节），而"把后端 env 泄进前端"在本仓有一条现成的、静默的路径：`apps/server/env-local/` 与 `apps/admin/env-local/` 是**两套** env（都由 `pnpm setup-env` 解密），搬错一行、或被某个 import 间接读到，值就会被打包进去 —— 而构建、类型检查、lint、测试**全都不会响**。之前产物侧是**零门禁**。

`ci.yml` 的 build job 里它排在 `Build admin` 与产物冒烟之后（仅当密钥存在才执行；扫的就是 `dist`，没有构建就没有体检对象），CI 之外也可以在本地对着已有的 `dist` 直接跑。

体检对象是**两份产物**：`apps/admin/dist`（`build`）与 `apps/admin/dist-staging`（`build:stage`，E2E static-server 伺服的目录）。两者都是交付给浏览器的公开文件 —— 2026-11 F2 起 `dist-staging` 也纳入（F3 的 bundle 正是它）。缺哪份会显式打印「该形态没验过」（不是通过），**两份都缺**才报「前置条件未满足」（退出码 2）。也可以显式传目录：`walnut-check-dist-secrets <dir>...`（bin 已转发 argv）。

**机密源只有 `apps/server/env-local/`**：`apps/admin/env-local/` 里全是 `VITE_*`，它们**本来就该进产物**（Vite 在构建时把这些键替换成字面量 —— 实测产物里连 `VITE_` 这个词都搜不到，0 个）。拿前端 env 当机密源等于 100% 误报。

判据与**被否掉的规则**都写在 `check-dist-secrets.ts` 顶部那张表里，这里只留结论 —— 因为"为什么不要某条规则"比规则本身更容易被后人改回去：

- 采纳：真 PEM 私钥（头 + ≥100 字符 base64 正体）／带凭据的 `mongodb://u:p@`、`redis://:pw@`／JWT 三段／云厂商 AK 形状（`AKIA…`、`AKID…`）／不该发布的文件名（`.env*`、`*.pem`、`*.key`…）／**产物里出现后端 env 的机密值**（最硬的一条）。
- **否掉**（都在真产物上试过，全是误报）：裸 PEM 头（命中的是 WebCrypto 的模板常量）／「机密词键名 = 值」正则（命中的是演示账号与 localStorage 键名枚举）／超长 base64（命中的是内联 data-URI 图片）／熵值分析。
- finding **只报键名与文件、永不回显值** —— 它进的是 CI 日志，那是公开面；用例里有一条专门钉这件事。

## 前端循环依赖（`pnpm walnut lint:cycles`）

后端由 `madge:check` 看 `apps/server` 的 apps + libs；前端这一面由 `lint:cycles` 看 `apps/admin/src` 与
`packages/platform-web/client/src`、`packages/platform-any/http/src`。madge 不认本仓的 paths（`apps/admin/tsconfig.json` 没有
baseUrl）、不认 `.vue` 的 `<script>` 块、也不展开 `import.meta.glob`，所以这道闸用 TypeScript 的解析器
自己建图，并用 SCC 找出运行时环。

判据：**只有运行时 value 静态边构成的环判红** —— 手写 `import` / `export … from` 与 eager
`import.meta.glob` 展开的边都算（Vite 把 eager glob 编成模块顶部的静态 import）；`import type` 与
动态 `import()` / 非 eager `import.meta.glob` 只进输出、不参与判定。glob 数组里的否定模式
（如 `'!./index.vue'`）按 Vite 语义做减法。已知架构债钉在 `tooling/scripts/src/ci/check-cycles.ts`
的基线常量里：新增 SCC 或互引对即红；减少时提示更新基线。它在 prepush、`ci.yml` 的 quality job 与 `release.yml` 的
verify job 跑。

## 首屏载荷预算（`pnpm walnut check:bundle-budget`）

对**已构建**的 `apps/admin/dist` 做四项校验：

1. **入口闭包**：从 `index.html` 的入口 `<script type="module">` 与全部 `modulepreload` 出发，沿 chunk
   的静态 import 做 BFS 得到初始闭包；**gzip level 9 总量**超过预算即红。
2. **登录页闭包**：入口闭包 ∪ 登录视图 chunk 的静态闭包（登录 chunk 按内容标记定位 —— dist 里
   没有路由表）。登录页预算单列。为什么需要它：实测登录页会拉走入口闭包的全部 chunk，而 `vendor`
   是共享 chunk —— 一个懒加载包只要被 vendor 静态引用一次，整包就跟着首屏下来，dev server 上
   完全看不出来。
3. **重依赖黑名单**：只被懒加载页面用到的包（highlight.js 语言包 / libphonenumber-js / markdown-it /
   @zxcvbn-ts / cropperjs / vanilla-jsoneditor 及其专属依赖……）各自必须有专属 chunk
   （`apps/admin/vite.config.ts` 的 `LAZY_VENDOR_GROUPS`），且不许出现在入口闭包与登录页闭包里
   （`loginOnly` 仅用于确属登录页自身依赖的包，当前生产清单没有）。专属 chunk 不见了也红 ——
   那意味着组被删了（包已回流 vendor）或包已不再使用，两种都要显式处理。
4. **sourcemap 残留**：产物里残留 `.map` 也红 —— 公开构建固定 `sourcemap: false`，不生成也不上传 sourcemap。

输出 top 5 最大 chunk，便于定位是谁进了首屏；`--report` 打印两个闭包的 chunk × gz 明细与黑名单状态
（日常看数用，不判红）。`dist` 不存在、或登录 chunk 标记表过期时按「前置条件未满足」退出 2；
它不进 prepush（prepush 不构建），接在 `release.yml` 的 images job、`Build admin` 之后。

## 本地验证 CI 改动

```bash
pnpm walnut lint:workflows    # actionlint（未安装则跳过并提示；CI 中强制执行）
pnpm walnut lint:secrets      # 源码密钥形态（**推送前就该跑** —— 服务端的 push protection 比 CI 更早）
pnpm walnut lint:dist         # 产物去密体检（先构建出 apps/admin/dist 与 dist-staging；两份都不存在才以「前置条件未满足」退出 2）
pnpm walnut lint:cycles       # 前端运行时循环依赖（与 check-cycles.ts 的基线比对）
pnpm walnut check:bundle-budget # 首屏载荷预算（需要先构建出 apps/admin/dist；加 --report 看明细表）
pnpm walnut images:print      # 只解析 docker-bake.hcl，不构建
pnpm walnut images:build      # 本地构建 backend + frontend（先按 deploy/README.md 准备 staging）
```

> ⚠️ **本地跑 actionlint 时务必装 shellcheck**。actionlint 只有在 PATH 上存在 `shellcheck` 时才做 SC* 检查：本机没装 → 本地 exit 0，而 ubuntu-latest runner 预装 → 同一个文件在 CI 上退出码 1（本仓首跑就是这么红了一次：`docker login $REGISTRY` 少引号，SC2086）。

## 按需测试步骤：浏览器与根文件扫描

`ci.yml` 的 `quality` job 在 `Tests (affected)` 前运行 `tooling/scripts/src/ci/ci-test-plan.ts`。它执行 `turbo run test --affected --dry=json`，把两个开关写进 `GITHUB_OUTPUT` 与 `GITHUB_STEP_SUMMARY`（含 base/head、受影响任务数、命中原因）：

- **浏览器（`browser_install`）**：仅当计划包含 `tooling/scripts/src/ci/browser-test-projects.ts` 的 `BROWSER_TEST_TASK_IDS`（当前为 `@walnut/admin#test`）时为 true；否则跳过版本解析、缓存与安装。**不按 `apps/admin/**` 路径过滤**，共享包与配置变化由 Turbo 图决定。安装命令是 `playwright install --with-deps --only-shell chromium`：browser project 为 `headless: true` 且未指定 channel，Playwright 的 headless 路径使用 `chromium_headless_shell`，不需要完整 Chromium；`--with-deps` 仍装系统库。缓存 key 与 restore-keys 带 `headless-shell`，旧的完整 Chromium 缓存（`...-chromium-v1` / `...-chromium-`）不会命中。需要 headed 调试时本地仍执行 `pnpm --filter @walnut/admin exec playwright install chromium`。
- **共享安装 action（`ci.yml` / `release.yml`）**：版本解析、headless-shell 缓存与 `--only-shell` 安装收在 `.github/actions/install-playwright-headless-shell/action.yml`。`ci.yml` 的 `quality` 按 `browser_install` 的 fail-open 条件调用；`release.yml` 的 `verify` 在 `pnpm test` 前**无条件**调用（全量测试必含 admin Browser Mode）。守卫测试扫描所有会运行 admin / Browser Mode 测试的 workflow，测试步骤前缺该调用即红。
- **根文件扫描补测（`scripts_supplement`）**：计划未选中 `@walnut/scripts#test`，且 `git diff` 命中 `.github/**`、`deploy/**` 或根级非 Markdown 文件时为 true，随后补跑 `pnpm --filter @walnut/scripts test`（不经 turbo 缓存）。这些测试运行期直接读 workflow / deploy / 根配置，`--affected` 只选根 `//` 时会漏跑（如 `ci-workflow.test.ts`、`check-turbo-cache.test.ts`、`check-workflow-shell.test.ts`）；计划已含 scripts#test 时不重复跑。
- **保守（fail-open）**：base/head 缺失或全零、turbo 计划不可解析、diff 拿不到时脚本输出 true；workflow 条件写 `!= 'false'`，计划步骤失败（输出缺失）仍安装 / 补跑。脚本不读取 secret。
- **本地缓存失效**：`tooling/scripts/turbo.json` 给 `test.inputs` 增加同口径根文件（`.github/**`、`deploy/**`、根级文件并排除根级 Markdown），本地 `turbo run test` 不会回放陈旧结果。

本地验证：

```bash
pnpm --filter @walnut/scripts exec vitest run src/ci/__tests__/ci-test-plan.test.ts src/ci/__tests__/browser-test-projects.test.ts src/ci/__tests__/ci-workflow.test.ts
pnpm --filter @walnut/admin exec vitest run --project browser   # browser project（headless shell / 完整 Chromium 均可）
TURBO_SCM_BASE=<base-sha> TURBO_SCM_HEAD=<head-sha> pnpm exec node tooling/scripts/src/ci/ci-test-plan.ts
pnpm walnut lint:workflows
pnpm walnut lint:workflows-shell
```

## 本地复刻 CI（`pnpm walnut ci:local`）

`pnpm prepush` 与 `pnpm walnut ci:local` 是**两件事，谁也替代不了谁**：

| 命令                   | 覆盖什么                                                                                                                                                                                                                        | 什么时候跑                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `pnpm prepush`         | 本地静态门禁（boundaries / lint / 类型 / 测试 / 文档与密钥形态 / 依赖与契约等），并行、吃 turbo 缓存；它不等于 CI `quality` 的逐项镜像（如 `auth:manifest` 与文档站构建只在 CI 跑，差异以 `prepush.ts` 与 `ci.yml` 为准）       | **每次 push 都跑**（pre-push 钩子已经这么做了）    |
| `pnpm walnut ci:local` | CI 的**构建类**步骤 + 本地数据库步骤：server 构建 → admin 构建（`--force`，不吃缓存）→ 产物冒烟 → 产物去密 → 文档构建（死链）→ 迁移 → worker 冒烟 → actionlint。**顺序执行**；迁移 / worker 冒烟只在本地跑（GitHub CI 不碰 DB） | **推之前跑一次**（分钟级；改动波及构建时尤其要跑） |

两者**没有重叠**：prepush 一条构建都不跑，ci:local 一条静态门禁都不跑。只跑前者的后果是实打实的 —— 见 `ci.yml` 里 `Build admin` 那段 `--force` 注释：v0.1.4 的发版死在 admin 构建上，而**同一个提交的 CI 是绿的**（CI 命中了 turbo 缓存、压根没真构建）。另外，`prepush`、`ci.yml` 的 `quality` 与 `release.yml` 的 `verify` 三张表覆盖面不同，不互为超集；各自以源文件为准。

步骤表是**唯一真源**：`tooling/scripts/src/ci/local-ci.ts` 的 `LOCAL_CI_STEPS`（增删步骤改那一处，入口侧只有命令表的 `ci:local` 一项）。调试单步用 `--only=<id,...>` / `--skip=<id,...>`（如 `pnpm walnut ci:local --only=worker-smoke`）；**未知 id 直接报错**，不会静默忽略。

构建类步骤的**逻辑也只在这一份里**：`ci.yml` 的 build job 里构建 / 冒烟 / 去密步骤与 `LOCAL_CI_STEPS` 是同一条命令的镜像，由 `ci-workflow.test.ts` 逐条核对，只改一边会红；`migration-run` 与 `worker-smoke` 是本地专属步骤，GitHub CI 不跑（不碰数据库）。

### 四态：跳过不等于通过

`ci:local` 与其它门禁共用一套退出码：**0 通过 / 1 查出违规 / 2 前置条件未满足 / 3 环境缺失、这一步没跑**。

最常撞到的是 **3**：`actionlint` 没装时那一步**压根没跑**，脚本会打出「跳过（未验证）」并在汇总里单列步骤名，退出码是 3 而不是 0。**装了才是真验证** —— CI 的 `workflow-lint.yml` 会下载二进制强制执行，本地那一份只是提前量；把 actionlint 装上（<https://github.com/rhysd/actionlint#download>）再跑一次，这一步才算数。同理，`pnpm walnut smoke:dist` 在没有浏览器的机器上会自己 SKIP（`CHROME_PATH` 可指定浏览器）。

数据库前提：`migration:run` 与 worker 冒烟都要 **PG / Redis 在线**（这两步只在本地 `ci:local` 里跑，GitHub CI 不碰数据库）；worker 冒烟那一步还会临时接管 `apps/server/.data`（先整目录备份、种一份含过期项的 CAP token 表、跑完原样恢复），所以本地库里的真实 token 不会被弄丢。

### 装 actionlint（一条命令，按平台选）

```bash
# Windows（scoop；也可从 release 页下 windows_x86_64.zip 解压后放进 PATH）
scoop install actionlint
# macOS
brew install actionlint
# Linux（官方下载脚本，产物落在当前目录，挪进 PATH 即可）
bash <(curl -fsSL https://raw.githubusercontent.com/rhysd/actionlint/main/scripts/download-actionlint.bash)
```

装完 `pnpm walnut ci:local --only=actionlint` 应变成 exit 0，完整跑也就跟着从 3 变 0。各平台的二进制包都在 <https://github.com/rhysd/actionlint/releases>。

## 契约工具链（`pnpm walnut contract:*`）

`contract:*` 命令族住在 `tooling/scripts/src/ci/`，判据与 allowlist / 账本住在
`tooling/scripts/contract/`。它们补的是 openapi 一致性门禁看不见的那一面：那份门禁只保证
「DTO ↔ 生成物锁步」，不评价文档形态，也拦不住合并进 main 的破坏性契约变更。

C12 起另有四条**源码 / 生成物 parity** 命令（从 server 的 architecture drift spec 迁入，
只在 `tooling/scripts` 跑一份）：`contract:routes`（controller 路由 ↔ contract 路由常量）、
`contract:coverage`（扫描路由 ↔ openapi.json paths）、`contract:permissions`（权限装饰器 ↔
contract 权限码）、`contract:i18n`（i18n JSON ↔ `i18n.generated.d.ts` ↔ contract 响应码）。
它们全部只读源码 / 生成物、不 import server 运行时。ErrorMap 类码校验与 openapi 导出 CLI
仍留 server（前者 import `@walnut-server/exceptions` 运行时，后者要引导 AppModule 组合根）。

### `contract:lint`（Spectral）

规则集是 `tooling/scripts/contract/spectral.yaml`，起步 7 条：operationId 命名
（`<Controller>_<lowerCamelMethod>`）、每个操作必须有 summary 或 description（二者至少其一）、
200 响应必须存在 / 有 content / 每个 media type 有 schema、operationId 唯一（`spectral:oas` 内置）、
OAS 3.0 结构正确性（内置 `oas3-schema`）。Spectral 6.17.1 没有 baseline 机制，所以**放行由本仓自己做**：
`contract/allowlist.json` 按 `<规则 code>|<findings JSONPath>` 精确放行，每条规则的理由写在
`reasons` 里。当前 4 条 finding 全部在 allowlist：

- 2 条 `...Controller_OAuth`（PascalCase 方法名）：改名要动 server controller，逐条放行。
- 2 条 `oas3-schema`：两个空返回端点的 `data` 是 `{ type: 'null' }`（OpenAPI 3.1 语法，生成物声明
  3.0.0），逐条放行并留作后续结构修复项。

存量端点只有 summary（Nest 的 `@ApiOperation({ summary })` 即承载端点语义），规则因此收敛为
「summary ∨ description 至少其一」，不要求补 description；原先的 description allowlist 键已清空。
端点数量以 `apps/server/openapi.json` 为准。
不在 allowlist 的 finding ⇒ 退出码 1；allowlist 里没命中的键只提示。
`.ts` 规则集**不可行**（Spectral 加载器不吃 TypeScript、YAML 里也不支持内联 JS），所以规则集是
YAML + 内置函数，没有新建任何 `.js`。

### `contract:diff`（oasdiff）

基线 = `git show origin/main:apps/server/openapi.json`（`origin/main` 优先，其次本地 `main`），
与当前生成物各落临时文件，跑 `oasdiff breaking --fail-on WARN`。**档位是 WARN**（C12 起）：
未入账的 **ERR 与 WARN** 都非零退出，INFO 只打计数。C11 起步档是 `--fail-on ERR`（WARN 放行），
那会让新增的 WARN 级 breaking 静默通过；C12 为存量 WARN 建了同类 `--warn-ignore` 账本后
把档位收紧到 WARN。存量条目的构成与来源批次逐条记在账本文件头（数量以
`contract/oasdiff-warn-ignore.txt` 为准）。

oasdiff 获取按环境分派：本机 PATH 上的二进制 → 本机 docker daemon（`tufin/oasdiff` 镜像）→
都没有时**本地** `SkippedError`（退出码 3，prepush 显示「跳过未验证」）、**CI**
（`GITHUB_ACTIONS=true`）前置条件不满足（退出码 2，红）。CI 的 `openapi` job 是权威闸门：
先 `git fetch` 一次 `origin/main`，再装钉版 oasdiff（v1.41.0 + 官方 sha256），最后跑同一条
`pnpm walnut contract:diff`。

本机装 oasdiff v1.41.0（与 CI 钉版同版，2026-12-14 已装入本机 PATH）后 `contract-diff` 可真跑；
契约差异用响应码 `x-extensible-enum`（顶层 `type + x-extensible-enum`，全量 `enum` 放
`allOf` 单元素分支）与 ERR / WARN 两份账本处理。同日本地 `prepush` 40 段全部真跑，
`contract-diff` 25.5s、0 error / 0 warning / 0 info；`a01fb9e6` 登记 8 条 ERR / 13 条 WARN
（R1 / K7 已批准变更）。

docker 回退**只服务本地**，定位是 best-effort：默认镜像 `tufin/oasdiff:latest`，可用
`OASDIFF_DOCKER_IMAGE` 覆盖（钉版本 / 换镜像源）。镜像有没有装、拉不拉得动都不进入 CI 判据
—— CI 始终用钉版二进制，别把 docker 通道当第二个权威通道。

放行分两份账本，都是一次性账本：

- **ERR 级**：`contract/oasdiff-approved-breakings.txt`（`--err-ignore`），条目数与该文件一致；
  来源是 min/max/minLength/maxLength 收紧与 lang enum 等已批准变更。
- **WARN 级**：`contract/oasdiff-warn-ignore.txt`（`--warn-ignore`），条目数与该文件一致；
  来源是分页 min/max、locale 响应形状与 log/operate 快照列、BasicMode `scope` enum 等已批准变更。

两表都按 `METHOD /path <说明>` 精确匹配：同一端点新增一条**不同**的 breaking 仍会红。合并进
main 后整表失效，届时整表清空（文件缺失或为空都合法）—— 行为等于「无已批准项，直接按
`--fail-on WARN` 出结果」。

接表口径：`contract:lint` 进 prepush 与发版电池（Spectral 是 devDependency，装了就在）；
`contract:diff` 进 prepush（按可用性跳过）但**不进发版电池**——它依赖外部二进制 / docker daemon，
权威触发面在 CI（`gate-wiring.test.ts` 的 `BATTERY_EXEMPT` 记了这条），也不进 `ci:local`（那里只
复刻构建类步骤）。

## 相关

- 新分区：[基础设施首页](/content/infrastructure/) · [CI 流程总览](/content/infrastructure/ci/)
- 单篇：[ci.yml](/content/infrastructure/ci/ci) · [release.yml](/content/infrastructure/ci/release) · [deploy.yml](/content/infrastructure/ci/deploy)
- [发布 & 发版指南](./release.md) — tag 是怎么打出来的
- [环境变量加密管理](./env-management.md) — `env-encrypted/` 与 `ENV_KEYS` secret
- [Turbo](./turbo.md) — affected 的基准为什么必须显式指定
- [架构待办事项](./architecture-todo.md) — CI/CD 相关的遗留项
- 归档：[CI/CD 重构实施记录](/content/archive/2026-09-21-ci-cd-pipeline-plan)、[全容器化部署设计（2026-08-08）](/content/archive/2026-08-08-dockerized-deployment-design)
